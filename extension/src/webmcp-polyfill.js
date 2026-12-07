/**
 * Spec-aligned W3C WebMCP (`document.modelContext`) fallback shim + native toolchange notifier.
 *
 * - When Chrome already provides a native `document.modelContext`, we do NOT overwrite it;
 *   we only attach a passive `toolchange` listener to signal our extension to re-scan.
 * - When Chrome's experimental WebMCP flag is off, we install a spec-compliant
 *   `document.modelContext` (and `navigator.modelContext` alias) at `document_start`.
 */
(() => {
  if (typeof document === "undefined") return;

  let notifyTimer = null;
  const signalToolsChanged = () => {
    if (notifyTimer) return;
    notifyTimer = setTimeout(() => {
      notifyTimer = null;
      try {
        window.dispatchEvent(new CustomEvent("pi-webmcp:tools-changed"));
      } catch {
        // Ignore
      }
    }, 150);
  };

  // If Chrome natively provides document.modelContext, only observe toolchange events
  if (document.modelContext && typeof document.modelContext.registerTool === "function") {
    try {
      document.modelContext.addEventListener?.("toolchange", signalToolsChanged);
    } catch {
      // Ignore
    }
    return;
  }

  /** @type {Map<string, { handle: object, execute: Function }>} */
  const registry = new Map();
  /** @type {WeakMap<object, { name: string, execute: Function }>} */
  const handleLookup = new WeakMap();
  const pendingReadiness = [];

  class ModelContextShim extends EventTarget {
    constructor() {
      super();
      this.ontoolchange = null;
      this.ontoolactivated = null;
      this.ontoolcancel = null;
      this.__isPiWebMcpPolyfill = true;
    }

    _emitToolChange() {
      const evt = new Event("toolchange");
      this.dispatchEvent(evt);
      if (typeof this.ontoolchange === "function") {
        try {
          this.ontoolchange(evt);
        } catch {
          // Ignore page listener errors
        }
      }
      signalToolsChanged();
    }

    async registerTool(toolDef, options = {}) {
      if (!toolDef || typeof toolDef !== "object") {
        throw new TypeError("registerTool requires a tool definition object");
      }
      const name = String(toolDef.name || "").trim();
      if (!name) {
        throw new TypeError("WebMCP tool requires a non-empty name");
      }
      if (typeof toolDef.execute !== "function") {
        throw new TypeError(`WebMCP tool "${name}" requires an execute function`);
      }

      const ann = toolDef.annotations && typeof toolDef.annotations === "object" ? toolDef.annotations : {};
      const handle = Object.freeze({
        name,
        title: toolDef.title ? String(toolDef.title) : "",
        description: String(toolDef.description || ""),
        inputSchema: toolDef.inputSchema || { type: "object", properties: {} },
        annotations: Object.freeze({
          readOnlyHint: Boolean(ann.readOnlyHint),
          consequentialHint: Boolean(ann.consequentialHint ?? ann.destructiveHint ?? false),
          destructiveHint: Boolean(ann.destructiveHint ?? ann.consequentialHint ?? false),
          idempotentHint: Boolean(ann.idempotentHint),
          openWorldHint: Boolean(ann.openWorldHint),
          untrustedContentHint: ann.untrustedContentHint !== undefined ? Boolean(ann.untrustedContentHint) : false,
        }),
        origin: location.origin,
      });

      const entry = { handle, execute: toolDef.execute };
      registry.set(name, entry);
      handleLookup.set(handle, { name, execute: toolDef.execute });

      const signal = options?.signal;
      if (signal && typeof signal.addEventListener === "function") {
        const remove = () => {
          if (registry.get(name) === entry) {
            registry.delete(name);
            this._emitToolChange();
          }
        };
        if (signal.aborted) {
          remove();
        } else {
          signal.addEventListener("abort", remove, { once: true });
        }
      }

      this._emitToolChange();
    }

    unregisterTool(name) {
      if (registry.delete(String(name || ""))) {
        this._emitToolChange();
      }
    }

    async provideContext(contextObj) {
      registry.clear();
      const tools = Array.isArray(contextObj?.tools) ? contextObj.tools : [];
      for (const t of tools) {
        await this.registerTool(t);
      }
      this._emitToolChange();
    }

    clearContext() {
      if (registry.size > 0) {
        registry.clear();
        this._emitToolChange();
      }
    }

    waitForToolsUntil(promise) {
      if (promise && typeof promise.then === "function") {
        const settled = Promise.resolve(promise)
          .catch(() => {})
          .finally(() => signalToolsChanged());
        pendingReadiness.push(settled);
      }
    }

    async getTools() {
      if (pendingReadiness.length > 0) {
        await Promise.race([
          Promise.allSettled([...pendingReadiness]),
          new Promise((r) => setTimeout(r, 1500)),
        ]);
      }
      return Array.from(registry.values(), (entry) => entry.handle);
    }

    async executeTool(tool, inputObject = {}) {
      let target = null;
      if (tool && typeof tool === "object") {
        target = handleLookup.get(tool) || registry.get(tool.name);
      } else if (typeof tool === "string") {
        target = registry.get(tool);
      }
      if (!target) {
        throw new Error("WebMCP tool not found");
      }
      const args =
        typeof inputObject === "string"
          ? JSON.parse(inputObject || "{}")
          : inputObject && typeof inputObject === "object"
            ? inputObject
            : {};
      return await target.execute(args);
    }
  }

  const instance = new ModelContextShim();
  try {
    Object.defineProperty(document, "modelContext", {
      value: instance,
      configurable: true,
      enumerable: true,
      writable: false,
    });
  } catch {
    // Ignore if browser locked property
  }

  if (typeof navigator !== "undefined" && !navigator.modelContext) {
    try {
      Object.defineProperty(navigator, "modelContext", {
        value: instance,
        configurable: true,
        enumerable: true,
        writable: false,
      });
    } catch {
      // Ignore
    }
  }
})();
