/**
 * Standalone ChatGPT-to-Markdown DevTools Console Exporter
 * (Zero Extension Required, 100% Local, Zero External Network)
 *
 * Works in Google Chrome on Windows 11 and macOS at https://chatgpt.com
 * (Note: First-time Chrome DevTools paste requires typing "allow pasting" + Enter.)
 *
 * Security invariants:
 * - Strictly same-origin relative API requests ONLY (/api/* and /backend-api/*).
 * - Zero external domains, zero analytics, zero dynamic code execution, zero raw HTML injection.
 * - Preserves multilingual Unicode/CJK/European titles safely; prevents duplicate-title collisions.
 *
 * Quick commands after pasting:
 *   await exportCurrentChat()                 // Export currently open chat (.md + .json)
 *   await exportCurrentProject()              // Export ALL chats + instructions in current Project
 *   await listMyProjects()                    // List all your ChatGPT Projects & IDs
 *   await exportProject("g-p-...")            // Export any Project by ID or Project URL
 *   await exportChats(["url1", "url2", ...])  // Batch-export a list of chat URLs
 *
 * Optional flags (pass as last argument, e.g. await exportCurrentProject({ includeJson: false })):
 *   {
 *     includeJson: true,               // Save lossless raw .json backup (in raw-json/ when using folder picker)
 *     includeThoughts: true,           // Include reasoning/thinking blocks
 *     includeToolOutputs: true,        // Include tool calls, Code Interpreter & browsing outputs
 *     includeAlternateBranches: false, // Include edited/regenerated alternate branches
 *     allowDomFallback: true,          // Fallback to DOM scraping if API fails on current tab
 *     useFolderPicker: true,           // Use Chrome native folder picker (falls back to browser Downloads)
 *   }
 */
(function () {
  'use strict';

  if (
    typeof location === 'undefined' ||
    (location.hostname !== 'chatgpt.com' && location.hostname !== 'www.chatgpt.com')
  ) {
    console.error('[ChatGPT Exporter] Please run this script while on https://chatgpt.com.');
    return;
  }

  // === BEGIN CORE CONVERTER (verbatim mirror of core/converter.js) ===
  const __coreRoot = {};
  (function (globalThis) {
    const module = undefined;
/**
 * ChatGPT-to-Markdown Core Converter (Zero Dependencies, 100% Local)
 *
 * Universal module: works in Chrome Extension pages, chrome.scripting,
 * Chrome DevTools Console, and Node.js (CommonJS or ESM default import).
 *
 * Security invariants:
 * - Zero network calls (100% pure offline string/JSON transformation).
 * - Zero dynamic code execution.
 * - Strictly iterative graph traversal (zero recursion on conversation nodes).
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module && module.exports) {
    module.exports = api;
  } else {
    root.ChatGPTExporterCore = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const ALLOWED_HOSTS = new Set(['chatgpt.com', 'www.chatgpt.com', 'chat.openai.com']);
  const SAFE_ID_RE = /^[a-zA-Z0-9_-]{6,128}$/;
  const WINDOWS_RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

  // Characters forbidden on Windows or macOS filesystems, plus ASCII control chars
  // and Unicode bidirectional override / invisible formatting chars that can spoof names.
  const ILLEGAL_FILENAME_CHARS_RE = /[<>:"/\\|?*\u0000-\u001F\u007F\u202A-\u202E\u2066-\u2069\u200E\u200F\uFEFF]/g;

  /**
   * Extract the canonical gizmo/project ID from a `/g/<segment>` URL path segment.
   * Handles percent-encoded multilingual slugs (e.g., UTF-8 `%E8%A8%AD%E8%A8%88`) cleanly!
   * Examples:
   * - "g-p-67a1b2c3d4e58191aabbccddeeff0011-%E8%A8%AD%E8%A8%88-%E3%83%A1%E3%83%A2" -> "g-p-67a1b2c3d4e58191aabbccddeeff0011"
   * - "g-AbCdEf123-custom-gpt" -> "g-AbCdEf123"
   */
  function extractCanonicalGizmoId(rawSegment) {
    if (typeof rawSegment !== 'string' || !rawSegment.trim()) {
      return null;
    }
    const segment = rawSegment.trim();
    // Project IDs: g-p-<hex id> optionally followed by -<slug> (including %XX encoded Unicode)
    const projectMatch = segment.match(/^(g-p-[0-9a-fA-F]{16,64})(?:-.*)?$/);
    if (projectMatch) {
      return projectMatch[1];
    }
    // Generic project ID with non-hex token
    const projectGenericMatch = segment.match(/^(g-p-[a-zA-Z0-9]{8,64})(?:-.*)?$/);
    if (projectGenericMatch) {
      return projectGenericMatch[1];
    }
    // Custom GPT IDs: g-<alnum id> optionally followed by -<slug>
    const customGptMatch = segment.match(/^(g-[a-zA-Z0-9]{6,64})(?:-.*)?$/);
    if (customGptMatch) {
      return customGptMatch[1];
    }
    return SAFE_ID_RE.test(segment) ? segment : null;
  }

  /**
   * Safely decode a percent-encoded slug tail (e.g. Unicode project name in URL) for display.
   */
  function extractGizmoSlugDisplay(rawSegment, gizmoId) {
    if (typeof rawSegment !== 'string' || !gizmoId) return null;
    if (!rawSegment.startsWith(gizmoId + '-')) return null;
    const tail = rawSegment.slice(gizmoId.length + 1);
    if (!tail) return null;
    try {
      return decodeURIComponent(tail).replace(/-/g, ' ').trim() || null;
    } catch (_) {
      return tail.replace(/-/g, ' ').trim() || null;
    }
  }

  /**
   * Parse a ChatGPT conversation, Project, Custom GPT, or share URL.
   * Uses segment splitting (equivalent to [^/]+) so URL-encoded multilingual
   * project slugs (`%XX...`) work seamlessly while IDs are strictly validated.
   */
  function parseChatGPTUrl(urlString) {
    const empty = {
      kind: 'unknown',
      conversationId: null,
      gizmoId: null,
      rawGizmoSegment: null,
      gizmoSlugName: null,
      isProject: false,
      origin: null,
      canonicalUrl: null,
    };
    if (typeof urlString !== 'string' || !urlString.trim()) {
      return empty;
    }

    let parsed;
    try {
      parsed = new URL(urlString.trim());
    } catch (_) {
      return empty;
    }

    if (parsed.protocol !== 'https:' || !ALLOWED_HOSTS.has(parsed.hostname.toLowerCase())) {
      return empty;
    }

    const origin = parsed.origin;
    const segments = parsed.pathname.split('/').filter(Boolean);

    // /c/<conversationId>
    if (segments.length >= 2 && segments[0] === 'c') {
      const convId = segments[1];
      if (!SAFE_ID_RE.test(convId)) return empty;
      return {
        kind: 'conversation',
        conversationId: convId,
        gizmoId: null,
        rawGizmoSegment: null,
        gizmoSlugName: null,
        isProject: false,
        origin,
        canonicalUrl: `${origin}/c/${convId}`,
      };
    }

    // /g/<gizmoSegment>/...
    if (segments.length >= 2 && segments[0] === 'g') {
      const rawGizmoSegment = segments[1];
      const gizmoId = extractCanonicalGizmoId(rawGizmoSegment);
      const gizmoSlugName = extractGizmoSlugDisplay(rawGizmoSegment, gizmoId);
      const isProject = typeof gizmoId === 'string' && gizmoId.startsWith('g-p-');

      // /g/<gizmoSegment>/c/<conversationId>
      if (segments.length >= 4 && segments[2] === 'c') {
        const convId = segments[3];
        if (!SAFE_ID_RE.test(convId)) return empty;
        return {
          kind: 'conversation',
          conversationId: convId,
          gizmoId,
          rawGizmoSegment,
          gizmoSlugName,
          isProject,
          origin,
          canonicalUrl: `${origin}/g/${rawGizmoSegment}/c/${convId}`,
        };
      }

      // /g/<gizmoSegment>/project/c/<conversationId>
      if (segments.length >= 5 && segments[2] === 'project' && segments[3] === 'c') {
        const convId = segments[4];
        if (!SAFE_ID_RE.test(convId)) return empty;
        return {
          kind: 'conversation',
          conversationId: convId,
          gizmoId,
          rawGizmoSegment,
          gizmoSlugName,
          isProject: true,
          origin,
          canonicalUrl: `${origin}/g/${rawGizmoSegment}/c/${convId}`,
        };
      }

      // /g/<gizmoSegment>/project or /g/g-p-...
      if ((segments.length >= 3 && segments[2] === 'project') || isProject) {
        if (!gizmoId) return empty;
        return {
          kind: 'project',
          conversationId: null,
          gizmoId,
          rawGizmoSegment,
          gizmoSlugName,
          isProject: true,
          origin,
          canonicalUrl: `${origin}/g/${rawGizmoSegment}/project`,
        };
      }

      if (gizmoId) {
        return {
          kind: 'gizmo',
          conversationId: null,
          gizmoId,
          rawGizmoSegment,
          gizmoSlugName,
          isProject: false,
          origin,
          canonicalUrl: `${origin}/g/${rawGizmoSegment}`,
        };
      }
    }

    // /share/<shareId> or /share/<locale-or-e>/<shareId>
    if (segments.length >= 2 && segments[0] === 'share') {
      const shareId =
        segments.length >= 3 && /^[a-z]{1,8}$/i.test(segments[1])
          ? segments[2]
          : segments[1];
      if (!SAFE_ID_RE.test(shareId)) return empty;
      return {
        kind: 'share',
        conversationId: shareId,
        gizmoId: null,
        rawGizmoSegment: null,
        gizmoSlugName: null,
        isProject: false,
        origin,
        canonicalUrl: `${origin}/share/${shareId}`,
      };
    }

    return empty;
  }

  /**
   * Normalize pagination cursors: accepts non-empty strings OR finite numbers.
   */
  function normalizeCursor(cursor) {
    if (typeof cursor === 'string' && cursor.length > 0) {
      return cursor;
    }
    if (typeof cursor === 'number' && Number.isFinite(cursor)) {
      return String(cursor);
    }
    return null;
  }

  /**
   * Normalize `/backend-api/gizmos/snorlax/sidebar` Project listings defensively.
   * Unwraps `item?.gizmo?.gizmo || item?.gizmo || item` as observed across versions.
   */
  function extractSidebarProjects(payload, options) {
    const opts = options || {};
    const origin = opts.origin || 'https://chatgpt.com';
    if (!payload || typeof payload !== 'object') {
      return { projects: [], nextCursor: null };
    }

    const rawItems = Array.isArray(payload.items)
      ? payload.items
      : Array.isArray(payload)
        ? payload
        : [];
    const nextCursor = normalizeCursor(payload.cursor ?? payload.next_cursor);

    const seen = new Set();
    const projects = [];

    for (let i = 0; i < rawItems.length; i++) {
      const item = rawItems[i];
      if (!item || typeof item !== 'object') continue;
      const raw = (item.gizmo && item.gizmo.gizmo) || item.gizmo || item;
      const id = raw && typeof raw.id === 'string' ? raw.id : null;
      if (!id || !SAFE_ID_RE.test(id) || seen.has(id)) continue;
      seen.add(id);

      const title =
        (raw.display && typeof raw.display.name === 'string' && raw.display.name.trim()) ||
        (typeof raw.name === 'string' && raw.name.trim()) ||
        id;

      const previewPayload = item.conversations && Array.isArray(item.conversations.items)
        ? item.conversations.items
        : [];
      const previewChats = extractProjectConversations(previewPayload, {
        origin,
        gizmoId: id,
      }).items;

      projects.push({
        id,
        title,
        isProject: id.startsWith('g-p-'),
        previewChats,
        url: `${origin}/g/${id}/project`,
      });
    }

    return { projects, nextCursor };
  }

  /**
   * Normalize Project / Gizmo conversation listing responses from
   * `/backend-api/gizmos/<gizmo_id>/conversations?cursor=<cursor>&limit=50`
   * (or `/backend-api/conversations` or preview lists).
   */
  function extractProjectConversations(payload, options) {
    const opts = options || {};
    const origin = opts.origin || 'https://chatgpt.com';
    const fallbackGizmoId = opts.gizmoId || null;
    const rawGizmoSegment = opts.rawGizmoSegment || fallbackGizmoId;

    if (!payload || typeof payload !== 'object') {
      return { items: [], nextCursor: null };
    }

    let rawList = [];
    let nextCursor = null;

    if (Array.isArray(payload)) {
      rawList = payload;
    } else if (Array.isArray(payload.items)) {
      rawList = payload.items;
      nextCursor = payload.cursor ?? payload.next_cursor ?? null;
    } else if (Array.isArray(payload.conversations)) {
      rawList = payload.conversations;
      nextCursor = payload.cursor ?? payload.next_cursor ?? null;
    } else if (payload.conversations && Array.isArray(payload.conversations.items)) {
      rawList = payload.conversations.items;
      nextCursor = payload.conversations.cursor ?? payload.cursor ?? null;
    }

    const seen = new Set();
    const items = [];

    for (let i = 0; i < rawList.length; i++) {
      const entry = rawList[i];
      if (!entry || typeof entry !== 'object') continue;

      const id = entry.id || entry.conversation_id;
      if (typeof id !== 'string' || !SAFE_ID_RE.test(id) || seen.has(id)) continue;
      seen.add(id);

      const gizmoId = entry.gizmo_id || fallbackGizmoId || null;
      const segmentForUrl = rawGizmoSegment || gizmoId;
      const url = segmentForUrl
        ? `${origin}/g/${segmentForUrl}/c/${id}`
        : `${origin}/c/${id}`;

      items.push({
        id,
        title: typeof entry.title === 'string' && entry.title.trim() ? entry.title.trim() : 'Untitled Chat',
        createTime: entry.create_time ?? null,
        updateTime: entry.update_time ?? null,
        pinnedTime: entry.pinned_time ?? null,
        isStarred: Boolean(entry.is_starred),
        gizmoId,
        url,
      });
    }

    return {
      items,
      nextCursor: normalizeCursor(nextCursor),
    };
  }

  /**
   * Pure helper for DOM fallback: given link records [{ href, text }] scraped from
   * a ChatGPT Project page or sidebar, extract unique conversation entries matching
   * the target Project gizmoId.
   */
  function extractProjectLinksFromAnchors(anchors, targetGizmoId, origin) {
    if (!Array.isArray(anchors) || !targetGizmoId) {
      return [];
    }
    const baseOrigin = origin || 'https://chatgpt.com';
    const seen = new Set();
    const results = [];

    for (let i = 0; i < anchors.length; i++) {
      const item = anchors[i];
      if (!item || typeof item.href !== 'string') continue;

      let fullUrl;
      try {
        fullUrl = new URL(item.href, baseOrigin).toString();
      } catch (_) {
        continue;
      }

      const parsed = parseChatGPTUrl(fullUrl);
      if (parsed.kind !== 'conversation' || !parsed.conversationId) continue;

      const matchesProject =
        parsed.gizmoId === targetGizmoId ||
        (parsed.rawGizmoSegment && parsed.rawGizmoSegment.startsWith(targetGizmoId));

      if (!matchesProject) continue;
      if (seen.has(parsed.conversationId)) continue;
      seen.add(parsed.conversationId);

      const title = typeof item.text === 'string' && item.text.trim()
        ? item.text.trim().replace(/\s+/g, ' ')
        : 'Untitled Chat';

      results.push({
        id: parsed.conversationId,
        title,
        createTime: null,
        updateTime: null,
        gizmoId: parsed.gizmoId || targetGizmoId,
        url: parsed.canonicalUrl,
      });
    }

    return results;
  }

  /**
   * Truncate a string to fit within both maxChars (Unicode code points) and
   * maxUtf8Bytes without splitting surrogate pairs or multi-byte UTF-8 sequences.
   */
  function truncateUnicodeSafe(str, maxChars, maxUtf8Bytes) {
    let out = '';
    let charCount = 0;
    let byteCount = 0;

    for (const ch of str) {
      const cp = ch.codePointAt(0);
      let chBytes = 1;
      if (cp > 0xFFFF) chBytes = 4;
      else if (cp > 0x7FF) chBytes = 3;
      else if (cp > 0x7F) chBytes = 2;

      if (charCount + 1 > maxChars || byteCount + chBytes > maxUtf8Bytes) {
        break;
      }
      out += ch;
      charCount += 1;
      byteCount += chBytes;
    }
    return out;
  }

  /**
   * Sanitize a single filename or folder segment while preserving multilingual Unicode
   * (Latin accents, CJK, Greek, Cyrillic, RTL scripts, digits) with Windows 11 + macOS safety.
   */
  function sanitizeSlug(rawText, options) {
    const opts = options || {};
    const maxChars = opts.maxChars || 56;
    const maxBytes = opts.maxBytes || 96;
    const fallback = opts.fallback || 'untitled-chat';

    if (typeof rawText !== 'string' || !rawText.trim()) {
      return fallback;
    }

    let cleaned = rawText.normalize('NFC');
    // Strip path traversal patterns explicitly first
    cleaned = cleaned.replace(/\.\.+/g, ' ');
    // Strip Windows/macOS illegal characters, control chars, bidi overrides
    cleaned = cleaned.replace(ILLEGAL_FILENAME_CHARS_RE, ' ');
    // Collapse whitespace and repeated hyphens cleanly
    cleaned = cleaned.trim().replace(/\s+/g, '-');
    cleaned = cleaned.replace(/-+/g, '-');
    // Trim leading/trailing dots, hyphens, and underscores
    cleaned = cleaned.replace(/^[.\-_]+|[.\-_]+$/g, '');

    if (!cleaned) {
      return fallback;
    }

    cleaned = truncateUnicodeSafe(cleaned, maxChars, maxBytes);
    cleaned = cleaned.replace(/^[.\-_]+|[.\-_]+$/g, '');

    if (!cleaned || cleaned === '.' || cleaned === '..') {
      return fallback;
    }

    if (WINDOWS_RESERVED_RE.test(cleaned)) {
      cleaned = `chat-${cleaned}`;
    }

    return cleaned;
  }

  /**
   * Format a Unix epoch timestamp (seconds or ms) or ISO string to ISO-8601 UTC.
   */
  function toIsoTimestamp(value) {
    if (value === null || value === undefined || value === '') return null;
    if (typeof value === 'string') {
      const numeric = Number(value);
      if (!Number.isNaN(numeric) && value.trim() !== '') {
        value = numeric;
      } else {
        const d = new Date(value);
        return Number.isNaN(d.getTime()) ? null : d.toISOString();
      }
    }
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
      const ms = value > 1e12 ? value : value * 1000;
      const d = new Date(ms);
      return Number.isNaN(d.getTime()) ? null : d.toISOString();
    }
    return null;
  }

  /**
   * Build a collision-resistant, cross-platform, Unicode-friendly filename base
   * (without extension):
   *   YYYY-MM-DD__<unicode-safe-slug>__<short-id>
   * Preserves Unicode, CJK, and European titles cleanly while preventing
   * collisions across duplicate titles (e.g. multiple "Architecture Notes" or "設計メモ").
   */
  function sanitizeFilename(title, conversationId, createTime, options) {
    const opts = options || {};
    const iso = toIsoTimestamp(createTime);
    const datePrefix = iso ? iso.slice(0, 10) : (opts.fallbackDate || 'undated');

    const slug = sanitizeSlug(title, {
      maxChars: opts.maxSlugChars || 48,
      maxBytes: opts.maxSlugBytes || 90,
      fallback: 'untitled-chat',
    });

    const rawId = typeof conversationId === 'string'
      ? conversationId.replace(/[^a-zA-Z0-9_-]/g, '')
      : '';
    // Use last 8 chars if UUID (higher entropy than timestamp-prefixed UUIDv7/v8 start!)
    // Fallback to full rawId if shorter than 8 chars.
    const shortId = rawId
      ? (rawId.length > 8 ? rawId.slice(-8) : rawId)
      : '';

    const parts = [datePrefix, slug];
    if (shortId) parts.push(shortId);

    let base = parts.join('__');
    if (WINDOWS_RESERVED_RE.test(base)) {
      base = `export__${base}`;
    }
    return base;
  }

  /**
   * Sanitize a subfolder name (e.g. a Project name like "Design Notes" or "設計メモ").
   */
  function sanitizeFolderName(name, fallback) {
    return sanitizeSlug(name, {
      maxChars: 48,
      maxBytes: 80,
      fallback: fallback || 'chatgpt-project',
    });
  }

  /**
   * Ensure unique filenames within an export batch, case-insensitively
   * (protecting both Windows NTFS and default macOS APFS).
   */
  function deduplicateFilename(baseName, usedSet) {
    const key = baseName.toLowerCase();
    if (!usedSet.has(key)) {
      usedSet.add(key);
      return baseName;
    }
    let counter = 2;
    while (usedSet.has(`${baseName}__${counter}`.toLowerCase())) {
      counter += 1;
    }
    const unique = `${baseName}__${counter}`;
    usedSet.add(unique.toLowerCase());
    return unique;
  }

  /**
   * Safely wrap code in a Markdown fence whose backtick length exceeds any
   * backtick run inside the code itself (e.g. 4+ backticks when code contains ```).
   */
  function createCodeFence(code, language) {
    const text = typeof code === 'string' ? code : String(code ?? '');
    const matches = text.match(/`+/g);
    let maxRun = 0;
    if (matches) {
      for (let i = 0; i < matches.length; i++) {
        if (matches[i].length > maxRun) maxRun = matches[i].length;
      }
    }
    const fence = '`'.repeat(Math.max(3, maxRun + 1));
    let lang = typeof language === 'string' ? language.trim() : '';
    if (lang.toLowerCase() === 'unknown') lang = '';
    lang = lang.replace(/[`\r\n\s]+/g, '');

    const needsTrailingNewline = text.length > 0 && !text.endsWith('\n');
    return `${fence}${lang}\n${text}${needsTrailingNewline ? '\n' : ''}${fence}`;
  }

  /**
   * Safely quote a scalar value for YAML frontmatter.
   */
  function yamlQuote(value) {
    if (value === null || value === undefined) return 'null';
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    const str = String(value)
      .replace(/\\/g, '\\\\')
      .replace(/"/g, '\\"')
      .replace(/\r/g, '\\r')
      .replace(/\n/g, '\\n')
      .replace(/\t/g, '\\t');
    return `"${str}"`;
  }

  function formatByteSize(bytes) {
    if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return null;
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  /**
   * Build Markdown citation links from a content_reference object.
   */
  function formatContentReference(ref) {
    if (!ref || typeof ref !== 'object') return '';

    if (
      ref.type === 'hidden' ||
      ref.type === 'sources_footnote' ||
      ref.type === 'image_group' ||
      ref.type === 'charts_widget_v2'
    ) {
      if (typeof ref.alt === 'string' && ref.alt.trim()) {
        return ` ${ref.alt.trim()}`;
      }
      return '';
    }

    if (typeof ref.alt === 'string' && ref.alt.trim()) {
      return ` ${ref.alt.trim()}`;
    }

    if (ref.type === 'entity' && typeof ref.name === 'string' && ref.name.trim()) {
      return ref.name.trim();
    }

    if (ref.type === 'file' && typeof ref.name === 'string' && ref.name.trim()) {
      return ` (\`${ref.name.trim()}\`)`;
    }

    if (Array.isArray(ref.items) && ref.items.length > 0) {
      const links = [];
      for (let i = 0; i < ref.items.length; i++) {
        const it = ref.items[i];
        if (!it || typeof it !== 'object') continue;
        const label = (it.attribution || it.title || it.url || 'Source').trim();
        if (typeof it.url === 'string' && /^(?:https?:\/\/|sandbox:\/)/i.test(it.url)) {
          links.push(`[${label.replace(/[\[\]]/g, '')}](${it.url})`);
        } else if (label) {
          links.push(label);
        }
      }
      if (links.length > 0) {
        return ` (${links.join(', ')})`;
      }
    }

    if (typeof ref.url === 'string' && /^(?:https?:\/\/|sandbox:\/)/i.test(ref.url)) {
      const label = (ref.attribution || ref.title || ref.name || 'Source').trim();
      return ` ([${label.replace(/[\[\]]/g, '')}](${ref.url}))`;
    }

    return '';
  }

  /**
   * Clean writing_block fences (e.g., `:::writing{...}\n...\n:::`) and `<escape>` tags.
   * Uses a strictly O(N) two-pointer line scan to prevent regex backtracking.
   */
  function cleanSpecialWrappers(text) {
    const out = text.includes('<escape>') || text.includes('</escape>')
      ? text.replace(/<\/?escape>/g, '')
      : text;
    if (!out.includes(':::writing{')) {
      return out;
    }

    const lines = out.split(/\r?\n/);
    const closeIndices = [];
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].trim() === ':::') {
        closeIndices.push(i);
      }
    }
    if (closeIndices.length === 0) {
      return out;
    }

    const resultLines = [];
    let closePtr = 0;
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (line.startsWith(':::writing{') && line.endsWith('}')) {
        while (closePtr < closeIndices.length && closeIndices[closePtr] <= i) {
          closePtr += 1;
        }
        if (closePtr < closeIndices.length) {
          const closeIdx = closeIndices[closePtr];
          for (let k = i + 1; k < closeIdx; k++) {
            resultLines.push(lines[k]);
          }
          closePtr += 1;
          i = closeIdx + 1;
          continue;
        }
      }
      resultLines.push(line);
      i += 1;
    }
    return resultLines.join('\n');
  }

  /**
   * Replace or clean ChatGPT inline citation tokens:
   * - Modern PUA tokens: \ue200cite\ue202turn0search0\ue201, \ue200url\ue202label\ue202url\ue201,
   *   \ue200entity\ue202["id","Name"]\ue201, etc.
   * - Supplementary PUA tag blocks (\u{E0000}-\u{E007F}).
   * - Classic lenticular bracket citations: 【12†source】, 【12:0†L1-L5】.
   * - Bare leaked `citeturn0search0` markers.
   */
  function cleanCitations(text, metadata) {
    if (typeof text !== 'string' || text.length === 0) {
      return '';
    }

    let result = text;
    const meta = metadata && typeof metadata === 'object' ? metadata : {};

    // 1. Collect all index-based edits against the ORIGINAL text BEFORE any wrapper/string mutation
    const indexEdits = [];
    const byMatchedText = [];

    if (Array.isArray(meta.content_references) && meta.content_references.length > 0) {
      for (let i = 0; i < meta.content_references.length; i++) {
        const ref = meta.content_references[i];
        if (!ref || typeof ref !== 'object') continue;
        if (typeof ref.matched_text === 'string' && ref.matched_text.length > 0) {
          byMatchedText.push(ref);
        } else if (
          typeof ref.start_idx === 'number' &&
          typeof ref.end_idx === 'number' &&
          ref.start_idx >= 0 &&
          ref.end_idx >= ref.start_idx &&
          ref.end_idx <= result.length
        ) {
          indexEdits.push({
            start: ref.start_idx,
            end: ref.end_idx,
            replacement: formatContentReference(ref),
          });
        }
      }
    }

    if (Array.isArray(meta.citations) && meta.citations.length > 0) {
      for (let i = 0; i < meta.citations.length; i++) {
        const cit = meta.citations[i];
        if (!cit || typeof cit !== 'object') continue;
        const cMeta = cit.metadata && typeof cit.metadata === 'object' ? cit.metadata : {};
        const url = typeof cMeta.url === 'string' && /^https?:\/\//i.test(cMeta.url) ? cMeta.url : null;
        const title = (cMeta.title || cMeta.text || 'Source').trim().replace(/[\[\]]/g, '');
        const replacement = url ? ` ([${title}](${url}))` : '';

        if (
          typeof cit.start_ix === 'number' &&
          typeof cit.end_ix === 'number' &&
          cit.start_ix >= 0 &&
          cit.end_ix > cit.start_ix &&
          cit.end_ix <= result.length
        ) {
          const slice = result.slice(cit.start_ix, cit.end_ix);
          if (slice.startsWith('【') || slice.includes('\ue200') || slice.includes('†')) {
            indexEdits.push({
              start: cit.start_ix,
              end: cit.end_ix,
              replacement,
            });
          }
        }
      }
    }

    // Apply index-based edits from end to start (preventing offset drift & overlapping splices)
    if (indexEdits.length > 0) {
      indexEdits.sort((a, b) => (b.start - a.start) || (b.end - a.end));
      let lastAppliedStart = result.length + 1;
      for (let i = 0; i < indexEdits.length; i++) {
        const ed = indexEdits[i];
        if (ed.end <= lastAppliedStart) {
          result = result.slice(0, ed.start) + ed.replacement + result.slice(ed.end);
          lastAppliedStart = ed.start;
        }
      }
    }

    // 2. Apply matched_text replacements sorted descending by matched_text length
    if (byMatchedText.length > 0) {
      byMatchedText.sort((a, b) => b.matched_text.length - a.matched_text.length);
      for (let i = 0; i < byMatchedText.length; i++) {
        const ref = byMatchedText[i];
        if (result.includes(ref.matched_text)) {
          const replacement = formatContentReference(ref);
          result = result.split(ref.matched_text).join(replacement);
        }
      }
    }

    // 3. Clean writing_block / <escape> wrappers AFTER index-based citation edits
    result = cleanSpecialWrappers(result);

    // 4. Fallback cleanup for any remaining PUA blocks \ue200...\ue201 (linear non-backtracking)
    result = result.replace(/\ue200([^\ue200\ue201]*)\ue201/g, function (_full, inner) {
      // \ue200url\ue202Label\ue202<url>\ue201 -> [Label](<url>)
      if (inner.startsWith('url\ue202')) {
        const parts = inner.split('\ue202');
        if (parts.length >= 3 && /^https?:\/\//i.test(parts[2])) {
          const label = (parts[1] || parts[2]).trim().replace(/[\[\]]/g, '');
          return `[${label}](${parts[2].trim()})`;
        }
      }
      // \ue200entity\ue202["org","OpenAI",0]\ue201 -> OpenAI
      if (inner.startsWith('entity\ue202')) {
        const payload = inner.slice('entity\ue202'.length);
        try {
          const arr = JSON.parse(payload);
          if (Array.isArray(arr) && typeof arr[1] === 'string' && arr[1].trim()) {
            return arr[1].trim();
          }
        } catch (_) {
          // Fall through to strip if unparseable
        }
      }
      return '';
    });

    // 4. Strip remaining classic citation brackets like 【12†source】 or 【4:0†file.pdf】
    result = result.replace(/【\d+(?::\d+)?†[^】]*】/g, '');

    // 5. Strip BMP PUA (\uE200-\uE20F) and supplementary PUA tag markers (\u{E0000}-\u{E007F})
    result = result.replace(/[\ue200-\ue20f]/g, '');
    result = result.replace(/\u{E0000}[\u{E0000}-\u{E007F}]*/gu, '');

    // 6. Strip bare leaked citation identifiers (e.g. citeturn0search0turn0view1)
    result = result.replace(/\bcite(?:turn\d+(?:search|view|news|file|sports|finance|weather)\d+)+\b/g, '');

    // 7. Clean double spaces before punctuation caused by removed inline citations (preserve newlines)
    result = result.replace(/[ \t]{2,}([.,;:!?])/g, '$1');

    return result;
  }

  /**
   * Safe own-property check & mapping lookup (immune to Object.prototype keys like
   * "constructor", "toString", or "__proto__").
   */
  function hasOwn(obj, key) {
    return typeof key === 'string' && Object.prototype.hasOwnProperty.call(obj, key);
  }

  function getMappingNode(mapping, key) {
    if (!hasOwn(mapping, key)) return null;
    const node = mapping[key];
    return node && typeof node === 'object' ? node : null;
  }

  /**
   * Iteratively find a leaf node if current_node is missing or invalid.
   * Zero recursion (uses explicit stack).
   */
  function findFallbackLeafNodeId(mapping) {
    const ids = Object.keys(mapping);
    if (ids.length === 0) return null;

    const roots = [];
    for (let i = 0; i < ids.length; i++) {
      const node = getMappingNode(mapping, ids[i]);
      if (!node || !node.parent || !getMappingNode(mapping, node.parent)) {
        roots.push(ids[i]);
      }
    }

    const startIds = roots.length > 0 ? roots : [ids[0]];
    const visited = new Set();
    let bestId = startIds[0];
    let bestTime = -1;
    let bestDepth = -1;

    const stack = [];
    for (let i = 0; i < startIds.length; i++) {
      stack.push({ id: startIds[i], depth: 0 });
    }

    while (stack.length > 0) {
      const curr = stack.pop();
      if (!curr || visited.has(curr.id)) continue;
      visited.add(curr.id);

      const node = getMappingNode(mapping, curr.id);
      if (!node) continue;

      const msgTime = node.message && typeof node.message.create_time === 'number'
        ? node.message.create_time
        : -1;
      const rawChildren = Array.isArray(node.children) ? node.children : [];
      const validChildren = [];
      for (let i = 0; i < rawChildren.length; i++) {
        const cid = rawChildren[i];
        if (cid && getMappingNode(mapping, cid)) {
          validChildren.push(cid);
        }
      }

      if (validChildren.length === 0) {
        if (msgTime > bestTime || (msgTime === bestTime && curr.depth > bestDepth)) {
          bestTime = msgTime;
          bestDepth = curr.depth;
          bestId = curr.id;
        }
      } else {
        for (let i = 0; i < validChildren.length; i++) {
          const cid = validChildren[i];
          if (!visited.has(cid)) {
            stack.push({ id: cid, depth: curr.depth + 1 });
          }
        }
      }
    }

    return bestId;
  }

  /**
   * Iteratively walk from current_node back to root (O(N), zero recursion, cycle-safe).
   * Also supports newer flat `conversation.messages` array payloads seamlessly.
   */
  function extractLinearThread(conversation) {
    if (!conversation || typeof conversation !== 'object') {
      return [];
    }

    // Shared-link linear_conversation shape (returned by /backend-api/share/<id>)
    if ((!conversation.mapping || typeof conversation.mapping !== 'object') && Array.isArray(conversation.linear_conversation)) {
      return conversation.linear_conversation.map((node, idx) =>
        node && typeof node === 'object' && 'message' in node
          ? node
          : { id: (node && node.id) || `linear-${idx}`, message: node, parent: null, children: [] }
      );
    }

    // Newer flat messages array shape (fallback if mapping is absent)
    if ((!conversation.mapping || typeof conversation.mapping !== 'object') && Array.isArray(conversation.messages)) {
      return conversation.messages.map((msg, idx) => ({
        id: (msg && msg.id) || `msg-${idx}`,
        message: msg,
        parent: idx > 0 ? ((conversation.messages[idx - 1] && conversation.messages[idx - 1].id) || `msg-${idx - 1}`) : null,
        children: [],
      }));
    }

    if (!conversation.mapping || typeof conversation.mapping !== 'object') {
      return [];
    }

    const mapping = conversation.mapping;
    let cursor = conversation.current_node;
    if (!getMappingNode(mapping, cursor)) {
      cursor = findFallbackLeafNodeId(mapping);
    }
    if (!cursor) return [];

    const reversed = [];
    const visited = new Set();

    while (typeof cursor === 'string' && !visited.has(cursor)) {
      const node = getMappingNode(mapping, cursor);
      if (!node) break;
      visited.add(cursor);
      reversed.push(node);
      cursor = node.parent;
    }

    reversed.reverse();
    return reversed;
  }

  /**
   * Iteratively discover alternate (edited/regenerated) branches off the active path.
   */
  function extractAlternateBranches(conversation, activePath) {
    if (!conversation || !conversation.mapping || !Array.isArray(activePath)) {
      return [];
    }

    const mapping = conversation.mapping;
    const activeIds = new Set();
    for (let i = 0; i < activePath.length; i++) {
      if (activePath[i] && activePath[i].id) {
        activeIds.add(activePath[i].id);
      }
    }

    const branches = [];
    for (let i = 0; i < activePath.length; i++) {
      const node = activePath[i];
      if (!node || !Array.isArray(node.children) || node.children.length <= 1) continue;

      for (let j = 0; j < node.children.length; j++) {
        const childId = node.children[j];
        if (!childId || activeIds.has(childId) || !getMappingNode(mapping, childId)) continue;

        const branchNodes = [];
        const visited = new Set();
        const stack = [childId];

        while (stack.length > 0) {
          const nid = stack.pop();
          if (typeof nid !== 'string' || visited.has(nid)) continue;
          const bNode = getMappingNode(mapping, nid);
          if (!bNode) continue;
          visited.add(nid);

          branchNodes.push(bNode);

          if (Array.isArray(bNode.children) && bNode.children.length > 0) {
            for (let k = bNode.children.length - 1; k >= 0; k--) {
              const nextId = bNode.children[k];
              if (nextId && !visited.has(nextId)) {
                stack.push(nextId);
              }
            }
          }
        }

        const hasVisibleContent = branchNodes.some(
          (bn) => bn && bn.message && bn.message.author && bn.message.author.role !== 'system'
        );
        if (hasVisibleContent) {
          branches.push({
            parentNodeId: node.id,
            branchRootId: childId,
            nodes: branchNodes,
          });
        }
      }
    }

    return branches;
  }

  /**
   * Format metadata.attachments (user-uploaded PDFs, code files, images, etc.).
   */
  function formatAttachments(metadata) {
    if (!metadata || !Array.isArray(metadata.attachments) || metadata.attachments.length === 0) {
      return '';
    }
    const items = [];
    for (let i = 0; i < metadata.attachments.length; i++) {
      const att = metadata.attachments[i];
      if (!att || typeof att !== 'object') continue;
      const name = att.name || att.id || 'unnamed-file';
      const details = [];
      const mime = att.mimeType || att.mime_type;
      if (mime) details.push(mime);
      if (typeof att.width === 'number' && typeof att.height === 'number') {
        details.push(`${att.width}x${att.height}`);
      }
      const sizeStr = formatByteSize(att.size);
      if (sizeStr) details.push(sizeStr);
      items.push(details.length > 0 ? `\`${name}\` (${details.join(', ')})` : `\`${name}\``);
    }
    if (items.length === 0) return '';
    return `> **Attachments:** ${items.join(', ')}`;
  }

  /**
   * Render a single part of multimodal_text.
   */
  function renderMultimodalPart(part, metadata) {
    if (typeof part === 'string') {
      return cleanCitations(part, metadata);
    }
    if (!part || typeof part !== 'object') {
      return '';
    }

    const ct = part.content_type || 'attachment';
    if (ct === 'image_asset_pointer') {
      const dims =
        typeof part.width === 'number' && typeof part.height === 'number'
          ? `${part.width}x${part.height}`
          : null;
      const size = formatByteSize(part.size_bytes);
      const pointer = part.asset_pointer || null;
      const metaParts = [];
      if (dims) metaParts.push(dims);
      if (size) metaParts.push(size);
      if (pointer) metaParts.push(`ref: \`${pointer}\``);

      let line = `*[Image attachment${metaParts.length ? ': ' + metaParts.join(', ') : ''}]*`;
      const dallePrompt = part.metadata && part.metadata.dalle && part.metadata.dalle.prompt;
      if (typeof dallePrompt === 'string' && dallePrompt.trim()) {
        line += `\n> **Image generation prompt:** ${dallePrompt.trim()}`;
      }
      return line;
    }

    if (ct === 'audio_transcription' && typeof part.text === 'string') {
      return `*[Audio transcription]:* ${cleanCitations(part.text, metadata)}`;
    }

    if (ct === 'audio_asset_pointer' || ct === 'real_time_user_audio_video_asset_pointer') {
      const pointer =
        part.asset_pointer ||
        (part.audio_asset_pointer && part.audio_asset_pointer.asset_pointer) ||
        null;
      return `*[Audio/Video attachment${pointer ? ': `' + pointer + '`' : ''}]*`;
    }

    if ((ct === 'text' || ct === 'thought') && typeof part.text === 'string') {
      return cleanCitations(part.text, metadata);
    }

    if (typeof part.text === 'string') {
      return cleanCitations(part.text, metadata);
    }

    const pointer = part.asset_pointer || part.id || null;
    return `*[${ct}${pointer ? ': `' + pointer + '`' : ''}]*`;
  }

  /**
   * Render Canvas (canmore.create_textdoc / canmore.update_textdoc) payloads cleanly.
   */
  function renderCanvasCall(recipient, rawCodeText, canvasMeta) {
    let parsed = null;
    try {
      parsed = JSON.parse(rawCodeText);
    } catch (_) {
      const titleSuffix = canvasMeta && canvasMeta.title ? `: ${canvasMeta.title}` : '';
      return `### Canvas Artifact${titleSuffix} (\`${recipient}\`)\n\n${createCodeFence(rawCodeText, 'json')}`;
    }

    if (!parsed || typeof parsed !== 'object') {
      return `### Canvas Artifact (\`${recipient}\`)\n\n${createCodeFence(rawCodeText, 'json')}`;
    }

    if (recipient.includes('create_textdoc') && typeof parsed.content === 'string') {
      const name = parsed.name || (canvasMeta && canvasMeta.title) || 'Untitled Canvas';
      const docType = typeof parsed.type === 'string'
        ? parsed.type
        : (canvasMeta && canvasMeta.textdoc_type) || '';
      let lang = '';
      if (docType.startsWith('code/')) {
        lang = docType.slice('code/'.length);
      } else if (docType === 'document') {
        lang = 'markdown';
      }
      return `### Canvas: ${name}${docType ? ` (\`${docType}\`)` : ''}\n\n${createCodeFence(parsed.content, lang)}`;
    }

    if (recipient.includes('update_textdoc') && Array.isArray(parsed.updates)) {
      const titleSuffix = canvasMeta && canvasMeta.title ? `: ${canvasMeta.title}` : '';
      const blocks = [`### Canvas Update${titleSuffix} (\`${recipient}\`)`];
      for (let i = 0; i < parsed.updates.length; i++) {
        const upd = parsed.updates[i];
        if (!upd || typeof upd !== 'object') continue;
        blocks.push(`Update ${i + 1}:`);
        if (typeof upd.pattern === 'string') {
          blocks.push(`Pattern:\n${createCodeFence(upd.pattern, '')}`);
        }
        if (typeof upd.replacement === 'string') {
          blocks.push(`Replacement:\n${createCodeFence(upd.replacement, '')}`);
        }
      }
      return blocks.join('\n\n');
    }

    return `### Canvas Action (\`${recipient}\`)\n\n${createCodeFence(JSON.stringify(parsed, null, 2), 'json')}`;
  }

  /**
   * Extract Deep Research widget markdown if present in metadata.
   */
  function extractDeepResearchMarkdown(metadata) {
    if (!metadata || typeof metadata !== 'object') return null;
    const widgetState =
      (metadata.chatgpt_sdk && metadata.chatgpt_sdk.widget_state) ||
      (metadata.tool_response_metadata && metadata.tool_response_metadata.venus_widget_state) ||
      null;
    if (!widgetState || typeof widgetState !== 'object') return null;

    if (
      widgetState.report_message &&
      widgetState.report_message.content &&
      Array.isArray(widgetState.report_message.content.parts) &&
      typeof widgetState.report_message.content.parts[0] === 'string'
    ) {
      return widgetState.report_message.content.parts[0];
    }
    if (typeof widgetState.markdown === 'string' && widgetState.markdown.trim()) {
      return widgetState.markdown;
    }
    return null;
  }

  /**
   * Convert a single ChatGPT message node into a rendered block or null if filtered.
   */
  function renderMessageNode(node, options) {
    if (!node || !node.message || typeof node.message !== 'object') {
      return null;
    }

    const msg = node.message;
    const author = msg.author && typeof msg.author === 'object' ? msg.author : {};
    const role = author.role || 'unknown';
    const authorName = author.name || '';
    const recipient = msg.recipient || 'all';
    const channel = msg.channel || null;
    const content = msg.content && typeof msg.content === 'object' ? msg.content : {};
    const contentType = content.content_type || 'text';
    const metadata = msg.metadata && typeof msg.metadata === 'object' ? msg.metadata : {};
    const modelSlug = metadata.model_slug || metadata.default_model_slug || null;
    const createTime = msg.create_time ?? null;

    const includeThoughts = options.includeThoughts !== false;
    const includeToolOutputs = options.includeToolOutputs !== false;
    const includeHidden = options.includeHidden === true;

    // Filter internal profile / memory / system context unless explicitly included
    if (
      (contentType === 'user_editable_context' || contentType === 'model_editable_context') &&
      !includeHidden
    ) {
      return null;
    }

    if (
      (metadata.is_contextual_answers_system_message === true ||
        metadata.is_thinking_preamble_message === true) &&
      !includeHidden
    ) {
      return null;
    }

    if (role === 'system') {
      if (contentType === 'system_error') {
        const errName = content.name || 'Error';
        const errText = content.text || '';
        return {
          kind: 'system_error',
          role: 'system',
          channel,
          markdown: `> **[System Error: ${errName}]** ${errText}`.trim(),
          modelSlug,
          createTime,
        };
      }
      if (!includeHidden) {
        return null;
      }
    }

    // Reasoning / Thoughts
    if (contentType === 'thoughts') {
      if (!includeThoughts) return null;
      const thoughtsArr = Array.isArray(content.thoughts) ? content.thoughts : [];
      const pieces = [];
      for (let i = 0; i < thoughtsArr.length; i++) {
        const t = thoughtsArr[i];
        if (!t || typeof t !== 'object') continue;
        const summary = typeof t.summary === 'string' && t.summary.trim() ? `**${t.summary.trim()}**` : '';
        const body = typeof t.content === 'string' ? t.content.trim() : '';
        if (summary && body) {
          pieces.push(`${summary}\n\n${body}`);
        } else if (body) {
          pieces.push(body);
        } else if (summary) {
          pieces.push(summary);
        }
      }
      if (pieces.length === 0) return null;
      return {
        kind: 'thoughts',
        role: 'assistant',
        channel,
        markdown: `<details>\n<summary>Reasoning / Thoughts</summary>\n\n${pieces.join('\n\n')}\n\n</details>`,
        modelSlug,
        createTime,
      };
    }

    if (contentType === 'reasoning_recap') {
      if (!includeThoughts) return null;
      let recap = typeof content.content === 'string' ? content.content.trim() : '';
      if (!recap && typeof metadata.finished_duration_sec === 'number') {
        recap = `Thought for ${metadata.finished_duration_sec}s`;
      }
      if (!recap) return null;
      return {
        kind: 'reasoning_recap',
        role: 'assistant',
        channel,
        markdown: `*${recap}*`,
        modelSlug,
        createTime,
      };
    }

    // Skip visually hidden non-thought messages unless explicitly included
    if (metadata.is_visually_hidden_from_conversation === true && !includeHidden) {
      return null;
    }

    // Deep Research report payload (always preserve!)
    const deepResearchMd = extractDeepResearchMarkdown(metadata);
    if (deepResearchMd) {
      return {
        kind: 'deep_research',
        role: 'assistant',
        channel,
        markdown: `### Deep Research Report\n\n${cleanCitations(deepResearchMd, metadata)}`,
        modelSlug,
        createTime,
      };
    }

    // Canvas calls (always preserve!)
    if (role === 'assistant' && typeof recipient === 'string' && recipient.startsWith('canmore.')) {
      const rawText = typeof content.text === 'string'
        ? content.text
        : Array.isArray(content.parts) ? content.parts.join('\n') : '';
      if (!rawText.trim()) return null;
      return {
        kind: 'canvas',
        role: 'assistant',
        channel,
        markdown: renderCanvasCall(recipient, rawText, metadata.canvas),
        modelSlug,
        createTime,
      };
    }

    // Canvas tool reply metadata notice
    if (role === 'tool' && metadata.canvas && typeof metadata.canvas === 'object' && !includeToolOutputs) {
      return null;
    }

    // Assistant tool calls vs tool outputs
    const isToolCall = role === 'assistant' && recipient && recipient !== 'all';
    const isToolMessage = role === 'tool';

    if ((isToolCall || isToolMessage) && !includeToolOutputs) {
      const isDalleImage =
        isToolMessage &&
        authorName.includes('dalle') &&
        contentType === 'multimodal_text';
      if (!isDalleImage) {
        return null;
      }
    }

    const sections = [];
    const attachmentLine = formatAttachments(metadata);

    if (contentType === 'text') {
      // Check interactive widget fallbackMarkdown first if present
      const dilFallback =
        metadata.model_dil_v2 && typeof metadata.model_dil_v2.fallbackMarkdown === 'string'
          ? metadata.model_dil_v2.fallbackMarkdown
          : null;

      if (dilFallback && dilFallback.trim()) {
        sections.push(cleanCitations(dilFallback, metadata));
      } else {
        const parts = Array.isArray(content.parts) ? content.parts : [];
        const textPieces = [];
        for (let i = 0; i < parts.length; i++) {
          const p = parts[i];
          if (typeof p === 'string') {
            const cleaned = cleanCitations(p, metadata);
            if (cleaned.trim()) textPieces.push(cleaned);
          } else if (p && typeof p === 'object') {
            const rendered = renderMultimodalPart(p, metadata);
            if (rendered.trim()) textPieces.push(rendered);
          }
        }
        if (textPieces.length > 0) {
          const joined = textPieces.join('\n\n');
          if (isToolCall) {
            sections.push(
              `<details>\n<summary>Tool Call: <code>${recipient}</code></summary>\n\n${createCodeFence(joined, '')}\n\n</details>`
            );
          } else if (isToolMessage) {
            sections.push(
              `<details>\n<summary>Tool Output${authorName ? `: <code>${authorName}</code>` : ''}</summary>\n\n${joined}\n\n</details>`
            );
          } else {
            sections.push(joined);
          }
        }
      }
    } else if (contentType === 'multimodal_text') {
      const parts = Array.isArray(content.parts) ? content.parts : [];
      const renderedParts = [];
      for (let i = 0; i < parts.length; i++) {
        const rendered = renderMultimodalPart(parts[i], metadata);
        if (rendered.trim()) renderedParts.push(rendered);
      }
      if (renderedParts.length > 0) {
        sections.push(renderedParts.join('\n\n'));
      }
    } else if (contentType === 'code') {
      const codeText = typeof content.text === 'string' ? content.text : '';
      if (codeText.trim()) {
        const lang = content.language && content.language !== 'unknown'
          ? content.language
          : (recipient === 'python' ? 'python' : '');
        const fenced = createCodeFence(codeText, lang);
        if (isToolCall) {
          sections.push(
            `<details>\n<summary>Tool Call: <code>${recipient}</code></summary>\n\n${fenced}\n\n</details>`
          );
        } else {
          sections.push(fenced);
        }
      }
    } else if (contentType === 'execution_output') {
      const outText = typeof content.text === 'string' ? content.text : '';
      const agg = metadata.aggregate_result && typeof metadata.aggregate_result === 'object'
        ? metadata.aggregate_result
        : null;
      const outputBlocks = [];
      if (outText.trim()) {
        outputBlocks.push(createCodeFence(outText, 'text'));
      }
      if (agg && Array.isArray(agg.messages)) {
        for (let i = 0; i < agg.messages.length; i++) {
          const am = agg.messages[i];
          if (am && am.message_type === 'image' && am.image_url) {
            outputBlocks.push(`*[Code Interpreter generated image: \`${am.image_url}\`]*`);
          }
        }
      }
      if (outputBlocks.length > 0) {
        sections.push(
          `<details>\n<summary>Execution Output${authorName ? ` (<code>${authorName}</code>)` : ''}</summary>\n\n${outputBlocks.join('\n\n')}\n\n</details>`
        );
      }
    } else if (contentType === 'tether_quote') {
      const quoteTitle = content.title || content.domain || 'Quoted Source';
      const quoteUrl = typeof content.url === 'string' && /^https?:\/\//i.test(content.url) ? content.url : null;
      const quoteText = typeof content.text === 'string' ? content.text.trim() : '';
      const header = quoteUrl ? `[${quoteTitle}](${quoteUrl})` : quoteTitle;
      const bodyLines = quoteText
        ? quoteText.split('\n').map((l) => `> ${l}`).join('\n')
        : '';
      sections.push(`> **Quote — ${header}**${bodyLines ? '\n>\n' + bodyLines : ''}`);
    } else if (contentType === 'tether_browsing_display') {
      const summary = typeof content.summary === 'string' ? content.summary.trim() : '';
      const resultText = typeof content.result === 'string' ? content.result.trim() : '';
      const displayPieces = [];
      if (summary) displayPieces.push(`**Summary:** ${summary}`);
      if (resultText) displayPieces.push(createCodeFence(resultText, 'text'));

      const citeMetaList =
        metadata._cite_metadata && Array.isArray(metadata._cite_metadata.metadata_list)
          ? metadata._cite_metadata.metadata_list
          : [];
      if (citeMetaList.length > 0) {
        const citeLines = [];
        for (let i = 0; i < citeMetaList.length; i++) {
          const cm = citeMetaList[i];
          if (!cm || typeof cm !== 'object') continue;
          const t = (cm.title || cm.url || 'Source').trim().replace(/[\[\]]/g, '');
          if (typeof cm.url === 'string' && /^https?:\/\//i.test(cm.url)) {
            citeLines.push(`- [${t}](${cm.url})`);
          } else {
            citeLines.push(`- ${t}`);
          }
        }
        if (citeLines.length > 0) {
          displayPieces.push(`**Sources:**\n${citeLines.join('\n')}`);
        }
      }

      if (displayPieces.length > 0) {
        sections.push(
          `<details>\n<summary>Web Browsing Result${authorName ? ` (<code>${authorName}</code>)` : ''}</summary>\n\n${displayPieces.join('\n\n')}\n\n</details>`
        );
      }
    } else if (contentType === 'system_error') {
      const errName = content.name || 'Error';
      const errText = content.text || '';
      sections.push(`> **[System Error: ${errName}]** ${errText}`.trim());
    } else {
      const fallbackText =
        typeof content.text === 'string'
          ? content.text
          : typeof content.content === 'string'
            ? content.content
            : Array.isArray(content.parts)
              ? content.parts.map((p) => renderMultimodalPart(p, metadata)).filter(Boolean).join('\n\n')
              : '';
      if (fallbackText.trim()) {
        sections.push(cleanCitations(fallbackText, metadata));
      }
    }

    if (attachmentLine) {
      sections.unshift(attachmentLine);
    }

    if (sections.length === 0) {
      return null;
    }

    return {
      kind: isToolCall ? 'tool_call' : isToolMessage ? 'tool_output' : contentType,
      role: isToolMessage ? 'assistant' : role,
      channel,
      markdown: sections.join('\n\n'),
      modelSlug,
      createTime,
    };
  }

  /**
   * Group rendered message items into clean logical User / Assistant turns.
   */
  function groupIntoTurns(renderedItems) {
    const turns = [];
    let turnNumber = 0;

    for (let i = 0; i < renderedItems.length; i++) {
      const item = renderedItems[i];
      if (!item || !item.markdown) continue;

      if (item.role === 'user') {
        turnNumber += 1;
        turns.push({
          turnNumber,
          role: 'user',
          modelSlug: null,
          createTime: item.createTime,
          blocks: [item.markdown],
        });
      } else {
        const last = turns.length > 0 ? turns[turns.length - 1] : null;
        if (last && last.role === 'assistant') {
          last.blocks.push(item.markdown);
          if (!last.modelSlug && item.modelSlug) last.modelSlug = item.modelSlug;
          if (!last.createTime && item.createTime) last.createTime = item.createTime;
        } else {
          if (turnNumber === 0) turnNumber = 1;
          turns.push({
            turnNumber,
            role: item.role === 'system' ? 'system' : 'assistant',
            modelSlug: item.modelSlug,
            createTime: item.createTime,
            blocks: [item.markdown],
          });
        }
      }
    }

    return { turns, turnCount: turnNumber };
  }

  /**
   * Detect the primary model slug used in a conversation.
   */
  function detectPrimaryModel(conversation, activeNodes) {
    if (conversation && typeof conversation.default_model_slug === 'string' && conversation.default_model_slug) {
      return conversation.default_model_slug;
    }
    for (let i = activeNodes.length - 1; i >= 0; i--) {
      const msg = activeNodes[i] && activeNodes[i].message;
      const slug = msg && msg.metadata && (msg.metadata.model_slug || msg.metadata.default_model_slug);
      if (typeof slug === 'string' && slug) {
        return slug;
      }
    }
    return 'unknown';
  }

  /**
   * Convert a full ChatGPT conversation JSON object into clean Markdown + metadata.
   */
  function convertConversationToMarkdown(conversation, options) {
    const opts = options || {};
    if (!conversation || typeof conversation !== 'object') {
      throw new Error('Invalid conversation payload: expected an object.');
    }

    const activeNodes = extractLinearThread(conversation);
    const alternateBranches = extractAlternateBranches(conversation, activeNodes);

    const renderedItems = [];
    for (let i = 0; i < activeNodes.length; i++) {
      const rendered = renderMessageNode(activeNodes[i], opts);
      if (rendered) renderedItems.push(rendered);
    }

    const { turns, turnCount } = groupIntoTurns(renderedItems);

    const title = typeof conversation.title === 'string' && conversation.title.trim()
      ? conversation.title.trim()
      : 'Untitled Chat';
    const conversationId = conversation.conversation_id || conversation.id || conversation.share_id || opts.conversationId || '';
    const gizmoId = conversation.gizmo_id || opts.gizmoId || null;
    const projectName = opts.projectName || null;
    const createIso = toIsoTimestamp(conversation.create_time);
    const updateIso = toIsoTimestamp(conversation.update_time);
    const exportTimestamp = opts.exportTimestamp || new Date().toISOString();
    const model = detectPrimaryModel(conversation, activeNodes);
    const source = opts.source || 'chatgpt-backend-api';

    const canonicalUrl = opts.url || (
      conversationId
        ? (gizmoId ? `https://chatgpt.com/g/${gizmoId}/c/${conversationId}` : `https://chatgpt.com/c/${conversationId}`)
        : ''
    );

    const fmLines = [
      '---',
      `title: ${yamlQuote(title)}`,
      `conversation_id: ${yamlQuote(conversationId)}`,
      `url: ${yamlQuote(canonicalUrl)}`,
      `create_time: ${yamlQuote(createIso || '')}`,
      `update_time: ${yamlQuote(updateIso || '')}`,
      `model: ${yamlQuote(model)}`,
    ];
    if (gizmoId) {
      fmLines.push(`gizmo_id: ${yamlQuote(gizmoId)}`);
    }
    if (projectName) {
      fmLines.push(`project_name: ${yamlQuote(projectName)}`);
    }
    fmLines.push(
      `export_timestamp: ${yamlQuote(exportTimestamp)}`,
      `turn_count: ${turnCount}`,
      `message_count: ${renderedItems.length}`,
      `alternate_branches: ${alternateBranches.length}`,
      `source: ${yamlQuote(source)}`,
      '---'
    );

    const docParts = [fmLines.join('\n'), `# ${title}`];

    for (let i = 0; i < turns.length; i++) {
      const turn = turns[i];
      const roleLabel = turn.role === 'user' ? 'User' : turn.role === 'system' ? 'System' : 'Assistant';
      const metaSuffix = [];
      if (turn.role === 'assistant' && turn.modelSlug) {
        metaSuffix.push(turn.modelSlug);
      }
      const turnIso = toIsoTimestamp(turn.createTime);
      if (turnIso) {
        metaSuffix.push(turnIso.replace('T', ' ').replace(/\.\d{3}Z$/, ' UTC'));
      }

      const heading = `## Turn ${turn.turnNumber} — ${roleLabel}${metaSuffix.length ? ` (${metaSuffix.join(' | ')})` : ''}`;
      docParts.push(`${heading}\n\n${turn.blocks.join('\n\n')}`);
    }

    if (opts.includeAlternateBranches === true && alternateBranches.length > 0) {
      const branchBlocks = ['---', '## Alternate Branches (Edited Prompts / Regenerated Responses)'];
      for (let i = 0; i < alternateBranches.length; i++) {
        const branch = alternateBranches[i];
        const bRendered = [];
        for (let j = 0; j < branch.nodes.length; j++) {
          const r = renderMessageNode(branch.nodes[j], opts);
          if (r) {
            const label = r.role === 'user' ? 'User' : r.role === 'system' ? 'System' : 'Assistant';
            bRendered.push(`### ${label}\n\n${r.markdown}`);
          }
        }
        if (bRendered.length > 0) {
          branchBlocks.push(
            `<details>\n<summary>Alternate Branch ${i + 1} (from node <code>${branch.parentNodeId}</code>)</summary>\n\n${bRendered.join('\n\n')}\n\n</details>`
          );
        }
      }
      if (branchBlocks.length > 2) {
        docParts.push(branchBlocks.join('\n\n'));
      }
    }

    const markdown = docParts.join('\n\n') + '\n';
    const filenameBase = sanitizeFilename(title, conversationId, conversation.create_time);

    const metadata = {
      title,
      conversationId,
      url: canonicalUrl,
      createTime: createIso,
      updateTime: updateIso,
      model,
      gizmoId,
      projectName,
      exportTimestamp,
      turnCount,
      messageCount: renderedItems.length,
      alternateBranches: alternateBranches.length,
      totalMappingNodes: conversation.mapping ? Object.keys(conversation.mapping).length : activeNodes.length,
      activePathNodes: activeNodes.length,
      source,
    };

    return {
      markdown,
      metadata,
      filenameBase,
      stats: {
        turnCount,
        messageCount: renderedItems.length,
        alternateBranches: alternateBranches.length,
        activePathNodes: activeNodes.length,
      },
    };
  }

  /**
   * Convert DOM-scraped fallback messages into the exact same Markdown format,
   * clearly marked as dom-fallback so the user knows API fetch failed.
   */
  function convertDomMessagesToMarkdown(domPayload, options) {
    const opts = options || {};
    const payload = domPayload && typeof domPayload === 'object' ? domPayload : {};
    const title = typeof payload.title === 'string' && payload.title.trim()
      ? payload.title.trim()
      : 'Untitled Chat';
    const conversationId = payload.conversationId || '';
    const gizmoId = payload.gizmoId || null;
    const url = payload.url || '';
    const exportTimestamp = opts.exportTimestamp || new Date().toISOString();
    const messages = Array.isArray(payload.messages) ? payload.messages : [];

    let turnNumber = 0;
    const turnBlocks = [];
    for (let i = 0; i < messages.length; i++) {
      const m = messages[i];
      if (!m || typeof m.text !== 'string' || !m.text.trim()) continue;
      const role = m.role === 'user' ? 'user' : 'assistant';
      if (role === 'user') turnNumber += 1;
      else if (turnNumber === 0) turnNumber = 1;
      const label = role === 'user' ? 'User' : 'Assistant';
      turnBlocks.push(`## Turn ${turnNumber} — ${label}\n\n${m.text.trim()}`);
    }

    const fmLines = [
      '---',
      `title: ${yamlQuote(title)}`,
      `conversation_id: ${yamlQuote(conversationId)}`,
      `url: ${yamlQuote(url)}`,
      `create_time: ${yamlQuote('')}`,
      `update_time: ${yamlQuote('')}`,
      `model: ${yamlQuote('unknown')}`,
    ];
    if (gizmoId) {
      fmLines.push(`gizmo_id: ${yamlQuote(gizmoId)}`);
    }
    fmLines.push(
      `export_timestamp: ${yamlQuote(exportTimestamp)}`,
      `turn_count: ${turnNumber}`,
      `message_count: ${turnBlocks.length}`,
      `alternate_branches: 0`,
      `source: ${yamlQuote('dom-fallback')}`,
      '---'
    );

    const warning =
      '> **[WARNING: DOM FALLBACK - MAY BE INCOMPLETE]** The ChatGPT backend API returned an error for this tab, ' +
      'so this file was captured from the rendered page DOM. Very long chats may omit ' +
      'unrendered virtualized messages, reasoning blocks, or raw code formatting.';

    const markdown = [fmLines.join('\n'), `# ${title}`, warning, ...turnBlocks].join('\n\n') + '\n';
    const filenameBase = sanitizeFilename(title, conversationId, null, {
      fallbackDate: exportTimestamp.slice(0, 10),
    });

    return {
      markdown,
      metadata: {
        title,
        conversationId,
        url,
        gizmoId,
        exportTimestamp,
        turnCount: turnNumber,
        messageCount: turnBlocks.length,
        source: 'dom-fallback',
      },
      filenameBase,
      stats: {
        turnCount: turnNumber,
        messageCount: turnBlocks.length,
        alternateBranches: 0,
        activePathNodes: turnBlocks.length,
      },
    };
  }

  /**
   * Format Project shared context (custom instructions + uploaded file manifest +
   * optional chat index) from `/backend-api/gizmos/<gizmo_id>` into `_PROJECT_CONTEXT.md`.
   * Security: never auto-fetches external presigned file URLs.
   */
  function formatProjectContextMarkdown(gizmoPayload, options) {
    const opts = options || {};
    const payload = gizmoPayload && typeof gizmoPayload === 'object' ? gizmoPayload : {};
    const gizmo =
      (payload.gizmo && payload.gizmo.gizmo) ||
      payload.gizmo ||
      payload;

    const gizmoId = (gizmo && gizmo.id) || opts.gizmoId || '';
    const title =
      (gizmo && gizmo.display && typeof gizmo.display.name === 'string' && gizmo.display.name.trim()) ||
      (gizmo && typeof gizmo.name === 'string' && gizmo.name.trim()) ||
      opts.projectName ||
      gizmoId ||
      'ChatGPT Project';

    const description =
      (gizmo && gizmo.display && typeof gizmo.display.description === 'string' && gizmo.display.description.trim()) ||
      (gizmo && typeof gizmo.description === 'string' && gizmo.description.trim()) ||
      '';

    const instructionsCandidates = [
      gizmo && gizmo.instructions,
      gizmo && gizmo.ui && gizmo.ui.instructions,
      gizmo && gizmo.details && gizmo.details.instructions,
      payload.instructions,
    ];
    let instructions = '';
    for (let i = 0; i < instructionsCandidates.length; i++) {
      if (typeof instructionsCandidates[i] === 'string' && instructionsCandidates[i].trim()) {
        instructions = instructionsCandidates[i].trim();
        break;
      }
    }

    const fileLists = [
      payload.files,
      gizmo && gizmo.files,
      gizmo && gizmo.ui && gizmo.ui.retrieval && gizmo.ui.retrieval.files,
      gizmo && gizmo.details && gizmo.details.files,
    ];
    const files = [];
    const seenFiles = new Set();
    for (let i = 0; i < fileLists.length; i++) {
      const list = fileLists[i];
      if (!Array.isArray(list)) continue;
      for (let j = 0; j < list.length; j++) {
        const f = list[j];
        if (!f || typeof f !== 'object') continue;
        const fid = f.file_id || f.id || f.name || `${i}-${j}`;
        if (seenFiles.has(fid)) continue;
        seenFiles.add(fid);
        files.push({
          id: f.file_id || f.id || '',
          name: f.name || f.filename || f.file_id || f.id || 'unnamed-file',
          mimeType: f.mime_type || f.mimeType || f.type || '',
          size: typeof f.size === 'number' ? f.size : (typeof f.bytes === 'number' ? f.bytes : null),
        });
      }
    }

    const exportTimestamp = opts.exportTimestamp || new Date().toISOString();
    const projectUrl = opts.url || (gizmoId ? `https://chatgpt.com/g/${gizmoId}/project` : '');
    const exportedChats = Array.isArray(opts.exportedChats) ? opts.exportedChats : [];

    const fmLines = [
      '---',
      `title: ${yamlQuote(title)}`,
      `gizmo_id: ${yamlQuote(gizmoId)}`,
      `url: ${yamlQuote(projectUrl)}`,
      `export_timestamp: ${yamlQuote(exportTimestamp)}`,
      `chat_count: ${exportedChats.length}`,
      `attached_file_count: ${files.length}`,
      `source: ${yamlQuote('chatgpt-project-context')}`,
      '---',
    ];

    const sections = [fmLines.join('\n'), `# Project Context: ${title}`];

    if (description) {
      sections.push(`## Description\n\n${description}`);
    }

    sections.push(
      instructions
        ? `## Project Instructions\n\n${instructions}`
        : '## Project Instructions\n\n*(No custom project instructions found in API response.)*'
    );

    if (files.length > 0) {
      const fileLines = files.map((f) => {
        const meta = [];
        if (f.mimeType) meta.push(f.mimeType);
        const sizeStr = formatByteSize(f.size);
        if (sizeStr) meta.push(sizeStr);
        if (f.id) meta.push(`id: \`${f.id}\``);
        return `- \`${f.name}\`${meta.length ? ` (${meta.join(', ')})` : ''}`;
      });
      sections.push(
        `## Project Knowledge Files (${files.length})\n\n` +
        `> **Security note:** To keep zero external network permissions, this exporter intentionally does not download presigned files from external file hosts. Copy any PDFs or documents listed below manually from the ChatGPT Project "Files" panel if needed.\n\n` +
        fileLines.join('\n')
      );
    } else {
      sections.push('## Project Knowledge Files\n\n*(No uploaded project files reported by the API.)*');
    }

    if (exportedChats.length > 0) {
      const chatLines = exportedChats.map((c, idx) => {
        const filePart = c.filename ? ` -> \`${c.filename}\`` : '';
        const statusPart = c.error ? ` (**ERROR:** ${c.error})` : '';
        return `${idx + 1}. **${c.title || 'Untitled Chat'}** (\`${c.id || ''}\`)${filePart}${statusPart}`;
      });
      sections.push(`## Exported Conversations (${exportedChats.length})\n\n${chatLines.join('\n')}`);
    }

    return {
      title,
      gizmoId,
      instructions,
      files,
      markdown: sections.join('\n\n') + '\n',
    };
  }

  /**
   * Normalize a parsed JSON file (single conversation export OR official OpenAI
   * conversations.json array) into an array of conversation objects.
   */
  function extractConversationsFromExportData(parsedJson) {
    if (!parsedJson || typeof parsedJson !== 'object') {
      return [];
    }
    const isConv = (c) =>
      c &&
      typeof c === 'object' &&
      ((c.mapping && typeof c.mapping === 'object') ||
        Array.isArray(c.linear_conversation) ||
        Array.isArray(c.messages));

    if (Array.isArray(parsedJson)) {
      return parsedJson.filter(isConv);
    }
    if (isConv(parsedJson)) {
      return [parsedJson];
    }
    if (Array.isArray(parsedJson.conversations)) {
      return parsedJson.conversations.filter(isConv);
    }
    return [];
  }

  return {
    ALLOWED_HOSTS,
    SAFE_ID_RE,
    extractCanonicalGizmoId,
    extractGizmoSlugDisplay,
    parseChatGPTUrl,
    extractSidebarProjects,
    extractProjectConversations,
    extractProjectLinksFromAnchors,
    truncateUnicodeSafe,
    sanitizeSlug,
    sanitizeFilename,
    sanitizeFolderName,
    deduplicateFilename,
    toIsoTimestamp,
    createCodeFence,
    yamlQuote,
    cleanCitations,
    extractLinearThread,
    extractAlternateBranches,
    renderMessageNode,
    convertConversationToMarkdown,
    convertDomMessagesToMarkdown,
    formatProjectContextMarkdown,
    extractConversationsFromExportData,
  };
});
  })(__coreRoot);
  const core = __coreRoot.ChatGPTExporterCore;
  // === END CORE CONVERTER ===

  const SAFE_ID_RE = /^[a-zA-Z0-9_-]{6,128}$/;
  const ALLOWED_RELATIVE_API_RE = /^\/(?:api|backend-api)\/[a-zA-Z0-9_./?=&%~-]+$/;

  let cachedAccessToken = null;
  let cachedAccountId = undefined;

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function jitterMs(minMs, maxMs) {
    return minMs + Math.floor(Math.random() * (maxMs - minMs + 1));
  }

  function strictEncodeURIComponent(str) {
    return encodeURIComponent(String(str)).replace(/[!'()*]/g, function (c) {
      return '%' + c.charCodeAt(0).toString(16).toUpperCase();
    });
  }

  function getCookie(name) {
    try {
      const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const match = document.cookie.match(new RegExp('(?:^|;\\s*)' + escaped + '=([^;]+)'));
      return match ? decodeURIComponent(match[1]) : null;
    } catch (_) {
      return null;
    }
  }

  function assertSameOriginApiPath(relativePath) {
    if (typeof relativePath !== 'string' || !ALLOWED_RELATIVE_API_RE.test(relativePath)) {
      throw new Error('Blocked disallowed API path: ' + String(relativePath));
    }
    if (relativePath.startsWith('//') || relativePath.includes('..')) {
      throw new Error('Blocked unsafe API path: ' + relativePath);
    }
  }

  function readBootstrapToken() {
    try {
      const el = document.getElementById('client-bootstrap');
      if (!el || !el.textContent) return null;
      const parsed = JSON.parse(el.textContent);
      const token = parsed && parsed.session && parsed.session.accessToken;
      if (typeof token === 'string' && token.length > 10 && token !== 'dummy') {
        return token;
      }
    } catch (_) {
      // Ignore
    }
    return null;
  }

  async function getAccessToken(forceRefresh) {
    if (!forceRefresh && cachedAccessToken) {
      return cachedAccessToken;
    }
    const endpoints = ['/api/auth/session', '/api/auth/session?unstable_client=true'];
    for (let i = 0; i < endpoints.length; i++) {
      assertSameOriginApiPath(endpoints[i]);
      try {
        const res = await fetch(endpoints[i], {
          method: 'GET',
          credentials: 'include',
          headers: { Accept: 'application/json' },
        });
        if (res.ok) {
          const data = await res.json();
          const token = data && data.accessToken;
          if (typeof token === 'string' && token.length > 10 && token !== 'dummy') {
            cachedAccessToken = token;
            return token;
          }
        }
      } catch (_) {
        // Try next
      }
    }
    const boot = readBootstrapToken();
    if (boot) {
      cachedAccessToken = boot;
      return boot;
    }
    throw new Error('Could not read ChatGPT session token. Refresh chatgpt.com and ensure you are signed in.');
  }

  function detectWorkspaceAccountId() {
    if (cachedAccountId !== undefined) return cachedAccountId;
    const raw = getCookie('_account');
    if (!raw) {
      cachedAccountId = null;
      return null;
    }
    const cleaned = raw.trim().replace(/^"|"$/g, '');
    if (!cleaned || cleaned.toLowerCase() === 'default' || cleaned.toLowerCase() === 'personal') {
      cachedAccountId = null;
      return null;
    }
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cleaned)) {
      cachedAccountId = cleaned;
      return cleaned;
    }
    cachedAccountId = null;
    return null;
  }

  async function apiGetJson(relativePath) {
    assertSameOriginApiPath(relativePath);
    let forceRefresh = false;
    let omitAccountHeader = false;
    const backoffSeconds = [15, 30, 60];
    let rateLimitAttempts = 0;
    let authRetries = 0;
    let accountRetries = 0;

    while (true) {
      const token = await getAccessToken(forceRefresh);
      forceRefresh = false;

      const headers = {
        Accept: 'application/json',
        Authorization: 'Bearer ' + token,
        'X-Authorization': 'Bearer ' + token,
      };
      const deviceId = getCookie('oai-did');
      if (deviceId) headers['oai-device-id'] = deviceId;

      const accountId = omitAccountHeader ? null : detectWorkspaceAccountId();
      if (accountId) headers['ChatGPT-Account-Id'] = accountId;

      const response = await fetch(relativePath, {
        method: 'GET',
        credentials: 'include',
        headers,
      });

      if (response.ok) {
        return { ok: true, status: response.status, data: await response.json() };
      }
      if (response.status === 401 && authRetries < 1) {
        authRetries += 1;
        cachedAccessToken = null;
        forceRefresh = true;
        await sleep(300);
        continue;
      }
      if (response.status === 404 && accountId && !omitAccountHeader && accountRetries < 1) {
        accountRetries += 1;
        omitAccountHeader = true;
        continue;
      }
      if (response.status === 429 && rateLimitAttempts < backoffSeconds.length) {
        const ra = Number(response.headers.get('Retry-After'));
        const waitSec = Number.isFinite(ra) && ra > 0 && ra <= 120 ? ra : backoffSeconds[rateLimitAttempts];
        rateLimitAttempts += 1;
        console.warn('[ChatGPT Exporter] HTTP 429 rate limited; waiting ' + waitSec + 's...');
        await sleep(waitSec * 1000);
        continue;
      }
      if (response.status === 403) {
        return {
          ok: false,
          status: 403,
          error: 'HTTP 403 (session/Cloudflare check). Refresh this chatgpt.com tab and retry.',
        };
      }
      return { ok: false, status: response.status, error: 'HTTP ' + response.status + ' from ' + relativePath };
    }
  }

  function scrapeDomConversation() {
    function nodeToText(root, depth) {
      if (depth > 80) return root.textContent || '';
      const parts = [];
      const children = root.childNodes;
      for (let i = 0; i < children.length; i++) {
        const node = children[i];
        if (node.nodeType === 3) {
          parts.push(node.nodeValue || '');
          continue;
        }
        if (node.nodeType !== 1) continue;
        const tag = node.tagName.toUpperCase();
        if (tag === 'BUTTON' || tag === 'SVG' || tag === 'SCRIPT' || tag === 'STYLE') continue;
        if (tag === 'PRE') {
          const codeEl = node.querySelector('code');
          const codeText = codeEl ? codeEl.textContent || '' : node.textContent || '';
          let lang = '';
          if (codeEl && codeEl.className) {
            const m = String(codeEl.className).match(/language-([a-zA-Z0-9_+#-]+)/);
            if (m) lang = m[1];
          }
          parts.push('\n\n' + core.createCodeFence(codeText.replace(/\n$/, ''), lang) + '\n\n');
          continue;
        }
        if (tag === 'IMG') {
          parts.push(' *[Image: ' + (node.getAttribute('alt') || 'Image') + ']* ');
          continue;
        }
        if (tag === 'BR') {
          parts.push('\n');
          continue;
        }
        const inner = nodeToText(node, depth + 1);
        if (tag === 'P' || tag === 'DIV' || tag === 'LI' || /^H[1-6]$/.test(tag) || tag === 'BLOCKQUOTE') {
          parts.push('\n' + inner + '\n');
        } else {
          parts.push(inner);
        }
      }
      return parts.join('');
    }

    const els = document.querySelectorAll('[data-message-author-role]');
    const messages = [];
    for (let i = 0; i < els.length; i++) {
      const role = (els[i].getAttribute('data-message-author-role') || '').toLowerCase() === 'user' ? 'user' : 'assistant';
      const text = nodeToText(els[i], 0).replace(/\n{3,}/g, '\n\n').trim();
      if (text) messages.push({ role, text });
    }
    const rawTitle = (document.title || '').replace(/\s*[-|]\s*ChatGPT\s*$/i, '').trim() || 'Untitled Chat';
    return { title: rawTitle, url: location.href, messages };
  }

  function scrapeVisibleProjectAnchors() {
    const anchors = [];
    const seen = new Set();
    const els = document.querySelectorAll('a[href*="/g/"][href*="/c/"]');
    for (let i = 0; i < els.length; i++) {
      const href = els[i].getAttribute('href');
      if (!href || seen.has(href)) continue;
      seen.add(href);
      anchors.push({
        href,
        text: (els[i].textContent || '').trim().replace(/\s+/g, ' ').slice(0, 200),
      });
    }
    return anchors;
  }

  async function createOutputWriter(opts, subfolderName) {
    let rootHandle = null;
    let dirHandle = null;
    if (opts.useFolderPicker !== false && typeof window.showDirectoryPicker === 'function') {
      try {
        rootHandle = await window.showDirectoryPicker({ mode: 'readwrite' });
        dirHandle = subfolderName
          ? await rootHandle.getDirectoryHandle(core.sanitizeFolderName(subfolderName, 'chatgpt-export'), { create: true })
          : rootHandle;
        console.log('[ChatGPT Exporter] Saving files directly into folder: ' + dirHandle.name);
      } catch (err) {
        if (err && err.name === 'AbortError') {
          throw new Error('Folder picker cancelled. Re-run with { useFolderPicker: false } to use standard browser Downloads.');
        }
        console.warn('[ChatGPT Exporter] Folder picker unavailable (' + (err && err.message) + '); falling back to browser Downloads.');
      }
    }

    async function setSubfolder(name) {
      if (rootHandle && name) {
        dirHandle = await rootHandle.getDirectoryHandle(core.sanitizeFolderName(name, 'chatgpt-export'), { create: true });
        console.log('[ChatGPT Exporter] Created subfolder: ' + dirHandle.name);
      }
    }

    async function writeFile(relativeSubfolder, filename, content, mimeType) {
      if (dirHandle) {
        let targetDir = dirHandle;
        if (relativeSubfolder) {
          targetDir = await dirHandle.getDirectoryHandle(relativeSubfolder, { create: true });
        }
        const fileHandle = await targetDir.getFileHandle(filename, { create: true });
        const writable = await fileHandle.createWritable();
        await writable.write(content);
        await writable.close();
        return;
      }

      const blob = new Blob([content], { type: mimeType || 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 3000);
      await sleep(260);
    }

    return {
      mode: dirHandle ? 'folder-picker' : 'browser-downloads',
      setSubfolder,
      writeFile,
    };
  }

  function normalizeOptions(userOpts) {
    const o = userOpts && typeof userOpts === 'object' ? userOpts : {};
    return {
      includeJson: o.includeJson !== false,
      includeThoughts: o.includeThoughts !== false,
      includeToolOutputs: o.includeToolOutputs !== false,
      includeAlternateBranches: o.includeAlternateBranches === true,
      allowDomFallback: o.allowDomFallback !== false,
      useFolderPicker: o.useFolderPicker !== false,
    };
  }

  async function exportOneById(convId, meta, writer, usedFilenames, opts) {
    if (!SAFE_ID_RE.test(convId)) {
      throw new Error('Invalid conversation ID: ' + convId);
    }

    const endpointPrefix = meta.isShare ? '/backend-api/share/' : '/backend-api/conversation/';
    const res = await apiGetJson(endpointPrefix + strictEncodeURIComponent(convId));
    if (res.ok && res.data) {
      const converted = core.convertConversationToMarkdown(res.data, {
        includeThoughts: opts.includeThoughts,
        includeToolOutputs: opts.includeToolOutputs,
        includeAlternateBranches: opts.includeAlternateBranches,
        conversationId: convId,
        url: meta.url || '',
        gizmoId: meta.gizmoId || null,
        projectName: meta.projectName || null,
        source: meta.isShare ? 'chatgpt-share-api' : 'chatgpt-backend-api',
      });
      const uniqueBase = core.deduplicateFilename(converted.filenameBase, usedFilenames);
      const mdName = uniqueBase + '.md';
      await writer.writeFile('', mdName, converted.markdown, 'text/markdown;charset=utf-8');
      if (opts.includeJson) {
        await writer.writeFile(
          writer.mode === 'folder-picker' ? 'raw-json' : '',
          uniqueBase + '.json',
          JSON.stringify(res.data, null, 2),
          'application/json;charset=utf-8'
        );
      }
      return {
        ok: true,
        fallback: false,
        id: convId,
        title: converted.metadata.title,
        filename: mdName,
        turns: converted.stats.turnCount,
      };
    }

    if (opts.allowDomFallback && meta.allowDomForCurrentPage) {
      const dom = scrapeDomConversation();
      if (dom.messages.length > 0) {
        const converted = core.convertDomMessagesToMarkdown({
          title: dom.title,
          url: dom.url,
          conversationId: convId,
          gizmoId: meta.gizmoId || null,
          messages: dom.messages,
        });
        const uniqueBase = core.deduplicateFilename(converted.filenameBase, usedFilenames);
        const mdName = uniqueBase + '.md';
        await writer.writeFile('', mdName, converted.markdown, 'text/markdown;charset=utf-8');
        return {
          ok: true,
          fallback: true,
          id: convId,
          title: converted.metadata.title,
          filename: mdName,
          turns: converted.stats.turnCount,
          apiError: res.error,
        };
      }
    }

    return { ok: false, id: convId, title: meta.titleHint || convId, error: res.error || 'API failed' };
  }

  async function exportCurrentChat(userOpts) {
    const opts = normalizeOptions(userOpts);
    const parsed = core.parseChatGPTUrl(location.href);
    if ((parsed.kind !== 'conversation' && parsed.kind !== 'share') || !parsed.conversationId) {
      console.error('[ChatGPT Exporter] Current URL is not an individual conversation (/c/..., /g/.../c/..., or /share/...).');
      return null;
    }

    const writer = await createOutputWriter(opts, null);
    const used = new Set();
    const result = await exportOneById(
      parsed.conversationId,
      {
        url: parsed.canonicalUrl,
        gizmoId: parsed.gizmoId,
        isShare: parsed.kind === 'share',
        allowDomForCurrentPage: true,
      },
      writer,
      used,
      opts
    );

    if (result.ok) {
      console.log('[ChatGPT Exporter] Saved: ' + result.filename + ' (' + result.turns + ' turns' + (result.fallback ? ', DOM FALLBACK' : '') + ')');
    } else {
      console.error('[ChatGPT Exporter] Failed: ' + result.error);
    }
    return result;
  }

  async function exportChats(urlsOrIds, userOpts) {
    if (!Array.isArray(urlsOrIds) || urlsOrIds.length === 0) {
      console.error('[ChatGPT Exporter] Pass an array of ChatGPT URLs or conversation IDs.');
      return [];
    }
    const opts = normalizeOptions(userOpts);
    const writer = await createOutputWriter(opts, 'chatgpt-exports-' + new Date().toISOString().slice(0, 10));
    const usedFilenames = new Set();
    const seenIds = new Set();
    const results = [];

    for (let i = 0; i < urlsOrIds.length; i++) {
      const entry = String(urlsOrIds[i] || '').trim();
      if (!entry) continue;
      let convId = null;
      let gizmoId = null;
      let isShare = false;
      let canonicalUrl = '';

      if (SAFE_ID_RE.test(entry) && !entry.includes('/')) {
        convId = entry;
        canonicalUrl = location.origin + '/c/' + convId;
      } else {
        const parsed = core.parseChatGPTUrl(entry);
        if ((parsed.kind === 'conversation' || parsed.kind === 'share') && parsed.conversationId) {
          convId = parsed.conversationId;
          gizmoId = parsed.gizmoId;
          isShare = parsed.kind === 'share';
          canonicalUrl = parsed.canonicalUrl;
        }
      }

      if (!convId) {
        const err = { ok: false, input: entry, error: 'Could not parse conversation ID from URL' };
        results.push(err);
        console.warn('[ChatGPT Exporter] Skipped invalid entry:', entry);
        continue;
      }
      const dedupKey = (isShare ? 'share:' : 'conv:') + convId;
      if (seenIds.has(dedupKey)) {
        console.log('[ChatGPT Exporter] Skipping duplicate conversation ID:', convId);
        continue;
      }
      seenIds.add(dedupKey);

      const currentParsed = core.parseChatGPTUrl(location.href);
      const isCurrentPage = currentParsed.conversationId === convId;
      console.log('[ChatGPT Exporter] (' + (results.length + 1) + '/' + urlsOrIds.length + ') Fetching ' + convId + '...');

      const r = await exportOneById(
        convId,
        { url: canonicalUrl, gizmoId, isShare, allowDomForCurrentPage: isCurrentPage },
        writer,
        usedFilenames,
        opts
      );
      results.push(r);
      if (r.ok) {
        console.log('  [OK] ' + r.filename + ' (' + r.turns + ' turns) - ' + r.title);
      } else {
        console.error('  [ERR] ' + convId + ': ' + r.error);
      }

      if (i + 1 < urlsOrIds.length) {
        await sleep(jitterMs(650, 950));
      }
    }

    const okCount = results.filter((r) => r.ok).length;
    console.log('[ChatGPT Exporter] Batch complete: ' + okCount + '/' + results.length + ' exported.');
    return results;
  }

  async function listMyProjects() {
    const projects = [];
    const seenCursors = new Set();
    let cursor = null;

    for (let page = 0; page < 30; page++) {
      const path =
        '/backend-api/gizmos/snorlax/sidebar?conversations_per_gizmo=5&owned_only=true&limit=50' +
        (cursor ? '&cursor=' + strictEncodeURIComponent(cursor) : '');
      const res = await apiGetJson(path);
      if (!res.ok) {
        console.error('[ChatGPT Exporter] Failed listing Projects:', res.error);
        break;
      }
      const norm = core.extractSidebarProjects(res.data, { origin: location.origin });
      for (let i = 0; i < norm.projects.length; i++) {
        if (norm.projects[i].isProject) projects.push(norm.projects[i]);
      }
      if (!norm.nextCursor || seenCursors.has(norm.nextCursor)) break;
      seenCursors.add(norm.nextCursor);
      cursor = norm.nextCursor;
      await sleep(jitterMs(600, 900));
    }

    if (typeof console.table === 'function') {
      console.table(projects.map((p) => ({ title: p.title, id: p.id, previewChats: p.previewChats.length })));
    }
    return projects;
  }

  async function exportProject(projectUrlOrId, userOpts) {
    let targetInput = projectUrlOrId;
    let rawOpts = userOpts;
    if (targetInput && typeof targetInput === 'object' && rawOpts === undefined) {
      rawOpts = targetInput;
      targetInput = location.href;
    }
    const opts = normalizeOptions(rawOpts);
    let gizmoId = null;
    let projectNameHint = null;

    const raw = String(targetInput || location.href).trim();
    if (SAFE_ID_RE.test(raw) && raw.startsWith('g-')) {
      gizmoId = core.extractCanonicalGizmoId(raw);
    } else {
      const parsed = core.parseChatGPTUrl(raw);
      gizmoId = parsed.gizmoId;
      projectNameHint = parsed.gizmoSlugName;
    }

    if (!gizmoId || !SAFE_ID_RE.test(gizmoId)) {
      console.error('[ChatGPT Exporter] Could not detect a Project ID. Open a Project page (/g/g-p-.../project) or run await listMyProjects() first.');
      return null;
    }

    // Acquire folder picker immediately while user gesture activation is fresh
    const writer = await createOutputWriter(opts, null);

    let gizmoDetails = null;
    const detailRes = await apiGetJson('/backend-api/gizmos/' + strictEncodeURIComponent(gizmoId));
    if (detailRes.ok && detailRes.data) {
      gizmoDetails = detailRes.data;
    }
    const previewCtx = core.formatProjectContextMarkdown(gizmoDetails || {}, {
      gizmoId,
      projectName: projectNameHint,
    });
    const projectTitle = previewCtx.title || projectNameHint || gizmoId;

    const chatsById = new Map();
    const seenCursors = new Set();
    let cursor = '0';
    for (let page = 0; page < 100; page++) {
      const path =
        '/backend-api/gizmos/' +
        strictEncodeURIComponent(gizmoId) +
        '/conversations?cursor=' +
        strictEncodeURIComponent(cursor) +
        '&limit=50';
      const res = await apiGetJson(path);
      if (!res.ok) {
        console.warn('[ChatGPT Exporter] Project conversations API returned:', res.error);
        break;
      }
      const norm = core.extractProjectConversations(res.data, { origin: location.origin, gizmoId });
      for (let i = 0; i < norm.items.length; i++) {
        if (!chatsById.has(norm.items[i].id)) chatsById.set(norm.items[i].id, norm.items[i]);
      }
      if (!norm.nextCursor || seenCursors.has(norm.nextCursor)) break;
      seenCursors.add(norm.nextCursor);
      cursor = norm.nextCursor;
      await sleep(jitterMs(600, 900));
    }

    if (chatsById.size === 0) {
      const domAnchors = scrapeVisibleProjectAnchors();
      const domChats = core.extractProjectLinksFromAnchors(domAnchors, gizmoId, location.origin);
      for (let i = 0; i < domChats.length; i++) {
        chatsById.set(domChats[i].id, domChats[i]);
      }
      if (domChats.length > 0) {
        console.warn('[ChatGPT Exporter] Used DOM link fallback: found ' + domChats.length + ' Project chat(s).');
      }
    }

    const chatList = Array.from(chatsById.values());
    if (chatList.length === 0) {
      console.error('[ChatGPT Exporter] No chats found in Project ' + gizmoId + '. Open the Project page and retry.');
      return { ok: false, gizmoId, chats: [] };
    }

    console.log('[ChatGPT Exporter] Exporting Project "' + projectTitle + '" (' + chatList.length + ' chats)...');
    await writer.setSubfolder(projectTitle);
    const usedFilenames = new Set();
    const manifest = [];
    const results = [];
    const currentParsed = core.parseChatGPTUrl(location.href);

    for (let i = 0; i < chatList.length; i++) {
      const chat = chatList[i];
      console.log('  (' + (i + 1) + '/' + chatList.length + ') ' + chat.title + '...');
      const r = await exportOneById(
        chat.id,
        {
          url: chat.url,
          gizmoId,
          projectName: projectTitle,
          titleHint: chat.title,
          allowDomForCurrentPage: currentParsed.conversationId === chat.id,
        },
        writer,
        usedFilenames,
        opts
      );
      results.push(r);
      if (r.ok) {
        manifest.push({ id: chat.id, title: r.title, filename: r.filename });
        console.log('    [OK] ' + r.filename + ' (' + r.turns + ' turns)');
      } else {
        manifest.push({ id: chat.id, title: chat.title, error: r.error });
        console.error('    [ERR] ' + chat.title + ': ' + r.error);
      }
      if (i + 1 < chatList.length) {
        await sleep(jitterMs(650, 950));
      }
    }

    const finalCtx = core.formatProjectContextMarkdown(gizmoDetails || {}, {
      gizmoId,
      projectName: projectTitle,
      exportedChats: manifest,
    });
    await writer.writeFile('', '_PROJECT_CONTEXT.md', finalCtx.markdown, 'text/markdown;charset=utf-8');
    if (opts.includeJson && gizmoDetails) {
      await writer.writeFile(
        writer.mode === 'folder-picker' ? 'raw-json' : '',
        '_PROJECT_METADATA.json',
        JSON.stringify(gizmoDetails, null, 2),
        'application/json;charset=utf-8'
      );
    }

    const okCount = results.filter((r) => r.ok).length;
    console.log('[ChatGPT Exporter] Project complete: ' + okCount + '/' + chatList.length + ' chats + _PROJECT_CONTEXT.md saved.');
    return { ok: okCount > 0, projectTitle, gizmoId, results };
  }

  async function exportCurrentProject(userOpts) {
    return exportProject(location.href, userOpts);
  }

  window.exportCurrentChat = exportCurrentChat;
  window.exportCurrentProject = exportCurrentProject;
  window.exportProject = exportProject;
  window.exportChats = exportChats;
  window.listMyProjects = listMyProjects;
  window.listProjects = listMyProjects;

  console.log(
    [
      '==========================================================',
      ' Local ChatGPT-to-Markdown Exporter loaded (100% local)   ',
      '==========================================================',
      ' Commands:',
      '   await exportCurrentChat()                 // Export this chat (.md + .json)',
      '   await exportCurrentProject()              // Export ALL chats + instructions in this Project',
      '   await listMyProjects()                    // List all Projects & their IDs',
      '   await exportProject("g-p-...")            // Export a Project by ID or URL',
      '   await exportChats(["url1", "url2"])       // Batch-export a list of chat URLs',
    ].join('\n')
  );
})();
