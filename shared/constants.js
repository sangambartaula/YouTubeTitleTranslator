(function (global) {
  'use strict';

  const DEFAULT_SETTINGS = Object.freeze({
    enabled: true,
    showOriginal: true,
  });

  const STORAGE_KEYS = Object.freeze({
    SETTINGS: 'ytt_settings',
    CACHE: 'ytt_translation_cache',
    SETUP_COMPLETED: 'ytt_setup_completed',
  });

  // Popular non-English languages translated to English (ordered roughly by YouTube usage)
  const POPULAR_LANGUAGES = Object.freeze([
    { code: 'zh', label: 'Chinese (Simplified)', altCodes: ['zh-Hans'] },
    { code: 'zh-Hant', label: 'Chinese (Traditional)', altCodes: ['zh'] },
    { code: 'es', label: 'Spanish', altCodes: [] },
    { code: 'ja', label: 'Japanese', altCodes: [] },
    { code: 'ko', label: 'Korean', altCodes: [] },
    { code: 'fr', label: 'French', altCodes: [] },
    { code: 'de', label: 'German', altCodes: [] },
    { code: 'pt', label: 'Portuguese', altCodes: [] },
    { code: 'hi', label: 'Hindi', altCodes: [] },
    { code: 'ru', label: 'Russian', altCodes: [] },
    { code: 'ar', label: 'Arabic', altCodes: [] },
    { code: 'it', label: 'Italian', altCodes: [] },
    { code: 'vi', label: 'Vietnamese', altCodes: [] },
    { code: 'th', label: 'Thai', altCodes: [] },
    { code: 'id', label: 'Indonesian', altCodes: [] },
    { code: 'tr', label: 'Turkish', altCodes: [] },
    { code: 'pl', label: 'Polish', altCodes: [] },
    { code: 'nl', label: 'Dutch', altCodes: [] },
  ]);

  const CACHE_CONFIG = Object.freeze({
    MAX_ENTRIES: 2000,
    SAVE_DEBOUNCE_MS: 800,
    TTL_MS: 1000 * 60 * 60 * 24 * 30, // 30 days
  });

  const TRANSLATOR_CONFIG = Object.freeze({
    TARGET_LANGUAGE: 'en',
    MIN_ENGLISH_CONFIDENCE: 0.45,
    MIN_DETECT_CONFIDENCE: 0.35,
    MAX_CONCURRENT_TRANSLATIONS: 3,
    MAX_TITLE_LENGTH: 500,
  });

  const MESSAGES = Object.freeze({
    GET_STATUS: 'YTT_GET_STATUS',
    RESCAN: 'YTT_RESCAN',
    CLEAR_CACHE: 'YTT_CLEAR_CACHE',
  });

  const API_STATUS = Object.freeze({
    READY: 'ready',
    DOWNLOAD_REQUIRED: 'download_required',
    DOWNLOADING: 'downloading',
    UNAVAILABLE: 'unavailable',
    PARTIAL: 'partial',
    CHECKING: 'checking',
  });

  const YTT = (global.YTT = global.YTT || {});
  YTT.DEFAULT_SETTINGS = DEFAULT_SETTINGS;
  YTT.STORAGE_KEYS = STORAGE_KEYS;
  YTT.POPULAR_LANGUAGES = POPULAR_LANGUAGES;
  YTT.CACHE_CONFIG = CACHE_CONFIG;
  YTT.TRANSLATOR_CONFIG = TRANSLATOR_CONFIG;
  YTT.MESSAGES = MESSAGES;
  YTT.API_STATUS = API_STATUS;
})(typeof globalThis !== 'undefined' ? globalThis : this);
