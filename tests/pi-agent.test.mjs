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

  // Instantiate internal agent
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
