/**
 * In-Browser Pi Agent Runtime (@earendil-works/pi-agent-core + @earendil-works/pi-ai)
 *
 * Bundled into `extension/dist/pi-runtime.bundle.js` for direct execution inside
 * the Chrome Extension Side Panel — zero local backend server required.
 */

import { Agent } from "@earendil-works/pi-agent-core";
import { createInitialSystemMessage, toToolDeclaration } from "@earendil-works/pi-ai";
import { streamSimple as streamAnthropicMessages } from "@earendil-works/pi-ai/api/anthropic-messages";
import { streamSimple as streamGoogleGenerativeAi } from "@earendil-works/pi-ai/api/google-generative-ai";
import { streamSimple as streamMistralConversations } from "@earendil-works/pi-ai/api/mistral-conversations";
import { streamSimple as streamOpenAICompletions } from "@earendil-works/pi-ai/api/openai-completions";
import { streamSimple as streamOpenAIResponses } from "@earendil-works/pi-ai/api/openai-responses";
import { calculateCost, getSupportedThinkingLevels } from "@earendil-works/pi-ai/models";
import { ANTHROPIC_MODELS } from "@earendil-works/pi-ai/providers/anthropic.models";
import { DEEPSEEK_MODELS } from "@earendil-works/pi-ai/providers/deepseek.models";
import { GOOGLE_MODELS } from "@earendil-works/pi-ai/providers/google.models";
import { GROQ_MODELS } from "@earendil-works/pi-ai/providers/groq.models";
import { MISTRAL_MODELS } from "@earendil-works/pi-ai/providers/mistral.models";
import { OPENAI_MODELS } from "@earendil-works/pi-ai/providers/openai.models";
import { OPENCODE_MODELS } from "@earendil-works/pi-ai/providers/opencode.models";
import { OPENCODE_GO_MODELS } from "@earendil-works/pi-ai/providers/opencode-go.models";
import { OPENROUTER_MODELS } from "@earendil-works/pi-ai/providers/openrouter.models";
import { XAI_MODELS } from "@earendil-works/pi-ai/providers/xai.models";
import {
  buildWebMcpSystemPrompt,
  requiresToolApproval,
  sanitizeInputSchema,
  sanitizePlainText,
  sanitizeWebMcpToolName,
  validateCustomBaseUrl,
  wrapUntrustedToolResult,
} from "./security.js";

export {
  Agent,
  buildWebMcpSystemPrompt,
  calculateCost,
  createInitialSystemMessage,
  getSupportedThinkingLevels,
  requiresToolApproval,
  sanitizeInputSchema,
  sanitizePlainText,
  sanitizeWebMcpToolName,
  toToolDeclaration,
  validateCustomBaseUrl,
  wrapUntrustedToolResult,
};

export const PROVIDER_CATALOG = [
  {
    id: "anthropic",
    name: "Anthropic",
    hint: "Claude models",
    keyPlaceholder: "sk-ant-...",
    keyUrl: "https://console.anthropic.com/settings/keys",
    requiresKey: true,
    models: Object.values(ANTHROPIC_MODELS),
  },
  {
    id: "openai",
    name: "OpenAI",
    hint: "GPT & o-series models",
    keyPlaceholder: "sk-...",
    keyUrl: "https://platform.openai.com/api-keys",
    requiresKey: true,
    models: Object.values(OPENAI_MODELS),
  },
  {
    id: "google",
    name: "Google Gemini",
    hint: "Gemini models",
    keyPlaceholder: "AIza...",
    keyUrl: "https://aistudio.google.com/apikey",
    requiresKey: true,
    models: Object.values(GOOGLE_MODELS),
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    hint: "400+ models via one key",
    keyPlaceholder: "sk-or-...",
    keyUrl: "https://openrouter.ai/keys",
    requiresKey: true,
    models: Object.values(OPENROUTER_MODELS),
  },
  {
    id: "opencode",
    name: "OpenCode Zen",
    hint: "OpenCode Zen model gateway",
    keyPlaceholder: "OpenCode API key",
    keyUrl: "https://opencode.ai/auth",
    requiresKey: true,
    models: Object.values(OPENCODE_MODELS),
  },
  {
    id: "opencode-go",
    name: "OpenCode Go",
    hint: "OpenCode Go subscription models",
    keyPlaceholder: "OpenCode API key",
    keyUrl: "https://opencode.ai/auth",
    requiresKey: true,
    models: Object.values(OPENCODE_GO_MODELS),
  },
  {
    id: "groq",
    name: "Groq",
    hint: "Ultra-fast inference",
    keyPlaceholder: "gsk_...",
    keyUrl: "https://console.groq.com/keys",
    requiresKey: true,
    models: Object.values(GROQ_MODELS),
  },
  {
    id: "xai",
    name: "xAI",
    hint: "Grok models",
    keyPlaceholder: "xai-...",
    keyUrl: "https://console.x.ai/",
    requiresKey: true,
    models: Object.values(XAI_MODELS),
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    hint: "DeepSeek chat & reasoner",
    keyPlaceholder: "sk-...",
    keyUrl: "https://platform.deepseek.com/api_keys",
    requiresKey: true,
    models: Object.values(DEEPSEEK_MODELS),
  },
  {
    id: "mistral",
    name: "Mistral AI",
    hint: "Mistral & Codestral",
    keyPlaceholder: "...",
    keyUrl: "https://console.mistral.ai/api-keys",
    requiresKey: true,
    models: Object.values(MISTRAL_MODELS),
  },
  {
    id: "custom",
    name: "Custom / Local (Ollama, LM Studio, vLLM)",
    hint: "OpenAI or Anthropic-compatible endpoint",
    keyPlaceholder: "optional for local servers",
    requiresKey: false,
    models: [],
  },
];

const PROVIDER_MAP = new Map(PROVIDER_CATALOG.map((p) => [p.id, p]));

export function getProviderMeta(providerId) {
  return PROVIDER_MAP.get(providerId) || null;
}

export function getModelsForProvider(providerId) {
  const provider = PROVIDER_MAP.get(providerId);
  if (!provider) return [];
  return [...provider.models].sort((a, b) => (a.name || a.id).localeCompare(b.name || b.id));
}

export function findBuiltinModel(providerId, modelId) {
  const provider = PROVIDER_MAP.get(providerId);
  if (!provider) return null;
  return provider.models.find((m) => m.id === modelId) || null;
}

export function buildCustomModel({
  baseUrl,
  modelId,
  api = "openai-completions",
  reasoning = false,
  contextWindow = 128000,
  maxTokens = 8192,
}) {
  const cleanUrl = validateCustomBaseUrl(baseUrl);
  const cleanModelId = String(modelId || "").trim();
  if (!cleanModelId) {
    throw new Error("Model ID is required (e.g. qwen2.5-coder:7b or llama3.2)");
  }
  const normalizedApi = api === "anthropic-messages" ? "anthropic-messages" : "openai-completions";
  return {
    type: "chat",
    id: cleanModelId,
    name: cleanModelId,
    api: normalizedApi,
    provider: "custom",
    baseUrl: cleanUrl,
    reasoning: Boolean(reasoning),
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: Number(contextWindow) || 128000,
    maxTokens: Number(maxTokens) || 8192,
  };
}

/**
 * OpenCode gates each conversation with an `x-opencode-session` routing header.
 * Pi's provider wrapper normally adds it, but this runtime calls the underlying
 * protocol streams directly, so mirror it here.
 */
export function withOpenCodeSession(model, options = {}) {
  if (model?.provider !== "opencode" && model?.provider !== "opencode-go") {
    return options;
  }
  const headers = { ...(options.headers || {}) };
  const hasSessionHeader = Object.keys(headers).some(
    (name) => name.toLowerCase() === "x-opencode-session"
  );
  if (!hasSessionHeader) {
    headers["x-opencode-session"] =
      options.sessionId ||
      (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `pi-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  }
  return { ...options, headers };
}

/**
 * Browser-native Pi stream router dispatching each model to its exact pi-ai protocol.
 */
export function streamForModel(model, context, options = {}) {
  const preparedOptions = withOpenCodeSession(model, options);
  switch (model.api) {
    case "anthropic-messages":
      return streamAnthropicMessages(model, context, preparedOptions);
    case "openai-completions":
      return streamOpenAICompletions(model, context, preparedOptions);
    case "openai-responses":
      return streamOpenAIResponses(model, context, preparedOptions);
    case "google-generative-ai":
      return streamGoogleGenerativeAi(model, context, preparedOptions);
    case "mistral-conversations":
      return streamMistralConversations(model, context, preparedOptions);
    default:
      throw new Error(`Unsupported browser model API protocol: ${model.api}`);
  }
}
