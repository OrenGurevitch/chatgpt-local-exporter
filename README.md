# chatgpt-local-exporter

`chatgpt-local-exporter` exports **ChatGPT conversations** and entire **ChatGPT Projects** to clean **Markdown (`.md`)** and lossless **JSON (`.json`)** locally, with zero dependencies and zero outbound network calls.

Rescue **max-length / read-only ChatGPT chats** when threads hit length limits or OpenAI's *Export Data* email is delayed, archive Project folders (`_PROJECT_CONTEXT.md`), batch-export open Chrome tabs, convert OpenAI's official `conversations.json` offline, and feed clean Markdown to **Codex**, **Claude Code**, **Cursor**, **Obsidian**, or **Notion**.

The unpacked Chrome extension runs directly on `chatgpt.com`, exporting a full Project and its read-only threads with live progress logging:

![ChatGPT Local Exporter running in Google Chrome](docs/preview.png)

---

## Three Ways to Use It

| Mode | Best For | Requirements |
|---|---|---|
| **1. Unpacked Chrome Extension** (`chrome-extension/`) | One-click export of Current Chat, Entire ChatGPT Project, or ALL Open Tabs into subfolders | Google Chrome on `https://chatgpt.com` (Windows 11, macOS, Linux; no store or Node.js) |
| **2. DevTools Console Script** (`console-export.js`) | Zero-install export from Chrome DevTools via native folder picker (`showDirectoryPicker`) | Google Chrome on `https://chatgpt.com` |
| **3. Offline JSON CLI** (`json_to_md.mjs`) | Offline conversion of OpenAI's `conversations.json` or saved `raw-json/` backups | Node.js 20+ (no `npm install`) |

*Browser note: Modes 1 and 2 require Google Chrome on `https://chatgpt.com`, not the standalone ChatGPT Desktop app.*

---

## Architecture & Capabilities

Common third-party ChatGPT exporters widen browser trust boundaries or break on long threads. `chatgpt-local-exporter` addresses each failure mode directly (full threat model in [`SECURITY.md`](./SECURITY.md)):

| Risk / Limitation | Design in `chatgpt-local-exporter` |
|---|---|
| Silent Chrome Web Store auto-updates & opaque `.crx` builds | Readable source loaded unpacked (`chrome-extension/`) or via DevTools (`console-export.js`); zero build step. |
| Over-broad permissions (`<all_urls>`, `allFrames`, background scripts, Drive OAuth) | MV3 `permissions`: `tabs`, `downloads`, `scripting`; `host_permissions`: `https://chatgpt.com/*`; no service worker or persistent content scripts (`lib/page-agent.js` runs on demand in Isolated World). |
| Unhashed remote CDNs (`@require` without SRI) & exfiltration risk | Zero dependencies; CSP `connect-src 'none'`; `assertSameOriginApiPath()` allows only relative `/api/*` and `/backend-api/*` `GET` calls (`npm run audit:security`). |
| DOM virtualization, broken KaTeX, & small (e.g., 8 MiB) capture caps on 20+ MB max-length chats | Fetches complete JSON from `/backend-api/conversation/<id>` and traverses `current_node -> parent` iteratively (zero recursion; tested past 2,500 turns). |
| Missing ChatGPT Projects in `/backend-api/conversations` | Queries `/backend-api/gizmos/snorlax/sidebar`, `/backend-api/gizmos/<id>`, and paginated `/backend-api/gizmos/<id>/conversations` (plus DOM link fallback); writes `_PROJECT_CONTEXT.md` (instructions + file manifest). |
| Broken non-Latin titles, duplicate overwrites, & popup XSS | NFC filenames (Latin, accented European, CJK, Arabic, Cyrillic, Greek), BiDi & Windows reserved-name guards (`CON`, `NUL`, `COM1–COM9`, `LPT1–LPT9`), `MAX_PATH` bounding, `__<short-id>` deduplication; UI uses `document.createElement()` + `textContent` (zero `eval`/`innerHTML`). |

- **YAML frontmatter & clean Markdown:** Writes structured metadata (`title`, `conversation_id`, `url`, timestamps, `model`, `gizmo_id`, `project_name`, counts, `source`), scales code fences past inner backticks, preserves raw LaTeX, cleans `<escape>` / `:::writing{...}` wrappers, and resolves or strips inline citations (`content_references`, `【...†...】`, `\uE200–\uE20F`, `\u{E0000}`).
- **Rich ChatGPT payloads:** Renders `text`, `model_dil_v2.fallbackMarkdown`, `multimodal_text` attachments, `code`, `execution_output` + `aggregate_result` images, `thoughts`/`reasoning_recap`, `tether_quote`, `tether_browsing_display` + `_cite_metadata`, Canvas (`canmore.*`), Deep Research (`widget_state`), `/share/` `linear_conversation`, flat `messages`, and optional alternate branches.
- **Workspace & pacing resilience:** Sends `Authorization: Bearer`, `oai-device-id`, and Team/Business `ChatGPT-Account-Id` (404 personal fallback), retries HTTP 401 once, honors HTTP 429 `Retry-After` (15/30/60 s fallback), and paces sequential requests with 600–950 ms jitter.

> **Live verification:** Tested on a 34-chat ChatGPT Project containing multi-megabyte, 2,500+ message max-length read-only threads with zero DOM fallbacks and zero leaked citation tokens.

---

## 1. Local Unpacked Chrome Extension (Recommended)

1. Download **Code -> Download ZIP** and extract (or `git clone`).
2. *(Batch tip)* Open `chrome://settings/downloads` and turn **OFF** *"Ask where to save each file before downloading"* so batch exports skip Save As dialogs.
3. Open `chrome://extensions`, enable **Developer mode** (top right), click **Load unpacked**, and select `chrome-extension/`.
4. *(Optional)* Pin **Local ChatGPT Markdown Exporter** from Chrome's Extensions toolbar menu.
5. Sign in to `https://chatgpt.com`, open the popup, and click:
   - **Export Current Chat:** Exports the active `/c/...`, `/g/.../c/...`, or `/share/...` tab.
   - **Export Current Project (All Chats):** Exports the active Project (or one chosen via **Load My Projects**) in a persistent tab plus `_PROJECT_CONTEXT.md`.
   - **Export ALL Open ChatGPT Tabs:** Deduplicates open chat/share tabs, handles sleeping tabs via an awake host tab, and exports sequentially.
   - **Open in Tab:** Opens the controls in a full persistent tab.

Options: **Downloads subfolder** (default `chatgpt-exports/YYYY-MM-DD`), raw `.json` (`raw-json/`), reasoning/thinking blocks, tool/Code Interpreter/web outputs, alternate branches, and DOM fallback.

### Output Layout

Top-level folders keep clean `.md` files for coding agents and notes; raw JSON lives in `raw-json/`:

```text
Downloads/chatgpt-exports/2026-11-28/
└── Q4-Architecture-Project/
    ├── _PROJECT_CONTEXT.md
    ├── 2026-11-28__Q4-Architecture-Review__a1b2c3d4.md
    ├── 2026-11-20__Design-Notes-設計メモ__e5f6a7b8.md
    └── raw-json/
        ├── _PROJECT_METADATA.json
        ├── 2026-11-28__Q4-Architecture-Review__a1b2c3d4.json
        └── 2026-11-20__Design-Notes-設計メモ__e5f6a7b8.json
```

---

## 2. Zero-Install DevTools Console Script

1. Open `https://chatgpt.com` in Google Chrome (on a chat or Project page).
2. Open DevTools Console: **Windows 11 / Linux** `F12` or `Ctrl + Shift + J` (**Console** tab); **macOS** `Cmd + Option + J`.
3. If Chrome blocks pasting, type `allow pasting` and press `Enter`.
4. Paste [`console-export.js`](./console-export.js), press `Enter`, and run:

```js
await exportCurrentChat();                   // Active chat (.md + raw-json/*.json)
await exportCurrentProject();                // Open Project + _PROJECT_CONTEXT.md
await listMyProjects();                      // List Projects & IDs (alias: listProjects())
await exportProject("g-p-YOUR_PROJECT_ID");  // Project by gizmo ID or URL
await exportChats([                          // Batch chat/share URLs or raw IDs
  "https://chatgpt.com/c/11111111-2222-3333-4444-555555555555",
  "https://chatgpt.com/g/g-p-YOUR_PROJECT_ID/c/66666666-7777-8888-9999-aaaaaaaaaaaa"
]);
```

Chrome opens a local folder picker (`window.showDirectoryPicker`); pass `{ useFolderPicker: false }` for standard Downloads. Supported flags: `includeJson`, `includeThoughts`, `includeToolOutputs`, `includeAlternateBranches`, `allowDomFallback`, `useFolderPicker`.

---

## 3. Offline `conversations.json` CLI

Convert OpenAI's official `conversations.json` archive or saved `raw-json/` backups offline with Node.js 20+ via [`core/converter.js`](./core/converter.js):

```bash
node json_to_md.mjs ./conversations.json --out ./clean-markdown
node json_to_md.mjs ./raw-json --out ./clean-markdown --branches
# Flags: --out <dir> (-o), --no-thoughts, --no-tools, --branches
```

---

## Troubleshooting & FAQ

<details>
<summary><strong>Does the exporter work in the standalone ChatGPT Desktop app?</strong></summary>

No. Unpacked extensions and DevTools scripts run in **Google Chrome** (or Chromium browsers supporting MV3) on `https://chatgpt.com`.

</details>

<details>
<summary><strong>Chrome Memory Saver put some tabs to sleep</strong></summary>

**Export ALL Open ChatGPT Tabs** routes sleeping tabs through any awake `chatgpt.com` tab. If all `chatgpt.com` tabs are sleeping, click one to wake it and retry.

</details>

<details>
<summary><strong>HTTP 403 or session / Cloudflare error</strong></summary>

Refresh the `chatgpt.com` tab to renew your session or pass a Cloudflare check, then retry.

</details>

<details>
<summary><strong>HTTP 429 rate-limit response</strong></summary>

Batch runs pause automatically on 429 (`Retry-After` or 15/30/60 s backoff). If a large export still hits 429, wait a few minutes and resume.

</details>

<details>
<summary><strong>Why are Project PDFs listed in <code>_PROJECT_CONTEXT.md</code> instead of downloaded?</strong></summary>

To keep `host_permissions` locked to `https://chatgpt.com/*`, the exporter skips presigned URLs on external hosts (such as `oaiusercontent.com`). Copy any files listed in `_PROJECT_CONTEXT.md` from the Project "Files" panel.

</details>

<details>
<summary><strong>What about Code Interpreter spreadsheets and <code>sandbox:/mnt/data/...</code> links?</strong></summary>

Markdown preserves `sandbox:/mnt/data/...` links, Python code, and execution outputs verbatim. Save binary spreadsheets directly from ChatGPT before its temporary sandbox expires.

</details>

<details>
<summary><strong>What does <code>[WARNING: DOM FALLBACK - MAY BE INCOMPLETE]</code> mean?</strong></summary>

When the API fails on an open tab and DOM fallback is enabled, the exporter saves visible DOM messages with that banner so you can tell DOM scrapes from lossless JSON exports.

</details>

---

## Legal, Privacy & Terms of Use

- **Personal backup & portability:** Reads only conversations and Projects already served to your authenticated `chatgpt.com` session, matching OpenAI's *Export Data* and data-portability principles (GDPR Art. 20, CCPA); zero data leaves your computer.
- **Read-only polite access:** Sends sequential same-origin `GET` requests with backoff; modifies no account state, scrapes no other users, and bypasses no auth, paywall, or anti-bot checks.
- **Independent project & disclaimer:** Unaffiliated with and unendorsed by OpenAI. Relies on undocumented internal web endpoints (`/api/auth/session`, `/backend-api/conversation/<id>`, `/backend-api/share/<id>`, `/backend-api/gizmos/*`) that OpenAI may change anytime. Strictly for personal archival of your own chats, not mass scraping or commercial redistribution. Informational only; not legal advice.

---

## Verification, Contributing & License

Node.js 20+, zero `dependencies` or `devDependencies`:

```bash
npm run check           # Syntax check .js/.mjs & verify converter mirrors
npm run audit:security  # Zero-external-URL, sink, CSP, icon & hygiene audit
npm test                # Run full test suite (node --test)
npm run sync            # Mirror core/converter.js into extension & console
npm run package:ext     # Build deterministic extension ZIP + SHA-256
```

See [`SECURITY.md`](./SECURITY.md), [`CONTRIBUTING.md`](./CONTRIBUTING.md), and [`LICENSE`](./LICENSE) (MIT).
