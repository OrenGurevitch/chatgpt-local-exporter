/**
 * Local ChatGPT Exporter — In-Page Same-Origin Agent
 *
 * Injected on-demand into chatgpt.com tabs via chrome.scripting.executeScript
 * ONLY when the user clicks an action in the popup. Runs in Chrome's Isolated
 * World (never mutates ChatGPT's page globals).
 *
 * Security invariants:
 * - Strictly relative same-origin requests ONLY: path MUST match /^\/(api|backend-api)\//.
 * - Zero external URLs, zero analytics, zero eval, zero credential exfiltration.
 * - Never sends tokens anywhere outside chatgpt.com.
 */
(function () {
  'use strict';

  if (window.__chatgptLocalExporterAgent) {
    return;
  }

  const SAFE_ID_RE = /^[a-zA-Z0-9_-]{6,128}$/;
  const ALLOWED_RELATIVE_API_RE = /^\/(?:api|backend-api)\/[a-zA-Z0-9_./?=&%~-]+$/;

  let cachedAccessToken = null;
  let cachedAccountId = undefined; // undefined = not yet checked, null = personal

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

  function normalizeCursor(c) {
    if (typeof c === 'string' && c.length > 0) return c;
    if (typeof c === 'number' && Number.isFinite(c)) return String(c);
    return null;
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

  /**
   * Assert strictly relative same-origin API path on chatgpt.com.
   */
  function assertSameOriginApiPath(relativePath) {
    if (typeof relativePath !== 'string' || !ALLOWED_RELATIVE_API_RE.test(relativePath)) {
      throw new Error('Blocked disallowed API path: ' + String(relativePath));
    }
    if (relativePath.startsWith('//') || relativePath.includes('..')) {
      throw new Error('Blocked unsafe API path: ' + relativePath);
    }
    if (location.hostname !== 'chatgpt.com' && location.hostname !== 'www.chatgpt.com') {
      throw new Error('Refusing to run outside chatgpt.com (current host: ' + location.hostname + ')');
    }
  }

  /**
   * Read optional bootstrap access token from #client-bootstrap script if /api/auth/session fails.
   */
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
      // Ignore parse errors
    }
    return null;
  }

  /**
   * Fetch same-origin ChatGPT session token via /api/auth/session.
   */
  async function getAccessToken(forceRefresh) {
    if (!forceRefresh && cachedAccessToken) {
      return cachedAccessToken;
    }

    const sessionEndpoints = ['/api/auth/session', '/api/auth/session?unstable_client=true'];
    for (let i = 0; i < sessionEndpoints.length; i++) {
      const ep = sessionEndpoints[i];
      assertSameOriginApiPath(ep);
      try {
        const res = await fetch(ep, {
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
        // Try fallback
      }
    }

    const bootstrapToken = readBootstrapToken();
    if (bootstrapToken) {
      cachedAccessToken = bootstrapToken;
      return bootstrapToken;
    }

    throw new Error('Could not obtain ChatGPT session token. Make sure you are signed in to chatgpt.com and refresh this tab.');
  }

  /**
   * Detect active Team/Business workspace account ID from `_account` cookie.
   * Returns null for personal accounts (never sends "personal" or "default").
   */
  function detectWorkspaceAccountId() {
    if (cachedAccountId !== undefined) {
      return cachedAccountId;
    }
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
    // Team/Enterprise account IDs are UUID-like or safe identifiers
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cleaned)) {
      cachedAccountId = cleaned;
      return cleaned;
    }
    cachedAccountId = null;
    return null;
  }

  /**
   * Perform a same-origin authenticated GET returning JSON, with 401 refresh,
   * 404 workspace-header fallback, 429 Retry-After backoff, and clear 403 error.
   */
  async function apiGetJson(relativePath, options) {
    assertSameOriginApiPath(relativePath);
    const opts = options || {};
    let forceRefresh = false;
    let omitAccountHeader = opts.omitAccountHeader === true;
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
      if (deviceId) {
        headers['oai-device-id'] = deviceId;
      }

      const accountId = omitAccountHeader ? null : detectWorkspaceAccountId();
      if (accountId) {
        headers['ChatGPT-Account-Id'] = accountId;
      }

      const response = await fetch(relativePath, {
        method: 'GET',
        credentials: 'include',
        headers,
      });

      if (response.ok) {
        const data = await response.json();
        return { ok: true, status: response.status, data };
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
        const retryAfterHeader = response.headers.get('Retry-After');
        let waitSec = backoffSeconds[rateLimitAttempts];
        if (retryAfterHeader) {
          const parsedSec = Number(retryAfterHeader);
          if (Number.isFinite(parsedSec) && parsedSec > 0 && parsedSec <= 120) {
            waitSec = parsedSec;
          }
        }
        rateLimitAttempts += 1;
        await sleep(waitSec * 1000);
        continue;
      }

      if (response.status === 403) {
        return {
          ok: false,
          status: 403,
          error: 'HTTP 403 (session or Cloudflare check). Please refresh the chatgpt.com tab in Chrome and retry.',
        };
      }

      return {
        ok: false,
        status: response.status,
        error: 'HTTP ' + response.status + ' from ' + relativePath,
      };
    }
  }

  /**
   * Collect current page URL, title, and any visible Project chat links for DOM fallback.
   */
  function getPageContext() {
    const anchors = [];
    const seenHref = new Set();
    const els = document.querySelectorAll('a[href*="/g/"][href*="/c/"]');
    for (let i = 0; i < els.length; i++) {
      const href = els[i].getAttribute('href');
      if (!href || seenHref.has(href)) continue;
      seenHref.add(href);
      anchors.push({
        href,
        text: (els[i].textContent || '').trim().replace(/\s+/g, ' ').slice(0, 200),
      });
    }

    // Try to detect active Project heading if on a /project page
    let headingTitle = '';
    const h1 = document.querySelector('main h1, [data-testid="project-title"]');
    if (h1 && h1.textContent) {
      headingTitle = h1.textContent.trim();
    }

    return {
      ok: true,
      url: location.href,
      origin: location.origin,
      title: document.title || '',
      headingTitle,
      projectAnchors: anchors,
    };
  }

  /**
   * List all user Projects from /backend-api/gizmos/snorlax/sidebar (paginated).
   */
  async function listProjects() {
    const pages = [];
    const seenCursors = new Set();
    let cursor = null;
    const maxPages = 30;

    for (let page = 0; page < maxPages; page++) {
      const path =
        '/backend-api/gizmos/snorlax/sidebar?conversations_per_gizmo=5&owned_only=true&limit=50' +
        (cursor ? '&cursor=' + strictEncodeURIComponent(cursor) : '');
      const res = await apiGetJson(path);
      if (!res.ok) {
        return { ok: false, status: res.status, error: res.error, pages };
      }
      pages.push(res.data);
      const nextCursor = normalizeCursor(res.data && (res.data.cursor ?? res.data.next_cursor));
      if (!nextCursor || seenCursors.has(nextCursor)) {
        break;
      }
      seenCursors.add(nextCursor);
      cursor = nextCursor;
      await sleep(jitterMs(600, 900));
    }

    return { ok: true, pages };
  }

  /**
   * Fetch Project metadata/instructions/file manifest via /backend-api/gizmos/<gizmoId>.
   */
  async function fetchProjectDetails(args) {
    const gizmoId = args && args.gizmoId;
    if (typeof gizmoId !== 'string' || !SAFE_ID_RE.test(gizmoId)) {
      return { ok: false, status: 400, error: 'Invalid gizmoId.' };
    }
    const res = await apiGetJson('/backend-api/gizmos/' + strictEncodeURIComponent(gizmoId));
    return res;
  }

  /**
   * Paginate all conversations inside a Project via
   * /backend-api/gizmos/<gizmoId>/conversations?cursor=<cursor>&limit=50
   * (initial cursor=0, subsequent cursors from response.cursor).
   * Always returns visible DOM project anchors as a fallback list too.
   */
  async function listProjectConversations(args) {
    const gizmoId = args && args.gizmoId;
    if (typeof gizmoId !== 'string' || !SAFE_ID_RE.test(gizmoId)) {
      return { ok: false, status: 400, error: 'Invalid gizmoId.' };
    }

    const pages = [];
    const seenCursors = new Set();
    let cursor = '0';
    const maxPages = 100;
    let apiError = null;
    let apiStatus = 200;

    for (let page = 0; page < maxPages; page++) {
      const path =
        '/backend-api/gizmos/' +
        strictEncodeURIComponent(gizmoId) +
        '/conversations?cursor=' +
        strictEncodeURIComponent(cursor) +
        '&limit=50';
      const res = await apiGetJson(path);
      if (!res.ok) {
        apiError = res.error;
        apiStatus = res.status;
        break;
      }
      pages.push(res.data);
      const nextCursor = normalizeCursor(res.data && (res.data.cursor ?? res.data.next_cursor));
      if (!nextCursor || seenCursors.has(nextCursor)) {
        break;
      }
      seenCursors.add(nextCursor);
      cursor = nextCursor;
      await sleep(jitterMs(600, 900));
    }

    const ctx = getPageContext();
    return {
      ok: pages.length > 0,
      status: apiStatus,
      error: apiError,
      pages,
      domAnchors: ctx.projectAnchors,
      origin: location.origin,
    };
  }

  /**
   * Fetch a single full conversation JSON via /backend-api/conversation/<conversationId>
   * (or /backend-api/share/<shareId> when args.isShare is true).
   */
  async function fetchConversation(args) {
    const conversationId = args && args.conversationId;
    const isShare = Boolean(args && args.isShare);
    if (typeof conversationId !== 'string' || !SAFE_ID_RE.test(conversationId)) {
      return { ok: false, status: 400, error: 'Invalid conversationId.' };
    }
    const prefix = isShare ? '/backend-api/share/' : '/backend-api/conversation/';
    return apiGetJson(prefix + strictEncodeURIComponent(conversationId));
  }

  /**
   * DOM fallback scraper: captures visible conversation turns from the active page
   * if the backend API returns an error. Preserves code blocks cleanly.
   */
  function scrapeDomConversation() {
    function nodeToText(root) {
      const parts = [];
      const children = root.childNodes;
      for (let i = 0; i < children.length; i++) {
        const node = children[i];
        if (node.nodeType === Node.TEXT_NODE) {
          parts.push(node.nodeValue || '');
          continue;
        }
        if (node.nodeType !== Node.ELEMENT_NODE) continue;
        const tag = node.tagName.toUpperCase();
        if (tag === 'BUTTON' || tag === 'SVG' || tag === 'SCRIPT' || tag === 'STYLE') {
          continue;
        }
        if (tag === 'PRE') {
          const codeEl = node.querySelector('code');
          const codeText = codeEl ? codeEl.textContent || '' : node.textContent || '';
          let lang = '';
          if (codeEl && codeEl.className) {
            const m = String(codeEl.className).match(/language-([a-zA-Z0-9_+#-]+)/);
            if (m) lang = m[1];
          }
          const ticks = (codeText.match(/`+/g) || []).reduce((max, s) => Math.max(max, s.length), 0);
          const fence = '`'.repeat(Math.max(3, ticks + 1));
          parts.push('\n\n' + fence + lang + '\n' + codeText.replace(/\n$/, '') + '\n' + fence + '\n\n');
          continue;
        }
        if (tag === 'IMG') {
          const alt = node.getAttribute('alt') || 'Image';
          parts.push(' *[Image: ' + alt + ']* ');
          continue;
        }
        if (tag === 'BR') {
          parts.push('\n');
          continue;
        }
        const inner = nodeToText(node);
        if (tag === 'P' || tag === 'DIV' || tag === 'LI' || /^H[1-6]$/.test(tag) || tag === 'BLOCKQUOTE') {
          parts.push('\n' + inner + '\n');
        } else {
          parts.push(inner);
        }
      }
      return parts.join('');
    }

    const messageEls = document.querySelectorAll('[data-message-author-role]');
    const messages = [];
    for (let i = 0; i < messageEls.length; i++) {
      const el = messageEls[i];
      const rawRole = (el.getAttribute('data-message-author-role') || '').toLowerCase();
      const role = rawRole === 'user' ? 'user' : 'assistant';
      const text = nodeToText(el).replace(/\n{3,}/g, '\n\n').trim();
      if (text) {
        messages.push({ role, text });
      }
    }

    const rawTitle = (document.title || '').replace(/\s*[-|]\s*ChatGPT\s*$/i, '').trim() || 'Untitled Chat';
    return {
      ok: messages.length > 0,
      title: rawTitle,
      url: location.href,
      messages,
    };
  }

  window.__chatgptLocalExporterAgent = {
    getPageContext,
    listProjects,
    fetchProjectDetails,
    listProjectConversations,
    fetchConversation,
    scrapeDomConversation,
  };
})();
