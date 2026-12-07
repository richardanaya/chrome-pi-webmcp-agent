import assert from "node:assert/strict";
import test from "node:test";
import {
  buildAnthropicAuthorizeUrl,
  buildOpenAIAuthorizeUrl,
  isCredentialFresh,
  isSubscriptionSupported,
  parseAnthropicAuthorizationInput,
  parseOpenAICallbackUrl,
  refreshSubscriptionCredential,
  startSubscriptionLogin,
} from "../extension/src/oauth.js";

test("subscription providers are limited to the supported account plans", () => {
  assert.equal(isSubscriptionSupported("anthropic"), true);
  assert.equal(isSubscriptionSupported("openai"), true);
  assert.equal(isSubscriptionSupported("xai"), true);
  assert.equal(isSubscriptionSupported("google"), false);
});

test("Anthropic copy-code input accepts code#state, query strings, and redirect URLs", () => {
  assert.deepEqual(parseAnthropicAuthorizationInput("abc123#state-1", "state-1"), {
    code: "abc123",
    state: "state-1",
  });
  assert.deepEqual(parseAnthropicAuthorizationInput("code=abc123&state=state-1", "state-1"), {
    code: "abc123",
    state: "state-1",
  });
  assert.deepEqual(
    parseAnthropicAuthorizationInput(
      "https://platform.claude.com/oauth/code/callback?code=abc123&state=state-1",
      "state-1"
    ),
    { code: "abc123", state: "state-1" }
  );
  assert.throws(
    () => parseAnthropicAuthorizationInput("abc123#wrong", "state-1"),
    /state mismatch/i
  );
  assert.throws(() => parseAnthropicAuthorizationInput("   ", "state-1"), /paste the code/i);
});

test("OpenAI callback parser only accepts the expected loopback callback URL", () => {
  const parsed = parseOpenAICallbackUrl(
    "http://127.0.0.1:1455/auth/callback?code=code-1&state=state-1&client_id=client-1",
    "state-1"
  );
  assert.deepEqual(parsed, { code: "code-1", state: "state-1", clientId: "client-1" });

  assert.throws(
    () =>
      parseOpenAICallbackUrl(
        "https://evil.example/auth/callback?code=code-1&state=state-1&client_id=client-1",
        "state-1"
      ),
    /must start with/i
  );
  assert.throws(
    () =>
      parseOpenAICallbackUrl(
        "http://127.0.0.1:1455/auth/callback?code=code-1&state=wrong&client_id=client-1",
        "state-1"
      ),
    /state mismatch/i
  );
});

test("authorize URLs carry PKCE and provider-specific parameters", () => {
  const anthropic = new URL(
    buildAnthropicAuthorizeUrl({ verifier: "verifier-1", challenge: "challenge-1" })
  );
  assert.equal(anthropic.origin, "https://claude.ai");
  assert.equal(anthropic.searchParams.get("code_challenge"), "challenge-1");
  assert.equal(anthropic.searchParams.get("code_challenge_method"), "S256");
  assert.equal(anthropic.searchParams.get("state"), "verifier-1");
  assert.equal(
    anthropic.searchParams.get("redirect_uri"),
    "https://platform.claude.com/oauth/code/callback"
  );

  const openai = new URL(
    buildOpenAIAuthorizeUrl({
      challenge: "challenge-2",
      state: "state-2",
      nonce: "nonce-2",
      deviceId: "00000000-0000-4000-8000-000000000000",
    })
  );
  assert.equal(openai.origin, "https://auth.openai.com");
  assert.equal(openai.searchParams.get("ext_agent_host_id"), "urn:uuid:00000000-0000-4000-8000-000000000000");
  assert.equal(openai.searchParams.get("resource"), "https://api.openai.com/v1");
  assert.equal(openai.searchParams.get("code_challenge"), "challenge-2");
});

test("credential freshness honors the expiry skew", () => {
  assert.equal(
    isCredentialFresh({ type: "oauth", access: "token", expires: Date.now() + 5 * 60 * 1000 }),
    true
  );
  assert.equal(
    isCredentialFresh({ type: "oauth", access: "token", expires: Date.now() + 30 * 1000 }),
    false
  );
  assert.equal(isCredentialFresh({ type: "api_key", access: "token", expires: Date.now() + 600_000 }), false);
});

test("refreshSubscriptionCredential refreshes Anthropic, OpenAI, and xAI tokens", async (t) => {
  const originalFetch = globalThis.fetch;
  const requests = [];

  globalThis.fetch = async (url, init) => {
    requests.push({ url: String(url), init });
    const body = String(init?.body || "");
    if (String(url).includes("platform.claude.com")) {
      return new Response(
        JSON.stringify({
          access_token: "anthropic-access-2",
          refresh_token: "anthropic-refresh-2",
          expires_in: 3600,
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }
    if (String(url).includes("auth.openai.com")) {
      assert.match(body, /grant_type=refresh_token/);
      const idToken = [
        Buffer.from(JSON.stringify({ alg: "none" })).toString("base64url"),
        Buffer.from(JSON.stringify({ email: "user@example.com" })).toString("base64url"),
        "sig",
      ].join(".");
      return new Response(
        JSON.stringify({
          access_token: "openai-access-2",
          refresh_token: "openai-refresh-2",
          id_token: idToken,
          scope: "openid offline_access chatgpt.tokens.use.direct",
          expires_in: 3600,
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }
    if (String(url).includes("auth.x.ai")) {
      assert.match(body, /grant_type=refresh_token/);
      return new Response(
        JSON.stringify({
          access_token: "xai-access-2",
          refresh_token: "xai-refresh-2",
          expires_in: 3600,
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const anthropic = await refreshSubscriptionCredential("anthropic", {
    type: "oauth",
    access: "old",
    refresh: "anthropic-refresh-1",
    expires: 0,
  });
  assert.equal(anthropic.access, "anthropic-access-2");
  assert.equal(anthropic.refresh, "anthropic-refresh-2");
  assert.equal(anthropic.type, "oauth");

  const openai = await refreshSubscriptionCredential("openai", {
    type: "oauth",
    access: "old",
    refresh: "openai-refresh-1",
    expires: 0,
    clientId: "client-1",
  });
  assert.equal(openai.access, "openai-access-2");
  assert.equal(openai.account, "user@example.com");
  assert.equal(openai.clientId, "client-1");

  const xai = await refreshSubscriptionCredential("xai", {
    type: "oauth",
    access: "old",
    refresh: "xai-refresh-1",
    expires: 0,
  });
  assert.equal(xai.access, "xai-access-2");
  assert.equal(xai.refresh, "xai-refresh-2");

  assert.equal(requests.length, 3);
});

test("Anthropic subscription login completes with a pasted copy code", async (t) => {
  const originalFetch = globalThis.fetch;
  let tokenRequest = null;
  globalThis.fetch = async (url, init) => {
    tokenRequest = { url: String(url), body: JSON.parse(String(init.body)) };
    return new Response(
      JSON.stringify({ access_token: "access-1", refresh_token: "refresh-1", expires_in: 3600 }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  let authUrl = "";
  const credential = await new Promise((resolve, reject) => {
    const login = startSubscriptionLogin("anthropic", {
      onAuth: (info) => {
        authUrl = info.url;
        const expectedState = new URL(info.url).searchParams.get("state");
        login.submit(`code-1#${expectedState}`);
      },
    });
    login.promise.then(resolve, reject);
  });

  assert.match(authUrl, /^https:\/\/claude\.ai\/oauth\/authorize\?/);
  assert.ok(new URL(authUrl).searchParams.get("state"));

  assert.equal(credential.type, "oauth");
  assert.equal(credential.access, "access-1");
  assert.equal(credential.refresh, "refresh-1");
  assert.equal(tokenRequest.url, "https://platform.claude.com/v1/oauth/token");
  assert.equal(tokenRequest.body.grant_type, "authorization_code");
  assert.equal(tokenRequest.body.code, "code-1");
  assert.equal(tokenRequest.body.redirect_uri, "https://platform.claude.com/oauth/code/callback");
});

test("OpenAI subscription login completes with a pasted loopback callback URL", async (t) => {
  const originalFetch = globalThis.fetch;
  let tokenRequest = null;
  globalThis.fetch = async (url, init) => {
    tokenRequest = { url: String(url), body: new URLSearchParams(String(init.body)) };
    const idToken = [
      Buffer.from(JSON.stringify({ alg: "none" })).toString("base64url"),
      Buffer.from(JSON.stringify({ email: "chatgpt@example.com" })).toString("base64url"),
      "sig",
    ].join(".");
    return new Response(
      JSON.stringify({
        access_token: "openai-access-1",
        refresh_token: "openai-refresh-1",
        id_token: idToken,
        scope: "openid offline_access chatgpt.tokens.use.direct",
        expires_in: 3600,
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const credential = await new Promise((resolve, reject) => {
    const login = startSubscriptionLogin("openai", {
      deviceId: "00000000-0000-4000-8000-000000000000",
      getDeviceId: () => "00000000-0000-4000-8000-000000000000",
      onAuth: (info) => {
        const url = new URL(info.url);
        const state = url.searchParams.get("state");
        login.submit(
          `http://127.0.0.1:1455/auth/callback?code=openai-code&state=${encodeURIComponent(
            state
          )}&client_id=client-issued`
        );
      },
    });
    login.promise.then(resolve, reject);
  });

  assert.equal(credential.access, "openai-access-1");
  assert.equal(credential.account, "chatgpt@example.com");
  assert.equal(credential.clientId, "client-issued");
  assert.equal(tokenRequest.url, "https://auth.openai.com/api/accounts/oauth/token");
  assert.equal(tokenRequest.body.get("grant_type"), "authorization_code");
  assert.equal(tokenRequest.body.get("redirect_uri"), "http://127.0.0.1:1455/auth/callback");
});

test("refreshSubscriptionCredential rejects invalid credentials and unsupported providers", async () => {
  await assert.rejects(
    () => refreshSubscriptionCredential("anthropic", { type: "api_key", access: "x" }),
    /invalid/i
  );
  await assert.rejects(
    () => refreshSubscriptionCredential("google", { type: "oauth", access: "x", refresh: "y" }),
    /no subscription refresh flow/i
  );
});
