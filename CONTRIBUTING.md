# Contributing to `chatgpt-local-exporter`

Pull requests must keep `chatgpt-local-exporter` zero-dependency, zero-external-network, and readable in plain JavaScript.

## Design Rules

1. **Zero dependencies:** Keep `dependencies` and `devDependencies` empty; use browser Web APIs and Node.js 20+ built-ins only.
2. **Same-origin `GET` only:** Allow only relative `/api/*` and `/backend-api/*` paths on `https://chatgpt.com` checked by `assertSameOriginApiPath()`.
3. **No bundler or minifier:** Keep runtime files plain JavaScript for two-minute audits.
4. **Zero dangerous sinks:** Ban `eval()`, `new Function()`, `innerHTML`, `outerHTML`, `document.write`, `XMLHttpRequest`, `WebSocket`, and `sendBeacon`; build DOM with `createElement()` + `textContent`.
5. **Minimal MV3 manifest:** Keep `chrome-extension/manifest.json` scoped to `tabs`, `downloads`, `scripting`, and `https://chatgpt.com/*`.

## Single Source of Truth

Edit [`core/converter.js`](./core/converter.js) for parsing, sanitization, citation, or Markdown changes, then run `npm run sync`. Never hand-edit `chrome-extension/lib/converter.js` or the embedded converter block in `console-export.js`.

- `core/converter.js`: Canonical converter and sanitizer.
- `chrome-extension/`: MV3 manifest, on-demand `lib/page-agent.js`, popup/batch UI, synced `lib/converter.js`.
- `console-export.js` & `json_to_md.mjs`: Standalone DevTools script and offline CLI.
- `scripts/` & `tests/converter.test.mjs`: Sync, syntax, security/hygiene audit, packager, and Node test suite.

## Workflow (Node.js 20+, no `npm install`)

```bash
npm run sync            # Mirror core/converter.js into extension & console
npm run check           # Syntax check .js/.mjs & verify mirror parity
npm run audit:security  # External-URL, sink, CSP, icon & hygiene audit
npm test                # Run full test suite (node --test)
npm run package:ext     # Optional: verify ZIP packaging (remove dist/ after)
```

For extension changes, click **Reload** in `chrome://extensions`, test on `https://chatgpt.com` (chats, read-only threads, Projects), and verify zero console errors.

## Pull Request Checklist

- [ ] Run `npm run sync`, `npm run check`, `npm run audit:security`, and `npm test`.
- [ ] Add synthetic regression tests in `tests/converter.test.mjs` for parser, citation, or filename changes.
- [ ] Confirm zero private transcripts, cookies, tokens, or local paths appear in files or commits.
- [ ] Update `README.md` or `SECURITY.md` if UI labels, CLI flags, or security invariants changed.
