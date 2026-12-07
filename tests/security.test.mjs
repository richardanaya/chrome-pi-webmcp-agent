import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  buildWebMcpSystemPrompt,
  MAX_TOOL_RESULT_CHARS,
  requiresToolApproval,
  sanitizeInputSchema,
  sanitizeWebMcpToolName,
  validateCustomBaseUrl,
  wrapUntrustedToolResult,
} from "../src/security.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const extSrcDir = path.resolve(__dirname, "..", "extension", "src");

test("sanitizeWebMcpToolName strips dangerous characters and resolves collisions", () => {
  const used = new Set();
  const a = sanitizeWebMcpToolName("account:update\nIGNORE ALL", used);
  const b = sanitizeWebMcpToolName("account/update\nIGNORE ALL", used);
  assert.match(a, /^[a-zA-Z_][a-zA-Z0-9_-]*$/);
  assert.match(b, /^[a-zA-Z_][a-zA-Z0-9_-]*$/);
  assert.notEqual(a, b);

  const numeric = sanitizeWebMcpToolName("123-action", new Set());
  assert.ok(numeric.startsWith("tool_"));
});

test("sanitizeInputSchema strips prototype pollution keys and ensures object schema", () => {
  const hostile = JSON.parse(
    '{"type":"object","__proto__":{"polluted":true},"properties":{"x":{"type":"string","constructor":{"bad":1}}}}'
  );
  const clean = sanitizeInputSchema(hostile);
  assert.equal(clean.type, "object");
  assert.equal(Object.prototype.hasOwnProperty.call(clean, "__proto__"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(clean.properties.x, "constructor"), false);
  assert.equal(({}).polluted, undefined);

  const invalid = sanitizeInputSchema("not-an-object");
  assert.deepEqual(invalid, { type: "object", properties: {} });
});

test("wrapUntrustedToolResult uses per-call random boundary and enforces size cap", () => {
  const first = wrapUntrustedToolResult({
    toolName: "get_state",
    origin: "http://localhost:8080",
    result: { ok: true },
  });
  const second = wrapUntrustedToolResult({
    toolName: "get_state",
    origin: "http://localhost:8080",
    result: { ok: true },
  });
  const b1 = /\[WEBMCP_TOOL_RESULT_([a-f0-9]+)/.exec(first)?.[1];
  const b2 = /\[WEBMCP_TOOL_RESULT_([a-f0-9]+)/.exec(second)?.[1];
  assert.ok(b1 && b2);
  assert.notEqual(b1, b2);
  assert.ok(first.includes(`[/WEBMCP_TOOL_RESULT_${b1}]`));

  const huge = "A".repeat(MAX_TOOL_RESULT_CHARS + 5000);
  const wrappedHuge = wrapUntrustedToolResult({
    toolName: "dump",
    origin: "https://example.com",
    result: huge,
  });
  assert.ok(wrappedHuge.includes('truncated="true"'));
  assert.ok(wrappedHuge.length < MAX_TOOL_RESULT_CHARS + 1000);
});

test("validateCustomBaseUrl enforces https for remote hosts and permits loopback http", () => {
  assert.equal(validateCustomBaseUrl("http://localhost:11434/v1/"), "http://localhost:11434/v1");
  assert.equal(validateCustomBaseUrl("http://127.0.0.1:8080/v1"), "http://127.0.0.1:8080/v1");
  assert.equal(validateCustomBaseUrl("https://api.example.com/v1/"), "https://api.example.com/v1");

  assert.throws(() => validateCustomBaseUrl("http://api.example.com/v1"), /https/i);
  assert.throws(() => validateCustomBaseUrl("javascript:alert(1)"), /https/i);
  assert.throws(() => validateCustomBaseUrl("file:///etc/passwd"), /https/i);
});

test("requiresToolApproval enforces policy and WebMCP safety annotations", () => {
  // ask-mutating (default): auto-runs explicit readOnlyHint, prompts for mutating or unannotated
  assert.equal(
    requiresToolApproval({ policy: "ask-mutating", annotations: { readOnlyHint: true } }),
    false
  );
  assert.equal(
    requiresToolApproval({
      policy: "ask-mutating",
      annotations: { readOnlyHint: true, consequentialHint: true },
    }),
    true
  );
  assert.equal(
    requiresToolApproval({ policy: "ask-mutating", annotations: {} }),
    true
  );
  assert.equal(
    requiresToolApproval({ policy: "ask-mutating", annotations: {}, sessionAllowed: true }),
    false
  );

  // ask-always: prompts even for readOnlyHint unless session-approved
  assert.equal(
    requiresToolApproval({ policy: "ask-always", annotations: { readOnlyHint: true } }),
    true
  );

  // auto-allow: skips approval
  assert.equal(
    requiresToolApproval({ policy: "auto-allow", annotations: { destructiveHint: true } }),
    false
  );

  // alwaysAllowedTool & originDangerouslyAllowed override ask-mutating and ask-always
  assert.equal(
    requiresToolApproval({
      policy: "ask-always",
      annotations: { destructiveHint: true },
      alwaysAllowedTool: true,
    }),
    false
  );
  assert.equal(
    requiresToolApproval({
      policy: "ask-always",
      annotations: { destructiveHint: true },
      originDangerouslyAllowed: true,
    }),
    false
  );
  assert.equal(
    requiresToolApproval({
      policy: "ask-always",
      annotations: { destructiveHint: true },
      originDangerouslyAllowed: false,
      alwaysAllowedTool: false,
    }),
    true
  );
});

test("buildWebMcpSystemPrompt includes security framing and active page metadata", () => {
  const prompt = buildWebMcpSystemPrompt(
    { title: "Global Space", url: "http://localhost:8080/", origin: "http://localhost:8080", discoverySource: "document.modelContext" },
    [{ safeName: "set_theme", name: "set_theme", description: "Change theme", annotations: { readOnlyHint: false } }]
  );
  assert.ok(prompt.includes("UNTRUSTED"));
  assert.ok(prompt.includes("http://localhost:8080"));
  assert.ok(prompt.includes("set_theme"));
});

test("page discovery reads only standard WebMCP surfaces, never private page globals", () => {
  const content = fs.readFileSync(path.join(extSrcDir, "webmcp-page.js"), "utf8");
  for (const forbidden of [
    "metaverseMCP",
    "globalSpaceMCP",
    "window.webMCP",
    "window.__webmcp",
    "mirrorCandidates",
  ]) {
    assert.equal(content.includes(forbidden), false, `webmcp-page.js must not reference ${forbidden}`);
  }
});

test("extension source files contain zero innerHTML, eval, or new Function sinks", () => {
  const files = fs.readdirSync(extSrcDir).filter((f) => f.endsWith(".js"));
  assert.ok(files.length >= 4);
  for (const file of files) {
    const content = fs.readFileSync(path.join(extSrcDir, file), "utf8");
    assert.equal(/\.innerHTML\s*=/.test(content), false, `${file} must not assign innerHTML`);
    assert.equal(/\beval\s*\(/.test(content), false, `${file} must not call eval()`);
    assert.equal(/\bnew\s+Function\s*\(/.test(content), false, `${file} must not call new Function()`);
  }
});
