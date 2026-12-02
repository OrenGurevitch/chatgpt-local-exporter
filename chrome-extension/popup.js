/**
 * Local ChatGPT Markdown Exporter — Popup & Dedicated Batch Tab Controller
 *
 * Security invariants:
 * - Zero network calls in this script (CSP connect-src 'none').
 * - Strictly safe DOM APIs (createElement + textContent only; no raw HTML string injection).
 * - Downloads strictly into sanitized relative paths inside Chrome's Downloads folder.
 */
(function () {
  'use strict';

  const core = globalThis.ChatGPTExporterCore;
  if (!core) {
    throw new Error('ChatGPTExporterCore failed to load.');
  }

  const params = new URLSearchParams(location.search);
  const isTabMode = params.get('mode') === 'tab';

  if (isTabMode) {
    document.body.classList.add('tab-mode');
  }

  const elActiveTabInfo = document.getElementById('activeTabInfo');
  const elOpenTabsCount = document.getElementById('openTabsCount');
  const elProjectSelect = document.getElementById('projectSelect');
  const elProjectHint = document.getElementById('projectHint');
  const elFolderInput = document.getElementById('folderInput');
  const elOptJson = document.getElementById('optJson');
  const elOptThoughts = document.getElementById('optThoughts');
  const elOptTools = document.getElementById('optTools');
  const elOptBranches = document.getElementById('optBranches');
  const elOptDomFallback = document.getElementById('optDomFallback');

  const btnOpenTab = document.getElementById('btnOpenTab');
  const btnLoadProjects = document.getElementById('btnLoadProjects');
  const btnExportCurrent = document.getElementById('btnExportCurrent');
  const btnExportProject = document.getElementById('btnExportProject');
  const btnExportAllTabs = document.getElementById('btnExportAllTabs');

  const elProgressSection = document.getElementById('progressSection');
  const elProgressText = document.getElementById('progressText');
  const elProgressCounter = document.getElementById('progressCounter');
  const elProgressBarFill = document.getElementById('progressBarFill');
  const elLogList = document.getElementById('logList');

  if (isTabMode) {
    btnOpenTab.classList.add('hidden');
  }

  const state = {
    sourceTab: null,
    allChatGPTTabs: [],
    openChatTabs: [],
    openAnyChatGPTTab: null,
    detectedProject: null,
    loadedProjects: new Map(), // gizmoId -> { id, title, previewChats }
    busy: false,
  };

  function todayIsoDate() {
    return new Date().toISOString().slice(0, 10);
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function jitterMs(minMs, maxMs) {
    return minMs + Math.floor(Math.random() * (maxMs - minMs + 1));
  }

  /**
   * Sanitize user-entered Downloads subfolder path (multi-segment relative path only).
   * Prevents leading slashes, drive letters, `..`, or OS-illegal characters.
   */
  function sanitizeRelativeFolderPath(rawPath) {
    const fallback = 'chatgpt-exports/' + todayIsoDate();
    if (typeof rawPath !== 'string' || !rawPath.trim()) {
      return fallback;
    }
    const rawSegments = rawPath.replace(/\\/g, '/').split('/').filter(Boolean);
    const safeSegments = [];
    for (let i = 0; i < rawSegments.length; i++) {
      const seg = rawSegments[i].trim();
      if (!seg || seg === '.' || seg === '..') continue;
      // Strip drive letter prefix like C:
      const noDrive = seg.replace(/^[a-zA-Z]:/, '');
      if (!noDrive) continue;
      safeSegments.push(core.sanitizeFolderName(noDrive, 'export'));
    }
    return safeSegments.length > 0 ? safeSegments.join('/') : fallback;
  }

  function getExportOptions() {
    return {
      includeJson: elOptJson.checked,
      includeThoughts: elOptThoughts.checked,
      includeToolOutputs: elOptTools.checked,
      includeAlternateBranches: elOptBranches.checked,
      allowDomFallback: elOptDomFallback.checked,
      baseFolder: sanitizeRelativeFolderPath(elFolderInput.value),
    };
  }

  function setBusy(isBusy) {
    state.busy = isBusy;
    btnLoadProjects.disabled = isBusy;
    btnExportCurrent.disabled = isBusy;
    btnExportProject.disabled = isBusy;
    btnExportAllTabs.disabled = isBusy;
  }

  function resetProgress(title, total) {
    elProgressSection.classList.remove('hidden');
    while (elLogList.firstChild) {
      elLogList.removeChild(elLogList.firstChild);
    }
    updateProgress(title, 0, total);
  }

  function updateProgress(text, done, total) {
    elProgressText.textContent = text;
    elProgressCounter.textContent = done + ' / ' + total;
    const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
    elProgressBarFill.style.width = pct + '%';
  }

  /**
   * Append a log entry strictly using textContent (XSS-proof against any chat title).
   */
  function appendLog(title, detail, level) {
    const li = document.createElement('li');
    li.className = 'log-item';

    const main = document.createElement('div');
    main.className = 'log-main';

    const titleEl = document.createElement('div');
    titleEl.className = 'log-title';
    titleEl.textContent = String(title || '');

    const detailEl = document.createElement('div');
    detailEl.className = 'log-detail';
    detailEl.textContent = String(detail || '');

    main.appendChild(titleEl);
    if (detail) {
      main.appendChild(detailEl);
    }

    const badge = document.createElement('span');
    badge.className = 'badge badge-' + (level || 'info');
    badge.textContent =
      level === 'ok' ? 'OK' : level === 'warn' ? 'Fallback' : level === 'err' ? 'Error' : 'Info';

    li.appendChild(main);
    li.appendChild(badge);
    elLogList.appendChild(li);
    elLogList.scrollTop = elLogList.scrollHeight;
  }

  /**
   * Inject our tiny same-origin page-agent into a chatgpt.com tab and invoke an action.
   */
  async function callTabAgent(tabId, actionName, payload) {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['lib/page-agent.js'],
    });
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: function (action, args) {
        if (!window.__chatgptLocalExporterAgent || typeof window.__chatgptLocalExporterAgent[action] !== 'function') {
          return { ok: false, error: 'Page agent action unavailable: ' + action };
        }
        return window.__chatgptLocalExporterAgent[action](args);
      },
      args: [actionName, payload || null],
    });
    if (!Array.isArray(results) || results.length === 0) {
      throw new Error('No response from ChatGPT tab.');
    }
    return results[0].result;
  }

  /**
   * Download text content to a sanitized relative path inside Chrome's Downloads folder.
   * Registers onChanged before download() and checks downloads.search() immediately
   * so fast local blob downloads resolve without stalling, and rejects on interruption.
   */
  async function downloadTextFile(relativePath, content, mimeType) {
    const blob = new Blob([content], { type: mimeType || 'text/plain;charset=utf-8' });
    const blobUrl = URL.createObjectURL(blob);

    let downloadId = null;
    let settled = false;
    let resolveDone;
    let rejectDone;
    let timer = null;
    const earlyEvents = [];

    const donePromise = new Promise((resolve, reject) => {
      resolveDone = resolve;
      rejectDone = reject;
    });

    const cleanup = () => {
      chrome.downloads.onChanged.removeListener(onChanged);
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };

    const handleState = (stateStr, errorReason) => {
      if (settled) return;
      if (stateStr === 'complete') {
        settled = true;
        cleanup();
        resolveDone();
      } else if (stateStr === 'interrupted') {
        settled = true;
        cleanup();
        rejectDone(
          new Error(
            'Download interrupted for ' +
              relativePath +
              (errorReason ? ' (' + errorReason + ')' : '')
          )
        );
      }
    };

    const onChanged = (delta) => {
      if (downloadId === null) {
        earlyEvents.push(delta);
        return;
      }
      if (delta.id === downloadId && delta.state && delta.state.current) {
        handleState(delta.state.current, delta.error && delta.error.current);
      }
    };

    chrome.downloads.onChanged.addListener(onChanged);

    try {
      downloadId = await chrome.downloads.download({
        url: blobUrl,
        filename: relativePath,
        conflictAction: 'uniquify',
        saveAs: false,
      });

      for (let i = 0; i < earlyEvents.length; i++) {
        const d = earlyEvents[i];
        if (d.id === downloadId && d.state && d.state.current) {
          handleState(d.state.current, d.error && d.error.current);
        }
      }

      if (!settled && typeof chrome.downloads.search === 'function') {
        const items = await chrome.downloads.search({ id: downloadId });
        if (Array.isArray(items) && items.length > 0) {
          handleState(items[0].state, items[0].error);
        }
      }

      if (!settled) {
        timer = setTimeout(() => {
          if (!settled) {
            settled = true;
            cleanup();
            resolveDone();
          }
        }, 10000);
      }

      await donePromise;
      return downloadId;
    } catch (err) {
      cleanup();
      throw err;
    } finally {
      setTimeout(() => URL.revokeObjectURL(blobUrl), 2000);
    }
  }

  /**
   * Pick a live (non-discarded) chatgpt.com tab for same-origin API execution.
   * Avoids Chrome Memory Saver discarded tabs where executeScript would fail.
   */
  function getLiveHostTab(preferredTab) {
    if (preferredTab && !preferredTab.discarded) {
      return preferredTab;
    }
    if (state.sourceTab && !state.sourceTab.discarded) {
      return state.sourceTab;
    }
    for (let i = 0; i < state.allChatGPTTabs.length; i++) {
      if (!state.allChatGPTTabs[i].discarded) {
        return state.allChatGPTTabs[i];
      }
    }
    return null;
  }

  function populateProjectDropdown(selectedGizmoId) {
    while (elProjectSelect.firstChild) {
      elProjectSelect.removeChild(elProjectSelect.firstChild);
    }

    if (state.loadedProjects.size === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = '-- Detect from active tab or click "Load My Projects" --';
      elProjectSelect.appendChild(opt);
      return;
    }

    for (const proj of state.loadedProjects.values()) {
      const opt = document.createElement('option');
      opt.value = proj.id;
      opt.textContent = proj.title + ' (' + proj.id.slice(0, 12) + '...)';
      if (selectedGizmoId && proj.id === selectedGizmoId) {
        opt.selected = true;
      }
      elProjectSelect.appendChild(opt);
    }
  }

  /**
   * Scan open Chrome tabs on https://chatgpt.com/* to detect active chat, active Project,
   * and all open ChatGPT conversation tabs.
   */
  async function refreshTabState() {
    const allChatGPTTabs = await chrome.tabs.query({ url: ['https://chatgpt.com/*'] });
    const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });

    const requestedSourceTabId = params.get('sourceTabId') ? Number(params.get('sourceTabId')) : null;
    let sourceTab = null;

    if (requestedSourceTabId) {
      sourceTab = allChatGPTTabs.find((t) => t.id === requestedSourceTabId) || null;
    }
    if (!sourceTab && activeTab && activeTab.url && activeTab.url.startsWith('https://chatgpt.com/')) {
      sourceTab = activeTab;
    }
    if (!sourceTab && allChatGPTTabs.length > 0) {
      sourceTab = allChatGPTTabs[0];
    }

    state.allChatGPTTabs = allChatGPTTabs;
    state.sourceTab = sourceTab;
    state.openAnyChatGPTTab = allChatGPTTabs.find((t) => !t.discarded) || allChatGPTTabs[0] || null;

    const convTabs = [];
    for (let i = 0; i < allChatGPTTabs.length; i++) {
      const tab = allChatGPTTabs[i];
      const parsed = core.parseChatGPTUrl(tab.url || '');
      if ((parsed.kind === 'conversation' || parsed.kind === 'share') && parsed.conversationId) {
        convTabs.push({ tab, parsed });
      }
    }
    state.openChatTabs = convTabs;

    // Count unique conversation IDs across open tabs
    const uniqueConvIds = new Set(convTabs.map((item) => item.parsed.conversationId));
    elOpenTabsCount.textContent =
      uniqueConvIds.size === convTabs.length
        ? String(convTabs.length)
        : uniqueConvIds.size + ' unique (' + convTabs.length + ' tabs)';

    const requestedGizmoId = params.get('gizmoId');

    if (!sourceTab) {
      elActiveTabInfo.textContent = 'No open chatgpt.com tab found';
      if (requestedGizmoId) {
        const gname = params.get('projectName') || requestedGizmoId;
        if (!state.loadedProjects.has(requestedGizmoId)) {
          state.loadedProjects.set(requestedGizmoId, { id: requestedGizmoId, title: gname, previewChats: [] });
        }
        populateProjectDropdown(requestedGizmoId);
      }
      return;
    }

    const parsedSource = core.parseChatGPTUrl(sourceTab.url || '');
    if (parsedSource.kind === 'conversation' || parsedSource.kind === 'share') {
      const cleanTitle = (sourceTab.title || '').replace(/\s*[-|]\s*ChatGPT\s*$/i, '').trim() || parsedSource.conversationId;
      elActiveTabInfo.textContent = parsedSource.kind === 'share' ? 'Shared: ' + cleanTitle : cleanTitle;
    } else if (parsedSource.kind === 'project') {
      elActiveTabInfo.textContent = 'Project: ' + (parsedSource.gizmoSlugName || parsedSource.gizmoId);
    } else {
      elActiveTabInfo.textContent = 'chatgpt.com (non-chat page)';
    }

    if (parsedSource.isProject && parsedSource.gizmoId) {
      const detectedTitle = parsedSource.gizmoSlugName || parsedSource.gizmoId;
      state.detectedProject = { id: parsedSource.gizmoId, title: detectedTitle, previewChats: [] };
      if (!state.loadedProjects.has(parsedSource.gizmoId)) {
        state.loadedProjects.set(parsedSource.gizmoId, state.detectedProject);
      }
    }

    if (requestedGizmoId) {
      const gname = params.get('projectName') || requestedGizmoId;
      if (!state.loadedProjects.has(requestedGizmoId)) {
        state.loadedProjects.set(requestedGizmoId, { id: requestedGizmoId, title: gname, previewChats: [] });
      }
      populateProjectDropdown(requestedGizmoId);
    } else if (parsedSource.isProject && parsedSource.gizmoId) {
      populateProjectDropdown(parsedSource.gizmoId);
    }
  }

  /**
   * Load all ChatGPT Projects from /backend-api/gizmos/snorlax/sidebar into dropdown.
   */
  async function loadUserProjects() {
    const hostTab = getLiveHostTab(state.sourceTab || state.openAnyChatGPTTab);
    if (!hostTab) {
      resetProgress('No active ChatGPT tab available', 0);
      appendLog('Open or focus a https://chatgpt.com tab first', 'If Chrome Memory Saver put tabs to sleep, click one chatgpt.com tab and retry.', 'err');
      return;
    }

    setBusy(true);
    try {
      elProjectHint.textContent = 'Loading Projects from chatgpt.com...';
      const res = await callTabAgent(hostTab.id, 'listProjects');
      if (!res || !res.ok) {
        elProjectHint.textContent = 'Could not load Projects: ' + (res && res.error ? res.error : 'unknown error');
        return;
      }

      const previouslySelected = elProjectSelect.value || (state.detectedProject && state.detectedProject.id) || null;
      let totalFound = 0;
      for (let i = 0; i < res.pages.length; i++) {
        const normalized = core.extractSidebarProjects(res.pages[i], { origin: 'https://chatgpt.com' });
        for (let j = 0; j < normalized.projects.length; j++) {
          const p = normalized.projects[j];
          if (p.isProject) {
            state.loadedProjects.set(p.id, p);
            totalFound += 1;
          }
        }
      }

      populateProjectDropdown(previouslySelected);
      elProjectHint.textContent =
        totalFound > 0
          ? 'Loaded ' + totalFound + ' Project(s). Select one and click "Export Current Project".'
          : 'No ChatGPT Projects found in sidebar API.';
    } catch (err) {
      elProjectHint.textContent = 'Error loading Projects: ' + err.message;
    } finally {
      setBusy(false);
    }
  }

  /**
   * Export one conversation by ID using a host ChatGPT tab (with optional DOM fallback on targetTabId).
   */
  async function exportSingleConversation(hostTabId, targetInfo, folderPath, usedFilenames, opts) {
    const convId = targetInfo.conversationId;
    const url = targetInfo.url || '';
    const domTabId = targetInfo.domTabId || null;

    let apiRes = null;
    try {
      apiRes = await callTabAgent(hostTabId, 'fetchConversation', {
        conversationId: convId,
        isShare: Boolean(targetInfo.isShare),
      });
    } catch (err) {
      apiRes = { ok: false, error: err.message };
    }

    if (apiRes && apiRes.ok && apiRes.data) {
      const converted = core.convertConversationToMarkdown(apiRes.data, {
        includeThoughts: opts.includeThoughts,
        includeToolOutputs: opts.includeToolOutputs,
        includeAlternateBranches: opts.includeAlternateBranches,
        conversationId: convId,
        url,
        gizmoId: targetInfo.gizmoId || null,
        projectName: targetInfo.projectName || null,
        source: targetInfo.isShare ? 'chatgpt-share-api' : 'chatgpt-backend-api',
      });

      const uniqueBase = core.deduplicateFilename(converted.filenameBase, usedFilenames);
      const mdPath = folderPath + '/' + uniqueBase + '.md';
      try {
        await downloadTextFile(mdPath, converted.markdown, 'text/markdown;charset=utf-8');

        if (opts.includeJson) {
          const jsonPath = folderPath + '/raw-json/' + uniqueBase + '.json';
          await downloadTextFile(jsonPath, JSON.stringify(apiRes.data, null, 2), 'application/json;charset=utf-8');
        }
      } catch (dlErr) {
        return {
          ok: false,
          title: converted.metadata.title,
          id: convId,
          error: dlErr.message,
        };
      }

      return {
        ok: true,
        fallback: false,
        title: converted.metadata.title,
        id: convId,
        filename: uniqueBase + '.md',
        turns: converted.stats.turnCount,
        branches: converted.stats.alternateBranches,
      };
    }

    // Optional DOM fallback (only possible when a tab with that conversation is actually open)
    if (opts.allowDomFallback && domTabId) {
      const domRes = await callTabAgent(domTabId, 'scrapeDomConversation');
      if (domRes && domRes.ok && Array.isArray(domRes.messages) && domRes.messages.length > 0) {
        const converted = core.convertDomMessagesToMarkdown({
          title: domRes.title || targetInfo.titleHint || 'Untitled Chat',
          url: domRes.url || url,
          conversationId: convId,
          gizmoId: targetInfo.gizmoId || null,
          messages: domRes.messages,
        });

        const uniqueBase = core.deduplicateFilename(converted.filenameBase, usedFilenames);
        const mdPath = folderPath + '/' + uniqueBase + '.md';
        try {
          await downloadTextFile(mdPath, converted.markdown, 'text/markdown;charset=utf-8');
        } catch (dlErr) {
          return {
            ok: false,
            title: converted.metadata.title,
            id: convId,
            error: dlErr.message,
          };
        }

        return {
          ok: true,
          fallback: true,
          title: converted.metadata.title,
          id: convId,
          filename: uniqueBase + '.md',
          turns: converted.stats.turnCount,
          apiError: apiRes && apiRes.error ? apiRes.error : 'API failed',
        };
      }
    }

    return {
      ok: false,
      title: targetInfo.titleHint || convId,
      id: convId,
      error: (apiRes && apiRes.error) || 'Failed to fetch conversation',
    };
  }

  /**
   * Open dedicated persistent tab (`mode=tab`) so multi-file batch exports never get
   * terminated if Chrome closes the extension popup when downloads start.
   */
  function launchBatchInTab(action, extraParams) {
    const opts = getExportOptions();
    const qs = new URLSearchParams();
    qs.set('mode', 'tab');
    qs.set('autostart', action);
    qs.set('folder', opts.baseFolder);
    qs.set('json', opts.includeJson ? '1' : '0');
    qs.set('thoughts', opts.includeThoughts ? '1' : '0');
    qs.set('tools', opts.includeToolOutputs ? '1' : '0');
    qs.set('branches', opts.includeAlternateBranches ? '1' : '0');
    qs.set('dom', opts.allowDomFallback ? '1' : '0');
    if (state.sourceTab && state.sourceTab.id) {
      qs.set('sourceTabId', String(state.sourceTab.id));
    }
    if (extraParams) {
      for (const [k, v] of Object.entries(extraParams)) {
        if (v !== null && v !== undefined && v !== '') {
          qs.set(k, String(v));
        }
      }
    }
    chrome.tabs.create({ url: chrome.runtime.getURL('popup.html?' + qs.toString()) });
  }

  /**
   * Action 1: Export Current Chat
   */
  async function runExportCurrentChat() {
    await refreshTabState();
    const tab = state.sourceTab;
    if (!tab) {
      resetProgress('Export failed', 0);
      appendLog('No active chatgpt.com tab', 'Open a ChatGPT conversation tab and try again.', 'err');
      return;
    }
    const parsed = core.parseChatGPTUrl(tab.url || '');
    if ((parsed.kind !== 'conversation' && parsed.kind !== 'share') || !parsed.conversationId) {
      resetProgress('Not a conversation tab', 0);
      appendLog('Current tab is not an individual chat', 'Open a /c/..., /g/.../c/..., or /share/... tab, or use "Export Current Project".', 'err');
      return;
    }

    const hostTab = getLiveHostTab(tab);
    if (!hostTab) {
      resetProgress('ChatGPT tab is asleep', 0);
      appendLog('Active tab was discarded by Chrome Memory Saver', 'Click the ChatGPT tab to reload it and try again.', 'err');
      return;
    }

    const opts = getExportOptions();
    const usedFilenames = new Set();

    setBusy(true);
    resetProgress('Exporting current chat...', 1);
    try {
      const res = await exportSingleConversation(
        hostTab.id,
        {
          conversationId: parsed.conversationId,
          isShare: parsed.kind === 'share',
          gizmoId: parsed.gizmoId,
          url: parsed.canonicalUrl,
          domTabId: !tab.discarded ? tab.id : null,
          titleHint: (tab.title || '').replace(/\s*[-|]\s*ChatGPT\s*$/i, '').trim(),
        },
        opts.baseFolder,
        usedFilenames,
        opts
      );

      updateProgress(res.ok ? 'Done!' : 'Failed', 1, 1);
      if (res.ok) {
        const extra = res.fallback
          ? 'Saved via DOM fallback (' + res.apiError + ') -> Downloads/' + opts.baseFolder + '/' + res.filename
          : res.turns + ' turns -> Downloads/' + opts.baseFolder + '/' + res.filename + (opts.includeJson ? ' (+ raw-json)' : '');
        appendLog(res.title, extra, res.fallback ? 'warn' : 'ok');
      } else {
        appendLog(res.title, res.error, 'err');
      }
    } catch (err) {
      updateProgress('Error', 1, 1);
      appendLog('Unexpected error', err.message, 'err');
    } finally {
      setBusy(false);
    }
  }

  /**
   * Action 2: Export ALL Open ChatGPT Tabs
   */
  async function runExportAllOpenTabs() {
    await refreshTabState();
    if (!isTabMode) {
      launchBatchInTab('all-tabs');
      return;
    }

    if (state.openChatTabs.length === 0) {
      resetProgress('No open ChatGPT conversation tabs', 0);
      appendLog('No open /c/... or /g/.../c/... tabs found', 'Open the conversations you want to export in Chrome tabs and retry.', 'err');
      return;
    }

    const opts = getExportOptions();
    const usedFilenames = new Set();
    const seenByKey = new Map();
    const uniqueTargets = [];

    for (let i = 0; i < state.openChatTabs.length; i++) {
      const item = state.openChatTabs[i];
      const key = (item.parsed.kind === 'share' ? 'share:' : 'conv:') + item.parsed.conversationId;
      if (seenByKey.has(key)) {
        const existingIdx = seenByKey.get(key);
        if (uniqueTargets[existingIdx].tab.discarded && !item.tab.discarded) {
          uniqueTargets[existingIdx] = item;
        }
        continue;
      }
      seenByKey.set(key, uniqueTargets.length);
      uniqueTargets.push(item);
    }

    const duplicateCount = state.openChatTabs.length - uniqueTargets.length;
    setBusy(true);
    resetProgress('Exporting ' + uniqueTargets.length + ' open chat tabs...', uniqueTargets.length);

    if (duplicateCount > 0) {
      appendLog(
        'Deduplicated ' + duplicateCount + ' duplicate open tab(s)',
        'Each unique conversation is exported once.',
        'info'
      );
    }

    let okCount = 0;
    let errCount = 0;

    try {
      for (let i = 0; i < uniqueTargets.length; i++) {
        const { tab, parsed } = uniqueTargets[i];
        const titleHint = (tab.title || '').replace(/\s*[-|]\s*ChatGPT\s*$/i, '').trim() || parsed.conversationId;
        updateProgress('Exporting (' + (i + 1) + '/' + uniqueTargets.length + '): ' + titleHint, i, uniqueTargets.length);

        const hostTab = getLiveHostTab(tab);
        let res;
        if (!hostTab) {
          res = {
            ok: false,
            title: titleHint,
            id: parsed.conversationId,
            error: 'All chatgpt.com tabs are discarded by Chrome Memory Saver. Focus one ChatGPT tab and retry.',
          };
        } else {
          res = await exportSingleConversation(
            hostTab.id,
            {
              conversationId: parsed.conversationId,
              isShare: parsed.kind === 'share',
              gizmoId: parsed.gizmoId,
              url: parsed.canonicalUrl,
              domTabId: !tab.discarded ? tab.id : null,
              titleHint,
            },
            opts.baseFolder,
            usedFilenames,
            opts
          );
        }

        if (res.ok) {
          okCount += 1;
          const detail = res.fallback
            ? 'DOM fallback (' + res.apiError + ') -> ' + res.filename
            : res.turns + ' turns -> ' + res.filename;
          appendLog(res.title, detail, res.fallback ? 'warn' : 'ok');
        } else {
          errCount += 1;
          appendLog(res.title, res.error, 'err');
        }

        updateProgress('Processed ' + (i + 1) + ' of ' + uniqueTargets.length, i + 1, uniqueTargets.length);
        if (i + 1 < uniqueTargets.length) {
          await sleep(jitterMs(650, 950));
        }
      }

      updateProgress(
        'Finished: ' + okCount + ' exported' + (errCount ? ', ' + errCount + ' failed' : '') + ' -> Downloads/' + opts.baseFolder,
        uniqueTargets.length,
        uniqueTargets.length
      );
    } finally {
      setBusy(false);
    }
  }

  /**
   * Action 3: Export Entire ChatGPT Project (all chats + _PROJECT_CONTEXT.md)
   */
  async function runExportProject() {
    await refreshTabState();
    const hostTab = getLiveHostTab(state.sourceTab || state.openAnyChatGPTTab);
    if (!hostTab) {
      resetProgress('No active ChatGPT tab open', 0);
      appendLog('Open or focus a https://chatgpt.com tab first', 'If Chrome Memory Saver put tabs to sleep, click one chatgpt.com tab and retry.', 'err');
      return;
    }

    const selectedGizmoId =
      elProjectSelect.value ||
      (state.detectedProject && state.detectedProject.id) ||
      params.get('gizmoId') ||
      '';

    if (!selectedGizmoId) {
      resetProgress('No Project selected', 0);
      appendLog(
        'Select a ChatGPT Project first',
        'Open any chat inside your Project (or click "Load My Projects" above to pick one).',
        'err'
      );
      return;
    }

    const selectedProj = state.loadedProjects.get(selectedGizmoId);
    const projectNameHint = (selectedProj && selectedProj.title) || params.get('projectName') || selectedGizmoId;

    if (!isTabMode) {
      launchBatchInTab('project', { gizmoId: selectedGizmoId, projectName: projectNameHint });
      return;
    }

    const opts = getExportOptions();
    setBusy(true);
    resetProgress('Fetching Project metadata & conversation list...', 1);

    try {
      // 1. Fetch Project details (/backend-api/gizmos/<gizmoId>) for instructions & file manifest
      let gizmoDetails = null;
      const detailsRes = await callTabAgent(hostTab.id, 'fetchProjectDetails', { gizmoId: selectedGizmoId });
      if (detailsRes && detailsRes.ok && detailsRes.data) {
        gizmoDetails = detailsRes.data;
      }

      const contextPreview = core.formatProjectContextMarkdown(gizmoDetails || {}, {
        gizmoId: selectedGizmoId,
        projectName: projectNameHint,
      });
      const resolvedProjectTitle = contextPreview.title || projectNameHint;
      const projectFolder = opts.baseFolder + '/' + core.sanitizeFolderName(resolvedProjectTitle, 'chatgpt-project');

      // 2. Paginate all conversations in the Project via API (+ DOM anchor fallback!)
      const listRes = await callTabAgent(hostTab.id, 'listProjectConversations', { gizmoId: selectedGizmoId });
      const chatsById = new Map();

      if (listRes && Array.isArray(listRes.pages)) {
        for (let i = 0; i < listRes.pages.length; i++) {
          const normalized = core.extractProjectConversations(listRes.pages[i], {
            origin: listRes.origin || 'https://chatgpt.com',
            gizmoId: selectedGizmoId,
          });
          for (let j = 0; j < normalized.items.length; j++) {
            const c = normalized.items[j];
            if (!chatsById.has(c.id)) chatsById.set(c.id, c);
          }
        }
      }

      // Merge preview chats from sidebar if API returned partial results
      if (selectedProj && Array.isArray(selectedProj.previewChats)) {
        for (let i = 0; i < selectedProj.previewChats.length; i++) {
          const c = selectedProj.previewChats[i];
          if (c && c.id && !chatsById.has(c.id)) {
            chatsById.set(c.id, c);
          }
        }
      }

      // DOM fallback: scrape visible Project links from page/sidebar if API failed or returned 0
      if (chatsById.size === 0 && listRes && Array.isArray(listRes.domAnchors)) {
        const domChats = core.extractProjectLinksFromAnchors(
          listRes.domAnchors,
          selectedGizmoId,
          listRes.origin || 'https://chatgpt.com'
        );
        for (let i = 0; i < domChats.length; i++) {
          chatsById.set(domChats[i].id, domChats[i]);
        }
        if (domChats.length > 0) {
          appendLog(
            'Used DOM sidebar/page link fallback',
            'Found ' + domChats.length + ' Project chat(s) from visible links.',
            'warn'
          );
        }
      }

      const chatList = Array.from(chatsById.values());
      if (chatList.length === 0) {
        updateProgress('No conversations found in Project', 1, 1);
        appendLog(
          'Could not list Project conversations',
          (listRes && listRes.error) || 'Open the Project page in Chrome so its chat list is visible, then retry.',
          'err'
        );
        return;
      }

      appendLog(
        'Project "' + resolvedProjectTitle + '": ' + chatList.length + ' chat(s) queued',
        'Target folder: Downloads/' + projectFolder,
        'info'
      );

      // Map any currently open (non-discarded) tabs by conversationId in case DOM fallback is ever needed
      const openTabByConvId = new Map();
      for (let i = 0; i < state.openChatTabs.length; i++) {
        if (!state.openChatTabs[i].tab.discarded) {
          openTabByConvId.set(state.openChatTabs[i].parsed.conversationId, state.openChatTabs[i].tab.id);
        }
      }

      const usedFilenames = new Set();
      const exportedManifest = [];
      let okCount = 0;
      let errCount = 0;

      for (let i = 0; i < chatList.length; i++) {
        const chat = chatList[i];
        updateProgress('Exporting (' + (i + 1) + '/' + chatList.length + '): ' + chat.title, i, chatList.length);

        const res = await exportSingleConversation(
          hostTab.id,
          {
            conversationId: chat.id,
            gizmoId: selectedGizmoId,
            projectName: resolvedProjectTitle,
            url: chat.url,
            domTabId: openTabByConvId.get(chat.id) || null,
            titleHint: chat.title,
          },
          projectFolder,
          usedFilenames,
          opts
        );

        if (res.ok) {
          okCount += 1;
          exportedManifest.push({ id: chat.id, title: res.title, filename: res.filename });
          appendLog(res.title, res.turns + ' turns -> ' + res.filename, res.fallback ? 'warn' : 'ok');
        } else {
          errCount += 1;
          exportedManifest.push({ id: chat.id, title: chat.title, error: res.error });
          appendLog(chat.title, res.error, 'err');
        }

        updateProgress('Processed ' + (i + 1) + ' of ' + chatList.length, i + 1, chatList.length);
        if (i + 1 < chatList.length) {
          await sleep(jitterMs(650, 950));
        }
      }

      // 3. Write _PROJECT_CONTEXT.md (and optional raw-json/_PROJECT_METADATA.json)
      const finalContext = core.formatProjectContextMarkdown(gizmoDetails || {}, {
        gizmoId: selectedGizmoId,
        projectName: resolvedProjectTitle,
        exportedChats: exportedManifest,
      });
      await downloadTextFile(projectFolder + '/_PROJECT_CONTEXT.md', finalContext.markdown, 'text/markdown;charset=utf-8');
      if (opts.includeJson && gizmoDetails) {
        await downloadTextFile(
          projectFolder + '/raw-json/_PROJECT_METADATA.json',
          JSON.stringify(gizmoDetails, null, 2),
          'application/json;charset=utf-8'
        );
      }
      appendLog(
        '_PROJECT_CONTEXT.md saved',
        'Includes Project instructions, ' + finalContext.files.length + ' attached file note(s), and chat index.',
        'ok'
      );

      updateProgress(
        'Project done: ' + okCount + '/' + chatList.length + ' chats exported' + (errCount ? ' (' + errCount + ' failed)' : ''),
        chatList.length,
        chatList.length
      );
    } catch (err) {
      appendLog('Project export error', err.message, 'err');
    } finally {
      setBusy(false);
    }
  }

  // Wire up controls
  elFolderInput.value = params.get('folder') || 'chatgpt-exports/' + todayIsoDate();
  if (params.has('json')) elOptJson.checked = params.get('json') === '1';
  if (params.has('thoughts')) elOptThoughts.checked = params.get('thoughts') === '1';
  if (params.has('tools')) elOptTools.checked = params.get('tools') === '1';
  if (params.has('branches')) elOptBranches.checked = params.get('branches') === '1';
  if (params.has('dom')) elOptDomFallback.checked = params.get('dom') === '1';

  btnOpenTab.addEventListener('click', () => {
    const opts = getExportOptions();
    const qs = new URLSearchParams({
      mode: 'tab',
      folder: opts.baseFolder,
      json: opts.includeJson ? '1' : '0',
      thoughts: opts.includeThoughts ? '1' : '0',
      tools: opts.includeToolOutputs ? '1' : '0',
      branches: opts.includeAlternateBranches ? '1' : '0',
      dom: opts.allowDomFallback ? '1' : '0',
    });
    if (state.sourceTab && state.sourceTab.id) {
      qs.set('sourceTabId', String(state.sourceTab.id));
    }
    chrome.tabs.create({ url: chrome.runtime.getURL('popup.html?' + qs.toString()) });
  });

  btnLoadProjects.addEventListener('click', loadUserProjects);
  btnExportCurrent.addEventListener('click', runExportCurrentChat);
  btnExportProject.addEventListener('click', runExportProject);
  btnExportAllTabs.addEventListener('click', runExportAllOpenTabs);

  // Initialize and auto-run if launched from popup into dedicated tab mode
  (async function init() {
    await refreshTabState();
    const autostart = params.get('autostart');
    if (isTabMode && autostart === 'all-tabs') {
      await runExportAllOpenTabs();
    } else if (isTabMode && autostart === 'project') {
      await runExportProject();
    }
  })();
})();
