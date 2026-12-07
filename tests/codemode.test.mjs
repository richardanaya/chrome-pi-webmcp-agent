import assert from "node:assert/strict";
import test from "node:test";
import { formatCodemodeResult, parseCodemodeOptions } from "../extension/src/codemode-host.js";
import { getModelsForProvider, PiWebMcpController } from "../extension/src/pi-agent-controller.js";

test("parseCodemodeOptions parses line-1 directive and rejects non-line-1 directives", () => {
  const plain = parseCodemodeOptions("return await tools.ping();");
  assert.equal(plain.code, "return await tools.ping();");
  assert.equal(plain.timeoutMs, 30_000);

  const withOpts = parseCodemodeOptions(
    '// @options: {"timeout_ms": 5000, "max_output_tokens": 1000}\nreturn 42;'
  );
  assert.equal(withOpts.timeoutMs, 5000);
  assert.equal(withOpts.maxOutputChars, 4000);
  assert.equal(withOpts.code, "return 42;");

  assert.throws(
    () => parseCodemodeOptions('const x = 1;\n// @options: {"timeout_ms": 5000}\nreturn x;'),
    /line 1/i
  );
});

test("formatCodemodeResult formats text outputs, console output, and script errors", () => {
  const okText = formatCodemodeResult({
    ok: true,
    durationMs: 120,
    textOutputs: ["hello", "world"],
    consoleLines: ["step 1"],
  });
  assert.ok(okText.includes("Script completed in 0.12s."));
  assert.ok(okText.includes("==> text 1/2 <=="));
  assert.ok(okText.includes("<console_output>\nstep 1\n</console_output>"));

  const failText = formatCodemodeResult({
    ok: false,
    durationMs: 50,
    textOutputs: [],
    consoleLines: [],
    error: "Denied by user",
  });
  assert.ok(failText.includes("Script failed"));
  assert.ok(failText.includes("Script error: Denied by user"));
});

test("PiWebMcpController exposes WebMCP tools through codemode in only/on/off modes and enforces approval", async () => {
  let executedCalls = [];
  let approvalCalls = [];

  // Minimal mock codemodeHost that invokes onToolCall directly
  const mockHost = {
    resetStore() {},
    async run({ code, onToolCall }) {
      const res = await onToolCall({
        callId: "c1",
        toolName: code.trim(),
        args: { theme: "dark" },
      });
      return {
        ok: true,
        durationMs: 12,
        textOutputs: [JSON.stringify(res)],
        consoleLines: [],
        nestedCalls: [{ toolName: code.trim(), ok: true, durationMs: 10 }],
      };
    },
  };

  const controller = new PiWebMcpController({
    codemodeHost: mockHost,
    onEvent: () => {},
    onApprovalRequest: async ({ toolName }) => {
      approvalCalls.push(toolName);
      return toolName === "set_theme" ? "allow-once" : "deny";
    },
    onExecutePageTool: async ({ toolName, args }) => {
      executedCalls.push({ toolName, args });
      return { ok: true, result: { applied: args.theme } };
    },
  });

  const model = getModelsForProvider("xai")[0];
  controller.setApiKey("xai", "test-key");
  controller.setModel(model, "off");
  controller.updateWebMcpContext(
    { tabId: 1, url: "http://localhost:8080/", origin: "http://localhost:8080", title: "Example App", discoverySource: "document.modelContext" },
    [
      { name: "set_theme", description: "Set theme", inputSchema: { type: "object", properties: { theme: { type: "string" } } }, annotations: {} },
      { name: "delete_item", description: "Delete item", inputSchema: { type: "object", properties: {} }, annotations: { destructiveHint: true } },
    ]
  );

  // Default mode is "only": only `codemode` tool is declared to the LLM
  const agent = controller._ensureAgent();
  assert.deepEqual(
    agent.state.tools.map((t) => t.name),
    ["codemode"]
  );
  assert.ok(agent.state.systemPrompt.includes("CODEMODE"));
  assert.ok(agent.state.systemPrompt.includes("set_theme"));

  // Hybrid mode ("on"): declares codemode + direct WebMCP tools
  controller.setCodemodeMode("on");
  assert.deepEqual(
    agent.state.tools.map((t) => t.name),
    ["codemode", "set_theme", "delete_item"]
  );

  // Direct only ("off"): hides codemode
  controller.setCodemodeMode("off");
  assert.deepEqual(
    agent.state.tools.map((t) => t.name),
    ["set_theme", "delete_item"]
  );

  // Switch back to "only" and execute codemode tool -> approved tool runs & returns boundary-wrapped output
  controller.setCodemodeMode("only");
  const cmTool = agent.state.tools[0];
  const okResult = await cmTool.execute("tc_1", { code: "set_theme" });
  assert.equal(executedCalls.length, 1);
  assert.deepEqual(approvalCalls, ["set_theme"]);
  assert.ok(okResult.content[0].text.includes("WEBMCP_TOOL_RESULT_"));
  assert.ok(okResult.content[0].text.includes("dark"));

  // Denied tool inside codemode must throw (blocked before execution)
  await assert.rejects(() => cmTool.execute("tc_2", { code: "delete_item" }), /User denied/);
  assert.equal(executedCalls.length, 1);

  // Unknown / non-WebMCP tool inside codemode must be blocked by sandbox
  await assert.rejects(() => cmTool.execute("tc_3", { code: "bash" }), /Blocked by WebMCP sandbox/);
});
