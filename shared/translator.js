(function (global) {
  'use strict';

  const YTT = (global.YTT = global.YTT || {});

  const DEFAULT_CONFIG = {
    TARGET_LANGUAGE: 'en',
    MIN_ENGLISH_CONFIDENCE: 0.45,
    MIN_DETECT_CONFIDENCE: 0.35,
    MAX_CONCURRENT_TRANSLATIONS: 3,
    MAX_TITLE_LENGTH: 500,
  };

  const API_STATUS = YTT.API_STATUS || {
    READY: 'ready',
    DOWNLOAD_REQUIRED: 'download_required',
    DOWNLOADING: 'downloading',
    UNAVAILABLE: 'unavailable',
    PARTIAL: 'partial',
    CHECKING: 'checking',
  };

  // Unicode script regex for non-Latin scripts commonly seen on YouTube
  const NON_LATIN_REGEX =
    /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Cyrillic}\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Gurmukhi}\p{Script=Gujarati}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Kannada}\p{Script=Malayalam}\p{Script=Thai}\p{Script=Lao}\p{Script=Greek}\p{Script=Georgian}\p{Script=Armenian}\p{Script=Ethiopic}\p{Script=Myanmar}\p{Script=Khmer}\p{Script=Sinhala}]/u;

  const LETTER_REGEX = /\p{L}/u;
  const URL_ONLY_REGEX = /^https?:\/\/\S+$/i;

  function normalizeAvailability(value) {
    if (value === 'available' || value === 'readily') return 'available';
    if (value === 'downloadable' || value === 'after-download') return 'downloadable';
    if (value === 'downloading') return 'downloading';
    return 'unavailable';
  }

  function normalizeLanguageTag(tag) {
    if (!tag || typeof tag !== 'string') return '';
    const cleaned = tag.trim().toLowerCase().replace(/_/g, '-');
    if (cleaned === 'und' || cleaned === 'unknown') return '';
    // Preserve Chinese script distinction when present
    if (cleaned === 'zh-tw' || cleaned === 'zh-hk' || cleaned === 'zh-mo' || cleaned.startsWith('zh-hant')) {
      return 'zh-Hant';
    }
    if (cleaned === 'zh-cn' || cleaned === 'zh-sg' || cleaned.startsWith('zh-hans')) {
      return 'zh';
    }
    const base = cleaned.split('-')[0];
    return base || '';
  }

  function getLanguageDisplayName(code) {
    if (!code) return 'Unknown';
    try {
      const display = new Intl.DisplayNames(['en'], { type: 'language' });
      return display.of(code) || code;
    } catch {
      return code;
    }
  }

  function hasTranslatableLetters(text) {
    if (!text || typeof text !== 'string') return false;
    const trimmed = text.trim();
    if (trimmed.length < 2) return false;
    if (URL_ONLY_REGEX.test(trimmed)) return false;
    return LETTER_REGEX.test(trimmed);
  }

  function hasNonLatinScript(text) {
    return NON_LATIN_REGEX.test(text);
  }

  function stripDecorations(text) {
    // Strip URLs and collapse whitespace for language detection
    return text.replace(/https?:\/\/\S+/gi, ' ').replace(/\s+/g, ' ').trim();
  }

  function formatError(err) {
    if (!err) return 'Unknown error';
    const name = err.name ? String(err.name) : '';
    const message = err.message ? String(err.message) : String(err);
    if (name && message && !message.startsWith(name)) {
      return `${name}: ${message}`;
    }
    return message || name || 'Unknown error';
  }

  function withTimeout(promise, ms, label) {
    if (!ms || ms <= 0) return promise;
    let timer = null;
    return Promise.race([
      promise.finally(() => {
        if (timer !== null) clearTimeout(timer);
      }),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          const err = new Error(`${label} timed out after ${Math.round(ms / 1000)}s`);
          err.name = 'TimeoutError';
          reject(err);
        }, ms);
      }),
    ]);
  }

  function resolveLanguageDetectorAPI(env) {
    if (env.LanguageDetector && typeof env.LanguageDetector.create === 'function') {
      return {
        kind: 'standard',
        async availability() {
          if (typeof env.LanguageDetector.availability === 'function') {
            return normalizeAvailability(await env.LanguageDetector.availability());
          }
          return 'available';
        },
        create(options) {
          return env.LanguageDetector.create(options);
        },
      };
    }
    const legacy = env.ai && env.ai.languageDetector;
    if (legacy && typeof legacy.create === 'function') {
      return {
        kind: 'legacy',
        async availability() {
          if (typeof legacy.capabilities === 'function') {
            const caps = await legacy.capabilities();
            return normalizeAvailability(caps && caps.available);
          }
          return 'available';
        },
        create(options) {
          return legacy.create(options);
        },
      };
    }
    return null;
  }

  function resolveTranslatorAPI(env) {
    if (env.Translator && typeof env.Translator.create === 'function') {
      return {
        kind: 'standard',
        async availability(opts) {
          if (typeof env.Translator.availability === 'function') {
            return normalizeAvailability(await env.Translator.availability(opts));
          }
          return 'available';
        },
        create(opts) {
          return env.Translator.create(opts);
        },
      };
    }
    const legacy = env.ai && env.ai.translator;
    if (legacy && typeof legacy.create === 'function') {
      return {
        kind: 'legacy',
        async availability(opts) {
          if (typeof legacy.capabilities === 'function') {
            const caps = await legacy.capabilities();
            if (typeof caps.languagePairAvailable === 'function') {
              return normalizeAvailability(caps.languagePairAvailable(opts.sourceLanguage, opts.targetLanguage));
            }
            return normalizeAvailability(caps && caps.available);
          }
          return 'available';
        },
        create(opts) {
          return legacy.create(opts);
        },
      };
    }
    return null;
  }

  function isNotAllowedError(err) {
    return Boolean(err && (err.name === 'NotAllowedError' || /user gesture/i.test(String(err.message || ''))));
  }

  class TitleTranslator {
    constructor(options = {}) {
      const cfg = YTT.TRANSLATOR_CONFIG || DEFAULT_CONFIG;
      this.env = options.env || global;
      this.cache = options.cache || null;
      this.targetLanguage = options.targetLanguage || cfg.TARGET_LANGUAGE;
      this.minEnglishConfidence =
        typeof options.minEnglishConfidence === 'number' ? options.minEnglishConfidence : cfg.MIN_ENGLISH_CONFIDENCE;
      this.minDetectConfidence =
        typeof options.minDetectConfidence === 'number' ? options.minDetectConfidence : cfg.MIN_DETECT_CONFIDENCE;
      this.maxConcurrent = options.maxConcurrent || cfg.MAX_CONCURRENT_TRANSLATIONS;
      this.maxTitleLength = options.maxTitleLength || cfg.MAX_TITLE_LENGTH;
      this.onStatusChange = typeof options.onStatusChange === 'function' ? options.onStatusChange : null;

      this.detectorAPI = resolveLanguageDetectorAPI(this.env);
      this.translatorAPI = resolveTranslatorAPI(this.env);

      this.detector = null;
      this.detectorPromise = null;
      this.detectorAvailability = 'unknown';

      // sourceLang -> Translator instance
      this.translators = new Map();
      // sourceLang -> Promise<Translator|null>
      this.translatorPromises = new Map();
      // sourceLang -> availability string
      this.languageAvailability = new Map();
      // Languages needing a user-gesture download
      this.pendingDownloads = new Set();
      // Languages currently being downloaded by Chrome
      this.downloadingLanguages = new Set();
      // Languages that cannot be translated to English
      this.unsupportedLanguages = new Set();

      // Deduplicate concurrent calls for the same title text
      this.inFlight = new Map();

      // Concurrency limiter
      this.activeJobs = 0;
      this.waitQueue = [];
      this.lastError = '';
      this.timeoutMs = typeof options.timeoutMs === 'number' ? options.timeoutMs : 20000;
    }

    _notify() {
      if (this.onStatusChange) {
        this.onStatusChange(this.getStatus());
      }
    }

    async _acquireSlot() {
      if (this.activeJobs < this.maxConcurrent) {
        this.activeJobs += 1;
        return;
      }
      await new Promise((resolve) => this.waitQueue.push(resolve));
      this.activeJobs += 1;
    }

    _releaseSlot() {
      this.activeJobs = Math.max(0, this.activeJobs - 1);
      const next = this.waitQueue.shift();
      if (next) next();
    }

    async _withSlot(fn) {
      await this._acquireSlot();
      try {
        return await fn();
      } finally {
        this._releaseSlot();
      }
    }

    hasAPIs() {
      return Boolean(this.detectorAPI && this.translatorAPI);
    }

    async checkAvailability() {
      if (!this.detectorAPI || !this.translatorAPI) {
        this.detectorAvailability = this.detectorAPI ? 'unknown' : 'unavailable';
        return this.getStatus();
      }
      try {
        this.detectorAvailability = await this.detectorAPI.availability();
      } catch (err) {
        this.detectorAvailability = 'unavailable';
      }
      this._notify();
      return this.getStatus();
    }

    getStatus() {
      let apiStatus = API_STATUS.READY;
      if (!this.translatorAPI && !this.detectorAPI) {
        apiStatus = API_STATUS.UNAVAILABLE;
      } else if (!this.translatorAPI) {
        apiStatus = API_STATUS.UNAVAILABLE;
      } else if (!this.detectorAPI) {
        apiStatus = API_STATUS.PARTIAL;
      } else if (this.detectorAvailability === 'unavailable') {
        apiStatus = API_STATUS.UNAVAILABLE;
      } else if (this.detectorAvailability === 'downloading' || this.downloadingLanguages.size > 0) {
        apiStatus = API_STATUS.DOWNLOADING;
      } else if (this.detectorAvailability === 'downloadable' || this.pendingDownloads.size > 0) {
        apiStatus = API_STATUS.DOWNLOAD_REQUIRED;
      } else if (this.detectorAvailability === 'unknown') {
        apiStatus = API_STATUS.CHECKING;
      }

      return {
        apiStatus,
        hasLanguageDetector: Boolean(this.detectorAPI),
        hasTranslator: Boolean(this.translatorAPI),
        detectorAvailability: this.detectorAvailability,
        pendingDownloads: Array.from(this.pendingDownloads),
        downloadingLanguages: Array.from(this.downloadingLanguages),
        unsupportedLanguages: Array.from(this.unsupportedLanguages),
        lastError: this.lastError,
      };
    }

    async ensureDetector() {
      if (this.detector) return this.detector;
      if (!this.detectorAPI) {
        this.detectorAvailability = 'unavailable';
        return null;
      }
      if (this.detectorPromise) return this.detectorPromise;

      this.detectorPromise = (async () => {
        try {
          const avail = await withTimeout(
            this.detectorAPI.availability(),
            this.timeoutMs,
            'LanguageDetector.availability'
          );
          this.detectorAvailability = avail;
          if (avail === 'unavailable') {
            this._notify();
            return null;
          }
          if (avail === 'downloadable' || avail === 'downloading') {
            // Do not trigger unprompted model downloads without user gesture
            this._notify();
            return null;
          }
          const detector = await withTimeout(
            this.detectorAPI.create(),
            this.timeoutMs,
            'LanguageDetector.create'
          );
          this.detector = detector;
          this.detectorAvailability = 'available';
          this.lastError = '';
          this._notify();
          return detector;
        } catch (err) {
          if (isNotAllowedError(err)) {
            this.detectorAvailability = 'downloadable';
          } else {
            this.lastError = formatError(err);
            this.detectorAvailability = err && err.name === 'TimeoutError' ? 'unknown' : 'unavailable';
            console.warn('[YouTubeTitleTranslator] LanguageDetector unavailable:', err);
          }
          this._notify();
          return null;
        } finally {
          this.detectorPromise = null;
        }
      })();

      return this.detectorPromise;
    }

    async detectLanguage(text) {
      const detector = await this.ensureDetector();
      if (!detector) return { language: '', confidence: 0, status: this.detectorAvailability, error: this.lastError };

      const sample = stripDecorations(text).slice(0, this.maxTitleLength);
      if (!sample) return { language: '', confidence: 0, status: 'trivial' };

      try {
        const results = await withTimeout(
          detector.detect(sample),
          this.timeoutMs,
          'LanguageDetector.detect'
        );
        if (!Array.isArray(results) || results.length === 0) {
          return { language: '', confidence: 0, status: 'unknown' };
        }

        const top = results[0];
        const topLang = normalizeLanguageTag(top && top.detectedLanguage);
        const topConf = typeof top.confidence === 'number' ? top.confidence : 0;

        // If English appears with solid confidence anywhere in top-2 results, avoid false translations
        if (topLang === this.targetLanguage && topConf >= this.minEnglishConfidence) {
          return { language: this.targetLanguage, confidence: topConf, status: 'ok' };
        }

        if (topConf < this.minDetectConfidence) {
          const englishMatch = results.find(
            (r) => normalizeLanguageTag(r && r.detectedLanguage) === this.targetLanguage
          );
          if (englishMatch && englishMatch.confidence >= 0.25 && !hasNonLatinScript(sample)) {
            return { language: this.targetLanguage, confidence: englishMatch.confidence, status: 'ok' };
          }
          return { language: topLang, confidence: topConf, status: 'low_confidence' };
        }

        return { language: topLang, confidence: topConf, status: 'ok' };
      } catch (err) {
        this.lastError = formatError(err);
        console.warn('[YouTubeTitleTranslator] Detection error:', err);
        return { language: '', confidence: 0, status: 'error', error: this.lastError };
      }
    }

    async _resolveSupportedSourceLanguage(sourceLang) {
      const candidates = [sourceLang];
      if (sourceLang === 'zh-Hant') candidates.push('zh');
      if (sourceLang === 'zh') candidates.push('zh-Hans');

      for (const candidate of candidates) {
        if (this.unsupportedLanguages.has(candidate)) continue;
        if (this.translators.has(candidate)) {
          return { language: candidate, availability: 'available' };
        }
        try {
          const avail = await this.translatorAPI.availability({
            sourceLanguage: candidate,
            targetLanguage: this.targetLanguage,
          });
          this.languageAvailability.set(candidate, avail);
          if (avail === 'available' || avail === 'downloadable' || avail === 'downloading') {
            return { language: candidate, availability: avail };
          }
        } catch (err) {
          // Pair not supported or API threw
          this.languageAvailability.set(candidate, 'unavailable');
        }
      }

      return { language: sourceLang, availability: 'unavailable' };
    }

    async ensureTranslator(sourceLang) {
      if (!this.translatorAPI) return { translator: null, status: 'unavailable', language: sourceLang };
      if (this.translators.has(sourceLang)) {
        return { translator: this.translators.get(sourceLang), status: 'available', language: sourceLang };
      }
      if (this.unsupportedLanguages.has(sourceLang)) {
        return { translator: null, status: 'unsupported', language: sourceLang };
      }
      if (this.translatorPromises.has(sourceLang)) {
        return this.translatorPromises.get(sourceLang);
      }

      const promise = (async () => {
        try {
          const resolved = await this._resolveSupportedSourceLanguage(sourceLang);
          const lang = resolved.language;

          if (resolved.availability === 'unavailable') {
            this.unsupportedLanguages.add(sourceLang);
            this._notify();
            return { translator: null, status: 'unsupported', language: sourceLang };
          }

          if (resolved.availability === 'downloading') {
            this.pendingDownloads.delete(lang);
            this.downloadingLanguages.add(lang);
            this._notify();
            return { translator: null, status: 'downloading', language: lang };
          }

          if (resolved.availability === 'downloadable') {
            this.downloadingLanguages.delete(lang);
            this.pendingDownloads.add(lang);
            this._notify();
            return { translator: null, status: 'download_required', language: lang };
          }

          if (this.translators.has(lang)) {
            return { translator: this.translators.get(lang), status: 'available', language: lang };
          }

          const translator = await withTimeout(
            this.translatorAPI.create({
              sourceLanguage: lang,
              targetLanguage: this.targetLanguage,
            }),
            this.timeoutMs,
            'Translator.create'
          );
          this.translators.set(lang, translator);
          this.pendingDownloads.delete(lang);
          this.downloadingLanguages.delete(lang);
          this.languageAvailability.set(lang, 'available');
          this.lastError = '';
          this._notify();
          return { translator, status: 'available', language: lang };
        } catch (err) {
          if (isNotAllowedError(err)) {
            this.pendingDownloads.add(sourceLang);
            this._notify();
            return { translator: null, status: 'download_required', language: sourceLang };
          }
          const formatted = formatError(err);
          this.lastError = formatted;
          if (err && err.name === 'TimeoutError') {
            console.warn(`[YouTubeTitleTranslator] Translator timed out for ${sourceLang}:`, err);
            this._notify();
            return { translator: null, status: 'error', language: sourceLang, error: formatted };
          }
          this.unsupportedLanguages.add(sourceLang);
          console.warn(`[YouTubeTitleTranslator] Translator unavailable for ${sourceLang}:`, err);
          this._notify();
          return { translator: null, status: 'unsupported', language: sourceLang, error: formatted };
        } finally {
          this.translatorPromises.delete(sourceLang);
        }
      })();

      this.translatorPromises.set(sourceLang, promise);
      return promise;
    }

    async translateTitle(rawTitle) {
      const text = String(rawTitle || '').replace(/\s+/g, ' ').trim();
      if (!hasTranslatableLetters(text)) {
        return { status: 'skipped_trivial', text, translated: text, sourceLanguage: '' };
      }

      // Check persistent translation cache first
      if (this.cache) {
        const cached = this.cache.get(text);
        if (cached && cached.translated) {
          if (cached.translated.toLowerCase() === text.toLowerCase()) {
            return { status: 'unchanged', text, translated: text, sourceLanguage: cached.sourceLanguage };
          }
          return {
            status: 'translated',
            text,
            translated: cached.translated,
            sourceLanguage: cached.sourceLanguage,
            fromCache: true,
          };
        }
        if (this.cache.isSkipped(text)) {
          return {
            status: 'skipped_english',
            text,
            translated: text,
            sourceLanguage: this.cache.getSkippedLanguage(text) || this.targetLanguage,
            fromCache: true,
          };
        }
      }

      if (!this.translatorAPI) {
        return { status: 'unavailable', text, translated: text, sourceLanguage: '' };
      }

      // Deduplicate concurrent requests for the same title
      if (this.inFlight.has(text)) {
        return this.inFlight.get(text);
      }

      const job = this._withSlot(() => this._runTranslation(text)).finally(() => {
        this.inFlight.delete(text);
      });
      this.inFlight.set(text, job);
      return job;
    }

    async _runTranslation(text) {
      if (!this.detectorAPI) {
        return { status: 'unavailable', text, translated: text, sourceLanguage: '' };
      }

      const detection = await this.detectLanguage(text);

      if (detection.status === 'downloadable' || detection.status === 'downloading') {
        return { status: 'download_required', text, translated: text, sourceLanguage: '' };
      }
      if (detection.status === 'unavailable') {
        return { status: 'unavailable', text, translated: text, sourceLanguage: '', error: detection.error || this.lastError };
      }
      if (detection.status === 'error') {
        return { status: 'error', text, translated: text, sourceLanguage: '', error: detection.error || this.lastError };
      }

      if (detection.language === this.targetLanguage) {
        if (this.cache) this.cache.markSkipped(text, this.targetLanguage);
        return { status: 'skipped_english', text, translated: text, sourceLanguage: this.targetLanguage };
      }

      if (!detection.language) {
        if (this.cache && !hasNonLatinScript(text)) {
          this.cache.markSkipped(text, 'unknown');
        }
        return { status: 'skipped_english', text, translated: text, sourceLanguage: '' };
      }

      if (detection.status === 'low_confidence' && !hasNonLatinScript(text)) {
        if (this.cache) this.cache.markSkipped(text, detection.language);
        return { status: 'skipped_english', text, translated: text, sourceLanguage: detection.language };
      }

      const translatorResult = await this.ensureTranslator(detection.language);
      if (!translatorResult.translator) {
        return {
          status: translatorResult.status,
          text,
          translated: text,
          sourceLanguage: translatorResult.language || detection.language,
        };
      }

      try {
        const input = text.slice(0, this.maxTitleLength);
        const translatedRaw = await withTimeout(
          translatorResult.translator.translate(input),
          this.timeoutMs,
          'Translator.translate'
        );
        const translated = String(translatedRaw || '').replace(/\s+/g, ' ').trim();

        if (!translated || translated.toLowerCase() === text.toLowerCase()) {
          if (this.cache) this.cache.markSkipped(text, translatorResult.language);
          return {
            status: 'unchanged',
            text,
            translated: text,
            sourceLanguage: translatorResult.language,
          };
        }

        if (this.cache) {
          this.cache.set(text, translated, translatorResult.language);
        }

        return {
          status: 'translated',
          text,
          translated,
          sourceLanguage: translatorResult.language,
        };
      } catch (err) {
        this.lastError = formatError(err);
        console.warn('[YouTubeTitleTranslator] Translation failed:', err);
        return { status: 'error', text, translated: text, sourceLanguage: detection.language, error: this.lastError };
      }
    }

    resetPending() {
      this.pendingDownloads.clear();
      this.downloadingLanguages.clear();
      this.detectorAvailability = 'unknown';
      this.detectorPromise = null;
      this.translatorPromises.clear();
      this.lastError = '';
    }

    destroy() {
      if (this.detector && typeof this.detector.destroy === 'function') {
        try {
          this.detector.destroy();
        } catch {
          // ignore
        }
      }
      this.detector = null;
      for (const translator of this.translators.values()) {
        if (translator && typeof translator.destroy === 'function') {
          try {
            translator.destroy();
          } catch {
            // ignore
          }
        }
      }
      this.translators.clear();
    }
  }

  YTT.TitleTranslator = TitleTranslator;
  YTT.translatorHelpers = {
    normalizeAvailability,
    normalizeLanguageTag,
    getLanguageDisplayName,
    hasTranslatableLetters,
    hasNonLatinScript,
    resolveLanguageDetectorAPI,
    resolveTranslatorAPI,
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
