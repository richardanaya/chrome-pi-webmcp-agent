import {
  buildCustomModel,
  findBuiltinModel,
  getModelsForProvider,
  getProviderMeta,
  getSupportedThinkingLevels,
  PiWebMcpController,
  PROVIDER_CATALOG,
} from "./pi-agent-controller.js";
import { renderSafeMarkdown } from "./safe-markdown.js";
import {
  getSubscriptionMeta,
  isCredentialFresh,
  isSubscriptionSupported,
  refreshSubscriptionCredential,
  startSubscriptionLogin,
} from "./oauth.js";

const STORAGE_CONFIG_KEY = "pi_webmcp_config_v1";
const STORAGE_KEYS_LOCAL = "pi_webmcp_keys_local_v1";
const STORAGE_KEYS_SESSION = "pi_webmcp_keys_session_v1";
const STORAGE_CREDS_LOCAL = "pi_webmcp_credentials_local_v1";
const STORAGE_CREDS_SESSION = "pi_webmcp_credentials_session_v1";
const STORAGE_PERMS_KEY = "pi_webmcp_permissions_v1";
const STORAGE_DEVICE_ID = "pi_webmcp_device_id_v1";

const POLICY_LABELS = {
  "ask-mutating": "Ask mutating",
  "ask-always": "Ask all",
  "auto-allow": "Always allow",
};

// DOM References
const el = {
  btnRefresh: document.getElementById("btn-refresh"),
  btnNewChat: document.getElementById("btn-new-chat"),
  pageDot: document.getElementById("page-dot"),
  pageOrigin: document.getElementById("page-origin"),
  pageSourceBadge: document.getElementById("page-source-badge"),
  pageToolsPill: document.getElementById("page-tools-pill"),
  tabButtons: Array.from(document.querySelectorAll(".tab-btn")),
  tabToolsCount: document.getElementById("tab-tools-count"),
  tabConfigDot: document.getElementById("tab-config-dot"),
  toast: document.getElementById("toast"),

  viewChat: document.getElementById("view-chat"),
  viewTools: document.getElementById("view-tools"),
  viewConfig: document.getElementById("view-config"),

  btnModelPill: document.getElementById("btn-model-pill"),
  modelPillDot: document.getElementById("model-pill-dot"),
  modelPillText: document.getElementById("model-pill-text"),
  btnCodemodePill: document.getElementById("btn-codemode-pill"),
  quickThinking: document.getElementById("quick-thinking"),
  btnPolicyPill: document.getElementById("btn-policy-pill"),
  chatFeed: document.getElementById("chat-feed"),
  chatForm: document.getElementById("chat-form"),
  chatInput: document.getElementById("chat-input"),
  btnSend: document.getElementById("btn-send"),
  iconSend: document.getElementById("icon-send"),
  iconStop: document.getElementById("icon-stop"),
  composerStatus: document.getElementById("composer-status"),

  toolsSearch: document.getElementById("tools-search"),
  btnToolsAll: document.getElementById("btn-tools-all"),
  btnToolsNone: document.getElementById("btn-tools-none"),
  toolsSummary: document.getElementById("tools-summary"),
  toolsList: document.getElementById("tools-list"),

  configReadyBadge: document.getElementById("config-ready-badge"),
  cfgProvider: document.getElementById("cfg-provider"),
  authModeFields: document.getElementById("auth-mode-fields"),
  subscriptionFields: document.getElementById("subscription-fields"),
  apiKeyFields: document.getElementById("api-key-fields"),
  cfgSubStatus: document.getElementById("cfg-sub-status"),
  cfgSubHelp: document.getElementById("cfg-sub-help"),
  btnSubSignin: document.getElementById("btn-sub-signin"),
  btnSubSignout: document.getElementById("btn-sub-signout"),
  subLoginBox: document.getElementById("sub-login-box"),
  subLoginInstructions: document.getElementById("sub-login-instructions"),
  subDeviceCodeWrap: document.getElementById("sub-device-code-wrap"),
  subDeviceCode: document.getElementById("sub-device-code"),
  btnCopySubCode: document.getElementById("btn-copy-sub-code"),
  subCodeInputWrap: document.getElementById("sub-code-input-wrap"),
  subCodeLabel: document.getElementById("sub-code-label"),
  subCodeInput: document.getElementById("sub-code-input"),
  btnSubOpen: document.getElementById("btn-sub-open"),
  btnSubSubmit: document.getElementById("btn-sub-submit"),
  btnSubCancel: document.getElementById("btn-sub-cancel"),
  builtinModelFields: document.getElementById("builtin-model-fields"),
  cfgModelFilter: document.getElementById("cfg-model-filter"),
  cfgModelCount: document.getElementById("cfg-model-count"),
  cfgModel: document.getElementById("cfg-model"),
  customModelFields: document.getElementById("custom-model-fields"),
  cfgCustomUrl: document.getElementById("cfg-custom-url"),
  cfgCustomApi: document.getElementById("cfg-custom-api"),
  cfgCustomModelId: document.getElementById("cfg-custom-model-id"),
  cfgCustomReasoning: document.getElementById("cfg-custom-reasoning"),
  cfgApiKey: document.getElementById("cfg-api-key"),
  cfgKeyStatus: document.getElementById("cfg-key-status"),
  btnToggleKey: document.getElementById("btn-toggle-key"),
  cfgKeyStorage: document.getElementById("cfg-key-storage"),
  cfgThinking: document.getElementById("cfg-thinking"),
  cfgCodemodeBadge: document.getElementById("cfg-codemode-badge"),
  btnSaveConfig: document.getElementById("btn-save-config"),
  btnClearKeys: document.getElementById("btn-clear-keys"),
  btnResetApprovals: document.getElementById("btn-reset-approvals"),
  btnClearSavedPerms: document.getElementById("btn-clear-saved-perms"),
  sitePermissionBox: document.getElementById("site-permission-box"),
  cfgCurrentOrigin: document.getElementById("cfg-current-origin"),
  cfgSiteStatus: document.getElementById("cfg-site-status"),
  btnToggleSiteDanger: document.getElementById("btn-toggle-site-danger"),
  savedPermsWrap: document.getElementById("saved-perms-wrap"),
  savedPermsCount: document.getElementById("saved-perms-count"),
  savedPermsList: document.getElementById("saved-perms-list"),
};

// Application State
const state = {
  activeTab: "chat",
  page: { tabId: null, url: "", origin: "", title: "", discoverySource: "none" },
  restricted: false,
  tools: [],
  disabledToolNames: new Set(), // per-origin paused tool names
  expandedTools: new Set(),
  toolSearchQuery: "",
  config: {
    provider: "anthropic",
    modelId: "claude-sonnet-4-6",
    thinkingLevel: "off",
    keyStorage: "session", // "session" | "local"
    approvalPolicy: "ask-mutating",
    codemodeMode: "only", // "only" | "on" | "off"
    auth: {}, // { [providerId]: "api_key" | "subscription" }
    deviceId: "",
    custom: {
      baseUrl: "http://localhost:11434/v1",
      api: "openai-completions",
      modelId: "qwen2.5-coder:7b",
      reasoning: false,
    },
  },
  keys: {}, // { [providerId]: string }
  credentials: {}, // { [providerId]: { type: "oauth", access, refresh, expires, ... } }
  login: null, // { providerId, flow, url, busy }
  hasUserSentMessage: false,
  currentAssistantTurn: null, // live DOM handles for active streaming turn
  toolCardMap: new Map(), // toolCallId -> { card, statusEl, bodyEl }
};

let toastTimer = null;
function showToast(message, type = "info") {
  clearTimeout(toastTimer);
  el.toast.textContent = message;
  el.toast.className = `toast ${type}`;
  toastTimer = setTimeout(() => {
    el.toast.classList.add("hidden");
  }, 3200);
}

// Pi Controller (runs 100% inside extension side panel)
const piController = new PiWebMcpController({
  onEvent: handleAgentEvent,
  onApprovalRequest: requestInlineApproval,
  onExecutePageTool: executeToolViaBackground,
  onNestedToolEvent: handleNestedToolEvent,
});

// Storage Helpers
async function loadPersistedState() {
  const localData = await chrome.storage.local.get([
    STORAGE_CONFIG_KEY,
    STORAGE_KEYS_LOCAL,
    STORAGE_CREDS_LOCAL,
    STORAGE_PERMS_KEY,
    STORAGE_DEVICE_ID,
  ]);
  const sessionData = chrome.storage.session
    ? await chrome.storage.session
        .get([STORAGE_KEYS_SESSION, STORAGE_CREDS_SESSION])
        .catch(() => ({}))
    : {};

  if (localData[STORAGE_CONFIG_KEY]) {
    state.config = {
      ...state.config,
      ...localData[STORAGE_CONFIG_KEY],
      auth: {
        ...state.config.auth,
        ...(localData[STORAGE_CONFIG_KEY].auth || {}),
      },
      custom: {
        ...state.config.custom,
        ...(localData[STORAGE_CONFIG_KEY].custom || {}),
      },
    };
  }

  state.keys = {
    ...(localData[STORAGE_KEYS_LOCAL] || {}),
    ...(sessionData[STORAGE_KEYS_SESSION] || {}),
  };
  state.credentials = {
    ...(localData[STORAGE_CREDS_LOCAL] || {}),
    ...(sessionData[STORAGE_CREDS_SESSION] || {}),
  };
  state.config.deviceId = localData[STORAGE_DEVICE_ID] || state.config.deviceId || "";

  syncAllControllerKeys();
  piController.setApprovalPolicy(state.config.approvalPolicy);
  piController.setCodemodeMode(state.config.codemodeMode || "only");
  if (localData[STORAGE_PERMS_KEY]) {
    piController.setPersistentPermissions(localData[STORAGE_PERMS_KEY]);
  }
  applyConfiguredModel({ silent: true });
}

function getAuthMode(providerId) {
  if (!isSubscriptionSupported(providerId)) return "api_key";
  return state.config.auth?.[providerId] === "subscription" ? "subscription" : "api_key";
}

function getActiveApiKey(providerId) {
  if (getAuthMode(providerId) === "subscription") {
    return state.credentials[providerId]?.access || "";
  }
  return state.keys[providerId] || "";
}

function syncControllerKey(providerId) {
  piController.setApiKey(providerId, getActiveApiKey(providerId));
}

function syncAllControllerKeys() {
  for (const provider of PROVIDER_CATALOG) {
    syncControllerKey(provider.id);
  }
}

async function persistDeviceId(deviceId) {
  if (!deviceId || state.config.deviceId === deviceId) return;
  state.config.deviceId = deviceId;
  await chrome.storage.local.set({ [STORAGE_DEVICE_ID]: deviceId });
  await saveConfigToStorage();
}

async function savePersistentPermissions() {
  await chrome.storage.local.set({
    [STORAGE_PERMS_KEY]: piController.getPersistentPermissions(),
  });
  updateModelBar();
  renderSitePermissionsUI();
}

async function saveConfigToStorage() {
  await chrome.storage.local.set({ [STORAGE_CONFIG_KEY]: state.config });
}

async function saveKeyForProvider(providerId, key) {
  const clean = String(key || "").trim();
  if (clean) {
    state.keys[providerId] = clean;
  } else {
    delete state.keys[providerId];
  }
  piController.setApiKey(providerId, clean);

  if (state.config.keyStorage === "local") {
    const existing = (await chrome.storage.local.get([STORAGE_KEYS_LOCAL]))[STORAGE_KEYS_LOCAL] || {};
    if (clean) existing[providerId] = clean;
    else delete existing[providerId];
    await chrome.storage.local.set({ [STORAGE_KEYS_LOCAL]: existing });
    if (chrome.storage.session) {
      await chrome.storage.session.remove([STORAGE_KEYS_SESSION]).catch(() => {});
    }
  } else {
    // Session-only storage: never persists to disk after Chrome closes
    if (chrome.storage.session) {
      const existing =
        (await chrome.storage.session.get([STORAGE_KEYS_SESSION]).catch(() => ({})))[STORAGE_KEYS_SESSION] || {};
      if (clean) existing[providerId] = clean;
      else delete existing[providerId];
      await chrome.storage.session.set({ [STORAGE_KEYS_SESSION]: existing }).catch(() => {});
    }
    await chrome.storage.local.remove([STORAGE_KEYS_LOCAL]);
  }
}

async function saveCredentialForProvider(providerId, credential) {
  if (credential) state.credentials[providerId] = credential;
  else delete state.credentials[providerId];

  if (state.config.keyStorage === "local") {
    const existing = (await chrome.storage.local.get([STORAGE_CREDS_LOCAL]))[STORAGE_CREDS_LOCAL] || {};
    if (credential) existing[providerId] = credential;
    else delete existing[providerId];
    await chrome.storage.local.set({ [STORAGE_CREDS_LOCAL]: existing });
    if (chrome.storage.session) {
      await chrome.storage.session.remove([STORAGE_CREDS_SESSION]).catch(() => {});
    }
  } else {
    if (chrome.storage.session) {
      const existing =
        (await chrome.storage.session.get([STORAGE_CREDS_SESSION]).catch(() => ({})))[
          STORAGE_CREDS_SESSION
        ] || {};
      if (credential) existing[providerId] = credential;
      else delete existing[providerId];
      await chrome.storage.session.set({ [STORAGE_CREDS_SESSION]: existing }).catch(() => {});
    }
    await chrome.storage.local.remove([STORAGE_CREDS_LOCAL]);
  }

  syncControllerKey(providerId);
}

async function wipeAllKeys() {
  state.keys = {};
  state.credentials = {};
  if (state.login) cancelSubscriptionLogin();
  for (const p of PROVIDER_CATALOG) {
    piController.setApiKey(p.id, "");
  }
  await chrome.storage.local.remove([STORAGE_KEYS_LOCAL, STORAGE_CREDS_LOCAL]);
  if (chrome.storage.session) {
    await chrome.storage.session.remove([STORAGE_KEYS_SESSION, STORAGE_CREDS_SESSION]).catch(() => {});
  }
  el.cfgApiKey.value = "";
  updateConfigUI();
  updateModelBar();
  renderEmptyStateIfNeeded();
  showToast("All API keys and subscription tokens cleared.", "success");
}

// Model Helpers
function resolveActiveModel() {
  if (state.config.provider === "custom") {
    return buildCustomModel(state.config.custom);
  }
  const exact = findBuiltinModel(state.config.provider, state.config.modelId);
  if (exact) return exact;
  const list = getModelsForProvider(state.config.provider);
  return list[0] || null;
}

function isModelConfiguredAndReady() {
  const providerMeta = getProviderMeta(state.config.provider);
  if (!providerMeta) return false;
  if (state.config.provider === "custom") {
    return Boolean(state.config.custom.baseUrl && state.config.custom.modelId);
  }
  return Boolean(
    piController.model &&
      (!providerMeta.requiresKey || getActiveApiKey(state.config.provider))
  );
}

function applyConfiguredModel({ silent = false } = {}) {
  try {
    const model = resolveActiveModel();
    if (model) {
      state.config.modelId = model.id;
      piController.setModel(model, state.config.thinkingLevel);
      state.config.thinkingLevel = piController.thinkingLevel;
    }
  } catch (err) {
    if (!silent) showToast(err.message, "error");
  }
  updateModelBar();
  updateConfigUI();
}

// Tab Navigation
function switchTab(tabName) {
  state.activeTab = tabName;
  for (const btn of el.tabButtons) {
    const active = btn.dataset.tab === tabName;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", String(active));
  }
  el.viewChat.classList.toggle("active", tabName === "chat");
  el.viewTools.classList.toggle("active", tabName === "tools");
  el.viewConfig.classList.toggle("active", tabName === "config");
}

// Background WebMCP Discovery & Execution
function getEnabledTools() {
  return state.tools.filter((t) => !state.disabledToolNames.has(t.name));
}

let retryInspectTimer = null;

async function inspectActiveTab({ spin = false, isRetry = false } = {}) {
  if (!isRetry) {
    clearTimeout(retryInspectTimer);
    retryInspectTimer = null;
  }
  if (spin) el.btnRefresh.classList.add("spinning");
  try {
    const res = await chrome.runtime.sendMessage({ type: "INSPECT_ACTIVE_TAB" });
    const prevOrigin = state.page?.origin || "";
    state.restricted = Boolean(res?.restricted);
    state.page = res?.page || { tabId: null, url: "", origin: "", title: "", discoverySource: "none" };
    state.tools = Array.isArray(res?.tools) ? res.tools : [];

    // Clear per-tab disabled tool overrides if navigating to a new origin
    if (prevOrigin && state.page.origin && prevOrigin !== state.page.origin) {
      state.disabledToolNames.clear();
      state.expandedTools.clear();
    }

    syncToolsToPi();
    renderPageStrip();
    renderToolsList();
    renderEmptyStateIfNeeded();
    updateModelBar();
    renderSitePermissionsUI();

    // Catch late-initializing SPAs / 3D WebMCP apps that register tools 1-2s after load
    if (!isRetry && !state.restricted && state.tools.length === 0 && state.page.tabId) {
      retryInspectTimer = setTimeout(() => {
        inspectActiveTab({ isRetry: true });
      }, 1500);
    }
  } catch (err) {
    el.pageOrigin.textContent = "Unable to inspect tab";
    el.pageDot.className = "status-dot warn";
    showToast(err?.message || "Failed to inspect active tab", "error");
  } finally {
    if (spin) setTimeout(() => el.btnRefresh.classList.remove("spinning"), 320);
  }
}

function syncToolsToPi() {
  piController.updateWebMcpContext(state.page, getEnabledTools());
}

async function executeToolViaBackground({ tabId, expectedOrigin, toolName, args, source }) {
  return chrome.runtime.sendMessage({
    type: "EXECUTE_WEBMCP_TOOL",
    tabId: tabId ?? state.page.tabId,
    expectedOrigin: expectedOrigin || state.page.origin,
    toolName,
    args: args || {},
    source: source || "",
  });
}

// UI Rendering: Top Context Strip & Model Bar
function renderPageStrip() {
  const total = state.tools.length;
  const enabled = getEnabledTools().length;

  let displayOrigin = state.page.origin || state.page.url || "No active tab";
  try {
    if (state.page.origin) {
      displayOrigin = new URL(state.page.origin).host;
    }
  } catch {
    // Keep raw origin
  }

  el.pageOrigin.textContent = state.restricted ? "Restricted Chrome page" : displayOrigin;
  el.pageOrigin.title = state.page.url || "";

  el.pageDot.className = `status-dot ${total > 0 ? "live" : state.restricted ? "warn" : "idle"}`;

  const source = state.page.discoverySource || "none";
  el.pageSourceBadge.textContent =
    source.includes("shim")
      ? "WebMCP shim"
      : source.includes("document.modelContext")
        ? "WebMCP native"
        : source.includes("window.")
          ? "WebMCP mirror"
          : source === "declarative-form"
            ? "HTML forms"
            : source === "restricted"
              ? "restricted"
              : "no WebMCP";
  el.pageSourceBadge.className = `micro-pill ${total > 0 ? "emerald" : "muted"}`;

  el.pageToolsPill.textContent =
    total === enabled ? `${total} tool${total === 1 ? "" : "s"}` : `${enabled}/${total} tools`;
  el.tabToolsCount.textContent = String(total);
}

function updateModelBar() {
  const ready = isModelConfiguredAndReady();
  const model = piController.model;
  el.modelPillDot.classList.toggle("ready", ready);
  el.tabConfigDot.classList.toggle("hidden", ready);

  if (model && ready) {
    const providerMeta = getProviderMeta(model.provider);
    el.modelPillText.textContent = `${providerMeta?.name || model.provider} · ${model.id}`;
  } else if (model) {
    const providerMeta = getProviderMeta(model.provider);
    el.modelPillText.textContent =
      getAuthMode(model.provider) === "subscription"
        ? `Sign in to ${providerMeta?.name || model.provider}…`
        : `Add key for ${model.provider}…`;
  } else {
    el.modelPillText.textContent = "Configure model…";
  }

  // Thinking level selectors
  const levels = model ? getSupportedThinkingLevels(model) : ["off"];
  const syncSelect = (selectEl, prefix = "") => {
    selectEl.textContent = "";
    for (const lvl of levels) {
      const opt = document.createElement("option");
      opt.value = lvl;
      opt.textContent = prefix ? `${prefix}${lvl}` : lvl;
      selectEl.appendChild(opt);
    }
    selectEl.value = levels.includes(state.config.thinkingLevel) ? state.config.thinkingLevel : levels[0];
    selectEl.disabled = levels.length <= 1;
  };
  syncSelect(el.quickThinking, "Think: ");
  syncSelect(el.cfgThinking, "");

  const cmMode = state.config.codemodeMode || "only";
  el.btnCodemodePill.textContent = cmMode === "only" ? "Code" : cmMode === "on" ? "Code+" : "Direct";
  el.btnCodemodePill.classList.toggle("active-mono", cmMode !== "off");
  el.btnCodemodePill.title =
    cmMode === "only"
      ? "Codemode ONLY — all WebMCP tools exposed via codemode JS sandbox (click to switch)"
      : cmMode === "on"
        ? "Codemode + Direct tools enabled (click to switch)"
        : "Direct tools only — codemode off (click to enable)";
  el.cfgCodemodeBadge.textContent = cmMode === "only" ? "ONLY" : cmMode === "on" ? "HYBRID" : "OFF";
  el.cfgCodemodeBadge.className = `micro-pill ${cmMode !== "off" ? "accent" : "muted"}`;

  const siteDanger = piController.isOriginDangerouslyAllowed(state.page?.origin);
  if (siteDanger) {
    el.btnPolicyPill.textContent = "ALLOW ALL (site)";
    el.btnPolicyPill.classList.add("danger-active");
    el.btnPolicyPill.title = `Dangerously allow all is active for ${state.page.origin} — click to manage`;
  } else if (state.config.approvalPolicy === "auto-allow") {
    el.btnPolicyPill.textContent = "ALLOW ALL";
    el.btnPolicyPill.classList.add("danger-active");
    el.btnPolicyPill.title = "Global always allow all mode is active — click to manage";
  } else {
    el.btnPolicyPill.textContent = POLICY_LABELS[state.config.approvalPolicy] || "Ask mutating";
    el.btnPolicyPill.classList.remove("danger-active");
    el.btnPolicyPill.title = "Tool approval security policy";
  }
  el.configReadyBadge.textContent = ready
    ? "Ready"
    : getAuthMode(state.config.provider) === "subscription"
      ? "Sign-in needed"
      : "Key needed";
  el.configReadyBadge.className = `micro-pill ${ready ? "emerald" : "amber"}`;
}

function formatHost(origin) {
  if (!origin) return "";
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
}

function renderSitePermissionsUI() {
  const origin = state.page?.origin || "";
  const host = formatHost(origin);
  const siteDanger = piController.isOriginDangerouslyAllowed(origin);

  el.cfgCurrentOrigin.textContent = host || "No active webpage";
  el.sitePermissionBox.classList.toggle("danger-active", siteDanger);
  el.cfgSiteStatus.textContent = !origin
    ? "Unavailable"
    : siteDanger
      ? "ALL ALLOWED"
      : "Prompting";
  el.cfgSiteStatus.className = `micro-pill ${siteDanger ? "rose" : "muted"}`;

  el.btnToggleSiteDanger.disabled = !origin || state.restricted;
  el.btnToggleSiteDanger.classList.toggle("active", siteDanger);
  el.btnToggleSiteDanger.textContent = !origin
    ? "Open a webpage to configure per-site rules"
    : siteDanger
      ? `Revoke dangerously allow all on ${host}`
      : `Dangerously allow all on ${host}`;

  const { alwaysAllowedTools, dangerouslyAllowedOrigins } = piController.getPersistentPermissions();
  const totalSaved = alwaysAllowedTools.length + dangerouslyAllowedOrigins.length;
  el.savedPermsCount.textContent = `${totalSaved} saved`;
  el.savedPermsList.textContent = "";

  if (totalSaved === 0) {
    const empty = document.createElement("div");
    empty.className = "field-meta";
    empty.textContent = "No permanent site or tool allow rules saved yet.";
    el.savedPermsList.appendChild(empty);
    return;
  }

  for (const allowedOrigin of dangerouslyAllowedOrigins) {
    const row = document.createElement("div");
    row.className = "saved-perm-row";

    const text = document.createElement("div");
    text.className = "saved-perm-text";
    const badge = document.createElement("span");
    badge.className = "micro-pill rose";
    badge.textContent = "ALL";
    const label = document.createElement("span");
    label.textContent = formatHost(allowedOrigin);
    label.title = allowedOrigin;
    text.append(badge, label);

    const revoke = document.createElement("button");
    revoke.type = "button";
    revoke.className = "saved-perm-revoke";
    revoke.textContent = "Revoke";
    revoke.addEventListener("click", async () => {
      piController.setOriginDangerouslyAllowed(allowedOrigin, false);
      await savePersistentPermissions();
      showToast(`Revoked dangerously allow all for ${formatHost(allowedOrigin)}.`, "success");
    });

    row.append(text, revoke);
    el.savedPermsList.appendChild(row);
  }

  for (const key of alwaysAllowedTools) {
    const [toolOrigin, toolName] = key.split("::");
    const row = document.createElement("div");
    row.className = "saved-perm-row";

    const text = document.createElement("div");
    text.className = "saved-perm-text";
    const badge = document.createElement("span");
    badge.className = "micro-pill accent";
    badge.textContent = "TOOL";
    const label = document.createElement("span");
    label.textContent = `${toolName} · ${formatHost(toolOrigin)}`;
    label.title = key;
    text.append(badge, label);

    const revoke = document.createElement("button");
    revoke.type = "button";
    revoke.className = "saved-perm-revoke";
    revoke.textContent = "Revoke";
    revoke.addEventListener("click", async () => {
      piController.removeAlwaysAllowedTool(key);
      await savePersistentPermissions();
      showToast(`Revoked always-allow for ${toolName}.`, "success");
    });

    row.append(text, revoke);
    el.savedPermsList.appendChild(row);
  }
}

// UI Rendering: Chat & Streaming
function scrollChatToBottom() {
  el.chatFeed.scrollTop = el.chatFeed.scrollHeight;
}

function renderEmptyStateIfNeeded() {
  if (state.hasUserSentMessage) return;
  el.chatFeed.textContent = "";

  const ready = isModelConfiguredAndReady();
  const enabledTools = getEnabledTools();

  const card = document.createElement("div");
  card.className = "empty-state";

  const eyebrow = document.createElement("div");
  eyebrow.className = "empty-eyebrow";
  eyebrow.textContent = ready ? "Pi Agent · Ready" : "Quick Setup";

  const title = document.createElement("h1");
  title.className = "empty-title";

  const desc = document.createElement("p");
  desc.className = "empty-desc";

  if (!ready) {
    title.textContent = "Configure your Pi model to start";
    desc.textContent =
      "Pi runs directly inside this Chrome extension with zero local server. Pick a provider and API key or sign in with a Claude, ChatGPT, or SuperGrok subscription in Config.";

    const cta = document.createElement("button");
    cta.type = "button";
    cta.className = "btn-primary";
    cta.textContent = "Configure Model & Credentials →";
    cta.addEventListener("click", () => switchTab("config"));

    card.append(eyebrow, title, desc, cta);
  } else if (enabledTools.length > 0) {
    let host = state.page.origin || "this page";
    try {
      host = new URL(state.page.origin).host;
    } catch {
      // keep raw
    }
    title.textContent = `Control ${host} with Pi`;
    desc.textContent = `${enabledTools.length} WebMCP tool${enabledTools.length === 1 ? "" : "s"} exposed from this page. Ask Pi in plain English — mutating actions honor your approval policy.`;

    const chips = document.createElement("div");
    chips.className = "prompt-chips";

    const readOnlyTool = enabledTools.find((t) => t.annotations?.readOnlyHint);
    const suggestions = [
      "Summarize what WebMCP tools this webpage exposes and what we can do.",
      readOnlyTool
        ? `Run ${readOnlyTool.name} and explain the current state.`
        : "Inspect the current state of this page using its read-only tools.",
    ];

    for (const text of suggestions) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "prompt-chip";
      btn.textContent = text;
      btn.addEventListener("click", () => {
        el.chatInput.value = text;
        submitUserPrompt();
      });
      chips.appendChild(btn);
    }

    card.append(eyebrow, title, desc, chips);
  } else {
    title.textContent = "No WebMCP tools detected on this tab";
    desc.textContent = state.restricted
      ? "Switch to any http:// or https:// webpage that registers WebMCP tools (e.g. your site on localhost:8080)."
      : "This page hasn't registered tools via document.modelContext or declarative <form toolname> yet. Reload the page after enabling this extension or open a WebMCP-enabled site.";

    const refreshBtn = document.createElement("button");
    refreshBtn.type = "button";
    refreshBtn.className = "btn-ghost";
    refreshBtn.textContent = "Re-scan Active Tab";
    refreshBtn.addEventListener("click", () => inspectActiveTab({ spin: true }));

    card.append(eyebrow, title, desc, refreshBtn);
  }

  el.chatFeed.appendChild(card);
}

function appendUserMessage(text) {
  if (!state.hasUserSentMessage) {
    state.hasUserSentMessage = true;
    el.chatFeed.textContent = "";
  }
  const bubble = document.createElement("div");
  bubble.className = "msg msg-user";
  bubble.textContent = text;
  el.chatFeed.appendChild(bubble);
  scrollChatToBottom();
}

function createAssistantTurnView() {
  const wrap = document.createElement("div");
  wrap.className = "msg msg-assistant";

  const head = document.createElement("div");
  head.className = "msg-assistant-head";

  const label = document.createElement("span");
  label.className = "msg-assistant-label";
  const glyph = document.createElement("span");
  glyph.className = "pi-glyph";
  glyph.textContent = "π";
  const modelText = document.createElement("span");
  modelText.textContent = piController.model?.id || "pi";
  label.append(glyph, modelText);

  const statusSpan = document.createElement("span");
  statusSpan.textContent = "thinking…";

  head.append(label, statusSpan);

  const thinkingDetails = document.createElement("details");
  thinkingDetails.className = "thinking-card hidden";
  const thinkingSummary = document.createElement("summary");
  thinkingSummary.textContent = "Reasoning trace";
  const thinkingContent = document.createElement("div");
  thinkingContent.className = "thinking-content";
  thinkingDetails.append(thinkingSummary, thinkingContent);

  const toolsContainer = document.createElement("div");
  toolsContainer.style.display = "flex";
  toolsContainer.style.flexDirection = "column";
  toolsContainer.style.gap = "7px";

  const body = document.createElement("div");
  body.className = "msg-assistant-body";

  const errorBox = document.createElement("div");
  errorBox.className = "msg-error hidden";

  const usageEl = document.createElement("div");
  usageEl.className = "msg-usage hidden";

  wrap.append(head, thinkingDetails, toolsContainer, body, errorBox, usageEl);
  el.chatFeed.appendChild(wrap);
  scrollChatToBottom();

  return {
    wrap,
    statusSpan,
    thinkingDetails,
    thinkingContent,
    toolsContainer,
    body,
    errorBox,
    usageEl,
    textBuffer: "",
    thinkingBuffer: "",
  };
}

function handleNestedToolEvent(nested) {
  const entry = state.toolCardMap.get(nested.parentToolCallId);
  if (!entry) return;
  if (!entry.nestedCalls) entry.nestedCalls = new Map();
  entry.nestedCalls.set(nested.callId, nested);
  renderToolCardBody(entry);
  scrollChatToBottom();
}

function renderToolCardBody(entry) {
  entry.bodyEl.textContent = "";
  const isCodemode = entry.isCodemode;

  if (isCodemode) {
    const codeLabel = document.createElement("div");
    codeLabel.className = "json-section-label";
    codeLabel.textContent = "JavaScript (MV3 Sandbox)";
    const codePre = document.createElement("pre");
    codePre.className = "json-pre";
    codePre.textContent = String(entry.args?.code || "");
    entry.bodyEl.append(codeLabel, codePre);

    const calls = entry.nestedCalls ? [...entry.nestedCalls.values()] : [];
    if (calls.length > 0) {
      const nestedLabel = document.createElement("div");
      nestedLabel.className = "json-section-label";
      nestedLabel.textContent = `WebMCP Calls (${calls.length})`;
      const list = document.createElement("div");
      list.className = "nested-calls-list";
      for (const c of calls) {
        const row = document.createElement("div");
        row.className = "nested-call-row";
        const nm = document.createElement("span");
        nm.className = "nested-call-name";
        nm.textContent = `tools.${c.toolName}()`;
        const meta = document.createElement("span");
        meta.className = `nested-call-meta ${c.status === "error" ? "err" : ""}`;
        meta.textContent =
          c.status === "running"
            ? "running…"
            : c.status === "error"
              ? `error${typeof c.durationMs === "number" ? ` · ${c.durationMs}ms` : ""}`
              : `ok${typeof c.durationMs === "number" ? ` · ${c.durationMs}ms` : ""}`;
        row.append(nm, meta);
        list.appendChild(row);
      }
      entry.bodyEl.append(nestedLabel, list);
    }
  } else {
    const argLabel = document.createElement("div");
    argLabel.className = "json-section-label";
    argLabel.textContent = "Arguments";
    const argPre = document.createElement("pre");
    argPre.className = "json-pre";
    argPre.textContent = JSON.stringify(entry.args || {}, null, 2);
    entry.bodyEl.append(argLabel, argPre);
  }

  if (entry.result !== undefined) {
    const resLabel = document.createElement("div");
    resLabel.className = "json-section-label";
    resLabel.textContent = entry.isError ? "Error" : "Output";
    const resPre = document.createElement("pre");
    resPre.className = "json-pre";
    resPre.textContent =
      typeof entry.result === "string" ? entry.result : JSON.stringify(entry.result, null, 2);
    entry.bodyEl.append(resLabel, resPre);
  }
}

function createOrUpdateToolCard(toolCallId, { toolName, args, status, result, isError, durationMs, nestedCalls }) {
  const turn = state.currentAssistantTurn || createAssistantTurnView();
  state.currentAssistantTurn = turn;
  const isCodemode = toolName === "codemode";

  let entry = state.toolCardMap.get(toolCallId);
  if (!entry) {
    const card = document.createElement("details");
    card.className = "tool-call-card running";
    if (isCodemode) card.open = true;

    const summary = document.createElement("summary");
    const left = document.createElement("div");
    left.className = "tool-call-left";

    const badge = document.createElement("span");
    badge.className = "micro-pill accent";
    badge.textContent = isCodemode ? "CODEMODE" : "WebMCP";

    const nameSpan = document.createElement("span");
    nameSpan.className = "tool-call-name";
    nameSpan.textContent = isCodemode ? "script" : toolName || "tool";

    left.append(badge, nameSpan);

    const statusEl = document.createElement("span");
    statusEl.className = "tool-call-status";
    statusEl.textContent = "running…";

    summary.append(left, statusEl);

    const bodyEl = document.createElement("div");
    bodyEl.className = "tool-call-body";

    card.append(summary, bodyEl);
    turn.toolsContainer.appendChild(card);
    entry = { card, nameSpan, statusEl, bodyEl, args: args || {}, isCodemode, nestedCalls: new Map() };
    state.toolCardMap.set(toolCallId, entry);
  }

  if (toolName && !entry.isCodemode) entry.nameSpan.textContent = toolName;
  if (args !== undefined) entry.args = args;
  if (result !== undefined) entry.result = result;
  if (isError !== undefined) entry.isError = isError;

  if (Array.isArray(nestedCalls) && nestedCalls.length > 0 && entry.nestedCalls.size === 0) {
    nestedCalls.forEach((nc, idx) => {
      entry.nestedCalls.set(`n_${idx}`, {
        callId: `n_${idx}`,
        toolName: nc.toolName,
        status: nc.ok ? "done" : "error",
        durationMs: nc.durationMs,
      });
    });
  }

  if (status === "done") {
    entry.card.className = `tool-call-card ${isError ? "error" : "done"}`;
    const msText = typeof durationMs === "number" ? ` · ${durationMs}ms` : "";
    const callCount = entry.isCodemode ? entry.nestedCalls?.size || 0 : 0;
    const callSuffix = entry.isCodemode && callCount > 0 ? `${callCount} call${callCount === 1 ? "" : "s"}` : isError ? "failed" : "ok";
    entry.statusEl.textContent = `${callSuffix}${msText}`;
  } else if (status === "running") {
    entry.card.className = "tool-call-card running";
    entry.statusEl.textContent = "running…";
  }

  renderToolCardBody(entry);
  scrollChatToBottom();
}

/**
 * Inline Human-in-the-Loop Security Approval Card rendered directly in the Chat stream.
 */
function requestInlineApproval({ toolName, origin, annotations, args, signal }) {
  return new Promise((resolve) => {
    const turn = state.currentAssistantTurn || createAssistantTurnView();
    state.currentAssistantTurn = turn;

    const card = document.createElement("div");
    card.className = "approval-card";

    const head = document.createElement("div");
    head.className = "approval-head";

    const title = document.createElement("div");
    title.className = "approval-title";
    title.textContent = `Approve WebMCP call: ${toolName}`;

    const originEl = document.createElement("span");
    originEl.className = "approval-origin";
    try {
      originEl.textContent = origin ? new URL(origin).host : "active tab";
    } catch {
      originEl.textContent = origin || "active tab";
    }

    head.append(title, originEl);

    const pills = document.createElement("div");
    pills.style.display = "flex";
    pills.style.gap = "5px";
    pills.style.flexWrap = "wrap";
    if (annotations?.consequentialHint || annotations?.destructiveHint) {
      const p = document.createElement("span");
      p.className = "micro-pill rose";
      p.textContent = "consequential";
      pills.appendChild(p);
    } else if (!annotations?.readOnlyHint) {
      const p = document.createElement("span");
      p.className = "micro-pill amber";
      p.textContent = "mutating / unannotated";
      pills.appendChild(p);
    }

    const argPre = document.createElement("pre");
    argPre.className = "json-pre";
    argPre.textContent = JSON.stringify(args || {}, null, 2);

    const actions = document.createElement("div");
    actions.className = "approval-actions";

    let settled = false;
    const finish = (decision, labelText) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      actions.textContent = "";
      const note = document.createElement("span");
      note.className = `micro-pill ${decision === "deny" ? "rose" : "emerald"}`;
      note.textContent = labelText;
      actions.appendChild(note);
      setComposerStreamingState(piController.isStreaming);
      resolve(decision);
    };

    const onAbort = () => finish("deny", "Cancelled");
    signal?.addEventListener("abort", onAbort, { once: true });

    const hostLabel = formatHost(origin) || "this site";

    const btnOnce = document.createElement("button");
    btnOnce.type = "button";
    btnOnce.className = "btn-approve sm";
    btnOnce.textContent = "Approve once";
    btnOnce.addEventListener("click", () => finish("allow-once", "Approved once"));

    const btnAlwaysTool = document.createElement("button");
    btnAlwaysTool.type = "button";
    btnAlwaysTool.className = "btn-ghost sm";
    btnAlwaysTool.textContent = "Always allow tool";
    btnAlwaysTool.addEventListener("click", async () => {
      piController.addAlwaysAllowedTool(origin, toolName);
      await savePersistentPermissions();
      finish("always-allow-tool", `Always allowed "${toolName}" on ${hostLabel}`);
    });

    const btnSession = document.createElement("button");
    btnSession.type = "button";
    btnSession.className = "btn-ghost sm";
    btnSession.textContent = "Allow session";
    btnSession.addEventListener("click", () => finish("allow-session", "Allowed for session"));

    const btnDangerSite = document.createElement("button");
    btnDangerSite.type = "button";
    btnDangerSite.className = "btn-danger-outline sm";
    btnDangerSite.textContent = `Dangerously allow all on ${hostLabel}`;
    btnDangerSite.addEventListener("click", async () => {
      piController.setOriginDangerouslyAllowed(origin, true);
      await savePersistentPermissions();
      finish("dangerously-allow-origin", `Dangerously allowing all tools on ${hostLabel}`);
    });

    const btnDeny = document.createElement("button");
    btnDeny.type = "button";
    btnDeny.className = "btn-ghost danger sm";
    btnDeny.textContent = "Deny";
    btnDeny.addEventListener("click", () => finish("deny", "Denied by user"));

    actions.append(btnOnce, btnAlwaysTool, btnSession, btnDangerSite, btnDeny);
    card.append(head, pills, argPre, actions);
    turn.toolsContainer.appendChild(card);

    el.composerStatus.textContent = `Waiting for your approval on "${toolName}"…`;
    scrollChatToBottom();
  });
}

function setComposerStreamingState(streaming) {
  el.btnSend.classList.toggle("streaming", streaming);
  el.iconSend.classList.toggle("hidden", streaming);
  el.iconStop.classList.toggle("hidden", !streaming);
  el.btnSend.title = streaming ? "Stop generation" : "Send prompt (Enter)";
  el.composerStatus.textContent = streaming
    ? `Pi streaming (${piController.model?.id || "model"})…`
    : "Ready · in-browser Pi agent";
}

function handleAgentEvent(event) {
  if (!event || !event.type) return;

  switch (event.type) {
    case "agent_start": {
      setComposerStreamingState(true);
      break;
    }

    case "message_start": {
      if (event.message?.role === "assistant") {
        state.currentAssistantTurn = createAssistantTurnView();
      }
      break;
    }

    case "message_update": {
      const turn = state.currentAssistantTurn;
      const ae = event.assistantMessageEvent;
      if (!turn || !ae) break;

      if (ae.type === "thinking_start") {
        turn.thinkingDetails.classList.remove("hidden");
        turn.thinkingDetails.open = true;
        turn.statusSpan.textContent = "reasoning…";
      } else if (ae.type === "thinking_delta") {
        turn.thinkingDetails.classList.remove("hidden");
        turn.thinkingBuffer += ae.delta || "";
        turn.thinkingContent.textContent = turn.thinkingBuffer;
        scrollChatToBottom();
      } else if (ae.type === "thinking_end") {
        if (typeof ae.content === "string") {
          turn.thinkingBuffer = ae.content;
          turn.thinkingContent.textContent = turn.thinkingBuffer;
        }
        turn.thinkingDetails.open = false;
      } else if (ae.type === "text_delta") {
        turn.statusSpan.textContent = "streaming…";
        turn.textBuffer += ae.delta || "";
        renderSafeMarkdown(turn.body, turn.textBuffer);
        scrollChatToBottom();
      } else if (ae.type === "text_end") {
        if (typeof ae.content === "string") {
          turn.textBuffer = ae.content;
          renderSafeMarkdown(turn.body, turn.textBuffer);
        }
      }
      break;
    }

    case "message_end": {
      const msg = event.message;
      const turn = state.currentAssistantTurn;
      if (!turn || msg?.role !== "assistant") break;

      const textParts = Array.isArray(msg.content)
        ? msg.content.filter((c) => c?.type === "text").map((c) => c.text)
        : [];
      if (textParts.length > 0) {
        turn.textBuffer = textParts.join("\n");
        renderSafeMarkdown(turn.body, turn.textBuffer);
      }

      if (msg.stopReason === "error" && msg.errorMessage) {
        turn.errorBox.textContent = msg.errorMessage;
        turn.errorBox.classList.remove("hidden");
        turn.statusSpan.textContent = "error";
      } else if (msg.stopReason === "aborted") {
        turn.statusSpan.textContent = "stopped";
      } else {
        turn.statusSpan.textContent = "done";
      }

      if (msg.usage && msg.usage.totalTokens > 0) {
        const costStr =
          msg.usage.cost?.total > 0 ? ` · $${msg.usage.cost.total.toFixed(4)}` : "";
        turn.usageEl.textContent = `${msg.usage.input || 0} in · ${msg.usage.output || 0} out${costStr}`;
        turn.usageEl.classList.remove("hidden");
      }
      scrollChatToBottom();
      break;
    }

    case "tool_execution_start": {
      const meta = piController.activeToolMap.get(event.toolName);
      createOrUpdateToolCard(event.toolCallId, {
        toolName: meta?.name || event.toolName,
        args: event.args,
        status: "running",
      });
      if (state.currentAssistantTurn) {
        state.currentAssistantTurn.statusSpan.textContent = `calling ${meta?.name || event.toolName}…`;
      }
      break;
    }

    case "tool_execution_end": {
      const meta = piController.activeToolMap.get(event.toolName);
      const details = event.result?.details || {};
      const displayResult =
        details.rawResult !== undefined
          ? details.rawResult
          : event.result?.content?.[0]?.text ?? event.result;

      createOrUpdateToolCard(event.toolCallId, {
        toolName: details.isCodemode ? "codemode" : details.rawToolName || meta?.name || event.toolName,
        status: "done",
        result: displayResult,
        isError: Boolean(event.isError || details.isError),
        durationMs: details.durationMs,
        nestedCalls: details.nestedCalls,
      });
      break;
    }

    case "agent_end": {
      setComposerStreamingState(false);
      state.currentAssistantTurn = null;
      break;
    }
  }
}

async function submitUserPrompt() {
  if (piController.isStreaming) {
    piController.abort();
    setComposerStreamingState(false);
    return;
  }

  const text = el.chatInput.value.trim();
  if (!text) return;

  if (!isModelConfiguredAndReady()) {
    showToast(
      getAuthMode(state.config.provider) === "subscription"
        ? "Sign in to your subscription account in Config first."
        : "Configure a provider and API key in Config first.",
      "error"
    );
    switchTab("config");
    return;
  }

  if (!(await ensureFreshActiveCredential())) {
    switchTab("config");
    return;
  }

  el.chatInput.value = "";
  autoGrowTextarea();
  appendUserMessage(text);

  try {
    setComposerStreamingState(true);
    await piController.prompt(text);
  } catch (err) {
    setComposerStreamingState(false);
    const turn = state.currentAssistantTurn || createAssistantTurnView();
    turn.errorBox.textContent = err?.message || String(err);
    turn.errorBox.classList.remove("hidden");
    turn.statusSpan.textContent = "error";
    state.currentAssistantTurn = null;
    scrollChatToBottom();
  }
}

// UI Rendering: Tools Inspector Tab
function buildDefaultArgsFromSchema(schema) {
  const props = schema?.properties;
  if (!props || typeof props !== "object") return {};
  const sample = {};
  const required = new Set(Array.isArray(schema.required) ? schema.required : []);
  for (const [key, def] of Object.entries(props)) {
    if (!required.has(key) && Object.keys(props).length > 4) continue;
    if (def?.default !== undefined) sample[key] = def.default;
    else if (Array.isArray(def?.enum) && def.enum.length > 0) sample[key] = def.enum[0];
    else if (def?.type === "number" || def?.type === "integer") sample[key] = 0;
    else if (def?.type === "boolean") sample[key] = false;
    else if (def?.type === "array") sample[key] = [];
    else if (def?.type === "object") sample[key] = {};
    else sample[key] = "";
  }
  return sample;
}

function renderToolsList() {
  const total = state.tools.length;
  const enabledCount = getEnabledTools().length;
  const q = state.toolSearchQuery.trim().toLowerCase();

  const filtered = q
    ? state.tools.filter(
        (t) =>
          t.name.toLowerCase().includes(q) ||
          (t.description || "").toLowerCase().includes(q)
      )
    : state.tools;

  el.toolsSummary.textContent =
    total === 0
      ? "No WebMCP tools discovered on the active tab."
      : `Exposing ${enabledCount} of ${total} WebMCP tool${total === 1 ? "" : "s"} to Pi (${state.page.discoverySource}).`;

  el.toolsList.textContent = "";

  if (filtered.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    const p = document.createElement("p");
    p.className = "empty-desc";
    p.textContent =
      total === 0
        ? "Open any webpage with WebMCP (such as your local site on localhost:8080) and click Refresh."
        : `No tools match "${state.toolSearchQuery}".`;
    empty.appendChild(p);
    el.toolsList.appendChild(empty);
    return;
  }

  for (const tool of filtered) {
    const isEnabled = !state.disabledToolNames.has(tool.name);
    const isExpanded = state.expandedTools.has(tool.name);

    const card = document.createElement("div");
    card.className = `tool-item ${isEnabled ? "" : "disabled-tool"} ${isExpanded ? "expanded" : ""}`;

    const head = document.createElement("div");
    head.className = "tool-item-head";

    const info = document.createElement("div");
    info.className = "tool-item-info";

    const titleRow = document.createElement("div");
    titleRow.className = "tool-item-title-row";

    const nameEl = document.createElement("span");
    nameEl.className = "tool-item-name";
    nameEl.textContent = tool.name;
    titleRow.appendChild(nameEl);

    const ann = tool.annotations || {};
    if (ann.readOnlyHint) {
      const b = document.createElement("span");
      b.className = "micro-pill emerald";
      b.textContent = "read-only";
      titleRow.appendChild(b);
    } else if (ann.consequentialHint || ann.destructiveHint) {
      const b = document.createElement("span");
      b.className = "micro-pill rose";
      b.textContent = "mutating";
      titleRow.appendChild(b);
    }

    if (tool.source === "declarative-form") {
      const b = document.createElement("span");
      b.className = "micro-pill muted";
      b.textContent = "form";
      titleRow.appendChild(b);
    }

    const descEl = document.createElement("div");
    descEl.className = "tool-item-desc";
    descEl.textContent = tool.description || "No description provided.";

    info.append(titleRow, descEl);

    // Expose toggle switch
    const toggleLabel = document.createElement("label");
    toggleLabel.className = "switch";
    toggleLabel.title = isEnabled ? "Exposed to Pi (click to pause)" : "Paused (click to expose to Pi)";
    toggleLabel.addEventListener("click", (e) => e.stopPropagation());

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = isEnabled;
    checkbox.addEventListener("change", () => {
      if (checkbox.checked) state.disabledToolNames.delete(tool.name);
      else state.disabledToolNames.add(tool.name);
      syncToolsToPi();
      renderPageStrip();
      renderToolsList();
    });

    const slider = document.createElement("span");
    slider.className = "switch-slider";
    toggleLabel.append(checkbox, slider);

    head.append(info, toggleLabel);
    head.addEventListener("click", () => {
      if (state.expandedTools.has(tool.name)) state.expandedTools.delete(tool.name);
      else state.expandedTools.add(tool.name);
      renderToolsList();
    });

    card.appendChild(head);

    if (isExpanded) {
      const details = document.createElement("div");
      details.className = "tool-item-details";

      const schemaLabel = document.createElement("div");
      schemaLabel.className = "json-section-label";
      schemaLabel.textContent = "Input Schema";

      const schemaPre = document.createElement("pre");
      schemaPre.className = "json-pre";
      schemaPre.textContent = JSON.stringify(tool.inputSchema || { type: "object", properties: {} }, null, 2);

      const runnerLabel = document.createElement("div");
      runnerLabel.className = "json-section-label";
      runnerLabel.textContent = "Manual Test Runner";

      const argsInput = document.createElement("textarea");
      argsInput.className = "tool-runner-textarea";
      argsInput.value = JSON.stringify(buildDefaultArgsFromSchema(tool.inputSchema), null, 2);

      const runnerActions = document.createElement("div");
      runnerActions.className = "tool-runner-actions";

      const runBtn = document.createElement("button");
      runBtn.type = "button";
      runBtn.className = "btn-primary sm";
      runBtn.textContent = "Run on Page";

      const runMeta = document.createElement("span");
      runMeta.className = "field-meta";

      const resultPre = document.createElement("pre");
      resultPre.className = "json-pre hidden";

      runBtn.addEventListener("click", async () => {
        let parsedArgs;
        try {
          parsedArgs = argsInput.value.trim() ? JSON.parse(argsInput.value) : {};
        } catch (err) {
          showToast(`Invalid JSON arguments: ${err.message}`, "error");
          return;
        }
        runBtn.disabled = true;
        runMeta.textContent = "Executing…";
        const t0 = performance.now();
        const res = await executeToolViaBackground({
          tabId: state.page.tabId,
          expectedOrigin: state.page.origin,
          toolName: tool.name,
          args: parsedArgs,
          source: tool.source,
        });
        const ms = Math.round(performance.now() - t0);
        runBtn.disabled = false;
        runMeta.textContent = res?.ok ? `OK · ${ms}ms` : `Error · ${ms}ms`;
        resultPre.textContent = JSON.stringify(res?.ok ? res.result : { error: res?.error }, null, 2);
        resultPre.classList.remove("hidden");
      });

      runnerActions.append(runBtn, runMeta);
      details.append(schemaLabel, schemaPre, runnerLabel, argsInput, runnerActions, resultPre);
      card.appendChild(details);
    }

    el.toolsList.appendChild(card);
  }
}

// UI Rendering: Config Tab
function populateProviderSelect() {
  el.cfgProvider.textContent = "";
  for (const p of PROVIDER_CATALOG) {
    const opt = document.createElement("option");
    opt.value = p.id;
    const suffix = p.models.length > 0 ? ` (${p.models.length})` : "";
    opt.textContent = `${p.name}${suffix}`;
    el.cfgProvider.appendChild(opt);
  }
}

function populateModelSelectForProvider(providerId, filterText = "") {
  const models = getModelsForProvider(providerId);
  const q = filterText.trim().toLowerCase();
  const filtered = q
    ? models.filter(
        (m) =>
          m.id.toLowerCase().includes(q) ||
          (m.name || "").toLowerCase().includes(q)
      )
    : models;

  el.cfgModelCount.textContent = `${filtered.length} of ${models.length} models`;
  el.cfgModel.textContent = "";

  for (const m of filtered) {
    const opt = document.createElement("option");
    opt.value = m.id;
    const ctx = m.contextWindow ? ` · ${Math.round(m.contextWindow / 1000)}k` : "";
    const reason = m.reasoning ? " · reasoning" : "";
    opt.textContent = `${m.id}${ctx}${reason}`;
    el.cfgModel.appendChild(opt);
  }

  if (filtered.some((m) => m.id === state.config.modelId)) {
    el.cfgModel.value = state.config.modelId;
  } else if (filtered[0]) {
    el.cfgModel.value = filtered[0].id;
  }
}

function updateConfigUI() {
  const providerId = state.config.provider;
  const providerMeta = getProviderMeta(providerId);
  const isCustom = providerId === "custom";
  const subscriptionMeta = getSubscriptionMeta(providerId);
  const supportsSubscription = Boolean(subscriptionMeta) && !isCustom;
  const authMode = getAuthMode(providerId);

  el.cfgProvider.value = providerId;
  el.builtinModelFields.classList.toggle("hidden", isCustom);
  el.customModelFields.classList.toggle("hidden", !isCustom);

  if (!isCustom) {
    populateModelSelectForProvider(providerId, el.cfgModelFilter.value);
  } else {
    el.cfgCustomUrl.value = state.config.custom.baseUrl || "http://localhost:11434/v1";
    el.cfgCustomApi.value = state.config.custom.api || "openai-completions";
    el.cfgCustomModelId.value = state.config.custom.modelId || "";
    el.cfgCustomReasoning.checked = Boolean(state.config.custom.reasoning);
  }

  el.authModeFields.classList.toggle("hidden", !supportsSubscription);
  el.subscriptionFields.classList.toggle("hidden", !supportsSubscription || authMode !== "subscription");
  el.apiKeyFields.classList.toggle("hidden", supportsSubscription && authMode === "subscription");

  if (supportsSubscription) {
    el.cfgSubHelp.textContent = subscriptionMeta.help;
    el.btnSubSignin.textContent = `Sign in with ${subscriptionMeta.loginLabel}`;
    const credential = state.credentials[providerId];
    const signedIn = Boolean(credential);
    el.btnSubSignout.classList.toggle("hidden", !signedIn);
    el.btnSubSignin.classList.toggle("hidden", signedIn);
    if (signedIn) {
      const account = credential.account ? `${credential.account} · ` : "";
      el.cfgSubStatus.textContent = isCredentialFresh(credential)
        ? `Signed in · ${account}refreshes automatically`
        : `Signed in · ${account}refresh on next message`;
      el.cfgSubStatus.className = "field-meta emerald-text";
    } else {
      el.cfgSubStatus.textContent = "Not signed in";
      el.cfgSubStatus.className = "field-meta";
    }
    for (const radio of document.querySelectorAll('input[name="auth-mode"]')) {
      radio.checked = radio.value === authMode;
    }
    if (state.login) {
      el.btnSubSignin.disabled = true;
      el.btnSubSignout.disabled = true;
    } else {
      el.btnSubSignin.disabled = false;
      el.btnSubSignout.disabled = false;
    }
  }

  el.cfgApiKey.placeholder = providerMeta?.keyPlaceholder || "Enter API key…";
  const hasStoredKey = Boolean(state.keys[providerId]);
  el.cfgApiKey.value = state.keys[providerId] || "";
  el.cfgKeyStatus.textContent = hasStoredKey
    ? state.config.keyStorage === "local"
      ? "Stored locally"
      : "In session memory"
    : providerMeta?.requiresKey
      ? "Required"
      : "Optional";

  el.cfgKeyStorage.value = state.config.keyStorage;

  const radios = document.querySelectorAll('input[name="approval-policy"]');
  for (const r of radios) {
    r.checked = r.value === state.config.approvalPolicy;
  }

  const cmRadios = document.querySelectorAll('input[name="codemode-mode"]');
  for (const r of cmRadios) {
    r.checked = r.value === (state.config.codemodeMode || "only");
  }
}

async function openExternalUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    showToast("The provider returned an invalid sign-in URL.", "error");
    return;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    showToast("Refusing to open a non-web sign-in URL.", "error");
    return;
  }
  await chrome.tabs.create({ url: parsed.href });
}

function showSubscriptionLoginBox({ instructions, inputLabel, inputPlaceholder, submitLabel, showInput = true }) {
  el.subLoginBox.classList.remove("hidden");
  el.subLoginInstructions.textContent = instructions || "";
  el.subCodeInputWrap.classList.toggle("hidden", !showInput);
  el.btnSubSubmit.classList.toggle("hidden", !showInput);
  el.subCodeLabel.textContent = inputLabel || "Authorization code";
  el.subCodeInput.placeholder = inputPlaceholder || "";
  el.subCodeInput.value = "";
  el.btnSubSubmit.textContent = submitLabel || "Complete sign-in";
  el.btnSubSubmit.disabled = false;
  el.btnSubOpen.classList.remove("hidden");
  el.subDeviceCodeWrap.classList.add("hidden");
  el.subDeviceCode.textContent = "";
}

function hideSubscriptionLoginBox() {
  el.subLoginBox.classList.add("hidden");
  el.subLoginInstructions.textContent = "";
  el.subCodeInput.value = "";
  el.subDeviceCode.textContent = "";
  el.subDeviceCodeWrap.classList.add("hidden");
  el.btnSubOpen.classList.add("hidden");
}

function cancelSubscriptionLogin() {
  if (state.login?.flow) state.login.flow.cancel();
  state.login = null;
  hideSubscriptionLoginBox();
  updateConfigUI();
  updateModelBar();
}

async function handleSubscriptionSignIn(providerId) {
  if (state.login) return;
  const meta = getSubscriptionMeta(providerId);
  if (!meta) return;

  state.login = { providerId, flow: null, url: "" };
  updateConfigUI();
  showSubscriptionLoginBox({
    instructions: `Starting secure sign-in with ${meta.loginLabel}…`,
    inputLabel: "Authorization code",
    inputPlaceholder: "",
    submitLabel: "Complete sign-in",
    showInput: false,
  });

  const entry = state.login;
  const flow = startSubscriptionLogin(providerId, {
    getDeviceId: () => state.config.deviceId,
    onDeviceId: (deviceId) => {
      persistDeviceId(deviceId).catch(() => {});
    },
    onAuth: (info) => {
      entry.url = info.url;
      el.subLoginInstructions.textContent = info.instructions;
      el.subCodeInputWrap.classList.remove("hidden");
      el.btnSubSubmit.classList.remove("hidden");
      el.subCodeLabel.textContent = info.inputLabel || "Authorization code";
      el.subCodeInput.placeholder = info.inputPlaceholder || "";
      el.subCodeInput.value = "";
      el.btnSubSubmit.textContent = info.submitLabel || "Complete sign-in";
      el.btnSubSubmit.disabled = false;
      el.btnSubOpen.classList.remove("hidden");
      openExternalUrl(info.url).catch(() => {
        showToast("Could not open the sign-in tab. Use “Open sign-in page”.", "error");
      });
    },
    onDeviceCode: (info) => {
      entry.url = info.verificationUriComplete || info.verificationUri;
      el.subLoginInstructions.textContent =
        `Open the sign-in page and enter this code, or approve the device if it is already filled in: ${info.userCode}. This panel will finish automatically.`;
      el.subDeviceCode.textContent = info.userCode;
      el.subDeviceCodeWrap.classList.remove("hidden");
      el.subCodeInputWrap.classList.add("hidden");
      el.btnSubSubmit.classList.add("hidden");
      el.btnSubOpen.classList.remove("hidden");
      openExternalUrl(entry.url).catch(() => {
        showToast("Could not open the sign-in tab. Use “Open sign-in page”.", "error");
      });
    },
    onProgress: (message) => {
      el.subLoginInstructions.textContent = message;
    },
  });
  entry.flow = flow;

  try {
    const credential = await flow.promise;
    if (state.login !== entry) return;
    state.login = null;
    await saveCredentialForProvider(providerId, credential);
    state.config.auth[providerId] = "subscription";
    await saveConfigToStorage();
    syncControllerKey(providerId);
    applyConfiguredModel({ silent: true });
    hideSubscriptionLoginBox();
    updateConfigUI();
    updateModelBar();
    renderEmptyStateIfNeeded();
    showToast(`Signed in with ${meta.label}.`, "success");
  } catch (err) {
    if (state.login !== entry) return;
    state.login = null;
    const message = err?.message || String(err);
    el.subLoginInstructions.textContent = message.includes("cancelled")
      ? "Sign-in cancelled."
      : `Sign-in failed: ${message}`;
    el.subCodeInputWrap.classList.add("hidden");
    el.btnSubSubmit.classList.add("hidden");
    el.subDeviceCodeWrap.classList.add("hidden");
    el.btnSubOpen.classList.add("hidden");
    updateConfigUI();
    updateModelBar();
    showToast(message.includes("cancelled") ? "Sign-in cancelled." : message, message.includes("cancelled") ? "info" : "error");
  }
}

async function ensureFreshActiveCredential() {
  const providerId = state.config.provider;
  if (getAuthMode(providerId) !== "subscription") return true;
  const credential = state.credentials[providerId];
  if (!credential) return false;
  if (isCredentialFresh(credential)) return true;

  showToast("Refreshing subscription token…", "info");
  try {
    const fresh = await refreshSubscriptionCredential(providerId, credential);
    await saveCredentialForProvider(providerId, fresh);
    updateConfigUI();
    updateModelBar();
    return true;
  } catch (err) {
    showToast(`Could not refresh subscription sign-in: ${err.message}`, "error");
    return false;
  }
}

function autoGrowTextarea() {
  el.chatInput.style.height = "auto";
  el.chatInput.style.height = `${Math.min(el.chatInput.scrollHeight, 120)}px`;
}

// Event Listeners
function wireEvents() {
  for (const btn of el.tabButtons) {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  }

  el.btnRefresh.addEventListener("click", () => inspectActiveTab({ spin: true }));
  el.pageToolsPill.addEventListener("click", () => switchTab("tools"));
  el.btnModelPill.addEventListener("click", () => switchTab("config"));
  el.btnPolicyPill.addEventListener("click", () => switchTab("config"));
  el.btnCodemodePill.addEventListener("click", async () => {
    const order = ["only", "on", "off"];
    const cur = state.config.codemodeMode || "only";
    const next = order[(order.indexOf(cur) + 1) % order.length];
    state.config.codemodeMode = next;
    piController.setCodemodeMode(next);
    await saveConfigToStorage();
    updateModelBar();
    updateConfigUI();
    showToast(
      next === "only"
        ? "Codemode ONLY — all WebMCP tools exposed through codemode."
        : next === "on"
          ? "Codemode + Direct tools enabled."
          : "Codemode disabled (Direct WebMCP tools only).",
      "info"
    );
  });

  el.btnNewChat.addEventListener("click", () => {
    piController.resetSession();
    state.hasUserSentMessage = false;
    state.currentAssistantTurn = null;
    state.toolCardMap.clear();
    renderEmptyStateIfNeeded();
    showToast("Started a fresh conversation.", "success");
  });

  el.chatForm.addEventListener("submit", (e) => {
    e.preventDefault();
    submitUserPrompt();
  });

  el.chatInput.addEventListener("input", autoGrowTextarea);
  el.chatInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      submitUserPrompt();
    }
  });

  el.quickThinking.addEventListener("change", async () => {
    state.config.thinkingLevel = el.quickThinking.value;
    piController.setThinkingLevel(state.config.thinkingLevel);
    await saveConfigToStorage();
    updateModelBar();
  });

  // Tools Tab Controls
  el.toolsSearch.addEventListener("input", () => {
    state.toolSearchQuery = el.toolsSearch.value;
    renderToolsList();
  });

  el.btnToolsAll.addEventListener("click", () => {
    state.disabledToolNames.clear();
    syncToolsToPi();
    renderPageStrip();
    renderToolsList();
    showToast("All discovered WebMCP tools exposed to Pi.", "success");
  });

  el.btnToolsNone.addEventListener("click", () => {
    for (const t of state.tools) state.disabledToolNames.add(t.name);
    syncToolsToPi();
    renderPageStrip();
    renderToolsList();
    showToast("Paused all WebMCP tools on this tab.", "info");
  });

  // Config Tab Controls
  for (const radio of document.querySelectorAll('input[name="auth-mode"]')) {
    radio.addEventListener("change", async () => {
      if (!radio.checked) return;
      if (state.login) cancelSubscriptionLogin();
      const providerId = state.config.provider;
      state.config.auth[providerId] = radio.value;
      syncControllerKey(providerId);
      await saveConfigToStorage();
      updateConfigUI();
      updateModelBar();
      renderEmptyStateIfNeeded();
    });
  }

  el.btnSubSignin.addEventListener("click", () => {
    handleSubscriptionSignIn(state.config.provider);
  });

  el.btnSubSignout.addEventListener("click", async () => {
    const providerId = state.config.provider;
    if (state.login) cancelSubscriptionLogin();
    await saveCredentialForProvider(providerId, null);
    state.config.auth[providerId] = "api_key";
    await saveConfigToStorage();
    applyConfiguredModel({ silent: true });
    updateConfigUI();
    updateModelBar();
    renderEmptyStateIfNeeded();
    showToast("Signed out of subscription account.", "success");
  });

  el.btnSubCancel.addEventListener("click", () => cancelSubscriptionLogin());

  el.btnSubOpen.addEventListener("click", () => {
    if (state.login?.url) openExternalUrl(state.login.url);
  });

  el.btnSubSubmit.addEventListener("click", () => {
    if (!state.login?.flow) return;
    const value = el.subCodeInput.value.trim();
    if (!value) {
      showToast("Paste the code or callback URL first.", "error");
      return;
    }
    el.btnSubSubmit.disabled = true;
    if (!state.login.flow.submit(value)) {
      el.btnSubSubmit.disabled = false;
      showToast("This sign-in step is no longer waiting for input.", "error");
    }
  });

  el.subCodeInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      el.btnSubSubmit.click();
    }
  });

  el.btnCopySubCode.addEventListener("click", async () => {
    const code = el.subDeviceCode.textContent.trim();
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
      showToast("Device code copied.", "success");
    } catch {
      showToast("Could not copy the code — select it manually.", "error");
    }
  });

  el.cfgProvider.addEventListener("change", () => {
    if (state.login) cancelSubscriptionLogin();
    state.config.provider = el.cfgProvider.value;
    el.cfgModelFilter.value = "";
    if (state.config.provider !== "custom") {
      const list = getModelsForProvider(state.config.provider);
      state.config.modelId = list[0]?.id || "";
    }
    updateConfigUI();
  });

  el.cfgModelFilter.addEventListener("input", () => {
    populateModelSelectForProvider(state.config.provider, el.cfgModelFilter.value);
  });

  el.btnToggleKey.addEventListener("click", () => {
    const masked = el.cfgApiKey.type === "password";
    el.cfgApiKey.type = masked ? "text" : "password";
    el.btnToggleKey.textContent = masked ? "Hide" : "Show";
  });

  el.btnSaveConfig.addEventListener("click", async () => {
    const provider = el.cfgProvider.value;
    state.config.provider = provider;
    state.config.keyStorage = el.cfgKeyStorage.value;
    state.config.thinkingLevel = el.cfgThinking.value;

    if (provider === "custom") {
      state.config.custom = {
        baseUrl: el.cfgCustomUrl.value.trim(),
        api: el.cfgCustomApi.value,
        modelId: el.cfgCustomModelId.value.trim(),
        reasoning: el.cfgCustomReasoning.checked,
      };
      try {
        buildCustomModel(state.config.custom);
      } catch (err) {
        showToast(err.message, "error");
        return;
      }
    } else {
      state.config.modelId = el.cfgModel.value;
    }

    if (getAuthMode(provider) === "subscription") {
      if (!state.credentials[provider]) {
        showToast("Sign in to your subscription account before activating this model.", "error");
        return;
      }
    } else {
      await saveKeyForProvider(provider, el.cfgApiKey.value);
    }
    await saveConfigToStorage();
    applyConfiguredModel();
    renderEmptyStateIfNeeded();

    if (isModelConfiguredAndReady()) {
      showToast(`Activated ${piController.model.provider} / ${piController.model.id}`, "success");
      switchTab("chat");
    } else if (getAuthMode(provider) === "subscription") {
      showToast("Model saved — sign in to your subscription account to start chatting.", "info");
    } else {
      showToast("Model saved — add an API key to start chatting.", "info");
    }
  });

  el.btnClearKeys.addEventListener("click", () => wipeAllKeys());

  el.btnResetApprovals.addEventListener("click", () => {
    piController.clearSessionApprovals();
    showToast("Cleared session-only tool approvals.", "success");
  });

  el.btnToggleSiteDanger.addEventListener("click", async () => {
    const origin = state.page?.origin;
    if (!origin || state.restricted) return;
    const next = !piController.isOriginDangerouslyAllowed(origin);
    piController.setOriginDangerouslyAllowed(origin, next);
    await savePersistentPermissions();
    showToast(
      next
        ? `Dangerously allowing ALL WebMCP tools on ${formatHost(origin)} (never ask again).`
        : `Revoked dangerously allow all on ${formatHost(origin)}.`,
      next ? "info" : "success"
    );
  });

  el.btnClearSavedPerms.addEventListener("click", async () => {
    piController.clearPersistentPermissions();
    piController.clearSessionApprovals();
    await savePersistentPermissions();
    showToast("Revoked all saved site and tool permissions.", "success");
  });

  for (const radio of document.querySelectorAll('input[name="approval-policy"]')) {
    radio.addEventListener("change", async () => {
      if (!radio.checked) return;
      state.config.approvalPolicy = radio.value;
      piController.setApprovalPolicy(state.config.approvalPolicy);
      await saveConfigToStorage();
      updateModelBar();
      showToast(`Approval policy set to ${POLICY_LABELS[state.config.approvalPolicy]}.`, "success");
    });
  }

  for (const radio of document.querySelectorAll('input[name="codemode-mode"]')) {
    radio.addEventListener("change", async () => {
      if (!radio.checked) return;
      state.config.codemodeMode = radio.value;
      piController.setCodemodeMode(state.config.codemodeMode);
      await saveConfigToStorage();
      updateModelBar();
      showToast(
        radio.value === "only"
          ? "Codemode ONLY active (WebMCP tools exposed via codemode)."
          : radio.value === "on"
            ? "Codemode + Direct WebMCP tools active."
            : "Direct WebMCP tools only (codemode off).",
        "success"
      );
    });
  }

  // Live refresh when user switches tabs or navigates
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === "TAB_CONTEXT_CHANGED") {
      inspectActiveTab();
    }
  });
}

// Bootstrap
async function init() {
  populateProviderSelect();
  wireEvents();
  await loadPersistedState();
  updateConfigUI();
  updateModelBar();
  await inspectActiveTab();
}

init();
