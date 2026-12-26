(function () {
  'use strict';

  const { POPULAR_LANGUAGES, STORAGE_KEYS, MESSAGES, translatorHelpers } = globalThis.YTT;
  const { resolveLanguageDetectorAPI, resolveTranslatorAPI } = translatorHelpers;

  const detectorAPI = resolveLanguageDetectorAPI(globalThis);
  const translatorAPI = resolveTranslatorAPI(globalThis);

  const els = {
    apiWarning: document.getElementById('apiWarning'),
    downloadAllBtn: document.getElementById('downloadAllBtn'),
    refreshBtn: document.getElementById('refreshBtn'),
    selectAllBtn: document.getElementById('selectAllBtn'),
    clearSelBtn: document.getElementById('clearSelBtn'),
    summaryText: document.getElementById('summaryText'),
    detectorRow: document.getElementById('detectorRow'),
    languagesCard: document.getElementById('languagesCard'),
  };

  // Track UI rows for synchronous batch activation inside a single click handler
  const items = new Map(); // id -> { id, kind, code, resolvedCode, label, status, selected, elements, error }

  function isNotAllowedError(err) {
    return Boolean(err && (err.name === 'NotAllowedError' || /user gesture/i.test(String(err.message || ''))));
  }

  function statusBadgeFor(status) {
    switch (status) {
      case 'available':
        return { text: 'Installed', cls: 'pill-ready' };
      case 'downloading':
        return { text: 'Downloading', cls: 'pill-warn' };
      case 'downloadable':
        return { text: 'Not installed', cls: 'pill-muted' };
      case 'needs_click':
        return { text: 'Click to download', cls: 'pill-warn' };
      case 'error':
        return { text: 'Error', cls: 'pill-error' };
      case 'unavailable':
        return { text: 'Unsupported', cls: 'pill-error' };
      default:
        return { text: 'Checking…', cls: 'pill-muted' };
    }
  }

  function renderRow(item) {
    const { checkbox, badge, button, progressWrap, progressBar, progressLabel, meta } = item.elements;
    const badgeInfo = statusBadgeFor(item.status);
    badge.textContent = badgeInfo.text;
    badge.className = `pill ${badgeInfo.cls}`;

    const selectable = item.status === 'downloadable' || item.status === 'needs_click' || item.status === 'error';
    checkbox.disabled = !selectable;
    checkbox.checked = selectable && item.selected;

    if (item.status === 'downloadable' || item.status === 'needs_click' || item.status === 'error') {
      button.classList.remove('hidden');
      button.disabled = false;
      button.textContent = item.status === 'error' ? 'Retry' : 'Download';
    } else if (item.status === 'downloading') {
      button.classList.add('hidden');
    } else {
      button.classList.add('hidden');
    }

    if (item.status === 'downloading') {
      progressWrap.classList.remove('hidden');
      const pct = Math.max(0, Math.min(100, Math.round(item.progress || 0)));
      progressBar.style.width = `${pct}%`;
      progressLabel.textContent = `${pct}%`;
    } else {
      progressWrap.classList.add('hidden');
    }

    if (item.error) {
      meta.textContent = item.error;
    } else if (item.kind === 'detector') {
      meta.textContent = 'Required once to detect English vs non-English YouTube titles.';
    } else {
      const code = item.resolvedCode || item.code;
      meta.textContent = `${code} → en`;
    }
  }

  function createRowElement(item, container) {
    const row = document.createElement('div');
    row.className = item.kind === 'detector' ? 'pack-row pack-row-featured' : 'pack-row';

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.className = 'pack-checkbox';
    checkbox.checked = item.selected;
    checkbox.setAttribute('aria-label', `Select ${item.label}`);
    checkbox.addEventListener('change', () => {
      item.selected = checkbox.checked;
      updateSummary();
    });

    const info = document.createElement('div');
    info.className = 'pack-info';

    const name = document.createElement('span');
    name.className = 'pack-name';
    name.textContent = item.label;

    const meta = document.createElement('span');
    meta.className = 'pack-meta';

    const progressWrap = document.createElement('div');
    progressWrap.className = 'pack-progress hidden';

    const track = document.createElement('div');
    track.className = 'progress-track';
    const progressBar = document.createElement('div');
    progressBar.className = 'progress-bar';
    track.appendChild(progressBar);

    const progressLabel = document.createElement('span');
    progressLabel.className = 'progress-label';
    progressLabel.textContent = '0%';

    progressWrap.appendChild(track);
    progressWrap.appendChild(progressLabel);

    info.appendChild(name);
    info.appendChild(meta);
    info.appendChild(progressWrap);

    const actions = document.createElement('div');
    actions.className = 'pack-actions';

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn btn-secondary btn-small hidden';
    button.addEventListener('click', () => {
      // Called synchronously inside the click event to satisfy Chrome's user-gesture check
      startDownload(item);
    });

    const badge = document.createElement('span');
    badge.className = 'pill pill-muted';

    actions.appendChild(button);
    actions.appendChild(badge);

    row.appendChild(checkbox);
    row.appendChild(info);
    row.appendChild(actions);

    container.appendChild(row);
    item.elements = { row, checkbox, badge, button, progressWrap, progressBar, progressLabel, meta };
    renderRow(item);
  }

  function updateSummary() {
    let installed = 0;
    let downloadable = 0;
    let downloading = 0;
    let unsupported = 0;
    let selectedCount = 0;

    for (const item of items.values()) {
      if (item.status === 'available') installed += 1;
      else if (item.status === 'downloading') downloading += 1;
      else if (item.status === 'unavailable') unsupported += 1;
      else if (item.status === 'downloadable' || item.status === 'needs_click' || item.status === 'error') {
        downloadable += 1;
        if (item.selected) selectedCount += 1;
      }
    }

    const parts = [`${installed} installed`];
    if (downloading > 0) parts.push(`${downloading} downloading`);
    if (downloadable > 0) parts.push(`${downloadable} ready to download`);
    if (unsupported > 0) parts.push(`${unsupported} unsupported`);
    els.summaryText.textContent = parts.join(' · ');

    els.downloadAllBtn.disabled = selectedCount === 0;
    els.downloadAllBtn.textContent =
      selectedCount > 0 ? `Download selected (${selectedCount})` : 'All selected installed';
  }

  async function resolveLanguageStatus(lang) {
    if (!translatorAPI) return { status: 'unavailable', resolvedCode: lang.code };
    const candidates = [lang.code, ...(lang.altCodes || [])];
    let best = { status: 'unavailable', resolvedCode: lang.code };

    for (const code of candidates) {
      try {
        const avail = await translatorAPI.availability({
          sourceLanguage: code,
          targetLanguage: 'en',
        });
        if (avail === 'available' || avail === 'downloading' || avail === 'downloadable') {
          return { status: avail, resolvedCode: code };
        }
        best = { status: avail, resolvedCode: code };
      } catch {
        // try next candidate
      }
    }
    return best;
  }

  async function refreshAllStatuses() {
    if (!detectorAPI || !translatorAPI) {
      els.apiWarning.classList.remove('hidden');
      els.apiWarning.textContent =
        'Chrome’s built-in Translator / Language Detector APIs are not available in this browser. Use Chrome 138+ on desktop.';
      for (const item of items.values()) {
        item.status = 'unavailable';
        renderRow(item);
      }
      updateSummary();
      return;
    }

    els.apiWarning.classList.add('hidden');
    els.refreshBtn.disabled = true;

    const checks = [];
    const detectorItem = items.get('__detector__');
    if (detectorItem) {
      checks.push(
        (async () => {
          try {
            const avail = await detectorAPI.availability();
            detectorItem.status = avail;
            detectorItem.error = '';
          } catch (err) {
            detectorItem.status = 'unavailable';
            detectorItem.error = err && err.message ? err.message : 'Unavailable';
          }
          renderRow(detectorItem);
        })()
      );
    }

    for (const lang of POPULAR_LANGUAGES) {
      const item = items.get(lang.code);
      if (!item || item.status === 'downloading') continue;
      checks.push(
        (async () => {
          const res = await resolveLanguageStatus(lang);
          item.status = res.status;
          item.resolvedCode = res.resolvedCode;
          item.error = '';
          renderRow(item);
        })()
      );
    }

    await Promise.allSettled(checks);
    els.refreshBtn.disabled = false;
    updateSummary();
  }

  async function notifyYouTubeTabs() {
    try {
      const tabs = await chrome.tabs.query({
        url: ['https://www.youtube.com/*', 'https://m.youtube.com/*'],
      });
      for (const tab of tabs) {
        if (typeof tab.id !== 'number') continue;
        chrome.tabs.sendMessage(tab.id, { type: MESSAGES.RESCAN }, () => {
          // Ignore tabs without active receiver
          void chrome.runtime.lastError;
        });
      }
    } catch {
      // Ignore query failures
    }
  }

  async function markSetupCompleted() {
    try {
      await chrome.storage.local.set({ [STORAGE_KEYS.SETUP_COMPLETED]: true });
    } catch {
      // ignore
    }
  }

  // Starts the Chrome model download IMMEDIATELY without awaiting anything first,
  // preserving transient user activation across batch downloads.
  function startDownload(item) {
    if (!item || item.status === 'downloading' || item.status === 'available' || item.status === 'unavailable') {
      return;
    }

    const createMonitor = (m) => {
      m.addEventListener('downloadprogress', (e) => {
        const total = typeof e.total === 'number' && e.total > 0 ? e.total : 1;
        const loaded = typeof e.loaded === 'number' ? e.loaded : 0;
        item.progress = (loaded / total) * 100;
        renderRow(item);
      });
    };

    let promise;
    try {
      if (item.kind === 'detector') {
        if (!detectorAPI) return;
        promise = detectorAPI.create({ monitor: createMonitor });
      } else {
        if (!translatorAPI) return;
        promise = translatorAPI.create({
          sourceLanguage: item.resolvedCode || item.code,
          targetLanguage: 'en',
          monitor: createMonitor,
        });
      }
    } catch (err) {
      handleDownloadError(item, err);
      return;
    }

    item.status = 'downloading';
    item.progress = 0;
    item.error = '';
    renderRow(item);
    updateSummary();

    Promise.resolve(promise)
      .then(async (instance) => {
        if (instance && typeof instance.destroy === 'function') {
          try {
            instance.destroy();
          } catch {
            // ignore
          }
        }
        // Confirm Chrome reports the pack as available now
        let confirmed = 'available';
        try {
          confirmed =
            item.kind === 'detector'
              ? await detectorAPI.availability()
              : await translatorAPI.availability({
                  sourceLanguage: item.resolvedCode || item.code,
                  targetLanguage: 'en',
                });
        } catch {
          confirmed = 'available';
        }
        item.status = confirmed === 'unavailable' ? 'unavailable' : confirmed === 'downloading' ? 'downloading' : 'available';
        item.progress = 100;
        item.error = '';
        renderRow(item);
        updateSummary();
        await markSetupCompleted();
        await notifyYouTubeTabs();
      })
      .catch((err) => {
        handleDownloadError(item, err);
      });
  }

  function handleDownloadError(item, err) {
    if (isNotAllowedError(err)) {
      item.status = 'needs_click';
      item.error = 'Chrome requires a direct click on Download for this pack.';
    } else {
      item.status = 'error';
      item.error = err && err.message ? err.message : 'Download failed';
    }
    renderRow(item);
    updateSummary();
  }

  function buildUI() {
    const detectorItem = {
      id: '__detector__',
      kind: 'detector',
      code: 'detector',
      resolvedCode: 'detector',
      label: 'Language Detector',
      status: 'checking',
      selected: true,
      progress: 0,
      error: '',
      elements: null,
    };
    items.set(detectorItem.id, detectorItem);
    createRowElement(detectorItem, els.detectorRow);

    for (const lang of POPULAR_LANGUAGES) {
      const item = {
        id: lang.code,
        kind: 'translator',
        code: lang.code,
        resolvedCode: lang.code,
        label: lang.label,
        status: 'checking',
        selected: true,
        progress: 0,
        error: '',
        elements: null,
      };
      items.set(item.id, item);
      createRowElement(item, els.languagesCard);
    }
  }

  els.downloadAllBtn.addEventListener('click', () => {
    // Synchronously start every selected pack inside this single click handler
    const toStart = [];
    for (const item of items.values()) {
      if (item.selected && (item.status === 'downloadable' || item.status === 'needs_click' || item.status === 'error')) {
        toStart.push(item);
      }
    }
    for (const item of toStart) {
      startDownload(item);
    }
  });

  els.refreshBtn.addEventListener('click', () => {
    void refreshAllStatuses();
  });

  els.selectAllBtn.addEventListener('click', () => {
    for (const item of items.values()) {
      if (item.status === 'downloadable' || item.status === 'needs_click' || item.status === 'error') {
        item.selected = true;
        renderRow(item);
      }
    }
    updateSummary();
  });

  els.clearSelBtn.addEventListener('click', () => {
    for (const item of items.values()) {
      item.selected = false;
      renderRow(item);
    }
    updateSummary();
  });

  buildUI();
  void refreshAllStatuses();
})();
