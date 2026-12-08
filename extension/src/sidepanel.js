import {
  buildCustomModel,
  findBuiltinModel,
  getModelsForProvider,
  getProviderMeta,
  getSupportedThinkingLevels,
  makeSessionKey,
  PiWebMcpController,
  PROVIDER_CATALOG,
} from "./pi-agent-controller.js";
import { renderSafeMarkdown } from "./safe-markdown.js";
import { deriveAdaptiveThemePalette } from "./site-theme.js";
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
  "ask-mutating": "Mutating",
  "ask-always": "Always",
  "auto-allow": "All",
};

// DOM References
const el = {
  btnNewChat: document.getElementById("btn-new-chat"),
  pageDot: document.getElementById("page-dot"),
  pageOrigin: document.getElementById("page-origin"),
  tabButtons: Array.from(document.querySelectorAll(".tab-btn")),
  tabToolsCount: document.getElementById("tab-tools-count"),
  tabConfigDot: document.getElementById("tab-config-dot"),
  toast: document.getElementById("toast"),

  viewChat: document.getElementById("view-chat"),
  viewTools: document.getElementById("view-tools"),
  viewConfig: document.getElementById("view-config"),

  chatModelDot: document.getElementById("chat-model-dot"),
  chatModelSelect: document.getElementById("chat-model-select"),
  chatFeed: document.getElementById("chat-feed"),
  chatForm: document.getElementById("chat-form"),
  chatInput: document.getElementById("chat-input"),
  btnSend: document.getElementById("btn-send"),
  iconSend: document.getElementById("icon-send"),
  iconStop: document.getElementById("icon-stop"),
  composerQueue: document.getElementById("composer-queue"),
  composerAttachments: document.getElementById("composer-attachments"),
  composerStatus: document.getElementById("composer-status"),

  toolsSearch: document.getElementById("tools-search"),
  btnToolsAll: document.getElementById("btn-tools-all"),
  btnToolsNone: document.getElementById("btn-tools-none"),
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
  btnGetKey: document.getElementById("btn-get-key"),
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
  windowId: null,
  activeOriginKey: "__none__",
  activeTab: "chat",
  page: { tabId: null, windowId: null, url: "", origin: "", title: "", discoverySource: "none" },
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
  draftImages: [], // [{ type: "image", data, mimeType }]
  chatSessions: new Map(), // originKey -> { originKey, container, hasUserSentMessage, currentAssistantTurn, toolCardMap, scrollTop, stickToBottom, lastPrompt }
  tabDocState: new Map(), // tabId -> { originKey, docTimeOrigin }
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
  if (tabName === "chat") {
    el.chatInput.focus();
  }
}

// Background WebMCP Discovery & Execution
function getEnabledTools() {
  return state.tools.filter((t) => !state.disabledToolNames.has(t.name));
}

let appliedThemeVarNames = [];

function applySiteTheme(theme) {
  const root = document.documentElement;
  const prefersLight =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-color-scheme: light)").matches;

  const palette = state.restricted
    ? null
    : deriveAdaptiveThemePalette({
        themeColor: theme?.themeColor || "",
        colorScheme: theme?.colorScheme || "",
        prefersLight,
      });

  if (!palette) {
    for (const key of appliedThemeVarNames) {
      root.style.removeProperty(key);
    }
    appliedThemeVarNames = [];
    root.style.removeProperty("color-scheme");
    root.dataset.themeMode = "dark";
    return;
  }

  const nextKeys = Object.keys(palette.vars);
  for (const key of appliedThemeVarNames) {
    if (!(key in palette.vars)) {
      root.style.removeProperty(key);
    }
  }
  for (const [key, value] of Object.entries(palette.vars)) {
    root.style.setProperty(key, value);
  }
  root.style.colorScheme = palette.mode;
  root.dataset.themeMode = palette.mode;
  appliedThemeVarNames = nextKeys;
}

let retryInspectTimer = null;
let inspectSeq = 0;

async function ensureOwnWindowId() {
  if (typeof state.windowId === "number") return state.windowId;
  try {
    const win = await chrome.windows.getCurrent();
    if (typeof win?.id === "number") {
      state.windowId = win.id;
    }
  } catch {
    // Ignore if windows API unavailable
  }
  return state.windowId;
}

async function getOwnWindowActiveTab() {
  try {
    const windowId = await ensureOwnWindowId();
    let tabs = [];
    if (typeof windowId === "number") {
      tabs = await chrome.tabs.query({ active: true, windowId });
    }
    if (!tabs.length) {
      tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    }
    return tabs[0] || null;
  } catch {
    return null;
  }
}

function normalizeOriginKey(origin) {
  return origin && typeof origin === "string" ? origin : "__none__";
}

function getChatSession(originKey = state.activeOriginKey) {
  const key = normalizeOriginKey(originKey);
  let session = state.chatSessions.get(key);
  if (!session) {
    const container = document.createElement("div");
    container.className = "chat-origin-feed hidden";
    container.dataset.origin = key;
    session = {
      originKey: key,
      container,
      hasUserSentMessage: false,
      currentAssistantTurn: null,
      toolCardMap: new Map(),
      scrollTop: 0,
      stickToBottom: true,
      lastPrompt: null,
    };
    state.chatSessions.set(key, session);
  }
  return session;
}

function activateOriginChatView(nextOriginKey) {
  const key = normalizeOriginKey(nextOriginKey);
  const prevKey = state.activeOriginKey;
  if (prevKey !== key && state.chatSessions.has(prevKey)) {
    const prevSession = state.chatSessions.get(prevKey);
    prevSession.scrollTop = el.chatFeed.scrollTop;
    prevSession.container.classList.add("hidden");
  }

  state.activeOriginKey = key;
  const session = getChatSession(key);
  if (session.container.parentNode !== el.chatFeed) {
    el.chatFeed.appendChild(session.container);
  }
  session.container.classList.remove("hidden");
  renderEmptyStateIfNeeded(key);
  el.chatFeed.scrollTop = session.scrollTop;
  setComposerStreamingState(piController.isStreaming);
  renderComposerQueue();
}

function resetChatView({ originKey = state.activeOriginKey, toast = false } = {}) {
  const key = normalizeOriginKey(originKey);
  piController.resetSession(key);
  const session = getChatSession(key);
  session.hasUserSentMessage = false;
  session.currentAssistantTurn = null;
  session.toolCardMap.clear();
  session.scrollTop = 0;
  session.stickToBottom = true;
  session.lastPrompt = null;
  session.container.textContent = "";
  if (key === state.activeOriginKey) {
    state.draftImages = [];
    renderComposerAttachments();
    setComposerStreamingState(false);
    renderComposerQueue();
    if (state.activeTab === "chat") el.chatInput.focus();
  }
  renderEmptyStateIfNeeded(key);
  if (toast) showToast("New chat", "success");
}

function disposeTabChatViews(tabId, { exceptKey = null } = {}) {
  if (typeof tabId !== "number") return;
  const prefix = `${tabId}::`;
  for (const [key, session] of [...state.chatSessions.entries()]) {
    if (key.startsWith(prefix) && key !== exceptKey) {
      session.container.remove();
      state.chatSessions.delete(key);
    }
  }
}

function applyInspectionResult(res, { isRetry = false, retryCount = 0 } = {}) {
  const prevOriginKey = state.activeOriginKey;
  state.restricted = Boolean(res?.restricted);
  state.page = res?.page || { tabId: null, windowId: null, url: "", origin: "", title: "", discoverySource: "none" };
  state.tools = Array.isArray(res?.tools) ? res.tools : [];

  const isTransientError = !res?.ok && state.page.discoverySource === "error";
  const nextOriginKey = makeSessionKey(
    state.page.tabId,
    state.restricted ? "" : state.page.origin || ""
  );
  const originChanged = !isTransientError && prevOriginKey !== nextOriginKey;

  if (!isTransientError && typeof state.page.tabId === "number") {
    // If this tab navigated to a different origin, dispose its old chat view so
    // loading an origin fresh on a tab always starts a new chat.
    disposeTabChatViews(state.page.tabId, { exceptKey: nextOriginKey });

    // Detect page refresh/reload on the same tab & origin via document timeOrigin change
    if (!state.restricted && state.page.docTimeOrigin) {
      const prevDoc = state.tabDocState.get(state.page.tabId);
      if (
        prevDoc &&
        prevDoc.originKey === nextOriginKey &&
        prevDoc.docTimeOrigin &&
        prevDoc.docTimeOrigin !== state.page.docTimeOrigin
      ) {
        resetChatView({ originKey: nextOriginKey });
      }
      state.tabDocState.set(state.page.tabId, {
        originKey: nextOriginKey,
        docTimeOrigin: state.page.docTimeOrigin,
      });
    } else if (state.restricted) {
      state.tabDocState.delete(state.page.tabId);
    }
  }

  if (originChanged) {
    state.disabledToolNames.clear();
    state.expandedTools.clear();
  }

  applySiteTheme(state.page?.theme);
  syncToolsToPi();
  if (!isTransientError) {
    activateOriginChatView(nextOriginKey);
  }

  renderPageStrip();
  renderToolsList();
  renderEmptyStateIfNeeded();
  updateModelBar();
  renderSitePermissionsUI();

  // Retry cleanly if the tab was still waking up / loading or is a late-initializing SPA
  if (!res?.ok && !state.restricted && state.page.tabId && retryCount < 2) {
    retryInspectTimer = setTimeout(() => {
      inspectActiveTab({ tabId: state.page.tabId, isRetry: true, retryCount: retryCount + 1 });
    }, 550);
  } else if (!isRetry && !state.restricted && state.tools.length === 0 && state.page.tabId) {
    retryInspectTimer = setTimeout(() => {
      inspectActiveTab({ tabId: state.page.tabId, isRetry: true, retryCount: retryCount + 1 });
    }, 1500);
  }
}

async function inspectActiveTab({ tabId = null, isRetry = false, retryCount = 0, snapshot = null } = {}) {
  if (!isRetry) {
    clearTimeout(retryInspectTimer);
    retryInspectTimer = null;
  }
  const seq = ++inspectSeq;
  try {
    const windowId = await ensureOwnWindowId();

    // If background pushed a fresh snapshot for our window's active tab, apply it directly
    if (snapshot && snapshot.page) {
      const activeTab = await getOwnWindowActiveTab();
      if (seq !== inspectSeq) return;
      if (!activeTab || activeTab.id === snapshot.page.tabId) {
        applyInspectionResult(snapshot, { isRetry, retryCount });
        return;
      }
      tabId = activeTab.id;
    }

    let targetTabId = tabId;
    if (!targetTabId) {
      const activeTab = await getOwnWindowActiveTab();
      if (seq !== inspectSeq) return;
      targetTabId = activeTab?.id ?? null;
    }

    const res = await chrome.runtime.sendMessage({
      type: "INSPECT_ACTIVE_TAB",
      tabId: targetTabId,
      windowId,
    });
    if (seq !== inspectSeq) return;

    applyInspectionResult(res, { isRetry, retryCount });
  } catch (err) {
    if (seq !== inspectSeq) return;
    el.pageOrigin.textContent = "Unable to inspect tab";
    el.pageDot.className = "status-dot warn";
    if (!isRetry && retryCount < 2) {
      retryInspectTimer = setTimeout(() => {
        inspectActiveTab({ tabId, isRetry: true, retryCount: retryCount + 1 });
      }, 600);
    } else if (!isRetry) {
      showToast(err?.message || "Failed to inspect active tab", "error");
    }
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

  let displayOrigin = state.page.origin || state.page.url || "No tab";
  try {
    if (state.page.origin) {
      displayOrigin = new URL(state.page.origin).host;
    }
  } catch {
    // Keep raw origin
  }

  const source = state.page.discoverySource || "none";
  el.pageOrigin.textContent = state.restricted ? "Restricted page" : displayOrigin;
  el.pageOrigin.title = [state.page.url, source !== "none" ? `WebMCP: ${source}` : "No WebMCP"].filter(Boolean).join(" · ");
  el.pageDot.className = `status-dot ${total > 0 ? "live" : state.restricted ? "warn" : "idle"}`;
  el.tabToolsCount.textContent = total === enabled ? String(total) : `${enabled}/${total}`;
}

function updateModelBar() {
  const ready = isModelConfiguredAndReady();
  const model = piController.model;
  el.tabConfigDot.classList.toggle("hidden", ready);

  // Chat header model dropdown
  el.chatModelDot.className = `status-dot ${ready ? "live" : "idle"}`;
  el.chatModelSelect.textContent = "";

  if (state.config.provider === "custom") {
    const opt = document.createElement("option");
    opt.value = state.config.custom.modelId || "__custom__";
    opt.textContent = state.config.custom.modelId || "Custom model";
    el.chatModelSelect.appendChild(opt);
  } else {
    const models = getModelsForProvider(state.config.provider);
    for (const m of models) {
      const opt = document.createElement("option");
      opt.value = m.id;
      opt.textContent = m.name || m.id;
      el.chatModelSelect.appendChild(opt);
    }
    const activeId = model?.id || state.config.modelId;
    if (activeId && models.some((m) => m.id === activeId)) {
      el.chatModelSelect.value = activeId;
    }
  }

  const cfgOpt = document.createElement("option");
  cfgOpt.value = "__open_config__";
  cfgOpt.textContent = ready ? "Configure provider…" : "Configure model & key…";
  el.chatModelSelect.appendChild(cfgOpt);

  if (!ready && el.chatModelSelect.options.length === 1) {
    el.chatModelSelect.value = "__open_config__";
  }

  // Thinking level selector (Config tab)
  const levels = model ? getSupportedThinkingLevels(model) : ["off"];
  el.cfgThinking.textContent = "";
  for (const lvl of levels) {
    const opt = document.createElement("option");
    opt.value = lvl;
    opt.textContent = lvl;
    el.cfgThinking.appendChild(opt);
  }
  el.cfgThinking.value = levels.includes(state.config.thinkingLevel) ? state.config.thinkingLevel : levels[0];
  el.cfgThinking.disabled = levels.length <= 1;

  const cmMode = state.config.codemodeMode || "only";
  el.cfgCodemodeBadge.textContent = cmMode === "only" ? "ONLY" : cmMode === "on" ? "HYBRID" : "OFF";
  el.cfgCodemodeBadge.className = `micro-pill ${cmMode !== "off" ? "accent" : "muted"}`;

  el.configReadyBadge.textContent = ready ? "Ready" : "Unset";
  el.configReadyBadge.className = `micro-pill ${ready ? "emerald" : "muted"}`;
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

  el.cfgCurrentOrigin.textContent = host || "No active site";
  el.sitePermissionBox.classList.toggle("danger-active", siteDanger);
  el.cfgSiteStatus.textContent = !origin ? "—" : siteDanger ? "ALL ALLOWED" : "Prompt";
  el.cfgSiteStatus.className = `micro-pill ${siteDanger ? "rose" : "muted"}`;

  el.btnToggleSiteDanger.disabled = !origin || state.restricted;
  el.btnToggleSiteDanger.classList.toggle("active", siteDanger);
  el.btnToggleSiteDanger.textContent = !origin
    ? "Open a webpage"
    : siteDanger
      ? `Revoke allow all (${host})`
      : `Allow all on ${host}`;

  const { alwaysAllowedTools, dangerouslyAllowedOrigins } = piController.getPersistentPermissions();
  const totalSaved = alwaysAllowedTools.length + dangerouslyAllowedOrigins.length;
  el.savedPermsCount.textContent = String(totalSaved);
  el.savedPermsList.textContent = "";
  el.savedPermsWrap.classList.toggle("hidden", totalSaved === 0);

  if (totalSaved === 0) return;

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
function isNearChatBottom() {
  return el.chatFeed.scrollHeight - el.chatFeed.scrollTop - el.chatFeed.clientHeight < 64;
}

function scrollChatToBottom(originKey = state.activeOriginKey, { force = false } = {}) {
  const key = normalizeOriginKey(originKey);
  if (key !== state.activeOriginKey) return;
  const session = getChatSession(key);
  if (force) {
    session.stickToBottom = true;
  }
  if (!session.stickToBottom) return;
  el.chatFeed.scrollTop = el.chatFeed.scrollHeight;
}

function renderEmptyStateIfNeeded(originKey = state.activeOriginKey) {
  const session = getChatSession(originKey);
  if (session.hasUserSentMessage) return;
  session.container.textContent = "";

  const ready = isModelConfiguredAndReady();
  const card = document.createElement("div");
  card.className = "empty-state";

  if (!ready) {
    const title = document.createElement("h1");
    title.className = "empty-title";
    title.textContent = "No model configured";

    const cta = document.createElement("button");
    cta.type = "button";
    cta.className = "btn-primary sm";
    cta.textContent = "Configure";
    cta.addEventListener("click", () => switchTab("config"));

    card.append(title, cta);
  } else {
    const desc = document.createElement("p");
    desc.className = "empty-desc";
    desc.textContent = "No messages yet.";
    card.append(desc);
  }

  session.container.appendChild(card);
}

function appendUserMessage(text, originKey = state.activeOriginKey, images = []) {
  const session = getChatSession(originKey);
  if (!session.hasUserSentMessage) {
    session.hasUserSentMessage = true;
    session.container.textContent = "";
  }
  const bubble = document.createElement("div");
  bubble.className = "msg msg-user";

  if (Array.isArray(images) && images.length > 0) {
    const grid = document.createElement("div");
    grid.className = "msg-user-images";
    for (const img of images) {
      const imgEl = document.createElement("img");
      imgEl.className = "msg-user-img";
      imgEl.alt = "Attached image";
      imgEl.src = `data:${img.mimeType};base64,${img.data}`;
      grid.appendChild(imgEl);
    }
    bubble.appendChild(grid);
  }

  if (text) {
    const textDiv = document.createElement("div");
    textDiv.textContent = text;
    bubble.appendChild(textDiv);
  }

  session.container.appendChild(bubble);
  scrollChatToBottom(session.originKey, { force: true });
}

function createAssistantTurnView(originKey = state.activeOriginKey) {
  const session = getChatSession(originKey);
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

  wrap.append(head, toolsContainer, body, errorBox, usageEl);
  session.container.appendChild(wrap);
  scrollChatToBottom(session.originKey);

  return {
    wrap,
    statusSpan,
    toolsContainer,
    body,
    errorBox,
    usageEl,
    textBuffer: "",
  };
}

function formatDuration(ms) {
  if (typeof ms !== "number" || Number.isNaN(ms)) return "";
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`;
}

function updateToolCardHeader(entry) {
  const calls = entry.nestedCalls ? [...entry.nestedCalls.values()] : [];
  const runningCall = calls.find((c) => c.status === "running");

  if (entry.status === "running") {
    entry.card.className = "tool-call-card running";
    if (entry.isCodemode) {
      entry.nameSpan.textContent = runningCall ? `${runningCall.toolName}…` : "Running…";
      entry.statusEl.textContent = calls.length > 0 ? `${calls.length}` : "";
    } else {
      entry.nameSpan.textContent = `${entry.rawName || "tool"}…`;
      entry.statusEl.textContent = "";
    }
    return;
  }

  entry.card.className = `tool-call-card ${entry.isError ? "error" : "done"}`;
  const dur = formatDuration(entry.durationMs);
  if (entry.isCodemode) {
    if (calls.length === 1) {
      entry.nameSpan.textContent = calls[0].toolName;
    } else if (calls.length > 1) {
      entry.nameSpan.textContent = `${calls.length} actions`;
    } else {
      entry.nameSpan.textContent = "script";
    }
    entry.statusEl.textContent = entry.isError ? (dur ? `failed · ${dur}` : "failed") : dur;
  } else {
    entry.nameSpan.textContent = entry.rawName || "tool";
    entry.statusEl.textContent = entry.isError ? (dur ? `failed · ${dur}` : "failed") : dur;
  }
}

function handleNestedToolEvent(nested) {
  const session = getChatSession(nested.originKey);
  const entry = session.toolCardMap.get(nested.parentToolCallId);
  if (!entry) return;
  if (!entry.nestedCalls) entry.nestedCalls = new Map();
  entry.nestedCalls.set(nested.callId, nested);
  updateToolCardHeader(entry);
  renderToolCardBody(entry);
  scrollChatToBottom(session.originKey);
}

function renderToolCardBody(entry) {
  entry.bodyEl.textContent = "";
  const isCodemode = entry.isCodemode;

  if (isCodemode) {
    const codeLabel = document.createElement("div");
    codeLabel.className = "json-section-label";
    codeLabel.textContent = "Script";
    const codePre = document.createElement("pre");
    codePre.className = "json-pre";
    codePre.textContent = String(entry.args?.code || "");
    entry.bodyEl.append(codeLabel, codePre);

    const calls = entry.nestedCalls ? [...entry.nestedCalls.values()] : [];
    if (calls.length > 0) {
      const nestedLabel = document.createElement("div");
      nestedLabel.className = "json-section-label";
      nestedLabel.textContent = `Calls (${calls.length})`;
      const list = document.createElement("div");
      list.className = "nested-calls-list";
      for (const c of calls) {
        const row = document.createElement("div");
        row.className = "nested-call-row";
        const nm = document.createElement("span");
        nm.className = "nested-call-name";
        nm.textContent = c.toolName;
        const meta = document.createElement("span");
        meta.className = `nested-call-meta ${c.status === "error" ? "err" : ""}`;
        const d = formatDuration(c.durationMs);
        meta.textContent =
          c.status === "running"
            ? "running…"
            : c.status === "error"
              ? d ? `error · ${d}` : "error"
              : d || "ok";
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

function createOrUpdateToolCard(
  toolCallId,
  { toolName, args, status, result, isError, durationMs, nestedCalls },
  originKey = state.activeOriginKey
) {
  const session = getChatSession(originKey);
  const turn = session.currentAssistantTurn || createAssistantTurnView(session.originKey);
  session.currentAssistantTurn = turn;
  const isCodemode = toolName === "codemode";

  let entry = session.toolCardMap.get(toolCallId);
  if (!entry) {
    const card = document.createElement("details");
    card.className = "tool-call-card running";
    // Always collapsed by default; expand only when clicked by the user

    const summary = document.createElement("summary");
    const left = document.createElement("div");
    left.className = "tool-call-left";

    const indicator = document.createElement("span");
    indicator.className = "tool-call-indicator";
    indicator.setAttribute("aria-hidden", "true");

    const nameSpan = document.createElement("span");
    nameSpan.className = "tool-call-name";

    left.append(indicator, nameSpan);

    const right = document.createElement("div");
    right.className = "tool-call-right";

    const statusEl = document.createElement("span");
    statusEl.className = "tool-call-status";

    const chevron = document.createElement("span");
    chevron.className = "tool-call-chevron";
    chevron.textContent = "›";
    chevron.setAttribute("aria-hidden", "true");

    right.append(statusEl, chevron);
    summary.append(left, right);

    const bodyEl = document.createElement("div");
    bodyEl.className = "tool-call-body";

    card.append(summary, bodyEl);
    turn.toolsContainer.appendChild(card);
    entry = {
      card,
      nameSpan,
      statusEl,
      bodyEl,
      rawName: toolName || "tool",
      args: args || {},
      status: "running",
      isError: false,
      durationMs: undefined,
      isCodemode,
      nestedCalls: new Map(),
    };
    session.toolCardMap.set(toolCallId, entry);
  }

  if (toolName && !entry.isCodemode) entry.rawName = toolName;
  if (args !== undefined) entry.args = args;
  if (result !== undefined) entry.result = result;
  if (isError !== undefined) entry.isError = Boolean(isError);
  if (durationMs !== undefined) entry.durationMs = durationMs;
  if (status) entry.status = status;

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

  updateToolCardHeader(entry);
  renderToolCardBody(entry);
  scrollChatToBottom(session.originKey);
}

/**
 * Inline Human-in-the-Loop Security Approval Card rendered directly in the Chat stream.
 */
function requestInlineApproval({ originKey, toolName, origin, annotations, args, signal }) {
  return new Promise((resolve) => {
    const session = getChatSession(originKey || origin);
    const turn = session.currentAssistantTurn || createAssistantTurnView(session.originKey);
    session.currentAssistantTurn = turn;

    const card = document.createElement("div");
    card.className = "approval-card";

    const head = document.createElement("div");
    head.className = "approval-head";

    const title = document.createElement("div");
    title.className = "approval-title";
    title.textContent = toolName;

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
    btnOnce.textContent = "Allow";
    btnOnce.addEventListener("click", () => finish("allow-once", "Allowed"));

    const btnAlwaysTool = document.createElement("button");
    btnAlwaysTool.type = "button";
    btnAlwaysTool.className = "btn-ghost sm";
    btnAlwaysTool.textContent = "Always tool";
    btnAlwaysTool.addEventListener("click", async () => {
      piController.addAlwaysAllowedTool(origin, toolName);
      await savePersistentPermissions();
      finish("always-allow-tool", `Always: ${toolName}`);
    });

    const btnSession = document.createElement("button");
    btnSession.type = "button";
    btnSession.className = "btn-ghost sm";
    btnSession.textContent = "Session";
    btnSession.addEventListener("click", () => finish("allow-session", "Session"));

    const btnDangerSite = document.createElement("button");
    btnDangerSite.type = "button";
    btnDangerSite.className = "btn-danger-outline sm";
    btnDangerSite.textContent = `Allow all (${hostLabel})`;
    btnDangerSite.addEventListener("click", async () => {
      piController.setOriginDangerouslyAllowed(origin, true);
      await savePersistentPermissions();
      finish("dangerously-allow-origin", `All allowed: ${hostLabel}`);
    });

    const btnDeny = document.createElement("button");
    btnDeny.type = "button";
    btnDeny.className = "btn-ghost danger sm";
    btnDeny.textContent = "Deny";
    btnDeny.addEventListener("click", () => finish("deny", "Denied"));

    actions.append(btnOnce, btnAlwaysTool, btnSession, btnDangerSite, btnDeny);
    card.append(head, pills, argPre, actions);
    turn.toolsContainer.appendChild(card);

    if (session.originKey === state.activeOriginKey) {
      el.composerStatus.textContent = `Approval required: ${toolName}`;
      el.composerStatus.classList.remove("hidden");
    }
    scrollChatToBottom(session.originKey);
  });
}

const ALLOWED_IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
const MAX_DRAFT_IMAGES = 4;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

function readBlobAsBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || "");
      const idx = dataUrl.indexOf(",");
      if (idx === -1) {
        reject(new Error("Invalid image data"));
        return;
      }
      resolve(dataUrl.slice(idx + 1));
    };
    reader.onerror = () => reject(new Error("Could not read pasted image"));
    reader.readAsDataURL(blob);
  });
}

function renderComposerAttachments() {
  el.composerAttachments.textContent = "";
  if (state.draftImages.length === 0) {
    el.composerAttachments.classList.add("hidden");
    return;
  }
  el.composerAttachments.classList.remove("hidden");

  state.draftImages.forEach((img, idx) => {
    const thumb = document.createElement("div");
    thumb.className = "attach-thumb";

    const imgEl = document.createElement("img");
    imgEl.alt = "Pasted image";
    imgEl.src = `data:${img.mimeType};base64,${img.data}`;

    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "attach-remove";
    removeBtn.title = "Remove image";
    removeBtn.textContent = "×";
    removeBtn.addEventListener("click", () => {
      state.draftImages.splice(idx, 1);
      renderComposerAttachments();
      setComposerStreamingState(piController.isStreaming);
    });

    thumb.append(imgEl, removeBtn);
    el.composerAttachments.appendChild(thumb);
  });
}

async function handleChatPaste(e) {
  const items = e.clipboardData?.items;
  if (!items || items.length === 0) return;

  const imageFiles = [];
  for (const item of items) {
    if (item.kind === "file" && item.type && item.type.startsWith("image/")) {
      const file = item.getAsFile();
      if (file) imageFiles.push(file);
    }
  }
  if (imageFiles.length === 0) return;

  e.preventDefault();

  if (!piController.modelSupportsImages()) {
    showToast("Selected model does not support image input.", "error");
    return;
  }

  for (const file of imageFiles) {
    if (state.draftImages.length >= MAX_DRAFT_IMAGES) {
      showToast(`Up to ${MAX_DRAFT_IMAGES} images per message.`, "info");
      break;
    }
    const mimeType = ALLOWED_IMAGE_MIMES.has(file.type) ? file.type : "image/png";
    if (file.size > MAX_IMAGE_BYTES) {
      showToast("Pasted image exceeds 5 MB limit.", "error");
      continue;
    }
    try {
      const data = await readBlobAsBase64(file);
      state.draftImages.push({ type: "image", data, mimeType });
    } catch (err) {
      showToast(err?.message || "Failed to attach image", "error");
    }
  }

  renderComposerAttachments();
  setComposerStreamingState(piController.isStreaming);
}

function showTurnError(turn, rawErr, originKey) {
  turn.errorBox.textContent = "";
  turn.errorBox.title = rawErr;

  const msgSpan = document.createElement("span");
  msgSpan.className = "msg-error-text";
  msgSpan.textContent = formatApiError(rawErr);

  const retryBtn = document.createElement("button");
  retryBtn.type = "button";
  retryBtn.className = "msg-retry-btn";
  retryBtn.textContent = "Retry";
  retryBtn.addEventListener("click", () => {
    retryFailedTurn(turn, originKey);
  });

  turn.errorBox.append(msgSpan, retryBtn);
  turn.errorBox.classList.remove("hidden");
  turn.statusSpan.textContent = "error";
}

async function retryFailedTurn(turn, originKey) {
  const key = normalizeOriginKey(originKey);
  if (piController.originSessions?.get(key)?.agent?.state?.isStreaming) return;
  if (!isModelConfiguredAndReady()) {
    switchTab("config");
    return;
  }
  if (!(await ensureFreshActiveCredential())) {
    switchTab("config");
    return;
  }

  const session = getChatSession(key);
  turn.wrap.remove();
  session.currentAssistantTurn = null;
  session.stickToBottom = true;

  try {
    if (key === state.activeOriginKey) setComposerStreamingState(true);
    await piController.retryLastTurn(key, session.lastPrompt);
  } catch (err) {
    if (key === state.activeOriginKey) setComposerStreamingState(false);
    const errTurn = session.currentAssistantTurn || createAssistantTurnView(key);
    showTurnError(errTurn, err?.message || String(err), key);
    session.currentAssistantTurn = null;
    scrollChatToBottom(key);
  }
}

function setComposerStreamingState(streaming) {
  const hasDraft = el.chatInput.value.trim().length > 0 || state.draftImages.length > 0;
  const showStop = streaming && !hasDraft;
  el.btnSend.classList.toggle("streaming", showStop);
  el.iconSend.classList.toggle("hidden", showStop);
  el.iconStop.classList.toggle("hidden", !showStop);
  el.btnSend.title = showStop ? "Stop (Esc)" : streaming ? "Queue message" : "Send";
  el.composerStatus.textContent = streaming ? `Streaming (${piController.model?.id || "pi"})…` : "";
  el.composerStatus.classList.toggle("hidden", !streaming);
}

function renderComposerQueue() {
  const items = piController.getQueuedMessages(state.activeOriginKey);
  el.composerQueue.textContent = "";
  if (items.length === 0) {
    el.composerQueue.classList.add("hidden");
    return;
  }
  el.composerQueue.classList.remove("hidden");

  const hasFollowUps = items.some((item) => item.kind === "followUp");
  const head = document.createElement("div");
  head.className = "queue-head";
  const countSpan = document.createElement("span");
  countSpan.textContent = `${items.length} queued`;
  const hintSpan = document.createElement("span");
  hintSpan.textContent = hasFollowUps ? "Enter on empty to guide now" : "Sending as guidance…";
  head.append(countSpan, hintSpan);
  el.composerQueue.appendChild(head);

  for (const item of items) {
    const row = document.createElement("div");
    row.className = `queue-item ${item.kind === "guidance" ? "guidance" : ""}`;

    const pill = document.createElement("span");
    pill.className = "queue-pill";
    pill.textContent = item.kind === "guidance" ? "guide" : "next";

    const textEl = document.createElement("span");
    textEl.className = "queue-text";
    const imgCount = Array.isArray(item.images) ? item.images.length : 0;
    const imgLabel = imgCount > 0 ? `[${imgCount} img${imgCount === 1 ? "" : "s"}]` : "";
    const displayLabel = [imgLabel, item.text].filter(Boolean).join(" ");
    textEl.textContent = displayLabel;
    textEl.title = displayLabel;

    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "queue-remove";
    removeBtn.title = "Remove queued message";
    removeBtn.textContent = "×";
    removeBtn.addEventListener("click", () => {
      piController.removeQueuedMessage(item.id, state.activeOriginKey);
      renderComposerQueue();
    });

    row.append(pill, textEl, removeBtn);
    el.composerQueue.appendChild(row);
  }
}

function formatApiError(raw) {
  let msg = String(raw || "Unknown error").trim();
  let code = "";
  let status = "";

  // Unwrap single or double-encoded JSON error payloads (e.g. Google GenAI / OpenAI)
  for (let depth = 0; depth < 3; depth++) {
    if (!msg.startsWith("{")) break;
    try {
      const parsed = JSON.parse(msg);
      const errObj = parsed?.error && typeof parsed.error === "object" ? parsed.error : parsed;
      if (errObj?.code && !code) code = String(errObj.code);
      if (errObj?.status && !status) status = String(errObj.status);
      if (typeof errObj?.message === "string" && errObj.message.trim()) {
        msg = errObj.message.trim();
        continue;
      }
      break;
    } catch {
      break;
    }
  }

  // Keep only the concise primary message (first paragraph / before bullet dump)
  const firstLine = msg.split(/\n\s*\*/)[0].trim();
  const prefix = [code, status].filter(Boolean).join(" ");
  return prefix ? `${prefix}: ${firstLine}` : firstLine;
}

function handleAgentEvent(event, originKey = state.activeOriginKey) {
  if (!event || !event.type) return;
  const session = getChatSession(originKey);
  const isActive = session.originKey === state.activeOriginKey;
  const controllerSession = piController.originSessions?.get(session.originKey);

  switch (event.type) {
    case "agent_start": {
      if (isActive) setComposerStreamingState(true);
      break;
    }

    case "message_start": {
      if (event.message?.role === "user" && event.queuedEntry) {
        session.lastPrompt = { text: event.queuedEntry.text, images: event.queuedEntry.images || [] };
        appendUserMessage(event.queuedEntry.text, session.originKey, event.queuedEntry.images || []);
        if (isActive) renderComposerQueue();
      } else if (event.message?.role === "assistant") {
        session.currentAssistantTurn = createAssistantTurnView(session.originKey);
      }
      break;
    }

    case "message_update": {
      const turn = session.currentAssistantTurn;
      const ae = event.assistantMessageEvent;
      if (!turn || !ae) break;

      if (ae.type === "thinking_start") {
        turn.statusSpan.textContent = "thinking…";
      } else if (ae.type === "text_delta") {
        turn.statusSpan.textContent = "streaming…";
        turn.textBuffer += ae.delta || "";
        renderSafeMarkdown(turn.body, turn.textBuffer);
        scrollChatToBottom(session.originKey);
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
      const turn = session.currentAssistantTurn;
      if (!turn || msg?.role !== "assistant") break;

      const textParts = Array.isArray(msg.content)
        ? msg.content.filter((c) => c?.type === "text").map((c) => c.text)
        : [];
      if (textParts.length > 0) {
        turn.textBuffer = textParts.join("\n");
        renderSafeMarkdown(turn.body, turn.textBuffer);
      }

      if (msg.stopReason === "error" && msg.errorMessage) {
        showTurnError(turn, msg.errorMessage, session.originKey);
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
      scrollChatToBottom(session.originKey);
      break;
    }

    case "tool_execution_start": {
      const meta = (controllerSession?.activeToolMap || piController.activeToolMap).get(event.toolName);
      createOrUpdateToolCard(
        event.toolCallId,
        {
          toolName: meta?.name || event.toolName,
          args: event.args,
          status: "running",
        },
        session.originKey
      );
      if (session.currentAssistantTurn) {
        session.currentAssistantTurn.statusSpan.textContent = `calling ${meta?.name || event.toolName}…`;
      }
      break;
    }

    case "tool_execution_end": {
      const meta = (controllerSession?.activeToolMap || piController.activeToolMap).get(event.toolName);
      const details = event.result?.details || {};
      const displayResult =
        details.rawResult !== undefined
          ? details.rawResult
          : event.result?.content?.[0]?.text ?? event.result;

      createOrUpdateToolCard(
        event.toolCallId,
        {
          toolName: details.isCodemode ? "codemode" : details.rawToolName || meta?.name || event.toolName,
          status: "done",
          result: displayResult,
          isError: Boolean(event.isError || details.isError),
          durationMs: details.durationMs,
          nestedCalls: details.nestedCalls,
        },
        session.originKey
      );
      break;
    }

    case "agent_end": {
      if (isActive) {
        setComposerStreamingState(false);
        renderComposerQueue();
      }
      session.currentAssistantTurn = null;
      break;
    }
  }
}

async function submitUserPrompt({ allowAbort = false } = {}) {
  const text = el.chatInput.value.trim();
  const images = state.draftImages.slice();
  const hasPayload = text.length > 0 || images.length > 0;

  if (piController.isStreaming) {
    // Non-empty draft while thinking -> queue as a follow-up message
    if (hasPayload) {
      el.chatInput.value = "";
      state.draftImages = [];
      autoGrowTextarea();
      renderComposerAttachments();
      piController.queueFollowUp(text, state.activeOriginKey, images);
      setComposerStreamingState(piController.isStreaming);
      renderComposerQueue();
      return;
    }

    // Empty input + Enter while thinking -> promote queued messages immediately as steering guidance (never abort)
    if (!allowAbort) {
      if (piController.hasFollowUpQueue(state.activeOriginKey)) {
        piController.promoteQueuedToGuidance(state.activeOriginKey);
        renderComposerQueue();
        if (!piController.isStreaming) {
          await piController.flushIdleQueueIfNeeded(state.activeOriginKey);
        }
      }
      return;
    }

    // Explicit Stop button click with empty input -> abort current execution
    piController.abort();
    setComposerStreamingState(false);
    renderComposerQueue();
    return;
  }

  // Idle with empty input: flush any leftover queued messages if present
  if (!hasPayload) {
    if (piController.getQueuedMessages(state.activeOriginKey).length > 0) {
      try {
        setComposerStreamingState(true);
        await piController.flushIdleQueueIfNeeded(state.activeOriginKey);
      } catch (err) {
        setComposerStreamingState(false);
        renderComposerQueue();
        showToast(formatApiError(err?.message || String(err)), "error");
      }
    }
    return;
  }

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

  // Ensure Pi is synced to the currently active tab before running the turn
  const currentTab = await getOwnWindowActiveTab();
  if (
    currentTab?.id &&
    (state.page?.tabId !== currentTab.id || state.page?.discoverySource === "error")
  ) {
    await inspectActiveTab({ tabId: currentTab.id });
  }

  const promptOriginKey = state.activeOriginKey;
  const session = getChatSession(promptOriginKey);
  session.lastPrompt = { text, images };

  el.chatInput.value = "";
  state.draftImages = [];
  autoGrowTextarea();
  renderComposerAttachments();
  appendUserMessage(text, promptOriginKey, images);

  try {
    setComposerStreamingState(true);
    await piController.prompt(text, images);
  } catch (err) {
    if (state.activeOriginKey === promptOriginKey) {
      setComposerStreamingState(false);
    }
    const turn = session.currentAssistantTurn || createAssistantTurnView(promptOriginKey);
    showTurnError(turn, err?.message || String(err), promptOriginKey);
    session.currentAssistantTurn = null;
    scrollChatToBottom(promptOriginKey);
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

  el.toolsSearch.placeholder = total > 0 ? `Filter ${enabledCount}/${total} tools…` : "Filter tools…";

  el.toolsList.textContent = "";

  if (filtered.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    const p = document.createElement("p");
    p.className = "empty-desc";
    p.textContent =
      total === 0 ? "No WebMCP tools on this tab" : `No match for "${state.toolSearchQuery}"`;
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
      schemaLabel.textContent = "Schema";

      const schemaPre = document.createElement("pre");
      schemaPre.className = "json-pre";
      schemaPre.textContent = JSON.stringify(tool.inputSchema || { type: "object", properties: {} }, null, 2);

      const runnerLabel = document.createElement("div");
      runnerLabel.className = "json-section-label";
      runnerLabel.textContent = "Run";

      const argsInput = document.createElement("textarea");
      argsInput.className = "tool-runner-textarea";
      argsInput.value = JSON.stringify(buildDefaultArgsFromSchema(tool.inputSchema), null, 2);

      const runnerActions = document.createElement("div");
      runnerActions.className = "tool-runner-actions";

      const runBtn = document.createElement("button");
      runBtn.type = "button";
      runBtn.className = "btn-primary sm";
      runBtn.textContent = "Run";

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

  el.cfgModelCount.textContent = String(filtered.length);
  el.cfgModel.textContent = "";

  for (const m of filtered) {
    const opt = document.createElement("option");
    opt.value = m.id;
    const ctx = m.contextWindow ? ` · ${Math.round(m.contextWindow / 1000)}k` : "";
    opt.textContent = `${m.id}${ctx}`;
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
  const hasKeyUrl = Boolean(providerMeta?.keyUrl);
  el.btnGetKey.classList.toggle("hidden", !hasKeyUrl);
  el.btnGetKey.title = hasKeyUrl ? `Open ${providerMeta.keyUrl}` : "";
  const hasStoredKey = Boolean(state.keys[providerId]);
  el.cfgApiKey.value = state.keys[providerId] || "";
  el.cfgKeyStatus.textContent = hasStoredKey
    ? state.config.keyStorage === "local"
      ? "Local"
      : "Session"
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

  el.btnNewChat.addEventListener("click", () => {
    resetChatView({ toast: true });
  });

  el.chatModelSelect.addEventListener("change", async () => {
    const selected = el.chatModelSelect.value;
    if (selected === "__open_config__") {
      updateModelBar();
      switchTab("config");
      return;
    }
    if (state.config.provider !== "custom" && selected) {
      state.config.modelId = selected;
      applyConfiguredModel();
      await saveConfigToStorage();
    }
  });

  el.chatFeed.addEventListener("scroll", () => {
    const session = getChatSession(state.activeOriginKey);
    session.stickToBottom = isNearChatBottom();
  });

  el.chatForm.addEventListener("submit", (e) => {
    e.preventDefault();
    submitUserPrompt({ allowAbort: true });
  });

  el.chatInput.addEventListener("input", () => {
    autoGrowTextarea();
    setComposerStreamingState(piController.isStreaming);
  });
  el.chatInput.addEventListener("paste", handleChatPaste);
  el.chatInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      submitUserPrompt({ allowAbort: false });
      return;
    }
    if (
      e.key === "ArrowUp" &&
      el.chatInput.value === "" &&
      state.draftImages.length === 0 &&
      piController.getQueuedMessages(state.activeOriginKey).length > 0
    ) {
      const popped = piController.popLastQueuedMessage(state.activeOriginKey);
      if (popped) {
        e.preventDefault();
        el.chatInput.value = popped.text || "";
        state.draftImages = Array.isArray(popped.images) ? popped.images.slice() : [];
        autoGrowTextarea();
        renderComposerAttachments();
        renderComposerQueue();
        setComposerStreamingState(piController.isStreaming);
        el.chatInput.setSelectionRange(el.chatInput.value.length, el.chatInput.value.length);
      }
    }
  });

  document.addEventListener("keydown", (e) => {
    if (
      e.key === "Escape" &&
      state.activeTab === "chat" &&
      piController.isStreaming &&
      document.activeElement?.tagName !== "SELECT"
    ) {
      e.preventDefault();
      piController.abort();
      setComposerStreamingState(false);
      renderComposerQueue();
    }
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
    showToast("All tools exposed", "success");
  });

  el.btnToolsNone.addEventListener("click", () => {
    for (const t of state.tools) state.disabledToolNames.add(t.name);
    syncToolsToPi();
    renderPageStrip();
    renderToolsList();
    showToast("All tools paused", "info");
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

  el.btnGetKey.addEventListener("click", () => {
    const providerMeta = getProviderMeta(state.config.provider);
    if (!providerMeta?.keyUrl) return;
    openExternalUrl(providerMeta.keyUrl);
    el.cfgApiKey.focus();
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
      showToast(`${piController.model.provider} / ${piController.model.id}`, "success");
      switchTab("chat");
    } else if (getAuthMode(provider) === "subscription") {
      showToast("Saved — sign in to chat", "info");
    } else {
      showToast("Saved — add API key", "info");
    }
  });

  el.btnClearKeys.addEventListener("click", () => wipeAllKeys());

  el.btnResetApprovals.addEventListener("click", () => {
    piController.clearSessionApprovals();
    showToast("Session approvals cleared", "success");
  });

  el.btnToggleSiteDanger.addEventListener("click", async () => {
    const origin = state.page?.origin;
    if (!origin || state.restricted) return;
    const next = !piController.isOriginDangerouslyAllowed(origin);
    piController.setOriginDangerouslyAllowed(origin, next);
    await savePersistentPermissions();
    showToast(
      next ? `Allow all: ${formatHost(origin)}` : `Revoked: ${formatHost(origin)}`,
      next ? "info" : "success"
    );
  });

  el.btnClearSavedPerms.addEventListener("click", async () => {
    piController.clearPersistentPermissions();
    piController.clearSessionApprovals();
    await savePersistentPermissions();
    showToast("Saved rules revoked", "success");
  });

  for (const radio of document.querySelectorAll('input[name="approval-policy"]')) {
    radio.addEventListener("change", async () => {
      if (!radio.checked) return;
      state.config.approvalPolicy = radio.value;
      piController.setApprovalPolicy(state.config.approvalPolicy);
      await saveConfigToStorage();
      updateModelBar();
      showToast(`Approval: ${POLICY_LABELS[state.config.approvalPolicy]}`, "success");
    });
  }

  for (const radio of document.querySelectorAll('input[name="codemode-mode"]')) {
    radio.addEventListener("change", async () => {
      if (!radio.checked) return;
      state.config.codemodeMode = radio.value;
      piController.setCodemodeMode(state.config.codemodeMode);
      await saveConfigToStorage();
      updateModelBar();
      showToast(`Codemode: ${radio.value}`, "success");
    });
  }

  // Live refresh when user switches tabs, wakes a discarded tab, or navigates
  if (chrome.tabs?.onActivated) {
    chrome.tabs.onActivated.addListener(({ tabId, windowId }) => {
      if (state.windowId !== null && windowId !== state.windowId) return;
      inspectActiveTab({ tabId });
    });
  }

  if (chrome.tabs?.onUpdated) {
    chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
      if (!tab?.active) return;
      if (state.windowId !== null && tab.windowId !== state.windowId) return;

      // Clear active origin history immediately when the user refreshes the current tab
      if (
        changeInfo.status === "loading" &&
        changeInfo.discarded === undefined &&
        tabId === state.page?.tabId &&
        !state.restricted &&
        state.page?.origin
      ) {
        let sameOriginReload = !changeInfo.url;
        if (!sameOriginReload && changeInfo.url) {
          try {
            sameOriginReload = new URL(changeInfo.url).origin === state.page.origin;
          } catch {
            sameOriginReload = false;
          }
        }
        if (sameOriginReload) {
          resetChatView({ originKey: state.activeOriginKey });
          state.tabDocState.delete(tabId);
        }
      }

      if (changeInfo.status === "complete" || changeInfo.url || changeInfo.discarded === false) {
        inspectActiveTab({ tabId });
      }
    });
  }

  if (chrome.tabs?.onRemoved) {
    chrome.tabs.onRemoved.addListener((tabId) => {
      state.tabDocState.delete(tabId);
      disposeTabChatViews(tabId);
      piController.disposeTabSessions(tabId);
    });
  }

  if (chrome.windows?.onFocusChanged) {
    chrome.windows.onFocusChanged.addListener((windowId) => {
      if (windowId === chrome.windows.WINDOW_ID_NONE) return;
      if (state.windowId !== null && windowId !== state.windowId) return;
      inspectActiveTab();
    });
  }

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      inspectActiveTab();
    }
  });

  window.addEventListener("focus", async () => {
    const activeTab = await getOwnWindowActiveTab();
    if (
      activeTab?.id &&
      (activeTab.id !== state.page?.tabId || state.page?.discoverySource === "error")
    ) {
      inspectActiveTab({ tabId: activeTab.id });
    }
  });

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === "TAB_CONTEXT_CHANGED") {
      if (state.windowId !== null && msg.windowId !== null && msg.windowId !== undefined && msg.windowId !== state.windowId) {
        return;
      }
      inspectActiveTab({ tabId: msg.tabId ?? null, snapshot: msg.snapshot || null });
    }
  });

  // Re-evaluate media-matched theme-color / color-scheme if OS color scheme toggles
  if (typeof window.matchMedia === "function") {
    window.matchMedia("(prefers-color-scheme: light)").addEventListener("change", () => {
      inspectActiveTab();
    });
  }
}

// Bootstrap
async function init() {
  await ensureOwnWindowId();
  populateProviderSelect();
  wireEvents();
  await loadPersistedState();
  updateConfigUI();
  updateModelBar();
  await inspectActiveTab();
}

init();
