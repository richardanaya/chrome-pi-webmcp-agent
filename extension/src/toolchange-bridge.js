/**
 * Isolated-world passive listener that forwards debounced tool-change and
 * theme-metadata-change signals to the extension background worker.
 *
 * Security: NEVER forwards any payload from the webpage. The background worker
 * always re-queries the tab authoritatively via chrome.scripting.executeScript.
 */
(() => {
  let toolDebounceTimer = null;
  window.addEventListener("pi-webmcp:tools-changed", () => {
    if (toolDebounceTimer) return;
    toolDebounceTimer = setTimeout(() => {
      toolDebounceTimer = null;
      chrome.runtime.sendMessage({ type: "PAGE_TOOLS_CHANGED" }).catch(() => {});
    }, 250);
  });

  // Watch for dynamic `<meta name="theme-color">` / `<meta name="color-scheme">` updates on SPAs
  let themeDebounceTimer = null;
  const notifyThemeChange = () => {
    if (themeDebounceTimer) return;
    themeDebounceTimer = setTimeout(() => {
      themeDebounceTimer = null;
      chrome.runtime.sendMessage({ type: "PAGE_THEME_CHANGED" }).catch(() => {});
    }, 150);
  };

  const isThemeMeta = (node) => {
    if (!node || node.nodeType !== 1 || node.tagName !== "META") return false;
    const name = (node.getAttribute("name") || "").toLowerCase();
    return name === "theme-color" || name === "color-scheme";
  };

  const attachHeadObserver = () => {
    const target = document.head || document.documentElement;
    if (!target || typeof MutationObserver === "undefined") return;
    const observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.type === "attributes" && isThemeMeta(m.target)) {
          notifyThemeChange();
          return;
        }
        if (m.type === "childList") {
          for (const node of m.addedNodes) {
            if (isThemeMeta(node)) {
              notifyThemeChange();
              return;
            }
          }
          for (const node of m.removedNodes) {
            if (isThemeMeta(node)) {
              notifyThemeChange();
              return;
            }
          }
        }
      }
    });
    observer.observe(target, {
      childList: true,
      subtree: target === document.documentElement,
      attributes: true,
      attributeFilter: ["content", "media", "name"],
    });
  };

  if (document.head) {
    attachHeadObserver();
  } else {
    document.addEventListener("DOMContentLoaded", attachHeadObserver, { once: true });
  }
})();
