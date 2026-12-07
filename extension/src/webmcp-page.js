/**
 * Pure self-contained functions executed inside the webpage's MAIN world via
 * chrome.scripting.executeScript({ world: "MAIN", func, args }).
 *
 * Each exported function MUST be completely self-contained with zero outer closures.
 */

export async function discoverWebMcpToolsInPage() {
  const safeClone = (val) => {
    try {
      return JSON.parse(JSON.stringify(val));
    } catch {
      return null;
    }
  };

  const parseSchema = (raw) => {
    if (!raw) return { type: "object", properties: {} };
    if (typeof raw === "string") {
      try {
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === "object" ? parsed : { type: "object", properties: {} };
      } catch {
        return { type: "object", properties: {} };
      }
    }
    if (typeof raw === "object") {
      return safeClone(raw) || { type: "object", properties: {} };
    }
    return { type: "object", properties: {} };
  };

  const normalizeAnnotations = (ann, fallback = {}) => {
    const src = ann && typeof ann === "object" ? ann : {};
    return {
      readOnlyHint: Boolean(src.readOnlyHint ?? fallback.readOnlyHint ?? false),
      consequentialHint: Boolean(src.consequentialHint ?? src.destructiveHint ?? fallback.consequentialHint ?? false),
      destructiveHint: Boolean(src.destructiveHint ?? src.consequentialHint ?? fallback.destructiveHint ?? false),
      idempotentHint: Boolean(src.idempotentHint ?? fallback.idempotentHint ?? false),
      openWorldHint: Boolean(src.openWorldHint ?? fallback.openWorldHint ?? false),
      untrustedContentHint: src.untrustedContentHint !== undefined ? Boolean(src.untrustedContentHint) : true,
    };
  };

  const tools = [];
  const seen = new Set();
  const sources = [];

  const isPolyfill = Boolean(document.modelContext?.__isPiWebMcpPolyfill);
  const capabilities = {
    documentModelContext: Boolean(document.modelContext && typeof document.modelContext.getTools === "function"),
    nativeWebMcp: Boolean(document.modelContext && !isPolyfill),
    polyfillWebMcp: isPolyfill,
    navigatorModelContextTesting: Boolean(
      navigator.modelContextTesting && typeof navigator.modelContextTesting.listTools === "function"
    ),
    navigatorModelContext: Boolean(
      navigator.modelContext &&
        (typeof navigator.modelContext.getTools === "function" ||
          typeof navigator.modelContext.listTools === "function")
    ),
    isSecureContext: Boolean(window.isSecureContext),
  };

  // 1. Standard W3C / Chrome `document.modelContext` (native or spec polyfill)
  if (capabilities.documentModelContext) {
    try {
      const nativeTools = await document.modelContext.getTools();
      if (Array.isArray(nativeTools) && nativeTools.length > 0) {
        const label = isPolyfill ? "document.modelContext (shim)" : "document.modelContext";
        sources.push(label);
        for (const t of nativeTools) {
          if (!t || typeof t.name !== "string" || !t.name || seen.has(t.name)) continue;
          seen.add(t.name);
          tools.push({
            name: String(t.name),
            title: t.title ? String(t.title) : "",
            description: String(t.description || ""),
            inputSchema: parseSchema(t.inputSchema),
            annotations: normalizeAnnotations(t.annotations),
            origin: String(t.origin || location.origin || ""),
            source: "document.modelContext",
          });
        }
      }
    } catch {
      // Ignore if context is unavailable
    }
  }

  // 2. Chromium testing surface: navigator.modelContextTesting
  if (capabilities.navigatorModelContextTesting) {
    try {
      const testTools = await navigator.modelContextTesting.listTools();
      if (Array.isArray(testTools) && testTools.length > 0) {
        if (!sources.includes("navigator.modelContextTesting")) {
          sources.push("navigator.modelContextTesting");
        }
        for (const t of testTools) {
          if (!t || typeof t.name !== "string" || !t.name || seen.has(t.name)) continue;
          seen.add(t.name);
          tools.push({
            name: String(t.name),
            title: t.title ? String(t.title) : "",
            description: String(t.description || ""),
            inputSchema: parseSchema(t.inputSchema),
            annotations: normalizeAnnotations(t.annotations),
            origin: location.origin || "",
            source: "navigator.modelContextTesting",
          });
        }
      }
    } catch {
      // Ignore
    }
  }

  // 3. Polyfill / legacy navigator.modelContext
  if (capabilities.navigatorModelContext && navigator.modelContext !== document.modelContext) {
    try {
      const listFn = navigator.modelContext.getTools || navigator.modelContext.listTools;
      const polyTools = await listFn.call(navigator.modelContext);
      if (Array.isArray(polyTools) && polyTools.length > 0) {
        sources.push("navigator.modelContext");
        for (const t of polyTools) {
          if (!t || typeof t.name !== "string" || !t.name || seen.has(t.name)) continue;
          seen.add(t.name);
          tools.push({
            name: String(t.name),
            title: t.title ? String(t.title) : "",
            description: String(t.description || ""),
            inputSchema: parseSchema(t.inputSchema),
            annotations: normalizeAnnotations(t.annotations),
            origin: location.origin || "",
            source: "navigator.modelContext",
          });
        }
      }
    } catch {
      // Ignore
    }
  }

  // 4. Declarative HTML WebMCP forms: <form toolname="..." tooldescription="...">
  const forms = document.querySelectorAll("form[toolname]");
  if (forms.length > 0) {
    let addedDeclarative = false;
    for (const form of forms) {
      const name = (form.getAttribute("toolname") || "").trim();
      if (!name || seen.has(name)) continue;
      seen.add(name);
      addedDeclarative = true;

      const properties = {};
      const required = [];
      const controls = form.querySelectorAll("input, select, textarea");
      for (const el of controls) {
        const fieldName = (el.getAttribute("name") || "").trim();
        if (!fieldName) continue;
        const typeAttr = (el.getAttribute("type") || "text").toLowerCase();
        if (typeAttr === "submit" || typeAttr === "button" || typeAttr === "reset" || typeAttr === "hidden") {
          continue;
        }

        const labelEl = el.id ? form.querySelector(`label[for="${CSS.escape(el.id)}"]`) : null;
        const desc =
          el.getAttribute("toolparamdescription") ||
          el.getAttribute("toolparamtitle") ||
          el.getAttribute("aria-label") ||
          (labelEl ? labelEl.textContent.trim() : "") ||
          el.getAttribute("placeholder") ||
          fieldName;

        const prop = { description: desc };
        if (el.tagName === "SELECT") {
          const opts = Array.from(el.options)
            .map((o) => o.value)
            .filter((v) => v !== "");
          prop.type = "string";
          if (opts.length > 0) prop.enum = opts;
        } else if (typeAttr === "number" || typeAttr === "range") {
          prop.type = "number";
        } else if (typeAttr === "checkbox") {
          prop.type = "boolean";
        } else {
          prop.type = "string";
        }

        properties[fieldName] = prop;
        if (el.hasAttribute("required") && !required.includes(fieldName)) {
          required.push(fieldName);
        }
      }

      const method = (form.getAttribute("method") || "get").toLowerCase();
      tools.push({
        name,
        title: form.getAttribute("tooltitle") || name,
        description: form.getAttribute("tooldescription") || `Submit declarative form "${name}"`,
        inputSchema: {
          type: "object",
          properties,
          ...(required.length > 0 ? { required } : {}),
        },
        annotations: normalizeAnnotations(null, {
          readOnlyHint: method === "get" && !form.hasAttribute("toolautosubmit"),
          consequentialHint: method !== "get" || form.hasAttribute("toolautosubmit"),
        }),
        origin: location.origin || "",
        source: "declarative-form",
      });
    }
    if (addedDeclarative) {
      sources.push("declarative-form");
    }
  }

  // 5. Fallback for pages with an in-page WebMCP mirror that loaded before the extension attached
  if (tools.length === 0) {
    const mirrorCandidates = [
      ["window.globalSpaceMCP", window.globalSpaceMCP],
      ["window.metaverseMCP", window.metaverseMCP],
      ["window.webMCP", window.webMCP],
      ["window.__webmcp", window.__webmcp],
    ];
    for (const [label, mirror] of mirrorCandidates) {
      if (!mirror || typeof mirror.listTools !== "function") continue;
      if (typeof mirror.callTool !== "function" && typeof mirror.executeTool !== "function") continue;
      try {
        const mirrorTools = await mirror.listTools();
        if (Array.isArray(mirrorTools) && mirrorTools.length > 0) {
          sources.push(label);
          for (const t of mirrorTools) {
            if (!t || typeof t.name !== "string" || !t.name || seen.has(t.name)) continue;
            seen.add(t.name);
            tools.push({
              name: String(t.name),
              title: t.title ? String(t.title) : "",
              description: String(t.description || ""),
              inputSchema: parseSchema(t.inputSchema),
              annotations: normalizeAnnotations(t.annotations),
              origin: location.origin || "",
              source: label,
            });
          }
          break;
        }
      } catch {
        // Ignore
      }
    }
  }

  return {
    url: location.href,
    origin: location.origin,
    title: document.title,
    discoverySource: sources.length > 0 ? sources.join(" + ") : "none",
    capabilities,
    tools,
  };
}

export async function executeWebMcpToolInPage(toolName, argsObj, preferredSource) {
  const serializeResult = (val) => {
    if (val === undefined) return { ok: true, result: null };
    if (typeof val === "string") {
      try {
        return { ok: true, result: JSON.parse(val) };
      } catch {
        return { ok: true, result: val };
      }
    }
    // Unwrap MCP-style { structuredContent, content: [{ type: "text", text }] } cleanly
    if (val && typeof val === "object" && !Array.isArray(val)) {
      if (val.structuredContent !== undefined) {
        try {
          return { ok: true, result: JSON.parse(JSON.stringify(val.structuredContent)) };
        } catch {
          // fall through
        }
      }
      if (Array.isArray(val.content) && val.content.length > 0 && val.content.every((c) => c?.type === "text")) {
        const joined = val.content.map((c) => c.text).join("\n");
        try {
          return { ok: true, result: JSON.parse(joined) };
        } catch {
          return { ok: true, result: joined };
        }
      }
    }
    try {
      return { ok: true, result: JSON.parse(JSON.stringify(val)) };
    } catch {
      return { ok: true, result: String(val) };
    }
  };

  try {
    // 1. Standard W3C / Chrome `document.modelContext.executeTool(toolObj, argsObj)`
    if (
      (preferredSource === "document.modelContext" || !preferredSource) &&
      document.modelContext &&
      typeof document.modelContext.getTools === "function" &&
      typeof document.modelContext.executeTool === "function"
    ) {
      const tools = await document.modelContext.getTools();
      const target = Array.isArray(tools) ? tools.find((t) => t && t.name === toolName) : null;
      if (target) {
        const res = await document.modelContext.executeTool(target, argsObj || {});
        return serializeResult(res);
      }
    }

    // 2. Chromium testing API: navigator.modelContextTesting.executeTool(name, jsonString)
    if (
      (preferredSource === "navigator.modelContextTesting" || !preferredSource) &&
      navigator.modelContextTesting &&
      typeof navigator.modelContextTesting.executeTool === "function"
    ) {
      const res = await navigator.modelContextTesting.executeTool(
        toolName,
        JSON.stringify(argsObj || {})
      );
      return serializeResult(res);
    }

    // 3. Legacy / polyfill navigator.modelContext
    if (
      (preferredSource === "navigator.modelContext" || !preferredSource) &&
      navigator.modelContext &&
      typeof navigator.modelContext.executeTool === "function"
    ) {
      const listFn = navigator.modelContext.getTools || navigator.modelContext.listTools;
      if (typeof listFn === "function") {
        const tools = await listFn.call(navigator.modelContext);
        const target = Array.isArray(tools) ? tools.find((t) => t && t.name === toolName) : null;
        if (target) {
          let res;
          try {
            res = await navigator.modelContext.executeTool(target, argsObj || {});
          } catch {
            res = await navigator.modelContext.executeTool(toolName, argsObj || {});
          }
          return serializeResult(res);
        }
      }
      const res = await navigator.modelContext.executeTool(toolName, argsObj || {});
      return serializeResult(res);
    }

    // 4. Declarative HTML <form toolname="...">
    const forms = document.querySelectorAll("form[toolname]");
    let matchedForm = null;
    for (const f of forms) {
      if ((f.getAttribute("toolname") || "").trim() === toolName) {
        matchedForm = f;
        break;
      }
    }

    if (matchedForm) {
      const input = argsObj && typeof argsObj === "object" ? argsObj : {};
      const filled = {};
      const controls = matchedForm.querySelectorAll("input, select, textarea");
      for (const el of controls) {
        const name = (el.getAttribute("name") || "").trim();
        if (!name || !(name in input)) continue;
        const typeAttr = (el.getAttribute("type") || "text").toLowerCase();
        if (typeAttr === "checkbox") {
          el.checked = Boolean(input[name]);
          filled[name] = el.checked;
        } else if (typeAttr === "radio") {
          el.checked = String(el.value) === String(input[name]);
          if (el.checked) filled[name] = el.value;
        } else {
          el.value = String(input[name] ?? "");
          filled[name] = el.value;
        }
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
      }

      const submitResult = await new Promise((resolve) => {
        let responded = false;
        try {
          if (typeof matchedForm.requestSubmit === "function") {
            matchedForm.requestSubmit();
          } else {
            matchedForm.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
          }
        } catch (err) {
          responded = true;
          resolve({ submitted: false, error: err.message, filled });
          return;
        }
        setTimeout(() => {
          if (!responded) {
            responded = true;
            resolve({
              submitted: true,
              form: toolName,
              filled,
              message: `Filled and submitted declarative WebMCP form "${toolName}".`,
            });
          }
        }, 120);
      });

      return serializeResult(submitResult);
    }

    // 5. Fallback for in-page WebMCP mirror (e.g. tabs already open before extension load)
    const mirrorMap = {
      "window.globalSpaceMCP": window.globalSpaceMCP,
      "window.metaverseMCP": window.metaverseMCP,
      "window.webMCP": window.webMCP,
      "window.__webmcp": window.__webmcp,
    };
    const mirror = preferredSource && mirrorMap[preferredSource]
      ? mirrorMap[preferredSource]
      : window.globalSpaceMCP || window.metaverseMCP || window.webMCP || window.__webmcp;
    if (mirror) {
      if (typeof mirror.callTool === "function") {
        const res = await mirror.callTool(toolName, argsObj || {});
        return serializeResult(res);
      }
      if (typeof mirror.executeTool === "function") {
        const res = await mirror.executeTool(toolName, argsObj || {});
        return serializeResult(res);
      }
    }

    return {
      ok: false,
      error: `WebMCP tool "${toolName}" was not found on this page.`,
    };
  } catch (err) {
    return {
      ok: false,
      error: err?.message || String(err),
    };
  }
}
