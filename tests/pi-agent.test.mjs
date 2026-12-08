import assert from "node:assert/strict";
import test from "node:test";
import {
  Agent,
  buildCustomModel,
  findBuiltinModel,
  getModelsForProvider,
  getSupportedThinkingLevels,
  PROVIDER_CATALOG,
  withOpenCodeSession,
  wrapUntrustedToolResult,
} from "../extension/dist/pi-runtime.bundle.js";

function createFakeStream(events) {
  let resolveResult;
  const resultPromise = new Promise((r) => {
    resolveResult = r;
  });
  let finalMsg = null;
  for (const ev of events) {
    if (ev.type === "done") finalMsg = ev.message;
  }
  resolveResult(finalMsg);
  return {
    async *[Symbol.asyncIterator]() {
      for (const ev of events) {
        yield ev;
      }
    },
    result: () => resultPromise,
  };
}

import { PiWebMcpController } from "../extension/src/pi-agent-controller.js";

test("PiWebMcpController updates system prompt and WebMCP tools dynamically without getter errors", () => {
  const controller = new PiWebMcpController({
    onEvent: () => {},
    onApprovalRequest: async () => "allow-once",
    onExecutePageTool: async () => ({ ok: true, result: { ok: true } }),
  });

  const xaiModels = getModelsForProvider("xai");
  const model = xaiModels[0];
  controller.setApiKey("xai", "xai-test-key");
  controller.setModel(model, "low");

  // Bind initial origin and instantiate internal agent
  controller.updateWebMcpContext(
    { tabId: 1, url: "http://localhost:8080/", origin: "http://localhost:8080", title: "Global Space", discoverySource: "none" },
    []
  );
  const agent = controller._ensureAgent();
  assert.equal(agent.state.model.provider, "xai");

  // Dynamically update WebMCP tools & page context (previously threw: Cannot set property systemPrompt)
  controller.updateWebMcpContext(
    { tabId: 1, url: "http://localhost:8080/", origin: "http://localhost:8080", title: "Global Space", discoverySource: "document.modelContext (shim)" },
    [
      {
        name: "list_items",
        description: "List items",
        inputSchema: { type: "object", properties: {} },
        annotations: { readOnlyHint: true },
        source: "document.modelContext",
      },
    ]
  );

  assert.equal(agent.state.tools.length, 1);
  assert.equal(agent.state.tools[0].name, "list_items");
  assert.ok(agent.state.systemPrompt.includes("http://localhost:8080/"));
  assert.ok(agent.state.systemPrompt.includes("list_items"));

  // Calling resetSession + syncing again must also work cleanly
  controller.resetSession();
  assert.equal(agent.state.tools.length, 1);
});

test("bundled pi-runtime exports full provider catalog and custom model builder", () => {
  assert.ok(PROVIDER_CATALOG.length >= 9);
  const anthropicModels = getModelsForProvider("anthropic");
  assert.ok(anthropicModels.length > 0);
  const model = findBuiltinModel("anthropic", anthropicModels[0].id);
  assert.equal(model.provider, "anthropic");
  assert.ok(getSupportedThinkingLevels(model).length >= 1);

  const custom = buildCustomModel({
    baseUrl: "http://localhost:11434/v1",
    modelId: "qwen2.5-coder:7b",
  });
  assert.equal(custom.provider, "custom");
  assert.equal(custom.api, "openai-completions");
});

test("bundled catalog includes OpenCode Zen and OpenCode Go providers", () => {
  const opencode = PROVIDER_CATALOG.find((p) => p.id === "opencode");
  const opencodeGo = PROVIDER_CATALOG.find((p) => p.id === "opencode-go");
  assert.ok(opencode, "OpenCode Zen provider must be listed");
  assert.ok(opencodeGo, "OpenCode Go provider must be listed");
  assert.ok(opencode.models.length > 0);
  assert.ok(opencodeGo.models.length > 0);

  const supportedApis = new Set([
    "anthropic-messages",
    "openai-completions",
    "openai-responses",
    "google-generative-ai",
    "mistral-conversations",
  ]);
  for (const model of [...opencode.models, ...opencodeGo.models]) {
    assert.ok(supportedApis.has(model.api), `${model.provider}/${model.id} uses unsupported API ${model.api}`);
  }
});

test("OpenCode requests receive the required per-conversation session header", () => {
  const model = PROVIDER_CATALOG.find((p) => p.id === "opencode-go").models[0];
  const prepared = withOpenCodeSession(model, { sessionId: "session-1", headers: { "x-other": "1" } });
  assert.equal(prepared.headers["x-opencode-session"], "session-1");
  assert.equal(prepared.headers["x-other"], "1");

  const preserved = withOpenCodeSession(model, {
    sessionId: "session-2",
    headers: { "x-opencode-session": "explicit" },
  });
  assert.equal(preserved.headers["x-opencode-session"], "explicit");

  const anthropic = PROVIDER_CATALOG.find((p) => p.id === "anthropic").models[0];
  const untouched = withOpenCodeSession(anthropic, { sessionId: "session-3" });
  assert.equal(untouched.headers, undefined);
});

test("in-browser Pi Agent executes approved WebMCP tool and blocks denied tool", async () => {
  const model = buildCustomModel({
    baseUrl: "http://localhost:11434/v1",
    modelId: "test-model",
  });

  let callCount = 0;
  let executedArgs = null;
  let sawToolResult = null;

  const mockStreamFn = (_model, context) => {
    callCount++;
    if (callCount === 1) {
      const assistantMsg = {
        role: "assistant",
        content: [
          {
            type: "toolCall",
            id: "tc_1",
            name: "set_theme",
            arguments: { theme: "dark" },
          },
        ],
        api: model.api,
        provider: model.provider,
        model: model.id,
        usage: { input: 20, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 30, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        stopReason: "toolUse",
        timestamp: Date.now(),
      };
      return createFakeStream([
        { type: "start", partial: assistantMsg },
        { type: "done", reason: "toolUse", message: assistantMsg },
      ]);
    }

    // Second turn: inspect tool result passed back into Pi context
    const lastToolResult = [...context.messages].reverse().find((m) => m.role === "toolResult");
    sawToolResult = lastToolResult?.content?.[0]?.text || "";

    const finalMsg = {
      role: "assistant",
      content: [{ type: "text", text: "Theme changed to dark!" }],
      api: model.api,
      provider: model.provider,
      model: model.id,
      usage: { input: 40, output: 12, cacheRead: 0, cacheWrite: 0, totalTokens: 52, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: "stop",
      timestamp: Date.now(),
    };
    return createFakeStream([
      { type: "start", partial: finalMsg },
      { type: "text_delta", contentIndex: 0, delta: "Theme changed to dark!", partial: finalMsg },
      { type: "done", reason: "stop", message: finalMsg },
    ]);
  };

  const agent = new Agent({
    initialState: {
      model,
      systemPrompt: "WebMCP test agent",
      tools: [
        {
          name: "set_theme",
          label: "set_theme",
          description: "Set theme theme",
          parameters: {
            type: "object",
            properties: { theme: { type: "string" } },
            required: ["theme"],
          },
          async execute(_id, params) {
            executedArgs = params;
            return {
              content: [
                {
                  type: "text",
                  text: wrapUntrustedToolResult({
                    toolName: "set_theme",
                    origin: "http://localhost:8080",
                    result: { applied: params.theme },
                  }),
                },
              ],
              details: { ok: true },
            };
          },
        },
      ],
    },
    streamFn: mockStreamFn,
  });

  await agent.prompt("Switch the theme to dark");

  assert.deepEqual(executedArgs, { theme: "dark" });
  assert.ok(sawToolResult.includes("WEBMCP_TOOL_RESULT_"));
  assert.ok(sawToolResult.includes("dark"));
  assert.equal(callCount, 2);

  // Now verify beforeToolCall blocks a denied tool cleanly
  let deniedExecuted = false;
  let blockTurn = 0;
  const blockedAgent = new Agent({
    initialState: {
      model,
      systemPrompt: "WebMCP block test",
      tools: [
        {
          name: "delete_item",
          label: "delete_item",
          description: "Delete item",
          parameters: { type: "object", properties: {} },
          async execute() {
            deniedExecuted = true;
            return { content: [{ type: "text", text: "deleted" }], details: {} };
          },
        },
      ],
    },
    streamFn: () => {
      blockTurn++;
      if (blockTurn === 1) {
        const msg = {
          role: "assistant",
          content: [{ type: "toolCall", id: "tc_deny", name: "delete_item", arguments: {} }],
          api: model.api,
          provider: model.provider,
          model: model.id,
          usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
          stopReason: "toolUse",
          timestamp: Date.now(),
        };
        return createFakeStream([
          { type: "start", partial: msg },
          { type: "done", reason: "toolUse", message: msg },
        ]);
      }
      const msg = {
        role: "assistant",
        content: [{ type: "text", text: "Understood, cancelled." }],
        api: model.api,
        provider: model.provider,
        model: model.id,
        usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        stopReason: "stop",
        timestamp: Date.now(),
      };
      return createFakeStream([
        { type: "start", partial: msg },
        { type: "done", reason: "stop", message: msg },
      ]);
    },
    beforeToolCall: async () => ({ block: true, reason: "Denied by user" }),
  });

  await blockedAgent.prompt("Delete everything");
  assert.equal(deniedExecuted, false);
});

test("PiWebMcpController scopes sessions per (tabId, origin): isolates same-origin tabs, resets on reload/navigation, preserves on tab switch", () => {
  const controller = new PiWebMcpController({
    onEvent: () => {},
    onApprovalRequest: async () => "allow-once",
    onExecutePageTool: async () => ({ ok: true, result: { ok: true } }),
    codemodeHost: {
      resetStore() {},
      async run() {
        return { ok: true, durationMs: 1, textOutputs: [], consoleLines: [] };
      },
    },
  });

  const model = getModelsForProvider("xai")[0];
  controller.setApiKey("xai", "xai-test-key");
  controller.setModel(model, "off");

  // Tab 1 on Origin A
  controller.updateWebMcpContext(
    { tabId: 1, url: "https://site-a.example/doc1", origin: "https://site-a.example", title: "Doc 1", discoverySource: "document.modelContext" },
    []
  );
  const agentTab1A = controller._ensureAgent();
  const sessionIdTab1A = controller.sessionId;
  controller.sessionAllowedTools.add("https://site-a.example::secret_tool");
  controller.originSessions.get("1::https://site-a.example").codemodeStore = { token: "from-tab1" };
  agentTab1A.state.messages = [
    ...agentTab1A.state.messages,
    { role: "user", content: [{ type: "text", text: "Private data from Tab 1" }], timestamp: Date.now() },
  ];

  // Tab 3 ALSO on Origin A (multiple tabs open to the SAME origin) -> fresh independent chat!
  const sameOriginTabRes = controller.updateWebMcpContext(
    { tabId: 3, url: "https://site-a.example/doc2", origin: "https://site-a.example", title: "Doc 2", discoverySource: "document.modelContext" },
    []
  );
  assert.equal(sameOriginTabRes.originChanged, true);
  assert.notEqual(controller.sessionId, sessionIdTab1A);
  const agentTab3A = controller._ensureAgent();
  assert.notEqual(agentTab3A, agentTab1A);
  assert.equal(agentTab3A.state.messages.some((m) => m.role === "user"), false);
  assert.deepEqual(controller.originSessions.get("3::https://site-a.example").codemodeStore, {});
  agentTab3A.state.messages = [
    ...agentTab3A.state.messages,
    { role: "user", content: [{ type: "text", text: "Tab 3 question" }], timestamp: Date.now() },
  ];

  // Tab 2 on Origin B -> completely isolated from both Tab 1 and Tab 3
  const crossRes = controller.updateWebMcpContext(
    { tabId: 2, url: "https://site-b.example/", origin: "https://site-b.example", title: "Site B", discoverySource: "document.modelContext" },
    []
  );
  assert.equal(crossRes.originChanged, true);
  const agentTab2B = controller._ensureAgent();
  assert.equal(agentTab2B.state.messages.some((m) => m.role === "user"), false);
  agentTab2B.state.messages = [
    ...agentTab2B.state.messages,
    { role: "user", content: [{ type: "text", text: "Site B question" }], timestamp: Date.now() },
  ];

  // Switch BACK to Tab 1 on Origin A -> Tab 1's own history & store are preserved intact
  const backRes = controller.updateWebMcpContext(
    { tabId: 1, url: "https://site-a.example/doc1#section", origin: "https://site-a.example", title: "Doc 1", discoverySource: "document.modelContext" },
    []
  );
  assert.equal(backRes.originChanged, true);
  assert.equal(controller.sessionId, sessionIdTab1A);
  assert.equal(controller.agent, agentTab1A);
  assert.equal(controller.sessionAllowedTools.size, 1);
  assert.deepEqual(controller.originSessions.get("1::https://site-a.example").codemodeStore, { token: "from-tab1" });
  assert.ok(agentTab1A.state.messages.some((m) => m.role === "user" && m.content?.[0]?.text === "Private data from Tab 1"));

  // Explicit New chat / refresh reset on Tab 1 clears ONLY Tab 1, leaving Tab 3 (same origin) and Tab 2 untouched
  controller.resetSession();
  assert.notEqual(controller.sessionId, sessionIdTab1A);
  assert.equal(agentTab1A.state.messages.some((m) => m.role === "user"), false);
  assert.deepEqual(controller.originSessions.get("1::https://site-a.example").codemodeStore, {});
  assert.ok(agentTab3A.state.messages.some((m) => m.content?.[0]?.text === "Tab 3 question"));
  assert.ok(agentTab2B.state.messages.some((m) => m.content?.[0]?.text === "Site B question"));

  // Navigating Tab 3 away to Origin C disposes Tab 3's Origin A session, so loading Origin A on Tab 3 again is a fresh chat
  controller.updateWebMcpContext(
    { tabId: 3, url: "https://site-c.example/", origin: "https://site-c.example", title: "Site C", discoverySource: "none" },
    []
  );
  assert.equal(controller.originSessions.has("3::https://site-a.example"), false);
  controller.updateWebMcpContext(
    { tabId: 3, url: "https://site-a.example/doc2", origin: "https://site-a.example", title: "Doc 2", discoverySource: "none" },
    []
  );
  const freshAgentTab3A = controller._ensureAgent();
  assert.notEqual(freshAgentTab3A, agentTab3A);
  assert.equal(freshAgentTab3A.state.messages.some((m) => m.role === "user"), false);

  // Closing Tab 2 disposes its session cleanly
  controller.disposeTabSessions(2);
  assert.equal(controller.originSessions.has("2::https://site-b.example"), false);
});

test("PiWebMcpController queues follow-up messages and promotes them to steering guidance", () => {
  const controller = new PiWebMcpController({
    onEvent: () => {},
    onApprovalRequest: async () => "allow-once",
    onExecutePageTool: async () => ({ ok: true, result: { ok: true } }),
  });

  const model = getModelsForProvider("xai")[0];
  controller.setApiKey("xai", "xai-test-key");
  controller.setModel(model, "off");
  controller.updateWebMcpContext(
    { tabId: 1, url: "https://site-a.example/", origin: "https://site-a.example", title: "Site A", discoverySource: "none" },
    []
  );

  const q1 = controller.queueFollowUp("Check lighting");
  const q2 = controller.queueFollowUp("Keep it concise");
  assert.equal(controller.getQueuedMessages().length, 2);
  assert.equal(controller.hasFollowUpQueue(), true);
  assert.equal(q1.kind, "followUp");
  assert.equal(controller.agent.hasQueuedMessages(), true);

  // Removing one item leaves the other in followUp queue
  assert.equal(controller.removeQueuedMessage(q1.id), true);
  assert.equal(controller.getQueuedMessages().length, 1);
  assert.equal(controller.getQueuedMessages()[0].id, q2.id);

  // Promoting follow-ups moves them into Pi's steering queue as guidance
  const promoted = controller.promoteQueuedToGuidance();
  assert.equal(promoted.length, 1);
  assert.equal(promoted[0].kind, "guidance");
  assert.equal(controller.hasFollowUpQueue(), false);
  assert.equal(controller.getQueuedMessages()[0].kind, "guidance");
  const peeked = controller.agent.peekQueuedMessages();
  assert.equal(peeked.length, 1);
  assert.equal(peeked[0].content[0].text, "Keep it concise");

  // Popping last queued message (ArrowUp edit) returns text + images and clears queue
  const popped = controller.popLastQueuedMessage();
  assert.equal(popped.text, "Keep it concise");
  assert.equal(controller.getQueuedMessages().length, 0);
  assert.equal(controller.agent.hasQueuedMessages(), false);

  // Queueing with an image attachment preserves ImageContent payload
  const img = { type: "image", data: "AAAA", mimeType: "image/png" };
  const qImg = controller.queueFollowUp("Look at this", undefined, [img]);
  assert.equal(qImg.images.length, 1);
  assert.equal(qImg.message.content.length, 2);
  assert.deepEqual(qImg.message.content[1], img);
});
