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
export function makeSessionKey(tabId, origin) {
  const cleanOrigin = origin && typeof origin === "string" ? origin : "__none__";
  return typeof tabId === "number" && Number.isFinite(tabId)
    ? `${tabId}::${cleanOrigin}`
    : cleanOrigin;
}

function normalizeOriginKey(key) {
  return key && typeof key === "string" ? key : "__none__";
}

let queueEntryCounter = 0;

function createOriginSession(originKey) {
  return {
    originKey,
    sessionId: createSessionId(),
    agent: null,
    unsubscribe: null,
    codemodeStore: {},
    queuedFollowUps: [], // [{ id, kind: "followUp", text, message }]
    queuedSteering: [], // [{ id, kind: "guidance", text, message }]
    sessionAllowedTools: new Set(), // `${origin}::${rawToolName}`
    page: {
      tabId: null,
      url: "",
      origin: originKey === "__none__" ? "" : originKey,
      title: "",
      discoverySource: "none",
    },
    exposedTools: [],
    activeToolMap: new Map(), // safeName -> meta
  };
}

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
    this.alwaysAllowedTools = new Set(); // persisted `${origin}::${rawToolName}`
    this.dangerouslyAllowedOrigins = new Set(); // persisted origin strings

    // Per-origin isolated sessions (history, agent, codemode store, session approvals)
    this.originSessions = new Map();
    this.activeOriginKey = "__none__";
    const initialSession = this._getOrCreateSession("__none__");
    this._bindActiveSession(initialSession);
  }

  _getOrCreateSession(originKey) {
    const key = normalizeOriginKey(originKey);
    let session = this.originSessions.get(key);
    if (!session) {
      session = createOriginSession(key);
      this.originSessions.set(key, session);
    }
    return session;
  }

  _getActiveSession() {
    return this._getOrCreateSession(this.activeOriginKey);
  }

  _bindActiveSession(session) {
    this.activeOriginKey = session.originKey;
    this.page = session.page;
    this.exposedTools = session.exposedTools;
    this.activeToolMap = session.activeToolMap;
    this.sessionAllowedTools = session.sessionAllowedTools;
    this.agent = session.agent;
    this.sessionId = session.sessionId;
    this.unsubscribe = session.unsubscribe;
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
      this._syncAgentToolsAndPrompt(this._getActiveSession());
    }
  }

  clearSessionApprovals() {
    for (const session of this.originSessions.values()) {
      session.sessionAllowedTools.clear();
    }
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
    for (const session of this.originSessions.values()) {
      if (session.agent && this.model) {
        session.agent.state.model = this.model;
        session.agent.state.thinkingLevel = this.thinkingLevel;
      }
    }
  }

  setThinkingLevel(level) {
    const supported = this.model ? getSupportedThinkingLevels(this.model) : ["off"];
    this.thinkingLevel = supported.includes(level) ? level : supported[0] || "off";
    for (const session of this.originSessions.values()) {
      if (session.agent) {
        session.agent.state.thinkingLevel = this.thinkingLevel;
      }
    }
  }

  updateWebMcpContext(page, enabledTools) {
    const nextPage = page || { tabId: null, url: "", origin: "", title: "", discoverySource: "none" };
    if (nextPage.discoverySource === "error") {
      return { originChanged: false, originKey: this.activeOriginKey };
    }

    const prevOriginKey = this.activeOriginKey;
    const nextOriginKey = makeSessionKey(nextPage.tabId, nextPage.origin || "");
    const originChanged = prevOriginKey !== nextOriginKey;

    // If this specific tab navigated away from an earlier origin, dispose its old
    // session so returning to that origin on this tab later starts a fresh chat.
    if (typeof nextPage.tabId === "number") {
      this.disposeTabSessions(nextPage.tabId, { exceptKey: nextOriginKey });
    }

    const session = this._getOrCreateSession(nextOriginKey);
    session.page = nextPage;

    const usedNames = new Set();
    const mapped = [];
    session.activeToolMap.clear();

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
        origin: rawTool.origin || nextPage.origin || "",
      };
      mapped.push(entry);
      session.activeToolMap.set(safeName, entry);
    }

    session.exposedTools = mapped;
    this._bindActiveSession(session);

    if (session.agent && !session.agent.state?.isStreaming) {
      this._syncAgentToolsAndPrompt(session);
    }
    return { originChanged, originKey: nextOriginKey };
  }

  /**
   * Shared approval gate enforced for BOTH direct WebMCP tool calls and nested
   * WebMCP calls initiated from inside a `codemode` script.
   */
  async _checkToolApproval(session, meta, { toolCallId, args, signal }) {
    const origin = meta.origin || session.page?.origin || "";
    const allowKey = `${origin}::${meta.name}`;
    const needsApproval = requiresToolApproval({
      policy: this.approvalPolicy,
      annotations: meta.annotations,
      sessionAllowed: session.sessionAllowedTools.has(allowKey),
      alwaysAllowedTool: this.alwaysAllowedTools.has(allowKey),
      originDangerouslyAllowed: this.isOriginDangerouslyAllowed(origin),
    });

    if (!needsApproval) {
      return { allowed: true };
    }

    const decision = await this.onApprovalRequest({
      originKey: session.originKey,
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
      session.sessionAllowedTools.add(allowKey);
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

  _buildCodemodeTool(session) {
    const originLabel = session.page?.origin || "active tab";
    const toolCount = session.exposedTools.length;
    const previewNames = session.exposedTools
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

        const tabId = session.page?.tabId;
        const expectedOrigin = session.page?.origin || "";

        const outcome = await this.codemodeHost.run({
          code: rawCode,
          initialStore: session.codemodeStore,
          toolsMeta: session.exposedTools.map((t) => ({
            safeName: t.safeName,
            name: t.name,
            description: t.description,
            inputSchema: t.inputSchema,
            annotations: t.annotations,
          })),
          namespaceInfo: {
            origin: session.page?.origin || "",
            url: session.page?.url || "",
            title: session.page?.title || "",
            discoverySource: session.page?.discoverySource || "none",
          },
          signal,
          onToolCall: async ({ callId, toolName, args, signal: callSignal }) => {
            const meta =
              session.activeToolMap.get(toolName) ||
              session.exposedTools.find((t) => t.name === toolName || `webmcp__${t.safeName}` === toolName);
            if (!meta) {
              throw new Error(
                `Blocked by WebMCP sandbox: "${toolName}" is not an enabled WebMCP tool on this page.`
              );
            }

            const approval = await this._checkToolApproval(session, meta, {
              toolCallId: `${toolCallId}/${callId}`,
              args,
              signal: callSignal,
            });
            if (!approval.allowed) {
              throw new Error(approval.reason);
            }

            this.onNestedToolEvent?.({
              originKey: session.originKey,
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
              originKey: session.originKey,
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

        if (outcome.ok && outcome.nextStore && typeof outcome.nextStore === "object") {
          session.codemodeStore = outcome.nextStore;
        }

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

  _buildDirectTools(session) {
    const tabId = session.page?.tabId;
    const expectedOrigin = session.page?.origin || "";

    return session.exposedTools.map((meta) => ({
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

  _buildAgentTools(session = this._getActiveSession()) {
    const effectiveMode = this.codemodeHost ? this.codemodeMode : "off";
    const tools = [];
    if (effectiveMode !== "off") {
      tools.push(this._buildCodemodeTool(session));
    }
    if (effectiveMode === "off" || effectiveMode === "on") {
      tools.push(...this._buildDirectTools(session));
    }
    return tools;
  }

  _syncAgentToolsAndPrompt(session = this._getActiveSession()) {
    if (!session?.agent) return;
    const nextTools = this._buildAgentTools(session);
    const nextPrompt = buildWebMcpSystemPrompt(session.page, session.exposedTools, {
      codemodeMode: this.codemodeHost ? this.codemodeMode : "off",
    });
    session.agent.state.tools = nextTools;

    // In @earendil-works/pi-agent-core, `state.systemPrompt` is a read-only getter
    // derived from the leading system message in `state.messages`.
    const sysMsg = createInitialSystemMessage(nextPrompt, nextTools.map(toToolDeclaration));
    const existing = Array.isArray(session.agent.state.messages) ? session.agent.state.messages : [];
    const withoutLeadingSystem = existing[0]?.role === "system" ? existing.slice(1) : existing;
    session.agent.state.messages = sysMsg ? [sysMsg, ...withoutLeadingSystem] : withoutLeadingSystem;
  }

  _ensureAgent(session = this._getActiveSession()) {
    if (!this.model) {
      throw new Error("No model selected. Open Config to choose a provider and model.");
    }
    const providerMeta = getProviderMeta(this.model.provider);
    const key = this.getApiKey(this.model.provider);
    if (providerMeta?.requiresKey && !key) {
      throw new Error(`Missing API key for ${providerMeta.name}. Add it in Config.`);
    }

    if (!session.agent) {
      session.agent = new Agent({
        sessionId: session.sessionId,
        initialState: {
          model: this.model,
          thinkingLevel: this.thinkingLevel,
          systemPrompt: buildWebMcpSystemPrompt(session.page, session.exposedTools, {
            codemodeMode: this.codemodeHost ? this.codemodeMode : "off",
          }),
          tools: this._buildAgentTools(session),
        },
        toolExecution: "sequential",
        steeringMode: "all",
        followUpMode: "one-at-a-time",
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

          const meta = session.activeToolMap.get(toolCall.name);
          if (!meta) {
            return {
              block: true,
              reason: `Blocked by security sandbox: "${toolCall.name}" is not an enabled WebMCP tool on this page.`,
            };
          }

          const approval = await this._checkToolApproval(session, meta, {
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

      session.unsubscribe = session.agent.subscribe((event) => {
        if (event?.type === "message_start" && event.message?.role === "user") {
          const consumed = this._consumeQueuedMessage(session, event.message);
          if (consumed) {
            this.onEvent?.({ ...event, queuedEntry: consumed }, session.originKey);
            return;
          }
        }
        this.onEvent?.(event, session.originKey);
      });
    } else {
      session.agent.state.model = this.model;
      session.agent.state.thinkingLevel = this.thinkingLevel;
      this._syncAgentToolsAndPrompt(session);
    }

    if (session.originKey === this.activeOriginKey) {
      this._bindActiveSession(session);
    }

    return session.agent;
  }

  _consumeQueuedMessage(session, message) {
    const steerIdx = session.queuedSteering.findIndex((item) => item.message === message);
    if (steerIdx !== -1) {
      return session.queuedSteering.splice(steerIdx, 1)[0];
    }
    const followIdx = session.queuedFollowUps.findIndex((item) => item.message === message);
    if (followIdx !== -1) {
      return session.queuedFollowUps.splice(followIdx, 1)[0];
    }
    return null;
  }

  _resyncAgentQueues(session) {
    if (!session?.agent) return;
    session.agent.clearSteeringQueue();
    for (const item of session.queuedSteering) {
      session.agent.steer(item.message);
    }
    session.agent.clearFollowUpQueue();
    for (const item of session.queuedFollowUps) {
      session.agent.followUp(item.message);
    }
  }

  get isStreaming() {
    return Boolean(this._getActiveSession().agent?.state?.isStreaming);
  }

  modelSupportsImages() {
    if (!this.model) return false;
    if (Array.isArray(this.model.input)) {
      return this.model.input.includes("image");
    }
    return false;
  }

  getQueuedMessages(originKey = this.activeOriginKey) {
    const session = this._getOrCreateSession(originKey);
    return [...session.queuedSteering, ...session.queuedFollowUps];
  }

  hasFollowUpQueue(originKey = this.activeOriginKey) {
    const session = this._getOrCreateSession(originKey);
    return session.queuedFollowUps.length > 0;
  }

  queueFollowUp(text, originKey = this.activeOriginKey, images = []) {
    const clean = String(text || "").trim();
    const validImages = Array.isArray(images)
      ? images.filter((img) => img && img.type === "image" && img.data && img.mimeType)
      : [];
    if (!clean && validImages.length === 0) return null;
    const session = this._getOrCreateSession(originKey);
    const agent = this._ensureAgent(session);
    const content = [{ type: "text", text: clean }, ...validImages];
    const entry = {
      id: `q_${++queueEntryCounter}`,
      kind: "followUp",
      text: clean,
      images: validImages,
      message: {
        role: "user",
        content,
        timestamp: Date.now(),
      },
    };
    session.queuedFollowUps.push(entry);
    agent.followUp(entry.message);
    return entry;
  }

  popLastQueuedMessage(originKey = this.activeOriginKey) {
    const session = this._getOrCreateSession(originKey);
    let item = null;
    if (session.queuedFollowUps.length > 0) {
      item = session.queuedFollowUps.pop();
    } else if (session.queuedSteering.length > 0) {
      item = session.queuedSteering.pop();
    }
    if (item) {
      this._resyncAgentQueues(session);
    }
    return item;
  }

  promoteQueuedToGuidance(originKey = this.activeOriginKey) {
    const session = this._getOrCreateSession(originKey);
    if (session.queuedFollowUps.length === 0) return [];
    const promoted = session.queuedFollowUps.splice(0).map((item) => ({
      ...item,
      kind: "guidance",
    }));
    session.queuedSteering.push(...promoted);
    this._resyncAgentQueues(session);
    return promoted;
  }

  removeQueuedMessage(id, originKey = this.activeOriginKey) {
    const session = this._getOrCreateSession(originKey);
    const before = session.queuedSteering.length + session.queuedFollowUps.length;
    session.queuedSteering = session.queuedSteering.filter((item) => item.id !== id);
    session.queuedFollowUps = session.queuedFollowUps.filter((item) => item.id !== id);
    const after = session.queuedSteering.length + session.queuedFollowUps.length;
    if (before !== after) {
      this._resyncAgentQueues(session);
      return true;
    }
    return false;
  }

  async flushIdleQueueIfNeeded(originKey = this.activeOriginKey) {
    const session = this._getOrCreateSession(originKey);
    if (session.agent?.state?.isStreaming) return false;
    const pending = [...session.queuedSteering, ...session.queuedFollowUps];
    if (pending.length === 0) return false;
    session.agent?.clearAllQueues();
    const agent = this._ensureAgent(session);
    this._syncAgentToolsAndPrompt(session);
    await agent.prompt(pending.map((item) => item.message));
    return true;
  }

  async prompt(text, images = []) {
    const clean = String(text || "").trim();
    const validImages = Array.isArray(images)
      ? images.filter((img) => img && img.type === "image" && img.data && img.mimeType)
      : [];
    if (!clean && validImages.length === 0) return;
    const session = this._getActiveSession();
    const agent = this._ensureAgent(session);
    this._syncAgentToolsAndPrompt(session);
    await agent.prompt(clean, validImages.length > 0 ? validImages : undefined);
  }

  async retryLastTurn(originKey = this.activeOriginKey, fallbackPrompt = null) {
    const session = this._getOrCreateSession(originKey);
    if (session.agent?.state?.isStreaming) return false;
    const agent = this._ensureAgent(session);
    this._syncAgentToolsAndPrompt(session);

    const msgs = Array.isArray(agent.state.messages) ? [...agent.state.messages] : [];
    const last = msgs[msgs.length - 1];
    if (last && last.role === "assistant" && (last.stopReason === "error" || last.stopReason === "aborted")) {
      msgs.pop();
      agent.state.messages = msgs;
    }

    const newLast = msgs[msgs.length - 1];
    if (newLast && (newLast.role === "user" || newLast.role === "toolResult")) {
      await agent.continue();
      return true;
    }
    if (fallbackPrompt && (fallbackPrompt.text || fallbackPrompt.images?.length)) {
      await agent.prompt(
        String(fallbackPrompt.text || "").trim(),
        fallbackPrompt.images?.length ? fallbackPrompt.images : undefined
      );
      return true;
    }
    return false;
  }

  abort() {
    const session = this._getActiveSession();
    session.queuedFollowUps = [];
    session.queuedSteering = [];
    session.agent?.clearAllQueues();
    session.agent?.abort();
  }

  disposeSession(originKey) {
    const key = normalizeOriginKey(originKey);
    const session = this.originSessions.get(key);
    if (!session) return false;
    session.queuedFollowUps = [];
    session.queuedSteering = [];
    session.codemodeStore = {};
    session.sessionAllowedTools.clear();
    if (session.agent) {
      session.agent.clearAllQueues();
      session.unsubscribe?.();
      session.unsubscribe = null;
      session.agent.abort();
      session.agent = null;
    }
    this.originSessions.delete(key);
    if (key === this.activeOriginKey) {
      this._bindActiveSession(this._getOrCreateSession("__none__"));
    }
    return true;
  }

  disposeTabSessions(tabId, { exceptKey = null } = {}) {
    if (typeof tabId !== "number") return [];
    const prefix = `${tabId}::`;
    const removed = [];
    for (const key of [...this.originSessions.keys()]) {
      if (key.startsWith(prefix) && key !== exceptKey) {
        this.disposeSession(key);
        removed.push(key);
      }
    }
    return removed;
  }

  resetSession(originKey = this.activeOriginKey) {
    const session = this._getOrCreateSession(originKey);
    session.queuedFollowUps = [];
    session.queuedSteering = [];
    session.codemodeStore = {};
    session.sessionId = createSessionId();
    if (session.agent) {
      session.agent.clearAllQueues();
      if (session.agent.state?.isStreaming) {
        session.unsubscribe?.();
        session.unsubscribe = null;
        session.agent.abort();
        session.agent = null;
      } else {
        session.agent.reset();
        session.agent.sessionId = session.sessionId;
        this._syncAgentToolsAndPrompt(session);
      }
    }
    if (session.originKey === this.activeOriginKey) {
      this._bindActiveSession(session);
    }
  }
}
