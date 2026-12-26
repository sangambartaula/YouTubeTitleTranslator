(function (global) {
  'use strict';

  const YTT = (global.YTT = global.YTT || {});
  const { DEFAULT_SETTINGS, STORAGE_KEYS, MESSAGES } = YTT;
  const {
    findTitleElements,
    shouldAllowSubtitle,
    getTextTarget,
    getPrimaryTextNode,
    getSubtitleAnchor,
  } = YTT.selectors;

  function normalizeText(text) {
    return String(text || '').replace(/\s+/g, ' ').trim();
  }

  function createController(options = {}) {
    const doc = options.document || global.document;
    const win = options.window || global;
    const cache = options.cache || new YTT.TranslationCache();
    const translator =
      options.translator ||
      new YTT.TitleTranslator({
        cache,
      });

    let settings = { ...DEFAULT_SETTINGS, ...(options.settings || {}) };
    let observer = null;
    let scanTimer = null;
    let isScanning = false;
    let pendingRoots = new Set();
    let destroyed = false;

    // Element -> { originalText, translatedText, sourceLanguage, origTitleAttr, subtitleEl }
    const elementStates = new WeakMap();
    const trackedElements = new Set();

    // Per-page stats surfaced in the popup
    const stats = {
      matched: 0,
      translated: 0,
      skipped: 0,
      pendingDownload: 0,
      unsupported: 0,
      errors: 0,
      lastError: '',
      inFlight: 0,
    };

    function recomputeStats() {
      let translated = 0;
      for (const el of trackedElements) {
        if (!el.isConnected) {
          trackedElements.delete(el);
          continue;
        }
        const st = elementStates.get(el);
        if (st && st.translatedText) translated += 1;
      }
      stats.translated = translated;
    }

    function readTitleText(el) {
      const target = getTextTarget(el);
      if (!target) return '';
      const textNode = getPrimaryTextNode(target);
      if (textNode) return normalizeText(textNode.nodeValue);
      return normalizeText(target.textContent);
    }

    function writeTitleText(el, newText) {
      const target = getTextTarget(el);
      if (!target) return;
      const textNode = getPrimaryTextNode(target);
      if (textNode) {
        textNode.nodeValue = newText;
      } else {
        target.textContent = newText;
      }
    }

    function removeSubtitle(state) {
      if (state && state.subtitleEl) {
        if (state.subtitleEl.parentNode) {
          state.subtitleEl.parentNode.removeChild(state.subtitleEl);
        }
        state.subtitleEl = null;
      }
    }

    function ensureSubtitle(el, state) {
      if (!settings.enabled || !settings.showOriginal || !shouldAllowSubtitle(el)) {
        removeSubtitle(state);
        return;
      }

      const anchor = getSubtitleAnchor(el);
      if (!anchor || !anchor.parentNode) {
        removeSubtitle(state);
        return;
      }

      let subtitle = state.subtitleEl;
      if (!subtitle) {
        subtitle = doc.createElement('div');
        subtitle.className = 'ytt-original-title';
        subtitle.setAttribute('dir', 'auto');
        subtitle.setAttribute('data-ytt-original-line', '1');
        state.subtitleEl = subtitle;
      }

      if (subtitle.textContent !== state.originalText) {
        subtitle.textContent = state.originalText;
      }
      subtitle.setAttribute('title', state.originalText);

      // Keep the subtitle positioned immediately after the title anchor
      if (anchor.nextSibling !== subtitle) {
        anchor.parentNode.insertBefore(subtitle, anchor.nextSibling);
      }
    }

    function restoreElement(el) {
      const state = elementStates.get(el);
      if (!state) return;

      removeSubtitle(state);

      if (state.originalText) {
        const current = readTitleText(el);
        // Only restore if the element still holds our translated text (don't overwrite recycled YouTube titles)
        if (!state.translatedText || current === state.translatedText) {
          writeTitleText(el, state.originalText);
        }
      }

      if (typeof state.origTitleAttr === 'string') {
        el.setAttribute('title', state.origTitleAttr);
      }

      if (el.dataset) {
        delete el.dataset.yttTranslated;
        delete el.dataset.yttLang;
      }

      elementStates.delete(el);
      trackedElements.delete(el);
    }

    function restoreAll() {
      for (const el of Array.from(trackedElements)) {
        restoreElement(el);
      }
      trackedElements.clear();
      // Safety net: remove any orphaned subtitle nodes
      if (doc && typeof doc.querySelectorAll === 'function') {
        const orphans = doc.querySelectorAll('.ytt-original-title');
        for (let i = 0; i < orphans.length; i += 1) {
          if (orphans[i].parentNode) orphans[i].parentNode.removeChild(orphans[i]);
        }
      }
      stats.translated = 0;
    }

    function syncAllSubtitles() {
      for (const el of Array.from(trackedElements)) {
        if (!el.isConnected) {
          const st = elementStates.get(el);
          removeSubtitle(st);
          elementStates.delete(el);
          trackedElements.delete(el);
          continue;
        }
        const st = elementStates.get(el);
        if (st && st.translatedText) {
          ensureSubtitle(el, st);
        }
      }
    }

    function applyTranslation(el, originalText, translatedText, sourceLanguage) {
      if (!settings.enabled || !el.isConnected) return;

      // Guard against YouTube recycling the DOM node while translation was in flight
      const currentText = readTitleText(el);
      if (currentText !== originalText && currentText !== translatedText) {
        return;
      }

      let state = elementStates.get(el);
      if (!state) {
        const titleAttr = typeof el.getAttribute === 'function' ? el.getAttribute('title') : null;
        state = {
          originalText,
          translatedText: null,
          sourceLanguage: '',
          origTitleAttr: titleAttr && normalizeText(titleAttr) === originalText ? titleAttr : null,
          subtitleEl: null,
        };
        elementStates.set(el, state);
      }

      state.originalText = originalText;
      state.translatedText = translatedText;
      state.sourceLanguage = sourceLanguage || '';

      if (currentText !== translatedText) {
        writeTitleText(el, translatedText);
      }

      if (state.origTitleAttr !== null && typeof el.setAttribute === 'function') {
        el.setAttribute('title', `${translatedText}\n(${originalText})`);
      }

      if (el.dataset) {
        el.dataset.yttTranslated = 'true';
        el.dataset.yttLang = state.sourceLanguage;
      }

      trackedElements.add(el);
      ensureSubtitle(el, state);
    }

    async function processElement(el) {
      if (!settings.enabled || destroyed || !el || !el.isConnected) return;

      const currentText = readTitleText(el);
      if (!currentText) return;

      const existing = elementStates.get(el);
      if (existing) {
        if (currentText === existing.translatedText) {
          // Already translated; keep subtitle visibility in sync
          ensureSubtitle(el, existing);
          return;
        }
        if (currentText === existing.originalText && existing.inFlight) {
          return;
        }
        if (currentText === existing.originalText && existing.lastStatus === 'skipped_english') {
          return;
        }
        // YouTube recycled this DOM element with a new title
        if (currentText !== existing.originalText) {
          removeSubtitle(existing);
          if (existing.origTitleAttr !== null && typeof el.setAttribute === 'function') {
            // Leave YouTube's new title attribute intact if YouTube already updated it
            if (el.getAttribute('title') === `${existing.translatedText}\n(${existing.originalText})`) {
              el.removeAttribute('title');
            }
          }
          if (el.dataset) {
            delete el.dataset.yttTranslated;
            delete el.dataset.yttLang;
          }
          elementStates.delete(el);
          trackedElements.delete(el);
        }
      }

      const pendingState = {
        originalText: currentText,
        translatedText: null,
        sourceLanguage: '',
        origTitleAttr: null,
        subtitleEl: null,
        inFlight: true,
        lastStatus: 'pending',
      };
      const titleAttr = typeof el.getAttribute === 'function' ? el.getAttribute('title') : null;
      if (titleAttr && normalizeText(titleAttr) === currentText) {
        pendingState.origTitleAttr = titleAttr;
      }
      elementStates.set(el, pendingState);

      const result = await translator.translateTitle(currentText);
      const latestState = elementStates.get(el);
      if (!latestState || latestState.originalText !== currentText) {
        return;
      }
      latestState.inFlight = false;
      latestState.lastStatus = result.status;

      if (!settings.enabled || destroyed || !el.isConnected) return;

      if (result.status === 'translated') {
        applyTranslation(el, currentText, result.translated, result.sourceLanguage);
      } else if (result.status === 'skipped_english' || result.status === 'unchanged' || result.status === 'skipped_trivial') {
        stats.skipped += 1;
      } else if (result.status === 'download_required' || result.status === 'downloading') {
        stats.pendingDownload += 1;
      } else if (result.status === 'unsupported') {
        stats.unsupported += 1;
      } else if (result.status === 'error' || result.status === 'unavailable') {
        stats.errors += 1;
        if (result.error) stats.lastError = result.error;
      }
    }

    function scheduleScan(root) {
      if (!settings.enabled || destroyed) return;
      if (root) {
        pendingRoots.add(root);
      } else if (doc && doc.body) {
        pendingRoots.add(doc.body);
      }
      if (scanTimer !== null) return;

      scanTimer = setTimeout(() => {
        scanTimer = null;
        void flushScanQueue();
      }, 120);
    }

    async function flushScanQueue() {
      if (isScanning || !settings.enabled || destroyed) return;
      isScanning = true;

      const roots = Array.from(pendingRoots);
      pendingRoots.clear();

      try {
        const elements = new Set();
        for (const root of roots) {
          if (!root || !root.isConnected) continue;
          const found = findTitleElements(root);
          for (let i = 0; i < found.length; i += 1) {
            elements.add(found[i]);
          }
        }

        if (doc && doc.body) {
          stats.matched = findTitleElements(doc.body).length;
        }

        const tasks = [];
        for (const el of elements) {
          tasks.push(processElement(el));
        }
        stats.inFlight += tasks.length;
        try {
          await Promise.allSettled(tasks);
        } finally {
          stats.inFlight = Math.max(0, stats.inFlight - tasks.length);
        }
        recomputeStats();
      } finally {
        isScanning = false;
        if (pendingRoots.size > 0 && settings.enabled && !destroyed) {
          scheduleScan();
        }
      }
    }

    function handleMutations(mutations) {
      if (!settings.enabled || destroyed) return;
      for (let i = 0; i < mutations.length; i += 1) {
        const mutation = mutations[i];
        if (!mutation) continue;

        // Ignore our own original-title subtitle mutations
        const target = mutation.target;
        if (
          target &&
          target.nodeType === 1 &&
          typeof target.closest === 'function' &&
          target.closest('.ytt-original-title')
        ) {
          continue;
        }
        if (
          target &&
          target.nodeType === 3 &&
          target.parentElement &&
          target.parentElement.classList &&
          target.parentElement.classList.contains('ytt-original-title')
        ) {
          continue;
        }

        if (mutation.type === 'childList') {
          if (mutation.addedNodes && mutation.addedNodes.length > 0) {
            for (let j = 0; j < mutation.addedNodes.length; j += 1) {
              const node = mutation.addedNodes[j];
              if (node && node.nodeType === 1) {
                if (node.classList && node.classList.contains('ytt-original-title')) continue;
                scheduleScan(node);
              } else if (node && node.nodeType === 3 && target && target.nodeType === 1) {
                scheduleScan(target);
              }
            }
          }
        } else if (mutation.type === 'characterData') {
          if (target && target.parentElement) {
            scheduleScan(target.parentElement);
          }
        }
      }
    }

    function startObserver() {
      if (observer || !doc || !doc.body || typeof win.MutationObserver !== 'function') return;
      observer = new win.MutationObserver(handleMutations);
      observer.observe(doc.body, {
        childList: true,
        subtree: true,
        characterData: true,
      });
    }

    function stopObserver() {
      if (observer) {
        observer.disconnect();
        observer = null;
      }
      if (scanTimer !== null) {
        clearTimeout(scanTimer);
        scanTimer = null;
      }
      pendingRoots.clear();
    }

    function handleNavigation() {
      if (!settings.enabled || destroyed) return;
      // YouTube updates SPA content asynchronously after yt-navigate-finish
      scheduleScan(doc.body);
      setTimeout(() => scheduleScan(doc.body), 600);
    }

    async function applySettings(nextSettings) {
      const prevEnabled = settings.enabled;
      const prevShowOriginal = settings.showOriginal;
      settings = { ...DEFAULT_SETTINGS, ...nextSettings };

      if (!settings.enabled && prevEnabled) {
        stopObserver();
        restoreAll();
        return;
      }

      if (settings.enabled && !prevEnabled) {
        startObserver();
        await translator.checkAvailability();
        scheduleScan(doc.body);
        return;
      }

      if (settings.enabled && settings.showOriginal !== prevShowOriginal) {
        syncAllSubtitles();
      }
    }

    async function rescan() {
      if (!settings.enabled || destroyed) return;
      translator.resetPending();
      cache.resetSkipped();
      stats.skipped = 0;
      stats.pendingDownload = 0;
      stats.unsupported = 0;
      stats.errors = 0;
      stats.lastError = '';

      // Clear failed/skipped element states so newly downloaded language packs take effect
      if (doc && doc.body) {
        const all = findTitleElements(doc.body);
        stats.matched = all.length;
        for (let i = 0; i < all.length; i += 1) {
          const el = all[i];
          const st = elementStates.get(el);
          if (st && !st.translatedText) {
            elementStates.delete(el);
          }
        }
      }

      await translator.checkAvailability();
      scheduleScan(doc.body);
    }

    function getStatusSnapshot() {
      recomputeStats();
      const tStatus = translator.getStatus();
      if (!stats.lastError && tStatus.lastError) {
        stats.lastError = tStatus.lastError;
      }
      return {
        ...tStatus,
        enabled: settings.enabled,
        showOriginal: settings.showOriginal,
        cacheSize: cache.size(),
        isScanning,
        stats: { ...stats },
      };
    }

    async function start() {
      await cache.load();
      await translator.checkAvailability();

      if (settings.enabled) {
        startObserver();
        scheduleScan(doc.body);
        // Catch late-hydrated Polymer/Lit shelves on initial load
        setTimeout(() => {
          if (settings.enabled && !destroyed) scheduleScan(doc.body);
        }, 1200);
      }

      if (doc && typeof doc.addEventListener === 'function') {
        doc.addEventListener('yt-navigate-finish', handleNavigation);
        doc.addEventListener('yt-page-data-updated', handleNavigation);
        doc.addEventListener('spfdone', handleNavigation);
      }
    }

    function destroy() {
      destroyed = true;
      stopObserver();
      restoreAll();
      if (doc && typeof doc.removeEventListener === 'function') {
        doc.removeEventListener('yt-navigate-finish', handleNavigation);
        doc.removeEventListener('yt-page-data-updated', handleNavigation);
        doc.removeEventListener('spfdone', handleNavigation);
      }
      translator.destroy();
    }

    return {
      start,
      destroy,
      rescan,
      applySettings,
      scheduleScan,
      flushScanQueue,
      restoreAll,
      getStatusSnapshot,
      _elementStates: elementStates,
    };
  }

  YTT.createController = createController;

  // Auto-bootstrap when running as a Chrome content script on YouTube
  if (typeof chrome !== 'undefined' && chrome.storage && chrome.runtime && typeof document !== 'undefined') {
    (async () => {
      let initialSettings = { ...DEFAULT_SETTINGS };
      try {
        const stored = await chrome.storage.local.get(STORAGE_KEYS.SETTINGS);
        if (stored && stored[STORAGE_KEYS.SETTINGS]) {
          initialSettings = { ...DEFAULT_SETTINGS, ...stored[STORAGE_KEYS.SETTINGS] };
        }
      } catch (err) {
        console.warn('[YouTubeTitleTranslator] Failed to read settings:', err);
      }

      const cache = new YTT.TranslationCache();
      const translator = new YTT.TitleTranslator({ cache });
      const controller = createController({
        cache,
        translator,
        settings: initialSettings,
      });

      await controller.start();

      chrome.storage.onChanged.addListener((changes, areaName) => {
        if (areaName !== 'local') return;
        if (changes[STORAGE_KEYS.SETTINGS]) {
          const next = { ...DEFAULT_SETTINGS, ...(changes[STORAGE_KEYS.SETTINGS].newValue || {}) };
          void controller.applySettings(next);
        }
      });

      chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
        if (!message || typeof message !== 'object') return false;

        if (message.type === MESSAGES.GET_STATUS) {
          sendResponse(controller.getStatusSnapshot());
          return false;
        }

        if (message.type === MESSAGES.RESCAN) {
          controller
            .rescan()
            .then(() => sendResponse({ ok: true, status: controller.getStatusSnapshot() }))
            .catch(() => sendResponse({ ok: false }));
          return true;
        }

        if (message.type === MESSAGES.CLEAR_CACHE) {
          cache
            .clear()
            .then(() => {
              controller.restoreAll();
              return controller.rescan();
            })
            .then(() => sendResponse({ ok: true, status: controller.getStatusSnapshot() }))
            .catch(() => sendResponse({ ok: false }));
          return true;
        }

        return false;
      });
    })();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
