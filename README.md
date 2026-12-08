# chrome-pi-webmcp-agent

[![Install package](https://img.shields.io/badge/install-download%20extension-ffffff?style=flat-square)](https://richardanaya.github.io/chrome-pi-webmcp-agent/)

A Chrome Extension (Manifest V3) that runs the **Pi agent** (`@earendil-works/pi-agent-core` + `@earendil-works/pi-ai`) **directly inside the browser Side Panel** to securely discover, inspect, and control **WebMCP** tools on the current webpage.

No local bridge daemon, no open localhost ports, and no shell/filesystem access.

## Features

- **In-Browser Pi Agent Runtime**: Runs `@earendil-works/pi-agent-core` (`Agent`) and `@earendil-works/pi-ai` natively inside Chrome's Side Panel with streaming responses, collapsed Codemode & tool progress cards, clipboard image paste for vision models, follow-up & steering message queueing, one-click retry on failed turns, and abort/reset support.
- **Per-Tab & Per-Origin Session Isolation**: Every `(tab, origin)` pair maintains its own isolated Pi conversation history, Codemode `store()`/`load()` state, and session approvals — switching tabs restores each tab's chat, refreshing a tab clears its history, and multiple tabs on the same origin stay completely independent.
- **Adaptive Site Theming**: Automatically adapts the Side Panel palette to each website's standard `<meta name="theme-color">` and `<meta name="color-scheme">` metadata with WCAG AA contrast guarantees (defaulting to monochrome pitch-black when unset).
- **Simple Model Configuration**: Pick from 600+ built-in models across **Anthropic**, **OpenAI**, **Google Gemini**, **OpenRouter**, **OpenCode Zen**, **OpenCode Go**, **Groq**, **xAI**, **DeepSeek**, and **Mistral**, or connect any **Custom / Local** OpenAI- or Anthropic-compatible endpoint (Ollama, LM Studio, vLLM, llama.cpp).
- **Subscription Accounts**: Use an existing plan instead of an API key — **Claude Pro/Max**, **ChatGPT Plus/Pro**, or **SuperGrok / X Premium**. Sign-in runs in the browser (PKCE copy-code, loopback-URL paste, or device code), access tokens refresh automatically, and credentials follow the same session-only/local-only storage policy as API keys.
- **Standard WebMCP Discovery & Control** (no page-private globals or app-specific mirrors):
  - Native W3C / Chrome `document.modelContext` (`getTools` / `executeTool`)
  - Chromium `navigator.modelContextTesting` (`listTools` / `executeTool`)
  - Legacy / polyfill `navigator.modelContext`
  - Declarative HTML `<form toolname="..." tooldescription="...">` forms
  - Automatic `document_start` W3C `document.modelContext` fallback shim when Chrome's experimental WebMCP flag is not enabled (steps aside completely when native Chrome WebMCP is active).
- **WebMCP Inspector & Manual Runner**: Search tools, toggle individual tools on/off for Pi, inspect JSON Schemas, and manually execute any tool on the page.

## Security Model

1. **Zero Local Host Surface**: Pi runs exclusively inside Chrome's sandboxed extension process — zero shell execution, zero filesystem access, zero localhost bridge ports.
2. **Human-in-the-Loop Approval Gate**:
   - **Ask on mutating tools** *(default)*: Auto-runs tools explicitly annotated `readOnlyHint: true` (and not consequential/destructive); pauses with an inline Approval Card (`Approve once`, `Allow this session`, `Deny`) before any mutating or unannotated tool runs.
   - **Ask before every tool** *(zero-trust)* and **Auto-allow enabled tools** *(local dev mode)* also available.
3. **Origin-Pinned Execution**: The background worker verifies the target tab's current origin matches the origin where the tool was discovered and approved, preventing mid-call navigation hijacking.
4. **Prompt Injection Boundary Framing**: Every webpage tool result is length-bounded and wrapped inside per-call randomized cryptographic delimiters (`[WEBMCP_TOOL_RESULT_<nonce> ...]`) paired with untrusted-data system instructions.
5. **Credential Safety**: API keys and subscription OAuth tokens default to **session-only storage** (`chrome.storage.session`, wiped when Chrome closes), with an optional local-only persistence mode (`chrome.storage.local`, never cloud-synced). OAuth tokens are only sent to the provider that issued them and refresh automatically before requests. Custom remote endpoints require `https://` (`http://` permitted only on loopback).
6. **XSS-Hardened UI**: Strict MV3 CSP (`script-src 'self'; object-src 'none'; base-uri 'none'`) and zero `innerHTML` usage across the entire extension.

## Quick Start

1. **Load the extension in Chrome**:
   - Download and unzip the [latest release package](https://richardanaya.github.io/chrome-pi-webmcp-agent/) (or clone this repo and use the `extension/` folder)
   - Open `chrome://extensions`
   - Enable **Developer mode** (top right)
   - Click **Load unpacked** and select the unzipped extension folder (or `<repo>/extension`)
2. **Open a WebMCP-enabled webpage** (reload the tab once if it was already open before loading the extension so the `document_start` WebMCP shim is active if Chrome's flag is off).
3. **Click the Pi WebMCP toolbar icon** to open the Side Panel.
4. **Configure a model**: Open the **Config** tab, pick a provider + model, then either enter an API key, sign in with a subscription account, or point **Custom / Local** to `http://localhost:11434/v1` for Ollama. Click **Save**.
5. **Control the webpage**: Switch to **Chat** (switch models anytime from the Chat dropdown, press `Enter` while thinking to queue follow-ups or `Enter` on an empty box to send them immediately as guidance, `Esc` to stop, `Ctrl+V` to paste screenshots) or inspect/test tools directly in the **Tools** tab.

## Subscription Accounts

In **Config → Authentication**, choose **Subscription** for a supported provider:

- **Anthropic — Claude Pro/Max**: Opens Anthropic's sign-in page. Copy the code shown after approval and paste it into the side panel.
- **OpenAI — ChatGPT Plus/Pro**: Opens Sign in with ChatGPT. Chrome then tries to open a `127.0.0.1:1455` redirect page that cannot load; copy that full address from the URL bar and paste it into the side panel.
- **xAI — SuperGrok / X Premium**: Opens xAI's device authorization page and shows a code. The side panel polls xAI and finishes automatically after approval.

Tokens are refreshed before each message when they are close to expiry. Sign out in Config to delete the stored credential. The **Wipe Credentials** button removes both API keys and subscription tokens.

## Package & Website

The repository ships a static GitHub Pages site in `site/` with an installable extension package:

```bash
# Build the runtime, produce site/download/*.zip + latest.json, and publish
# the site to the gh-pages branch.
bun run build:ci
npm run package:extension
npm run deploy:pages
```

The site links to `site/download/pi-webmcp-agent-extension.zip`. GitHub Pages serves the `gh-pages` branch at <https://richardanaya.github.io/chrome-pi-webmcp-agent/>. After downloading, unzip the package and load it through `chrome://extensions → Load unpacked`.

## Development & Tests

```bash
# Rebuild the in-browser Pi runtime bundle (extension/dist/pi-runtime.bundle.js)
npm run build
# or: mise exec bun@latest -- bun run scripts/build.mjs

# Run unit & integration tests
npm test
# or: node --test tests/*.test.mjs
```

## License

MIT License — Copyright (c) 2026 Richard Anaya. See [LICENSE](LICENSE).
