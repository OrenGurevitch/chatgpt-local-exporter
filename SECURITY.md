# Security Model, Privacy & Audit Guide

Every runtime file in `chatgpt-local-exporter` is plain, unminified JavaScript designed for a two-minute audit verifying that transcripts, Project instructions, and session credentials stay on `chatgpt.com` and local disk.

---

## Threat Model & Controls

| Common Exporter Risk | Control in `chatgpt-local-exporter` |
|---|---|
| Silent Chrome Web Store auto-updates & opaque `.crx` builds | Readable source loaded unpacked (`chrome-extension/`) or via DevTools (`console-export.js`); zero build step. |
| Over-broad permissions (`<all_urls>`, `allFrames`, background scripts, OAuth) | MV3 `permissions`: `tabs`, `downloads`, `scripting`; `host_permissions`: `https://chatgpt.com/*`; no service worker or persistent content scripts. |
| Unhashed remote CDN scripts (`@require` without SRI) | Zero runtime or dev dependencies, zero remote scripts, zero telemetry. |
| Out-of-origin exfiltration | Extension CSP `connect-src 'none'`; strict relative-path guard before every `fetch()`. |
| Presigned external storage downloads | `_PROJECT_CONTEXT.md` lists uploaded Project files without fetching external hosts (e.g., `oaiusercontent.com`). |
| Popup XSS from untrusted chat titles | Zero `eval`, `new Function`, `innerHTML`, `outerHTML`, or `document.write`; DOM built with `createElement()` + `textContent`. |
| Traversal, BiDi spoofing, & Windows filename hazards | Normalized, bounded, sanitized relative folder and file paths with `__<short-id>` deduplication. |

---

## Enforced Runtime Invariants

- **Network & CSP:** `core/converter.js`, `chrome-extension/lib/converter.js`, `chrome-extension/popup.js`, and `json_to_md.mjs` make zero network calls. `chrome-extension/manifest.json` enforces `extension_pages` CSP `script-src 'self'; object-src 'none'; connect-src 'none';`. `chrome-extension/lib/page-agent.js` and `console-export.js` validate every relative path through `assertSameOriginApiPath()` against `/^\/(?:api|backend-api)\/[a-zA-Z0-9_./?=&%~-]+$/` (blocking `//` and `..`) and verify `location.hostname` is `chatgpt.com` or `www.chatgpt.com` (`page-agent.js` per request; `console-export.js` on load).
- **On-Demand Isolation:** Clicking an export button injects `lib/page-agent.js` via `chrome.scripting.executeScript` in Chrome's Isolated World without mutating page globals.
- **Read-Only Access & Rate Respect:** All `fetch()` calls use `method: 'GET'` with `credentials: 'include'`, sequential 600–950 ms jitter, HTTP 429 `Retry-After` backoff (15/30/60 s fallback), and clean stops on HTTP 403 without bypassing auth, paywalls, or anti-bot checks.
- **Path Safety:** `sanitizeRelativeFolderPath()` strips leading slashes, drive prefixes (`C:`), `.` / `..`, and OS-illegal characters. Filenames normalize Unicode (NFC), strip control and BiDi override characters (`U+202A–U+202E`, `U+2066–U+2069`), guard Windows reserved names (`CON`, `PRN`, `AUX`, `NUL`, `COM1–COM9`, `LPT1–LPT9`), bound Windows `MAX_PATH`, append `__<short-id>`, and deduplicate case-insensitively.

```text
https://chatgpt.com (same-origin GET /api/auth/session & /backend-api/*)
  -> In-browser memory (core/converter.js -> Markdown + optional raw JSON)
  -> Local disk (Chrome Downloads subfolder or showDirectoryPicker folder)
```

---

## 2-Minute Local Verification

Run the zero-dependency verification suite (Node.js 20+):

```bash
npm run check           # Syntax check .js/.mjs & verify converter mirrors
npm run audit:security  # External-URL, sink, MV3 CSP, icon & repo hygiene check
npm test                # Full unit, stress & sandbox test suite
npm run package:ext     # Optional: deterministic ZIP + SHA-256
```

Direct `grep` audit across all runtime files:

```bash
grep -rnE "https?://|eval\(|new Function|innerHTML|outerHTML|document\.write|XMLHttpRequest|WebSocket|sendBeacon" \
  core/ chrome-extension/ console-export.js json_to_md.mjs
```

Expected result: `https://chatgpt.com` references only (tab matching, origin defaults, canonical URLs) and zero dangerous sinks.

---

## Privacy & Terms-of-Use Posture

- **Data portability:** Reads only conversations and Projects already served to your authenticated `chatgpt.com` session, matching OpenAI's *Export Data* and personal portability rights (GDPR Art. 20, CCPA).
- **Respectful pacing:** Read-only sequential `GET` calls (600–950 ms jitter, `Retry-After` backoff) avoid abusive load and respect all access boundaries.
- **Disclaimer:** Independent open-source project unaffiliated with OpenAI. Relies on undocumented internal web endpoints (`/api/auth/session`, `/backend-api/conversation/<id>`, `/backend-api/share/<id>`, `/backend-api/gizmos/*`) subject to change anytime. Personal archival of your own chats only, not mass scraping or commercial redistribution. Informational only; not legal advice.

---

## Reporting Security Issues

- Report vulnerabilities via GitHub private security advisories (if enabled) or a minimal issue.
- Never attach private transcripts, raw personal JSON, cookies, or `accessToken` values; supply a minimal synthetic fixture.
