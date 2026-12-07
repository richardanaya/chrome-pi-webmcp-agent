import {
  Agent,
  buildCustomModel,
  buildWebMcpSystemPrompt,
  createInitialSystemMessage,
  findBuiltinModel,
  getModelsForProvider,
  getProviderMeta,
  getSupportedThinkingLevels,
  PROVIDER_CATALOG,
  requiresToolApproval,
  sanitizeInputSchema,
  sanitizePlainText,
  sanitizeWebMcpToolName,
  streamForModel,
  toToolDeclaration,
  wrapUntrustedToolResult,
} from "../dist/pi-runtime.bundle.js";
import { CodemodeSandboxHost, formatCodemodeResult } from "./codemode-host.js";

export {
  buildCustomModel,
  findBuiltinModel,
  getModelsForProvider,
  getProviderMeta,
  getSupportedThinkingLevels,
  PROVIDER_CATALOG,
};

function createSessionId() {
  try {
    return crypto.randomUUID();
  } catch {
    return `pi-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }
}

/**
 * Wraps the in-browser Pi `Agent` (`@earendil-works/pi-agent-core`) with:
 * - Pi Codemode (`codemode` tool running inside Chrome's opaque-origin MV3 sandbox)
 * - Dynamic WebMCP tool binding for the active Chrome tab (via codemode and/or direct tools)
 * - Origin-pinned tool execution through background `chrome.scripting.executeScript`
 * - Human-in-the-loop approval gate (`ask-mutating` | `ask-always` | `auto-allow` + per-tool & per-origin persistent rules)
 * - Prompt-injection boundary framing on all webpage tool outputs
 */
export class PiWebMcpController {
  constructor({ onEvent, onApprovalRequest, onExecutePageTool, onNestedToolEvent, codemodeHost }) {
    this.onEvent = onEvent;
    this.onApprovalRequest = onApprovalRequest;
    this.onExecutePageTool = onExecutePageTool;
    this.onNestedToolEvent = onNestedToolEvent;
    this.codemodeHost = codemodeHost || (typeof document !== "undefined" ? new CodemodeSandboxHost() : null);

    this.model = null;
    this.thinkingLevel = "off";
    this.apiKeys = {}; // { [providerId]: string }
    this.approvalPolicy = "ask-mutating";
    this.codemodeMode = "only"; // "only" (default) | "on" | "off"
    this.sessionAllowedTools = new Set(); // `${origin}::${rawToolName}`
    this.alwaysAllowedTools = new Set(); // persisted `${origin}::${rawToolName}`
    this.dangerouslyAllowedOrigins = new Set(); // persisted origin strings

    this.page = {
      tabId: null,
      url: "",
      origin: "",
      title: "",
      discoverySource: "none",
    };
    this.exposedTools = [];
    this.activeToolMap = new Map(); // safeName -> meta

    this.agent = null;
    this.sessionId = createSessionId();
    this.unsubscribe = null;
  }

  setApiKey(providerId, key) {
    if (!providerId) return;
    const clean = String(key || "").trim();
    if (clean) {
      this.apiKeys[providerId] = clean;
    } else {
      delete this.apiKeys[providerId];
    }
  }

  getApiKey(providerId) {
    return this.apiKeys[providerId] || (providerId === "custom" ? "local-key" : undefined);
  }

  setApprovalPolicy(policy) {
    if (policy === "ask-always" || policy === "ask-mutating" || policy === "auto-allow") {
      this.approvalPolicy = policy;
    }
  }

  setCodemodeMode(mode) {
    if (mode === "only" || mode === "on" || mode === "off") {
      this.codemodeMode = mode;
      this._syncAgentToolsAndPrompt();
    }
  }

  clearSessionApprovals() {
    this.sessionAllowedTools.clear();
  }

  setPersistentPermissions({ alwaysAllowedTools = [], dangerouslyAllowedOrigins = [] } = {}) {
    this.alwaysAllowedTools = new Set(Array.isArray(alwaysAllowedTools) ? alwaysAllowedTools : []);
    this.dangerouslyAllowedOrigins = new Set(
      Array.isArray(dangerouslyAllowedOrigins) ? dangerouslyAllowedOrigins : []
    );
  }

  getPersistentPermissions() {
    return {
      alwaysAllowedTools: [...this.alwaysAllowedTools],
      dangerouslyAllowedOrigins: [...this.dangerouslyAllowedOrigins],
    };
  }

  isOriginDangerouslyAllowed(origin) {
    return Boolean(origin && this.dangerouslyAllowedOrigins.has(origin));
  }

  setOriginDangerouslyAllowed(origin, enabled) {
    if (!origin) return;
    if (enabled) this.dangerouslyAllowedOrigins.add(origin);
    else this.dangerouslyAllowedOrigins.delete(origin);
  }

  addAlwaysAllowedTool(origin, toolName) {
    if (!origin || !toolName) return;
    this.alwaysAllowedTools.add(`${origin}::${toolName}`);
  }

  removeAlwaysAllowedTool(key) {
    this.alwaysAllowedTools.delete(key);
  }

  clearPersistentPermissions() {
    this.alwaysAllowedTools.clear();
    this.dangerouslyAllowedOrigins.clear();
  }

  setModel(model, thinkingLevel) {
    this.model = model;
    const supported = model ? getSupportedThinkingLevels(model) : ["off"];
    if (thinkingLevel && supported.includes(thinkingLevel)) {
      this.thinkingLevel = thinkingLevel;
    } else if (!supported.includes(this.thinkingLevel)) {
      this.thinkingLevel = supported[0] || "off";
    }
    if (this.agent && this.model) {
      this.agent.state.model = this.model;
      this.agent.state.thinkingLevel = this.thinkingLevel;
    }
  }

  setThinkingLevel(level) {
    const supported = this.model ? getSupportedThinkingLevels(this.model) : ["off"];
    this.thinkingLevel = supported.includes(level) ? level : supported[0] || "off";
    if (this.agent) {
      this.agent.state.thinkingLevel = this.thinkingLevel;
    }
  }

  updateWebMcpContext(page, enabledTools) {
    const prevOrigin = this.page?.origin || "";
    this.page = page || { tabId: null, url: "", origin: "", title: "", discoverySource: "none" };

    if (prevOrigin && this.page.origin && prevOrigin !== this.page.origin) {
      this.sessionAllowedTools.clear();
    }

    const usedNames = new Set();
    const mapped = [];
    this.activeToolMap.clear();

    for (const rawTool of enabledTools || []) {
      if (!rawTool || typeof rawTool.name !== "string" || !rawTool.name.trim()) continue;
      const safeName = sanitizeWebMcpToolName(rawTool.name, usedNames);
      const entry = {
        safeName,
        name: rawTool.name,
        description: sanitizePlainText(rawTool.description || `WebMCP tool "${rawTool.name}"`, 1000),
        inputSchema: sanitizeInputSchema(rawTool.inputSchema),
        annotations: rawTool.annotations || {},
        source: rawTool.source || "",
        origin: rawTool.origin || this.page.origin || "",
      };
      mapped.push(entry);
      this.activeToolMap.set(safeName, entry);
    }

    this.exposedTools = mapped;
    this._syncAgentToolsAndPrompt();
  }

  /**
   * Shared approval gate enforced for BOTH direct WebMCP tool calls and nested
   * WebMCP calls initiated from inside a `codemode` script.
   */
  async _checkToolApproval(meta, { toolCallId, args, signal }) {
    const origin = meta.origin || this.page?.origin || "";
    const allowKey = `${origin}::${meta.name}`;
    const needsApproval = requiresToolApproval({
      policy: this.approvalPolicy,
      annotations: meta.annotations,
      sessionAllowed: this.sessionAllowedTools.has(allowKey),
      alwaysAllowedTool: this.alwaysAllowedTools.has(allowKey),
      originDangerouslyAllowed: this.isOriginDangerouslyAllowed(origin),
    });

    if (!needsApproval) {
      return { allowed: true };
    }

    const decision = await this.onApprovalRequest({
      toolCallId,
      safeName: meta.safeName,
      toolName: meta.name,
      origin,
      annotations: meta.annotations,
      args: args && typeof args === "object" ? args : {},
      signal,
    });

    if (decision === "dangerously-allow-origin") {
      this.setOriginDangerouslyAllowed(origin, true);
      return { allowed: true };
    }
    if (decision === "always-allow-tool") {
      this.addAlwaysAllowedTool(origin, meta.name);
      return { allowed: true };
    }
    if (decision === "allow-session") {
      this.sessionAllowedTools.add(allowKey);
      return { allowed: true };
    }
    if (decision === "allow-once") {
      return { allowed: true };
    }
    return {
      allowed: false,
      reason: `User denied execution of WebMCP tool "${meta.name}" on ${origin || "current page"}.`,
    };
  }

  _buildCodemodeTool() {
    const originLabel = this.page?.origin || "active tab";
    const toolCount = this.exposedTools.length;
    const previewNames = this.exposedTools
      .slice(0, 24)
      .map((t) => `tools.${t.safeName}`)
      .join(", ");
    const overflowNote = toolCount > 24 ? `, … (+${toolCount - 24} more in ALL_TOOLS)` : "";

    return {
      name: "codemode",
      label: "Codemode",
      description: [
        `Run a sandboxed JavaScript async script that orchestrates WebMCP tools on ${originLabel} (${toolCount} tool${toolCount === 1 ? "" : "s"} available).`,
        "Pass raw JS body in `code` (no markdown fences). Top-level `await` and `return` work.",
        "Globals: `tools.<name>(args)` (alias `webmcp.<name>(args)`), `ALL_TOOLS`, `await searchTools(query, { limit })`, `await describeTool(name)`, `await describeNamespace()`, `text(val)`, `console.log(...)`, `store(k, v)` / `load(k)`, `exit()`.",
        toolCount > 0 ? `Available tools: ${previewNames}${overflowNote}` : "No WebMCP tools currently exposed.",
      ].join("\n"),
      parameters: {
        type: "object",
        properties: {
          code: {
            type: "string",
            description:
              "Raw JavaScript async function body (no ``` fences). Call webpage WebMCP tools via `await tools.<name>(args)` or inspect schemas with `await describeTool(name)` / `await searchTools(query)`.",
          },
        },
        required: ["code"],
      },
      execute: async (toolCallId, params, signal) => {
        if (!this.codemodeHost) {
          throw new Error("Codemode sandbox is unavailable in this environment.");
        }
        if (signal?.aborted) {
          throw new Error("Codemode script cancelled.");
        }

        const rawCode = String(params?.code || "");
        if (!rawCode.trim()) {
          throw new Error("codemode requires non-empty JavaScript in `code`.");
        }

        const tabId = this.page?.tabId;
        const expectedOrigin = this.page?.origin || "";

        const outcome = await this.codemodeHost.run({
          code: rawCode,
          toolsMeta: this.exposedTools.map((t) => ({
            safeName: t.safeName,
            name: t.name,
            description: t.description,
            inputSchema: t.inputSchema,
            annotations: t.annotations,
          })),
          namespaceInfo: {
            origin: this.page?.origin || "",
            url: this.page?.url || "",
            title: this.page?.title || "",
            discoverySource: this.page?.discoverySource || "none",
          },
          signal,
          onToolCall: async ({ callId, toolName, args, signal: callSignal }) => {
            const meta =
              this.activeToolMap.get(toolName) ||
              this.exposedTools.find((t) => t.name === toolName || `webmcp__${t.safeName}` === toolName);
            if (!meta) {
              throw new Error(
                `Blocked by WebMCP sandbox: "${toolName}" is not an enabled WebMCP tool on this page.`
              );
            }

            const approval = await this._checkToolApproval(meta, {
              toolCallId: `${toolCallId}/${callId}`,
              args,
              signal: callSignal,
            });
            if (!approval.allowed) {
              throw new Error(approval.reason);
            }

            this.onNestedToolEvent?.({
              parentToolCallId: toolCallId,
              callId,
              toolName: meta.name,
              args,
              status: "running",
            });

            const t0 = performance.now();
            const res = await this.onExecutePageTool({
              tabId,
              expectedOrigin,
              toolName: meta.name,
              safeName: meta.safeName,
              args,
              source: meta.source,
              toolCallId: `${toolCallId}/${callId}`,
            });
            const durationMs = Math.round(performance.now() - t0);

            this.onNestedToolEvent?.({
              parentToolCallId: toolCallId,
              callId,
              toolName: meta.name,
              args,
              status: res?.ok ? "done" : "error",
              durationMs,
              error: res?.ok ? undefined : res?.error,
            });

            if (!res || !res.ok) {
              throw new Error(res?.error || `WebMCP tool "${meta.name}" failed.`);
            }
            return res.result;
          },
        });

        const formatted = formatCodemodeResult(outcome);
        const wrapped = wrapUntrustedToolResult({
          toolName: "codemode",
          origin: expectedOrigin,
          result: formatted,
          untrustedHint: true,
        });

        return {
          content: [{ type: "text", text: wrapped }],
          details: {
            isCodemode: true,
            code: rawCode,
            ok: outcome.ok,
            isError: !outcome.ok,
            durationMs: outcome.durationMs,
            nestedCalls: outcome.nestedCalls || [],
            rawResult: formatted,
            origin: expectedOrigin,
          },
        };
      },
    };
  }

  _buildDirectTools() {
    const tabId = this.page?.tabId;
    const expectedOrigin = this.page?.origin || "";

    return this.exposedTools.map((meta) => ({
      name: meta.safeName,
      label: meta.name,
      description: `[WebMCP on ${meta.origin || "active tab"}] ${meta.description}`,
      parameters: meta.inputSchema,
      execute: async (toolCallId, params, signal) => {
        if (signal?.aborted) {
          throw new Error("Tool call cancelled.");
        }

        const startedAt = performance.now();
        const outcome = await this.onExecutePageTool({
          tabId,
          expectedOrigin,
          toolName: meta.name,
          safeName: meta.safeName,
          args: params && typeof params === "object" ? params : {},
          source: meta.source,
          toolCallId,
        });
        const durationMs = Math.round(performance.now() - startedAt);

        if (!outcome || !outcome.ok) {
          const errMsg = outcome?.error || `WebMCP tool "${meta.name}" failed.`;
          return {
            content: [
              {
                type: "text",
                text: wrapUntrustedToolResult({
                  toolName: meta.name,
                  origin: meta.origin || expectedOrigin,
                  result: { error: errMsg },
                  untrustedHint: true,
                }),
              },
            ],
            details: {
              rawToolName: meta.name,
              origin: meta.origin || expectedOrigin,
              durationMs,
              isError: true,
              rawResult: { error: errMsg },
            },
          };
        }

        const wrapped = wrapUntrustedToolResult({
          toolName: meta.name,
          origin: meta.origin || expectedOrigin,
          result: outcome.result,
          untrustedHint: meta.annotations?.untrustedContentHint !== false,
        });

        return {
          content: [{ type: "text", text: wrapped }],
          details: {
            rawToolName: meta.name,
            origin: meta.origin || expectedOrigin,
            durationMs,
            isError: false,
            rawResult: outcome.result,
          },
        };
      },
    }));
  }

  _buildAgentTools() {
    const effectiveMode = this.codemodeHost ? this.codemodeMode : "off";
    const tools = [];
    if (effectiveMode !== "off") {
      tools.push(this._buildCodemodeTool());
    }
    if (effectiveMode === "off" || effectiveMode === "on") {
      tools.push(...this._buildDirectTools());
    }
    return tools;
  }

  _syncAgentToolsAndPrompt() {
    if (!this.agent) return;
    const nextTools = this._buildAgentTools();
    const nextPrompt = buildWebMcpSystemPrompt(this.page, this.exposedTools, {
      codemodeMode: this.codemodeHost ? this.codemodeMode : "off",
    });
    this.agent.state.tools = nextTools;

    // In @earendil-works/pi-agent-core, `state.systemPrompt` is a read-only getter
    // derived from the leading system message in `state.messages`.
    const sysMsg = createInitialSystemMessage(nextPrompt, nextTools.map(toToolDeclaration));
    const existing = Array.isArray(this.agent.state.messages) ? this.agent.state.messages : [];
    const withoutLeadingSystem = existing[0]?.role === "system" ? existing.slice(1) : existing;
    this.agent.state.messages = sysMsg ? [sysMsg, ...withoutLeadingSystem] : withoutLeadingSystem;
  }

  _ensureAgent() {
    if (!this.model) {
      throw new Error("No model selected. Open Config to choose a provider and model.");
    }
    const providerMeta = getProviderMeta(this.model.provider);
    const key = this.getApiKey(this.model.provider);
    if (providerMeta?.requiresKey && !key) {
      throw new Error(`Missing API key for ${providerMeta.name}. Add it in Config.`);
    }

    if (!this.agent) {
      this.agent = new Agent({
        sessionId: this.sessionId,
        initialState: {
          model: this.model,
          thinkingLevel: this.thinkingLevel,
          systemPrompt: buildWebMcpSystemPrompt(this.page, this.exposedTools, {
            codemodeMode: this.codemodeHost ? this.codemodeMode : "off",
          }),
          tools: this._buildAgentTools(),
        },
        toolExecution: "sequential",
        streamFn: streamForModel,
        getApiKey: (provider) => this.getApiKey(provider),
        prepareRequest: () => ({
          model: this.model,
          thinkingLevel: this.thinkingLevel,
        }),
        beforeToolCall: async ({ toolCall, args }, signal) => {
          // Allow `codemode` itself; every WebMCP call inside the script passes through _checkToolApproval()
          if (toolCall.name === "codemode" && this.codemodeMode !== "off" && this.codemodeHost) {
            return undefined;
          }

          const meta = this.activeToolMap.get(toolCall.name);
          if (!meta) {
            return {
              block: true,
              reason: `Blocked by security sandbox: "${toolCall.name}" is not an enabled WebMCP tool on this page.`,
            };
          }

          const approval = await this._checkToolApproval(meta, {
            toolCallId: toolCall.id,
            args,
            signal,
          });
          if (!approval.allowed) {
            return { block: true, reason: approval.reason };
          }
          return undefined;
        },
      });

      this.unsubscribe = this.agent.subscribe((event) => {
        this.onEvent?.(event);
      });
    } else {
      this.agent.state.model = this.model;
      this.agent.state.thinkingLevel = this.thinkingLevel;
      this._syncAgentToolsAndPrompt();
    }

    return this.agent;
  }

  get isStreaming() {
    return Boolean(this.agent?.state?.isStreaming);
  }

  async prompt(text) {
    const clean = String(text || "").trim();
    if (!clean) return;
    const agent = this._ensureAgent();
    this._syncAgentToolsAndPrompt();
    await agent.prompt(clean);
  }

  abort() {
    this.agent?.abort();
  }

  resetSession() {
    this.agent?.abort();
    this.codemodeHost?.resetStore();
    if (this.agent) {
      this.agent.reset();
      this.sessionId = createSessionId();
      this.agent.sessionId = this.sessionId;
      this._syncAgentToolsAndPrompt();
    }
  }
}
