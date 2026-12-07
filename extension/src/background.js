import { discoverWebMcpToolsInPage, executeWebMcpToolInPage } from "./webmcp-page.js";

const RESTRICTED_PREFIXES = [
  "chrome://",
  "chrome-extension://",
  "edge://",
  "about:",
  "devtools://",
  "view-source:",
  "https://chromewebstore.google.com/",
  "https://chrome.google.com/webstore",
];

function isInspectableUrl(url) {
  if (!url || typeof url !== "string") return false;
  return !RESTRICTED_PREFIXES.some((prefix) => url.startsWith(prefix));
}

async function getActiveTab() {
  let tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tabs.length) {
    tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  }
  return tabs[0] || null;
}

function renderToolbarIconImageData(size, count) {
  const canvas = new OffscreenCanvas(size, size);
  const ctx = canvas.getContext("2d");
  const s = size / 32;

  ctx.clearRect(0, 0, size, size);

  // Rounded pitch-black base tile
  const pad = 1.5 * s;
  const w = size - pad * 2;
  const r = 7 * s;
  ctx.beginPath();
  ctx.roundRect(pad, pad, w, w, r);
  ctx.fillStyle = "#000000";
  ctx.fill();
  ctx.lineWidth = Math.max(1, 1.1 * s);
  ctx.strokeStyle = "#3f3f46";
  ctx.stroke();

  // Crisp monochrome π glyph (slightly shifted up-left when counter pill is shown)
  ctx.save();
  if (count > 0) {
    ctx.translate(-1.6 * s, -1.6 * s);
    ctx.scale(0.88, 0.88);
    ctx.translate(1.8 * s, 1.8 * s);
  }
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = Math.max(1.5, 2.75 * s);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  // Top bar
  ctx.beginPath();
  ctx.moveTo(7.5 * s, 11 * s);
  ctx.lineTo(24.5 * s, 11 * s);
  ctx.stroke();

  // Left leg
  ctx.beginPath();
  ctx.moveTo(12 * s, 11 * s);
  ctx.lineTo(12 * s, 21 * s);
  ctx.quadraticCurveTo(12 * s, 23.5 * s, 9.6 * s, 23.8 * s);
  ctx.stroke();

  // Right leg
  ctx.beginPath();
  ctx.moveTo(19.2 * s, 11 * s);
  ctx.lineTo(19.2 * s, 20.4 * s);
  ctx.quadraticCurveTo(19.2 * s, 23.5 * s, 22.2 * s, 23.5 * s);
  ctx.stroke();
  ctx.restore();

  // Compact tiny counter pill tucked in the bottom-right corner
  if (count > 0) {
    const label = count > 99 ? "99+" : String(count);
    const fontSize = Math.round((label.length >= 3 ? 7.4 : 8.4) * s);
    ctx.font = `700 ${fontSize}px ui-monospace, "SF Mono", Menlo, monospace`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    const textW = ctx.measureText(label).width;
    const pillH = Math.max(9 * s, fontSize + 3.2 * s);
    const pillW = Math.max(pillH, textW + 4.4 * s);
    const pillX = size - pillW - 0.5 * s;
    const pillY = size - pillH - 0.5 * s;
    const pillR = pillH / 2;

    // Dark cutout halo so the small pill pops crisply over the icon
    ctx.beginPath();
    ctx.roundRect(pillX - 1.2 * s, pillY - 1.2 * s, pillW + 2.4 * s, pillH + 2.4 * s, pillR + 1.2 * s);
    ctx.fillStyle = "#000000";
    ctx.fill();

    // High-contrast monochrome white pill with black digits
    ctx.beginPath();
    ctx.roundRect(pillX, pillY, pillW, pillH, pillR);
    ctx.fillStyle = "#ffffff";
    ctx.fill();

    ctx.fillStyle = "#000000";
    ctx.fillText(label, pillX + pillW / 2, pillY + pillH / 2 + 0.45 * s);
  }

  return ctx.getImageData(0, 0, size, size);
}

async function updateBadgeForTab(tabId, count) {
  try {
    if (!tabId) return;
    // Always clear Chrome's oversized native badge in favor of our compact bottom-right icon counter
    await chrome.action.setBadgeText({ tabId, text: "" });
    if (count > 0 && typeof OffscreenCanvas !== "undefined") {
      await chrome.action.setIcon({
        tabId,
        imageData: {
          16: renderToolbarIconImageData(16, count),
          32: renderToolbarIconImageData(32, count),
        },
      });
    } else {
      await chrome.action.setIcon({
        tabId,
        path: {
          16: "icons/icon-16.png",
          32: "icons/icon-32.png",
          48: "icons/icon-48.png",
        },
      });
    }
  } catch {
    // Tab may have closed
  }
}

async function inspectTab(tabId) {
  let tab;
  try {
    tab = tabId ? await chrome.tabs.get(tabId) : await getActiveTab();
  } catch {
    return {
      ok: false,
      restricted: true,
      page: { tabId: null, url: "", origin: "", title: "", discoverySource: "none" },
      tools: [],
      error: "No active browser tab found.",
    };
  }

  if (!tab || !tab.id) {
    return {
      ok: false,
      restricted: true,
      page: { tabId: null, url: "", origin: "", title: "", discoverySource: "none" },
      tools: [],
      error: "No active browser tab found.",
    };
  }

  if (!isInspectableUrl(tab.url)) {
    await updateBadgeForTab(tab.id, 0);
    return {
      ok: true,
      restricted: true,
      page: {
        tabId: tab.id,
        url: tab.url || "",
        origin: "",
        title: tab.title || "Restricted browser page",
        discoverySource: "restricted",
      },
      capabilities: {
        documentModelContext: false,
        nativeWebMcp: false,
        polyfillWebMcp: false,
        navigatorModelContextTesting: false,
        navigatorModelContext: false,
        isSecureContext: false,
      },
      tools: [],
    };
  }

  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      world: "MAIN",
      func: discoverWebMcpToolsInPage,
    });
    const payload = results?.[0]?.result;
    if (!payload) {
      throw new Error("Could not read WebMCP context from page");
    }

    await updateBadgeForTab(tab.id, payload.tools.length);

    return {
      ok: true,
      restricted: false,
      page: {
        tabId: tab.id,
        url: payload.url || tab.url || "",
        origin: payload.origin || "",
        title: payload.title || tab.title || "",
        discoverySource: payload.discoverySource || "none",
      },
      capabilities: payload.capabilities || {},
      tools: payload.tools || [],
    };
  } catch (err) {
    await updateBadgeForTab(tab.id, 0);
    return {
      ok: false,
      restricted: false,
      page: {
        tabId: tab.id,
        url: tab.url || "",
        origin: "",
        title: tab.title || "",
        discoverySource: "error",
      },
      tools: [],
      error: err?.message || "Failed to inspect tab",
    };
  }
}

async function executeToolOnTab({ tabId, expectedOrigin, toolName, args, source }) {
  const tab = tabId ? await chrome.tabs.get(tabId).catch(() => null) : await getActiveTab();
  if (!tab || !tab.id || !isInspectableUrl(tab.url)) {
    return { ok: false, error: "Target tab is unavailable or restricted." };
  }

  // Security: verify the tab has NOT navigated to a different origin since discovery/approval
  if (expectedOrigin) {
    let currentOrigin = "";
    try {
      currentOrigin = new URL(tab.url).origin;
    } catch {
      currentOrigin = "";
    }
    if (currentOrigin && currentOrigin !== expectedOrigin) {
      return {
        ok: false,
        error: `Security block: tab origin changed from "${expectedOrigin}" to "${currentOrigin}".`,
      };
    }
  }

  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      world: "MAIN",
      func: executeWebMcpToolInPage,
      args: [toolName, args || {}, source || ""],
    });
    const outcome = results?.[0]?.result;
    if (!outcome) {
      return { ok: false, error: "No response returned from WebMCP tool." };
    }
    return outcome;
  } catch (err) {
    return { ok: false, error: err?.message || "Tool execution failed" };
  }
}

function notifySidePanelTabChanged(tabId) {
  chrome.runtime.sendMessage({ type: "TAB_CONTEXT_CHANGED", tabId }).catch(() => {});
}

// Open side panel when extension toolbar icon is clicked
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

chrome.tabs.onActivated.addListener(({ tabId }) => {
  inspectTab(tabId).catch(() => {});
  notifySidePanelTabChanged(tabId);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (tab.active && (changeInfo.status === "complete" || changeInfo.url)) {
    inspectTab(tabId).catch(() => {});
    notifySidePanelTabChanged(tabId);
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // Security: strictly reject messages from any sender other than our own extension
  if (sender.id !== chrome.runtime.id) {
    return false;
  }

  // Passive signal from our isolated content script when a webpage dynamically registers WebMCP tools
  if (message?.type === "PAGE_TOOLS_CHANGED" && sender.tab?.id) {
    if (sender.tab.active) {
      inspectTab(sender.tab.id).then(() => notifySidePanelTabChanged(sender.tab.id)).catch(() => {});
    }
    sendResponse({ ok: true });
    return false;
  }

  if (message?.type === "INSPECT_ACTIVE_TAB") {
    inspectTab(message.tabId).then(sendResponse);
    return true;
  }

  if (message?.type === "EXECUTE_WEBMCP_TOOL") {
    executeToolOnTab({
      tabId: message.tabId,
      expectedOrigin: message.expectedOrigin,
      toolName: message.toolName,
      args: message.args,
      source: message.source,
    }).then(sendResponse);
    return true;
  }

  return false;
});
