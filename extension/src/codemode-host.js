/**
 * Host-side manager for the isolated Chrome MV3 Codemode Sandbox iframe.
 *
 * - Spawns a hidden `<iframe src="codemode-sandbox.html">` (opaque null origin via manifest sandbox).
 * - Creates a fresh MessageChannel per script execution.
 * - Enforces hard timeout & AbortSignal termination by destroying/recreating the iframe on abort.
 * - Routes every `tools.<name>(args)` RPC call through the caller's security-gated `onToolCall`.
 */

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_TIMEOUT_MS = 120_000;

export function parseCodemodeOptions(rawCode) {
  const source = String(rawCode || "");
  const lines = source.split(/\r?\n/);
  const firstLine = lines[0]?.trim() || "";
  const match = /^\/\/\s*@options:\s*(\{.*\})\s*$/.exec(firstLine);

  // Reject @options appearing on any non-first line (matches Pi codemode spec)
  for (let i = 1; i < lines.length; i++) {
    if (/^\/\/\s*@options:/.test(lines[i].trim())) {
      throw new Error("Codemode // @options: directive may only appear on line 1.");
    }
  }

  if (!match) {
    return { code: source, timeoutMs: DEFAULT_TIMEOUT_MS, maxOutputChars: 32_000 };
  }

  let parsed;
  try {
    parsed = JSON.parse(match[1]);
  } catch (err) {
    throw new Error(`Invalid // @options JSON: ${err.message}`);
  }

  const timeoutMs = parsed.timeout_ms
    ? Math.max(1000, Math.min(MAX_TIMEOUT_MS, Number(parsed.timeout_ms) || DEFAULT_TIMEOUT_MS))
    : DEFAULT_TIMEOUT_MS;
  const maxOutputChars = parsed.max_output_tokens
    ? Math.max(1000, Math.min(64_000, Math.round(Number(parsed.max_output_tokens) * 4)))
    : 32_000;

  return {
    code: lines.slice(1).join("\n"),
    timeoutMs,
    maxOutputChars,
  };
}

export function formatCodemodeResult({ ok, durationMs, textOutputs = [], consoleLines = [], error }) {
  const parts = [];
  const wallSec = ((durationMs || 0) / 1000).toFixed(2);
  parts.push(`${ok ? "Script completed" : "Script failed"} in ${wallSec}s.`);

  if (textOutputs.length === 1) {
    parts.push(textOutputs[0]);
  } else if (textOutputs.length > 1) {
    textOutputs.forEach((item, idx) => {
      parts.push(`==> text ${idx + 1}/${textOutputs.length} <==\n${item}`);
    });
  }

  if (consoleLines.length > 0) {
    parts.push(`<console_output>\n${consoleLines.join("\n")}\n</console_output>`);
  }

  if (!ok && error) {
    parts.push(`Script error: ${error}`);
  }

  return parts.join("\n\n");
}

export class CodemodeSandboxHost {
  constructor() {
    this.iframe = null;
    this.iframeReady = null;
    this.sessionStore = {};
  }

  resetStore() {
    this.sessionStore = {};
  }

  _destroyIframe() {
    if (this.iframe) {
      this.iframe.remove();
      this.iframe = null;
    }
    this.iframeReady = null;
  }

  async _ensureIframe() {
    if (this.iframe && this.iframeReady) {
      return this.iframeReady;
    }

    const iframe = document.createElement("iframe");
    iframe.src = chrome.runtime.getURL("src/codemode-sandbox.html");
    iframe.style.display = "none";
    iframe.setAttribute("aria-hidden", "true");

    this.iframe = iframe;
    this.iframeReady = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Codemode sandbox failed to initialize")), 5000);
      iframe.addEventListener(
        "load",
        () => {
          clearTimeout(timer);
          resolve(iframe);
        },
        { once: true }
      );
      iframe.addEventListener(
        "error",
        () => {
          clearTimeout(timer);
          reject(new Error("Codemode sandbox iframe load error"));
        },
        { once: true }
      );
    });

    document.body.appendChild(iframe);
    return this.iframeReady;
  }

  /**
   * Executes a codemode JavaScript snippet inside the opaque-origin MV3 sandbox.
   */
  async run({ code, toolsMeta, namespaceInfo, initialStore, onToolCall, signal }) {
    const { code: cleanCode, timeoutMs, maxOutputChars } = parseCodemodeOptions(code);
    const iframe = await this._ensureIframe();
    const channel = new MessageChannel();
    const hostPort = channel.port1;
    const sandboxPort = channel.port2;
    const storeInput =
      initialStore && typeof initialStore === "object" ? initialStore : this.sessionStore;

    return new Promise((resolve) => {
      let settled = false;
      const nestedCalls = [];

      const finish = (outcome, recycleSandbox = false) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        try {
          hostPort.close();
        } catch {
          // Ignore
        }
        if (recycleSandbox) {
          this._destroyIframe();
        }
        if (
          initialStore === undefined &&
          outcome.ok &&
          outcome.nextStore &&
          typeof outcome.nextStore === "object"
        ) {
          this.sessionStore = outcome.nextStore;
        }
        resolve({ ...outcome, nestedCalls, maxOutputChars });
      };

      const onAbort = () => {
        finish(
          {
            ok: false,
            durationMs: 0,
            textOutputs: [],
            consoleLines: [],
            error: "Script cancelled by user.",
          },
          true
        );
      };
      signal?.addEventListener("abort", onAbort, { once: true });

      const timer = setTimeout(() => {
        finish(
          {
            ok: false,
            durationMs: timeoutMs,
            textOutputs: [],
            consoleLines: [],
            error: `Script timed out after ${timeoutMs}ms.`,
          },
          true
        );
      }, timeoutMs);

      hostPort.onmessage = async (evt) => {
        const msg = evt.data;
        if (!msg) return;

        if (msg.kind === "tool_call") {
          const callStarted = performance.now();
          try {
            const result = await onToolCall({
              callId: msg.callId,
              toolName: msg.toolName,
              args: msg.args || {},
              signal,
            });
            const ms = Math.round(performance.now() - callStarted);
            nestedCalls.push({
              toolName: msg.toolName,
              args: msg.args || {},
              ok: true,
              durationMs: ms,
            });
            if (!settled) {
              hostPort.postMessage({
                kind: "tool_result",
                callId: msg.callId,
                toolName: msg.toolName,
                ok: true,
                result,
              });
            }
          } catch (err) {
            const ms = Math.round(performance.now() - callStarted);
            const errMsg = err?.message || String(err);
            nestedCalls.push({
              toolName: msg.toolName,
              args: msg.args || {},
              ok: false,
              error: errMsg,
              durationMs: ms,
            });
            if (!settled) {
              hostPort.postMessage({
                kind: "tool_result",
                callId: msg.callId,
                toolName: msg.toolName,
                ok: false,
                error: errMsg,
              });
            }
          }
          return;
        }

        if (msg.kind === "script_done") {
          finish(msg, false);
        }
      };

      hostPort.start();
      iframe.contentWindow.postMessage(
        {
          kind: "run_codemode",
          code: cleanCode,
          toolsMeta,
          namespaceInfo,
          initialStore: storeInput,
        },
        "*",
        [sandboxPort]
      );
    });
  }
}
