/**
 * Browser-native subscription (OAuth) sign-in for Pi WebMCP Agent.
 *
 * These flows are implemented directly against the providers' public OAuth
 * endpoints so they work inside an MV3 extension page (no loopback callback
 * server, no Node.js APIs):
 *
 * - Anthropic Claude Pro/Max: copy-code PKCE flow.
 * - OpenAI ChatGPT Plus/Pro: PKCE flow; the user pastes the final
 *   `127.0.0.1:1455` redirect URL after signing in (the local callback page
 *   does not need to load).
 * - xAI SuperGrok / X Premium: RFC 8628 device-code flow.
 *
 * Credentials contain `{ type: "oauth", access, refresh, expires, ... }` and
 * are stored by the side panel alongside API keys.
 */

const ANTHROPIC = {
  id: "anthropic",
  label: "Claude Pro/Max",
  loginLabel: "Claude Pro/Max",
  help: "Uses your Claude Pro or Max subscription through Anthropic's OAuth flow. No API key needed.",
  authorizeUrl: "https://claude.ai/oauth/authorize",
  tokenUrl: "https://platform.claude.com/v1/oauth/token",
  redirectUri: "https://platform.claude.com/oauth/code/callback",
  clientId: "9d1c250a-e61b-44d9-88ed-5944d1962f5e",
  scope:
    "org:create_api_key user:profile user:inference user:sessions:claude_code user:mcp_servers user:file_upload",
  expirySkewMs: 5 * 60 * 1000,
};

const OPENAI = {
  id: "openai",
  label: "ChatGPT Plus/Pro",
  loginLabel: "ChatGPT Plus/Pro",
  help: "Uses your ChatGPT Plus, Pro, Business or Enterprise subscription through Sign in with ChatGPT.",
  authorizeUrl: "https://auth.openai.com/api/accounts/authorize",
  tokenUrl: "https://auth.openai.com/api/accounts/oauth/token",
  redirectUri: "http://127.0.0.1:1455/auth/callback",
  clientId: "dynamic_agent_client",
  resource: "https://api.openai.com/v1",
  scope: "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct",
  expirySkewMs: 3 * 60 * 1000,
};

const XAI = {
  id: "xai",
  label: "SuperGrok / X Premium",
  loginLabel: "SuperGrok or X Premium",
  help: "Uses your SuperGrok or X Premium subscription through xAI's device-code flow.",
  deviceCodeUrl: "https://auth.x.ai/oauth2/device/code",
  tokenUrl: "https://auth.x.ai/oauth2/token",
  clientId: "b1a00492-073a-47ea-816f-4c329264a828",
  scope: "openid profile email offline_access grok-cli:access api:access",
  expirySkewMs: 5 * 60 * 1000,
};

export const SUBSCRIPTION_PROVIDERS = {
  [ANTHROPIC.id]: {
    id: ANTHROPIC.id,
    label: ANTHROPIC.label,
    loginLabel: ANTHROPIC.loginLabel,
    help: ANTHROPIC.help,
  },
  [OPENAI.id]: {
    id: OPENAI.id,
    label: OPENAI.label,
    loginLabel: OPENAI.loginLabel,
    help: OPENAI.help,
  },
  [XAI.id]: {
    id: XAI.id,
    label: XAI.label,
    loginLabel: XAI.loginLabel,
    help: XAI.help,
  },
};

export function getSubscriptionMeta(providerId) {
  return SUBSCRIPTION_PROVIDERS[providerId] || null;
}

export function isSubscriptionSupported(providerId) {
  return Boolean(SUBSCRIPTION_PROVIDERS[providerId]);
}

function base64urlEncode(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "");
}

function randomBase64url(byteLength = 32) {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return base64urlEncode(bytes);
}

export async function generatePkce() {
  const verifierBytes = new Uint8Array(32);
  crypto.getRandomValues(verifierBytes);
  const verifier = base64urlEncode(verifierBytes);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return { verifier, challenge: base64urlEncode(new Uint8Array(digest)) };
}

export function isCredentialFresh(credential, skewMs = 60_000) {
  return Boolean(
    credential &&
      credential.type === "oauth" &&
      typeof credential.access === "string" &&
      credential.access.length > 0 &&
      typeof credential.expires === "number" &&
      credential.expires > Date.now() + skewMs
  );
}

function abortSignal(signal, timeoutMs = 30_000) {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

async function readJsonResponse(response) {
  const text = await response.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text.slice(0, 300) };
  }
}

async function fetchJsonRaw(url, init, signal) {
  const response = await fetch(url, { ...init, signal: abortSignal(signal) });
  const body = await readJsonResponse(response);
  return { ok: response.ok, status: response.status, body };
}

function oauthErrorDetail(body, statusText) {
  if (typeof body?.error_description === "string") return body.error_description;
  if (typeof body?.error === "string") return body.error;
  if (typeof body?.raw === "string") return body.raw;
  return statusText;
}

async function fetchJson(url, init, signal) {
  const { ok, status, body } = await fetchJsonRaw(url, init, signal);
  if (!ok) {
    throw new Error(
      `Sign-in request failed (HTTP ${status}): ${String(oauthErrorDetail(body, "request failed")).slice(0, 300)}`
    );
  }
  return body;
}

function requiredString(body, field) {
  const value = body?.[field];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`OAuth token response is missing ${field}`);
  }
  return value;
}

function positiveNumber(body, field) {
  const value = body?.[field];
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new Error(`OAuth token response has an invalid ${field}`);
  }
  return value;
}

function decodeJwtPayload(token) {
  try {
    const part = String(token).split(".")[1];
    if (!part) return null;
    const padded = part.replace(/-/g, "+").replace(/_/g, "/");
    const json = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
    const payload = JSON.parse(json);
    return payload && typeof payload === "object" ? payload : null;
  } catch {
    return null;
  }
}

export function buildAnthropicAuthorizeUrl({ verifier, challenge }) {
  const params = new URLSearchParams({
    code: "true",
    client_id: ANTHROPIC.clientId,
    response_type: "code",
    redirect_uri: ANTHROPIC.redirectUri,
    scope: ANTHROPIC.scope,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: verifier,
  });
  return `${ANTHROPIC.authorizeUrl}?${params.toString()}`;
}

export function parseAnthropicAuthorizationInput(input, expectedState) {
  const value = String(input || "").trim();
  if (!value) throw new Error("Paste the code Anthropic shows after signing in.");

  let code;
  let state;
  try {
    const url = new URL(value);
    code = url.searchParams.get("code") || undefined;
    state = url.searchParams.get("state") || undefined;
  } catch {
    // Not a URL.
  }
  if (!code && value.includes("#")) {
    [code, state] = value.split("#", 2);
  }
  if (!code && value.includes("code=")) {
    const params = new URLSearchParams(value);
    code = params.get("code") || undefined;
    state = params.get("state") || undefined;
  }
  if (!code) code = value;

  if (state && expectedState && state !== expectedState) {
    throw new Error("Sign-in state mismatch. Start the sign-in again.");
  }
  if (!code) throw new Error("Authorization code is missing.");
  return { code, state: state || expectedState };
}

export function buildOpenAIAuthorizeUrl({ challenge, state, nonce, deviceId, agentName = "Pi WebMCP" }) {
  const params = new URLSearchParams({
    client_id: OPENAI.clientId,
    agent_name_hint: agentName,
    ext_agent_host_id: `urn:uuid:${deviceId}`,
    response_type: "code",
    redirect_uri: OPENAI.redirectUri,
    resource: OPENAI.resource,
    scope: OPENAI.scope,
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    nonce,
  });
  return `${OPENAI.authorizeUrl}?${params.toString()}`;
}

export function parseOpenAICallbackUrl(input, expectedState) {
  let url;
  try {
    url = new URL(String(input || "").trim());
  } catch {
    throw new Error(
      "Paste the full URL Chrome tried to open after sign-in (it starts with http://127.0.0.1:1455/auth/callback)."
    );
  }
  const expected = new URL(OPENAI.redirectUri);
  if (url.origin !== expected.origin || url.pathname !== expected.pathname) {
    throw new Error(`The pasted URL must start with ${OPENAI.redirectUri}`);
  }
  const error = url.searchParams.get("error");
  if (error) throw new Error(`ChatGPT sign-in failed: ${error}`);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const clientId = url.searchParams.get("client_id")?.trim();
  if (!code) throw new Error("The callback URL is missing an authorization code.");
  if (!state) throw new Error("The callback URL is missing OAuth state.");
  if (expectedState && state !== expectedState) {
    throw new Error("Sign-in state mismatch. Start the sign-in again.");
  }
  if (!clientId) {
    throw new Error("The callback URL is missing the client ID issued by OpenAI.");
  }
  return { code, state, clientId };
}

async function anthropicCredentialFromToken(body) {
  return {
    type: "oauth",
    access: requiredString(body, "access_token"),
    refresh: requiredString(body, "refresh_token"),
    expires: Date.now() + positiveNumber(body, "expires_in") * 1000 - ANTHROPIC.expirySkewMs,
  };
}

async function openaiCredentialFromToken(body, clientId) {
  const access = requiredString(body, "access_token");
  const refresh = requiredString(body, "refresh_token");
  const idToken = requiredString(body, "id_token");
  const scope = requiredString(body, "scope");
  const scopes = scope.split(/\s+/).filter(Boolean);
  if (!scopes.includes("chatgpt.tokens.use.direct")) {
    throw new Error("ChatGPT did not grant the token scope required for direct API access.");
  }
  const claims = decodeJwtPayload(idToken);
  const account =
    typeof claims?.email === "string" ? claims.email : typeof claims?.preferred_username === "string" ? claims.preferred_username : undefined;
  return {
    type: "oauth",
    access,
    refresh,
    expires: Date.now() + positiveNumber(body, "expires_in") * 1000 - OPENAI.expirySkewMs,
    clientId,
    scopes,
    ...(account ? { account } : {}),
  };
}

function xaiCredentialFromToken(body, previousRefreshToken) {
  const refresh =
    body?.refresh_token === undefined ? previousRefreshToken : requiredString(body, "refresh_token");
  return {
    type: "oauth",
    access: requiredString(body, "access_token"),
    refresh,
    expires: Date.now() + positiveNumber(body, "expires_in") * 1000 - XAI.expirySkewMs,
  };
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("Sign-in cancelled"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("Sign-in cancelled"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Starts a browser-native subscription sign-in.
 *
 * @returns {{promise: Promise<object>, submit: (value: string) => void, cancel: () => void, providerId: string}}
 */
export function startSubscriptionLogin(providerId, handlers = {}) {
  const abort = new AbortController();
  let resolveInput = null;
  let inputUsed = false;

  const waitForInput = () =>
    new Promise((resolve, reject) => {
      if (abort.signal.aborted) {
        reject(new Error("Sign-in cancelled"));
        return;
      }
      resolveInput = (value) => {
        inputUsed = true;
        resolve(value);
      };
      abort.signal.addEventListener(
        "abort",
        () => reject(new Error("Sign-in cancelled")),
        { once: true }
      );
    });

  const flow = {
    providerId,
    site: getSubscriptionMeta(providerId),
    submit(value) {
      if (!resolveInput) return false;
      resolveInput(String(value ?? ""));
      return true;
    },
    cancel() {
      abort.abort();
    },
    get canSubmitInput() {
      return Boolean(resolveInput) && !inputUsed;
    },
    promise: null,
  };

  const emitProgress = (message) => handlers.onProgress?.(message);

  flow.promise = (async () => {
    if (providerId === ANTHROPIC.id) {
      const { verifier, challenge } = await generatePkce();
      const url = buildAnthropicAuthorizeUrl({ verifier, challenge });
      const inputPromise = waitForInput();
      handlers.onAuth?.({
        url,
        instructions:
          "Sign in to your Claude account in the new tab, approve access, then copy the code Anthropic shows you and paste it below.",
        inputLabel: "Authorization code",
        inputPlaceholder: "code#state",
        submitLabel: "Complete sign-in",
      });
      const input = await inputPromise;
      const { code, state } = parseAnthropicAuthorizationInput(input, verifier);
      emitProgress("Exchanging authorization code…");
      const body = await fetchJson(
        ANTHROPIC.tokenUrl,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({
            grant_type: "authorization_code",
            client_id: ANTHROPIC.clientId,
            code,
            state,
            redirect_uri: ANTHROPIC.redirectUri,
            code_verifier: verifier,
          }),
        },
        abort.signal
      );
      return anthropicCredentialFromToken(body);
    }

    if (providerId === OPENAI.id) {
      const deviceId =
        handlers.getDeviceId?.() ||
        (typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : (() => {
              const bytes = new Uint8Array(16);
              crypto.getRandomValues(bytes);
              bytes[6] = (bytes[6] & 0x0f) | 0x40;
              bytes[8] = (bytes[8] & 0x3f) | 0x80;
              const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
              return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
            })());
      handlers.onDeviceId?.(deviceId);

      const { verifier, challenge } = await generatePkce();
      const state = randomBase64url(32);
      const nonce = randomBase64url(32);
      const url = buildOpenAIAuthorizeUrl({ challenge, state, nonce, deviceId });
      const inputPromise = waitForInput();
      handlers.onAuth?.({
        url,
        instructions:
          "Sign in with your ChatGPT account in the new tab. Chrome will then try to open a localhost redirect page that cannot load — copy that full address from the address bar and paste it below.",
        inputLabel: "Final redirect URL",
        inputPlaceholder: "http://127.0.0.1:1455/auth/callback?code=…",
        submitLabel: "Complete sign-in",
      });
      const input = await inputPromise;
      const { code, clientId } = parseOpenAICallbackUrl(input, state);
      emitProgress("Exchanging authorization code…");
      const body = await fetchJson(
        OPENAI.tokenUrl,
        {
          method: "POST",
          headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            grant_type: "authorization_code",
            client_id: clientId,
            code,
            code_verifier: verifier,
            redirect_uri: OPENAI.redirectUri,
            resource: OPENAI.resource,
          }),
        },
        abort.signal
      );
      return openaiCredentialFromToken(body, clientId);
    }

    if (providerId === XAI.id) {
      emitProgress("Requesting device code…");
      const deviceBody = await fetchJson(
        XAI.deviceCodeUrl,
        {
          method: "POST",
          headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            client_id: XAI.clientId,
            scope: XAI.scope,
            referrer: "pi",
          }),
        },
        abort.signal
      );
      const deviceCode = requiredString(deviceBody, "device_code");
      const userCode = requiredString(deviceBody, "user_code");
      const verificationUri = new URL(requiredString(deviceBody, "verification_uri"));
      if (verificationUri.protocol !== "https:") {
        throw new Error("xAI returned an untrusted verification URL.");
      }
      const completeUri = deviceBody.verification_uri_complete
        ? new URL(requiredString(deviceBody, "verification_uri_complete"))
        : null;
      if (completeUri && completeUri.protocol !== "https:") {
        throw new Error("xAI returned an untrusted verification URL.");
      }
      let intervalSeconds = Math.max(2, Number(deviceBody.interval) || 5);
      const expiresInSeconds = Math.max(30, Number(deviceBody.expires_in) || 600);

      handlers.onDeviceCode?.({
        userCode,
        verificationUri: verificationUri.href,
        verificationUriComplete: completeUri?.href,
        intervalSeconds,
        expiresInSeconds,
      });

      const deadline = Date.now() + expiresInSeconds * 1000;
      while (Date.now() < deadline) {
        await sleep(intervalSeconds * 1000, abort.signal);
        const result = await fetchJsonRaw(
          XAI.tokenUrl,
          {
            method: "POST",
            headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({
              grant_type: "urn:ietf:params:oauth:grant-type:device_code",
              client_id: XAI.clientId,
              device_code: deviceCode,
            }),
          },
          abort.signal
        );
        const tokenBody = result.body || {};
        if (result.ok && tokenBody.access_token) {
          return xaiCredentialFromToken(tokenBody);
        }

        const error = String(tokenBody.error || "");
        if (error === "authorization_pending") continue;
        if (error === "slow_down") {
          const slower = Number(tokenBody.interval);
          intervalSeconds = Number.isFinite(slower) && slower > 0 ? slower : intervalSeconds + 5;
          continue;
        }
        if (error === "access_denied" || error === "authorization_denied") {
          throw new Error("xAI device authorization was denied.");
        }
        if (error === "expired_token") {
          throw new Error("xAI device code expired. Start sign-in again.");
        }
        throw new Error(
          `xAI device authorization failed (HTTP ${result.status}): ${String(
            oauthErrorDetail(tokenBody, "request failed")
          ).slice(0, 300)}`
        );
      }
      throw new Error("xAI device code expired. Start sign-in again.");
    }

    throw new Error(`No subscription sign-in flow for ${providerId}.`);
  })();

  // Avoid unhandled rejection when the caller only inspects the flow after cancel.
  flow.promise.catch(() => {});

  return flow;
}

export async function refreshSubscriptionCredential(providerId, credential, signal) {
  if (!credential || credential.type !== "oauth") {
    throw new Error("Stored subscription credential is invalid.");
  }
  if (!credential.refresh) {
    throw new Error("Stored subscription credential has no refresh token.");
  }

  if (providerId === ANTHROPIC.id) {
    const body = await fetchJson(
      ANTHROPIC.tokenUrl,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          grant_type: "refresh_token",
          client_id: ANTHROPIC.clientId,
          refresh_token: credential.refresh,
        }),
      },
      signal
    );
    return anthropicCredentialFromToken(body);
  }

  if (providerId === OPENAI.id) {
    if (!credential.clientId) {
      throw new Error("ChatGPT credential has no client ID; sign in again.");
    }
    const body = await fetchJson(
      OPENAI.tokenUrl,
      {
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          client_id: credential.clientId,
          refresh_token: credential.refresh,
          resource: OPENAI.resource,
        }),
      },
      signal
    );
    return openaiCredentialFromToken(body, credential.clientId);
  }

  if (providerId === XAI.id) {
    const body = await fetchJson(
      XAI.tokenUrl,
      {
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          client_id: XAI.clientId,
          refresh_token: credential.refresh,
        }),
      },
      signal
    );
    return xaiCredentialFromToken(body, credential.refresh);
  }

  throw new Error(`No subscription refresh flow for ${providerId}.`);
}
