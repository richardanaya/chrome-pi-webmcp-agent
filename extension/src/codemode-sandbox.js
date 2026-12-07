/**
 * Isolated MV3 Sandbox Execution Engine for Pi Codemode.
 *
 * Security invariants:
 * - Runs inside manifest.json `sandbox.pages` (opaque null origin, NO chrome.* APIs,
 *   NO extension storage, NO DOM access to sidepanel or webpage, connect-src 'none').
 * - Communicates with the side panel exclusively over a per-run transferred MessagePort.
 * - Shadows global browser/network identifiers inside the AsyncFunction parameter list
 *   so LLM scripts can ONLY reach the outside world through `tools.<name>(args)`.
 */
(() => {
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const MAX_OUTPUT_ITEMS = 1000;
  const MAX_TOTAL_CHARS = 512_000;
  const MAX_STORE_ENTRY_CHARS = 262_144;
  const MAX_STORE_TOTAL_CHARS = 1_048_576;

  class ScriptExitSignal {
    constructor() {
      this.isExit = true;
    }
  }

  function formatValue(value) {
    if (typeof value === "string") return value;
    if (value === undefined) return "undefined";
    try {
      return JSON.stringify(value, null, 2);
    } catch {
      return String(value);
    }
  }

  function jsonSchemaToTsType(schema, depth = 0) {
    if (!schema || typeof schema !== "object" || depth > 4) return "unknown";
    if (Array.isArray(schema.enum) && schema.enum.length > 0) {
      return schema.enum.map((v) => JSON.stringify(v)).join(" | ");
    }
    if (schema.type === "string") return "string";
    if (schema.type === "number" || schema.type === "integer") return "number";
    if (schema.type === "boolean") return "boolean";
    if (schema.type === "null") return "null";
    if (schema.type === "array") {
      return `(${jsonSchemaToTsType(schema.items, depth + 1)})[]`;
    }
    if (schema.type === "object" || schema.properties) {
      const props = schema.properties || {};
      const required = new Set(Array.isArray(schema.required) ? schema.required : []);
      const keys = Object.keys(props);
      if (keys.length === 0) return "Record<string, unknown>";
      const fields = keys.slice(0, 24).map((k) => {
        const opt = required.has(k) ? "" : "?";
        const safeKey = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(k) ? k : JSON.stringify(k);
        return `${safeKey}${opt}: ${jsonSchemaToTsType(props[k], depth + 1)}`;
      });
      return `{ ${fields.join("; ")} }`;
    }
    return "unknown";
  }

  async function executeScript(port, payload) {
    const startedAt = performance.now();
    const { code, toolsMeta = [], namespaceInfo = {}, initialStore = {} } = payload;

    const textOutputs = [];
    const consoleLines = [];
    let totalChars = 0;

    const appendBounded = (arr, str) => {
      if (arr.length >= MAX_OUTPUT_ITEMS) {
        throw new Error(`Script exceeded maximum output items (${MAX_OUTPUT_ITEMS})`);
      }
      totalChars += str.length;
      if (totalChars > MAX_TOTAL_CHARS) {
        throw new Error(`Script exceeded maximum output size (${MAX_TOTAL_CHARS} chars)`);
      }
      arr.push(str);
    };

    const text = (value) => {
      if (value === undefined) return;
      appendBounded(textOutputs, formatValue(value));
    };

    const makeLogger = (level) => (...args) => {
      const line = args.map((a) => (typeof a === "string" ? a : formatValue(a))).join(" ");
      appendBounded(consoleLines, level === "log" ? line : `[${level}] ${line}`);
    };

    const sandboxConsole = Object.freeze({
      log: makeLogger("log"),
      info: makeLogger("info"),
      warn: makeLogger("warn"),
      error: makeLogger("error"),
      debug: makeLogger("debug"),
    });

    const exit = () => {
      throw new ScriptExitSignal();
    };

    // Transactional session store (copied on start; only committed if script succeeds)
    const workingStore = { ...(initialStore && typeof initialStore === "object" ? initialStore : {}) };
    const store = (key, value) => {
      const k = String(key ?? "").trim();
      if (!k) throw new Error("store(key, value) requires a non-empty string key");
      if (value === undefined) {
        delete workingStore[k];
        return;
      }
      const serialized = JSON.stringify(value);
      if (serialized === undefined) {
        throw new Error(`store("${k}") value is not JSON-serializable`);
      }
      if (serialized.length > MAX_STORE_ENTRY_CHARS) {
        throw new Error(`store("${k}") value exceeds ${MAX_STORE_ENTRY_CHARS} chars`);
      }
      const next = { ...workingStore, [k]: JSON.parse(serialized) };
      if (JSON.stringify(next).length > MAX_STORE_TOTAL_CHARS) {
        throw new Error(`Total store size exceeds ${MAX_STORE_TOTAL_CHARS} chars`);
      }
      workingStore[k] = next[k];
    };

    const load = (key) => {
      const k = String(key ?? "").trim();
      if (!(k in workingStore)) return undefined;
      return JSON.parse(JSON.stringify(workingStore[k]));
    };

    // Pending RPC tool calls back to the Side Panel controller
    let callSeq = 0;
    const pendingCalls = new Map();

    const onPortMessage = (evt) => {
      const msg = evt.data;
      if (!msg || msg.kind !== "tool_result") return;
      const entry = pendingCalls.get(msg.callId);
      if (!entry) return;
      pendingCalls.delete(msg.callId);
      if (msg.ok) {
        entry.resolve(msg.result);
      } else {
        entry.reject(new Error(msg.error || `Tool "${msg.toolName}" failed`));
      }
    };
    port.addEventListener("message", onPortMessage);
    port.start();

    const callTool = (toolName, args = {}) => {
      const cleanName = String(toolName || "").trim();
      if (!cleanName) {
        return Promise.reject(new Error("Tool name is required"));
      }
      const callId = `cm_${++callSeq}`;
      return new Promise((resolve, reject) => {
        pendingCalls.set(callId, { resolve, reject });
        port.postMessage({
          kind: "tool_call",
          callId,
          toolName: cleanName,
          args: args && typeof args === "object" ? args : {},
        });
      });
    };

    // Build lookup maps for tools
    const byName = new Map();
    const allToolsReadonly = toolsMeta.map((t) => {
      const entry = Object.freeze({
        name: t.safeName,
        rawName: t.name,
        description: t.description || "",
        annotations: Object.freeze({ ...(t.annotations || {}) }),
      });
      byName.set(t.safeName, t);
      byName.set(t.name, t);
      byName.set(`webmcp__${t.safeName}`, t);
      return entry;
    });
    const ALL_TOOLS = Object.freeze(allToolsReadonly);

    const searchTools = async (query, options = {}) => {
      const limit = Math.max(1, Math.min(50, Number(options?.limit) || 8));
      const terms = String(query || "")
        .toLowerCase()
        .split(/[^a-z0-9_]+/)
        .filter(Boolean);

      if (terms.length === 0) {
        return ALL_TOOLS.slice(0, limit).map((t) => ({
          name: t.name,
          description: t.description,
          annotations: t.annotations,
        }));
      }

      const scored = ALL_TOOLS.map((t) => {
        const hayName = `${t.name} ${t.rawName}`.toLowerCase();
        const hayDesc = t.description.toLowerCase();
        let score = 0;
        for (const term of terms) {
          if (hayName === term) score += 10;
          else if (hayName.includes(term)) score += 4;
          if (hayDesc.includes(term)) score += 2;
        }
        return { t, score };
      })
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, limit);

      return scored.map(({ t }) => ({
        name: t.name,
        description: t.description,
        annotations: t.annotations,
      }));
    };

    const describeTool = async (name) => {
      const meta = byName.get(String(name || "").trim());
      if (!meta) return undefined;
      const tsArgs = jsonSchemaToTsType(meta.inputSchema);
      return {
        name: meta.safeName,
        rawName: meta.name,
        description: meta.description || "",
        annotations: { ...(meta.annotations || {}) },
        inputSchema: meta.inputSchema || { type: "object", properties: {} },
        declaration: `tools.${meta.safeName}(args?: ${tsArgs}): Promise<unknown>`,
      };
    };

    const describeNamespace = async (name) => {
      const q = String(name || "webmcp").trim().toLowerCase();
      if (q && q !== "webmcp" && q !== "page" && q !== "mcp__webmcp") {
        return undefined;
      }
      return {
        name: "webmcp",
        origin: namespaceInfo.origin || "",
        url: namespaceInfo.url || "",
        title: namespaceInfo.title || "",
        discoverySource: namespaceInfo.discoverySource || "none",
        tools: ALL_TOOLS.map((t) => t.name),
      };
    };

    // Proxy `tools.<toolName>(args)` and alias `webmcp.<toolName>(args)`
    const toolsProxy = new Proxy(Object.create(null), {
      get(_target, prop) {
        if (typeof prop !== "string") return undefined;
        if (prop === "then") return undefined;
        const meta = byName.get(prop);
        const resolvedName = meta ? meta.safeName : prop;
        return (args = {}) => callTool(resolvedName, args);
      },
      has(_target, prop) {
        return typeof prop === "string" && byName.has(prop);
      },
      ownKeys() {
        return toolsMeta.map((t) => t.safeName);
      },
      getOwnPropertyDescriptor(_target, prop) {
        if (typeof prop === "string" && byName.has(prop)) {
          return { enumerable: true, configurable: true };
        }
        return undefined;
      },
    });

    // Compile & execute inside AsyncFunction with shadowed host globals
    const shadowNames = [
      "window",
      "self",
      "globalThis",
      "document",
      "parent",
      "top",
      "opener",
      "frames",
      "location",
      "navigator",
      "fetch",
      "XMLHttpRequest",
      "WebSocket",
      "EventSource",
      "Worker",
      "SharedWorker",
      "importScripts",
      "localStorage",
      "sessionStorage",
      "indexedDB",
      "caches",
      "cookieStore",
      "postMessage",
      "close",
      "Function",
    ];

    const apiNames = [
      "tools",
      "webmcp",
      "callTool",
      "text",
      "console",
      "exit",
      "store",
      "load",
      "ALL_TOOLS",
      "searchTools",
      "describeTool",
      "describeNamespace",
    ];

    const apiValues = [
      toolsProxy,
      toolsProxy,
      callTool,
      text,
      sandboxConsole,
      exit,
      store,
      load,
      ALL_TOOLS,
      searchTools,
      describeTool,
      describeNamespace,
    ];

    let ok = true;
    let errorMessage = null;

    try {
      const fn = new AsyncFunction(...apiNames, ...shadowNames, `"use strict";\n${code}`);
      const returnValue = await fn(...apiValues, ...shadowNames.map(() => undefined));
      if (returnValue !== undefined) {
        text(returnValue);
      }
    } catch (err) {
      if (err instanceof ScriptExitSignal || err?.isExit) {
        ok = true;
      } else {
        ok = false;
        errorMessage = err?.message || String(err);
      }
    } finally {
      port.removeEventListener("message", onPortMessage);
    }

    const durationMs = Math.round(performance.now() - startedAt);
    port.postMessage({
      kind: "script_done",
      ok,
      durationMs,
      textOutputs,
      consoleLines,
      error: errorMessage,
      nextStore: ok ? workingStore : null,
    });
  }

  window.addEventListener("message", (evt) => {
    const data = evt.data;
    if (!data || data.kind !== "run_codemode") return;
    const port = evt.ports?.[0];
    if (!port) return;
    executeScript(port, data);
  });
})();
