/**
 * Isolated-world passive listener that forwards debounced tool-change signals
 * to the extension background worker.
 *
 * Security: NEVER forwards any payload from the webpage. The background worker
 * always re-queries the tab authoritatively via chrome.scripting.executeScript.
 */
(() => {
  let debounceTimer = null;
  window.addEventListener("pi-webmcp:tools-changed", () => {
    if (debounceTimer) return;
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      chrome.runtime.sendMessage({ type: "PAGE_TOOLS_CHANGED" }).catch(() => {});
    }, 250);
  });
})();
