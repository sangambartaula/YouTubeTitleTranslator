(function () {
  'use strict';

  const { DEFAULT_SETTINGS, STORAGE_KEYS, MESSAGES, API_STATUS, translatorHelpers } = globalThis.YTT;
  const { resolveLanguageDetectorAPI, resolveTranslatorAPI, getLanguageDisplayName } = translatorHelpers;

  const els = {
    statusBadge: document.getElementById('statusBadge'),
    enabledToggle: document.getElementById('enabledToggle'),
    showOriginalToggle: document.getElementById('showOriginalToggle'),
    noticeCard: document.getElementById('noticeCard'),
    noticeMessage: document.getElementById('noticeMessage'),
    downloadActions: document.getElementById('downloadActions'),
    progressWrap: document.getElementById('progressWrap'),
    progressBar: document.getElementById('progressBar'),
    progressText: document.getElementById('progressText'),
    statTranslated: document.getElementById('statTranslated'),
    statSkipped: document.getElementById('statSkipped'),
    statCached: document.getElementById('statCached'),
    unsupportedNote: document.getElementById('unsupportedNote'),
    rescanBtn: document.getElementById('rescanBtn'),
    clearCacheBtn: document.getElementById('clearCacheBtn'),
    managePacksBtn: document.getElementById('managePacksBtn'),
  };

  let currentSettings = { ...DEFAULT_SETTINGS };
  let activeTabId = null;
  let refreshTimer = null;

  function scheduleRefresh(ms = 600) {
    if (refreshTimer !== null) return;
    refreshTimer = setTimeout(() => {
      refreshTimer = null;
      void refreshUI();
    }, ms);
  }

  function setBadge(label, className) {
    els.statusBadge.textContent = label;
    els.statusBadge.className = `badge ${className}`;
  }

  function showProgress(pct) {
    els.progressWrap.classList.remove('hidden');
    const clamped = Math.max(0, Math.min(100, Math.round(pct)));
    els.progressBar.style.width = `${clamped}%`;
    els.progressText.textContent = `${clamped}%`;
  }

  function hideProgress() {
    els.progressWrap.classList.add('hidden');
    els.progressBar.style.width = '0%';
    els.progressText.textContent = '0%';
  }

  function showNotice(message, buttons = []) {
    els.noticeCard.classList.remove('hidden');
    els.noticeMessage.textContent = message;
    els.downloadActions.textContent = '';
    for (const btn of buttons) {
      els.downloadActions.appendChild(btn);
    }
  }

  function hideNotice() {
    els.noticeCard.classList.add('hidden');
    els.noticeMessage.textContent = '';
    els.downloadActions.textContent = '';
    hideProgress();
  }

  function createDownloadButton(label, onClick) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn btn-primary';
    button.textContent = label;
    button.addEventListener('click', onClick);
    return button;
  }

  async function loadSettings() {
    const stored = await chrome.storage.local.get(STORAGE_KEYS.SETTINGS);
    currentSettings = { ...DEFAULT_SETTINGS, ...(stored && stored[STORAGE_KEYS.SETTINGS]) };
    els.enabledToggle.checked = Boolean(currentSettings.enabled);
    els.showOriginalToggle.checked = Boolean(currentSettings.showOriginal);
  }

  async function saveSettings(patch) {
    currentSettings = { ...currentSettings, ...patch };
    await chrome.storage.local.set({ [STORAGE_KEYS.SETTINGS]: currentSettings });
  }

  async function getCacheCount() {
    const stored = await chrome.storage.local.get(STORAGE_KEYS.CACHE);
    const cacheObj = stored && stored[STORAGE_KEYS.CACHE];
    return cacheObj && typeof cacheObj === 'object' ? Object.keys(cacheObj).length : 0;
  }

  async function getActiveTab() {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    return tabs && tabs.length > 0 ? tabs[0] : null;
  }

  function sendTabMessage(tabId, message) {
    return new Promise((resolve) => {
      if (typeof tabId !== 'number') {
        resolve(null);
        return;
      }
      try {
        chrome.tabs.sendMessage(tabId, message, (response) => {
          if (chrome.runtime.lastError) {
            resolve(null);
            return;
          }
          resolve(response || null);
        });
      } catch {
        resolve(null);
      }
    });
  }

  async function downloadDetectorModel(button) {
    const detectorAPI = resolveLanguageDetectorAPI(globalThis);
    if (!detectorAPI) return;
    button.disabled = true;
    button.textContent = 'Downloading detector…';
    setBadge('Downloading', 'badge-warn');
    showProgress(0);

    try {
      const detector = await detectorAPI.create({
        monitor(m) {
          m.addEventListener('downloadprogress', (e) => {
            const total = typeof e.total === 'number' && e.total > 0 ? e.total : 1;
            const loaded = typeof e.loaded === 'number' ? e.loaded : 0;
            showProgress((loaded / total) * 100);
          });
        },
      });
      if (detector && typeof detector.destroy === 'function') {
        detector.destroy();
      }
      showProgress(100);
      await sendTabMessage(activeTabId, { type: MESSAGES.RESCAN });
      await refreshUI();
    } catch (err) {
      hideProgress();
      button.disabled = false;
      button.textContent = 'Retry detector download';
      showNotice(
        `Could not download the Language Detector model (${err && err.message ? err.message : 'unavailable'}).`
      );
      setBadge('Error', 'badge-error');
    }
  }

  async function downloadLanguagePack(langCode, button) {
    const translatorAPI = resolveTranslatorAPI(globalThis);
    if (!translatorAPI) return;
    const langName = getLanguageDisplayName(langCode);
    button.disabled = true;
    button.textContent = `Downloading ${langName}…`;
    setBadge('Downloading', 'badge-warn');
    showProgress(0);

    try {
      const translator = await translatorAPI.create({
        sourceLanguage: langCode,
        targetLanguage: 'en',
        monitor(m) {
          m.addEventListener('downloadprogress', (e) => {
            const total = typeof e.total === 'number' && e.total > 0 ? e.total : 1;
            const loaded = typeof e.loaded === 'number' ? e.loaded : 0;
            showProgress((loaded / total) * 100);
          });
        },
      });
      if (translator && typeof translator.destroy === 'function') {
        translator.destroy();
      }
      // Verify Chrome actually marked this pair as available before re-scanning
      const postAvail = await translatorAPI.availability({
        sourceLanguage: langCode,
        targetLanguage: 'en',
      });
      if (postAvail === 'downloading') {
        showNotice(`Chrome is still finishing the ${langName} download in the background…`);
        setBadge('Downloading', 'badge-warn');
        scheduleRefresh(1200);
        return;
      }
      showProgress(100);
      await sendTabMessage(activeTabId, { type: MESSAGES.RESCAN });
      await refreshUI();
    } catch (err) {
      hideProgress();
      button.disabled = false;
      button.textContent = `Retry ${langName} → English`;
      showNotice(
        `Could not download the ${langName} language pack (${err && err.message ? err.message : 'unsupported'}).`
      );
      setBadge('Error', 'badge-error');
    }
  }

  async function checkLocalAPIs() {
    const detectorAPI = resolveLanguageDetectorAPI(globalThis);
    const translatorAPI = resolveTranslatorAPI(globalThis);
    if (!detectorAPI || !translatorAPI) {
      return {
        hasDetector: Boolean(detectorAPI),
        hasTranslator: Boolean(translatorAPI),
        detectorAvailability: 'unavailable',
      };
    }
    let detectorAvailability = 'unavailable';
    try {
      detectorAvailability = await detectorAPI.availability();
    } catch {
      detectorAvailability = 'unavailable';
    }
    return {
      hasDetector: true,
      hasTranslator: true,
      detectorAvailability,
    };
  }

  async function refreshUI() {
    const tab = await getActiveTab();
    activeTabId = tab ? tab.id : null;

    const [cacheCount, localAPI, tabStatus] = await Promise.all([
      getCacheCount(),
      checkLocalAPIs(),
      sendTabMessage(activeTabId, { type: MESSAGES.GET_STATUS }),
    ]);

    els.statCached.textContent = String(tabStatus && typeof tabStatus.cacheSize === 'number' ? tabStatus.cacheSize : cacheCount);
    els.statTranslated.textContent = String(tabStatus && tabStatus.stats ? tabStatus.stats.translated : 0);
    els.statSkipped.textContent = String(tabStatus && tabStatus.stats ? tabStatus.stats.skipped : 0);
    els.rescanBtn.disabled = !tabStatus || !currentSettings.enabled;

    const unsupported = (tabStatus && tabStatus.unsupportedLanguages) || [];
    if (unsupported.length > 0) {
      const names = unsupported.map(getLanguageDisplayName).join(', ');
      els.unsupportedNote.textContent = `Unsupported on this device: ${names}`;
      els.unsupportedNote.classList.remove('hidden');
    } else {
      els.unsupportedNote.classList.add('hidden');
    }

    if (!currentSettings.enabled) {
      setBadge('Disabled', 'badge-disabled');
      hideNotice();
      return;
    }

    // Check API availability (prefer popup probe because it mirrors Chrome's profile support)
    if (!localAPI.hasTranslator || !localAPI.hasDetector || localAPI.detectorAvailability === 'unavailable') {
      setBadge('Unavailable', 'badge-error');
      showNotice(
        'Chrome’s built-in Translator / Language Detector APIs are not available in this browser. Use Chrome 138+ on desktop with on-device AI enabled.'
      );
      return;
    }

    const detectorAvail =
      localAPI.detectorAvailability === 'downloadable' || localAPI.detectorAvailability === 'downloading'
        ? localAPI.detectorAvailability
        : tabStatus && (tabStatus.detectorAvailability === 'downloadable' || tabStatus.detectorAvailability === 'downloading')
          ? tabStatus.detectorAvailability
          : localAPI.detectorAvailability;

    if (detectorAvail === 'downloadable' || detectorAvail === 'downloading') {
      setBadge('Setup', 'badge-warn');
      const btn = createDownloadButton('Download Language Detector', () => downloadDetectorModel(btn));
      showNotice(
        'Chrome needs a one-time local download for language detection before titles can be translated.',
        [btn]
      );
      return;
    }

    const downloadingLanguages = (tabStatus && tabStatus.downloadingLanguages) || [];
    if (downloadingLanguages.length > 0) {
      setBadge('Downloading', 'badge-warn');
      const names = downloadingLanguages.map(getLanguageDisplayName).join(', ');
      showNotice(`Downloading on-device pack${downloadingLanguages.length === 1 ? '' : 's'}: ${names}…`);
      scheduleRefresh(1200);
      return;
    }

    const pendingDownloads = (tabStatus && tabStatus.pendingDownloads) || [];
    if (pendingDownloads.length > 0) {
      setBadge('Download', 'badge-warn');
      const buttons = pendingDownloads.slice(0, 3).map((code) => {
        const name = getLanguageDisplayName(code);
        const btn = createDownloadButton(`Download ${name} → English`, () => downloadLanguagePack(code, btn));
        return btn;
      });
      const setupBtn = document.createElement('button');
      setupBtn.type = 'button';
      setupBtn.className = 'btn btn-secondary';
      setupBtn.style.width = '100%';
      setupBtn.textContent = 'Download all popular languages';
      setupBtn.addEventListener('click', () => {
        chrome.tabs.create({ url: chrome.runtime.getURL('setup/setup.html') });
      });
      buttons.push(setupBtn);
      showNotice(
        'Download these on-device language packs once to translate titles detected on this page:',
        buttons
      );
      return;
    }

    if (tabStatus && tabStatus.apiStatus === API_STATUS.UNAVAILABLE) {
      setBadge('Unavailable', 'badge-error');
      const errDetail = tabStatus.lastError ? ` (${tabStatus.lastError})` : '';
      showNotice(
        `Translation API is unavailable on this tab${errDetail}. Refresh the YouTube page after enabling Chrome’s built-in AI APIs.`
      );
      return;
    }

    hideNotice();
    if (!tabStatus) {
      setBadge('Ready', 'badge-ready');
      showNotice('Open a YouTube tab to translate video titles automatically.');
      return;
    }

    const st = tabStatus.stats || {};
    const matched = typeof st.matched === 'number' ? st.matched : 0;
    const translated = typeof st.translated === 'number' ? st.translated : 0;
    const skipped = typeof st.skipped === 'number' ? st.skipped : 0;
    const errors = typeof st.errors === 'number' ? st.errors : 0;
    const inFlight = typeof st.inFlight === 'number' ? st.inFlight : 0;
    const lastError = st.lastError || tabStatus.lastError || '';

    if (errors > 0 || (lastError && translated === 0)) {
      setBadge('Error', 'badge-error');
      showNotice(
        `Found ${matched} titles, ${errors || 1} error${errors === 1 ? '' : 's'}${lastError ? `: ${lastError}` : '.'}`
      );
    } else if (tabStatus.isScanning || inFlight > 0) {
      setBadge('Scanning', 'badge-warn');
      showNotice(`Scanning ${matched || inFlight} video title${(matched || inFlight) === 1 ? '' : 's'}…`);
      scheduleRefresh(700);
    } else if (matched === 0) {
      setBadge('Ready', 'badge-ready');
      showNotice('No video titles matched on this page yet. Try scrolling or clicking Re-scan page.');
    } else if (translated === 0 && skipped === 0 && unsupported.length === 0) {
      setBadge('Ready', 'badge-ready');
      showNotice(`Found ${matched} titles — waiting for Chrome AI. Click Re-scan page or check DevTools Console.`);
    } else {
      setBadge('Ready', 'badge-ready');
    }
  }

  els.enabledToggle.addEventListener('change', async () => {
    await saveSettings({ enabled: els.enabledToggle.checked });
    setTimeout(() => void refreshUI(), 220);
  });

  els.showOriginalToggle.addEventListener('change', async () => {
    await saveSettings({ showOriginal: els.showOriginalToggle.checked });
    setTimeout(() => void refreshUI(), 120);
  });

  els.rescanBtn.addEventListener('click', async () => {
    els.rescanBtn.disabled = true;
    await sendTabMessage(activeTabId, { type: MESSAGES.RESCAN });
    setTimeout(() => void refreshUI(), 350);
  });

  els.clearCacheBtn.addEventListener('click', async () => {
    els.clearCacheBtn.disabled = true;
    const response = await sendTabMessage(activeTabId, { type: MESSAGES.CLEAR_CACHE });
    if (!response) {
      await chrome.storage.local.remove(STORAGE_KEYS.CACHE);
    }
    els.clearCacheBtn.disabled = false;
    setTimeout(() => void refreshUI(), 250);
  });

  els.managePacksBtn.addEventListener('click', () => {
    chrome.tabs.create({ url: chrome.runtime.getURL('setup/setup.html') });
  });

  (async () => {
    await loadSettings();
    await refreshUI();
  })();
})();
