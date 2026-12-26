(function (global) {
  'use strict';

  const YTT = (global.YTT = global.YTT || {});

  const DEFAULT_CONFIG = {
    MAX_ENTRIES: 2000,
    SAVE_DEBOUNCE_MS: 800,
    TTL_MS: 1000 * 60 * 60 * 24 * 30,
  };

  const DEFAULT_STORAGE_KEY = 'ytt_translation_cache';

  function normalizeKey(text) {
    return String(text || '').replace(/\s+/g, ' ').trim();
  }

  class TranslationCache {
    constructor(options = {}) {
      const cfg = YTT.CACHE_CONFIG || DEFAULT_CONFIG;
      this.storageKey = options.storageKey || (YTT.STORAGE_KEYS && YTT.STORAGE_KEYS.CACHE) || DEFAULT_STORAGE_KEY;
      this.maxEntries = options.maxEntries || cfg.MAX_ENTRIES;
      this.saveDebounceMs =
        typeof options.saveDebounceMs === 'number' ? options.saveDebounceMs : cfg.SAVE_DEBOUNCE_MS;
      this.ttlMs = options.ttlMs || cfg.TTL_MS;
      this.storage = options.storage || (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) || null;
      this.now = options.now || (() => Date.now());

      // Persistent LRU map: key -> { t: translatedText, l: sourceLang, ts: epochMs }
      this.entries = new Map();
      // Ephemeral in-memory map for English/skipped titles: key -> sourceLang
      this.skipped = new Map();

      this.loaded = false;
      this.loadPromise = null;
      this.saveTimer = null;
      this.dirty = false;
    }

    async load() {
      if (this.loaded) return;
      if (this.loadPromise) return this.loadPromise;

      this.loadPromise = (async () => {
        if (!this.storage) {
          this.loaded = true;
          return;
        }
        try {
          const data = await this.storage.get(this.storageKey);
          const raw = data && data[this.storageKey];
          if (raw && typeof raw === 'object') {
            const cutoff = this.now() - this.ttlMs;
            const pairs = Object.entries(raw)
              .filter(([, val]) => val && typeof val.t === 'string' && (!val.ts || val.ts >= cutoff))
              .sort((a, b) => (a[1].ts || 0) - (b[1].ts || 0));

            for (const [key, val] of pairs) {
              this.entries.set(key, {
                t: val.t,
                l: typeof val.l === 'string' ? val.l : 'unknown',
                ts: typeof val.ts === 'number' ? val.ts : this.now(),
              });
            }
            this._trim();
          }
        } catch (err) {
          console.warn('[YouTubeTitleTranslator] Failed to load cache:', err);
        } finally {
          this.loaded = true;
        }
      })();

      return this.loadPromise;
    }

    get(text) {
      const key = normalizeKey(text);
      if (!key) return null;
      const entry = this.entries.get(key);
      if (!entry) return null;

      if (entry.ts && this.now() - entry.ts > this.ttlMs) {
        this.entries.delete(key);
        this.dirty = true;
        this._scheduleSave();
        return null;
      }

      // Refresh LRU order
      this.entries.delete(key);
      entry.ts = this.now();
      this.entries.set(key, entry);
      return { translated: entry.t, sourceLanguage: entry.l };
    }

    set(text, translated, sourceLanguage) {
      const key = normalizeKey(text);
      const value = normalizeKey(translated);
      if (!key || !value) return;

      if (this.entries.has(key)) {
        this.entries.delete(key);
      }
      this.entries.set(key, {
        t: value,
        l: sourceLanguage || 'unknown',
        ts: this.now(),
      });
      this.skipped.delete(key);
      this._trim();
      this.dirty = true;
      this._scheduleSave();
    }

    isSkipped(text) {
      const key = normalizeKey(text);
      return key ? this.skipped.has(key) : true;
    }

    getSkippedLanguage(text) {
      const key = normalizeKey(text);
      return key ? this.skipped.get(key) || null : null;
    }

    markSkipped(text, language = 'en') {
      const key = normalizeKey(text);
      if (!key) return;
      if (this.skipped.size >= this.maxEntries) {
        const oldest = this.skipped.keys().next().value;
        this.skipped.delete(oldest);
      }
      this.skipped.set(key, language);
    }

    size() {
      return this.entries.size;
    }

    _trim() {
      while (this.entries.size > this.maxEntries) {
        const oldestKey = this.entries.keys().next().value;
        this.entries.delete(oldestKey);
      }
    }

    _scheduleSave() {
      if (!this.storage) return;
      if (this.saveTimer !== null) return;

      if (this.saveDebounceMs <= 0) {
        void this.flush();
        return;
      }

      this.saveTimer = setTimeout(() => {
        this.saveTimer = null;
        void this.flush();
      }, this.saveDebounceMs);
    }

    async flush() {
      if (this.saveTimer !== null) {
        clearTimeout(this.saveTimer);
        this.saveTimer = null;
      }
      if (!this.storage || !this.dirty) return;

      const payload = {};
      for (const [key, val] of this.entries.entries()) {
        payload[key] = val;
      }

      this.dirty = false;
      try {
        await this.storage.set({ [this.storageKey]: payload });
      } catch (err) {
        // Handle quota issues gracefully by trimming half the cache once
        if (this.entries.size > 100) {
          const dropCount = Math.floor(this.entries.size / 2);
          let i = 0;
          for (const key of this.entries.keys()) {
            this.entries.delete(key);
            if (++i >= dropCount) break;
          }
          const smallerPayload = {};
          for (const [key, val] of this.entries.entries()) {
            smallerPayload[key] = val;
          }
          try {
            await this.storage.set({ [this.storageKey]: smallerPayload });
            return;
          } catch (retryErr) {
            console.warn('[YouTubeTitleTranslator] Failed to save trimmed cache:', retryErr);
          }
        } else {
          console.warn('[YouTubeTitleTranslator] Failed to save cache:', err);
        }
      }
    }

    async clear() {
      if (this.saveTimer !== null) {
        clearTimeout(this.saveTimer);
        this.saveTimer = null;
      }
      this.entries.clear();
      this.skipped.clear();
      this.dirty = false;
      if (this.storage) {
        try {
          await this.storage.remove(this.storageKey);
        } catch (err) {
          console.warn('[YouTubeTitleTranslator] Failed to clear cache:', err);
        }
      }
    }

    resetSkipped() {
      this.skipped.clear();
    }
  }

  YTT.TranslationCache = TranslationCache;
  YTT.normalizeCacheKey = normalizeKey;
})(typeof globalThis !== 'undefined' ? globalThis : this);
