(function (global) {
  'use strict';

  const DEFAULT_SETTINGS = Object.freeze({
    enabled: true,
    showOriginal: true,
  });

  const STORAGE_KEYS = Object.freeze({
    SETTINGS: 'ytt_settings',
    CACHE: 'ytt_translation_cache',
  });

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
  YTT.CACHE_CONFIG = CACHE_CONFIG;
  YTT.TRANSLATOR_CONFIG = TRANSLATOR_CONFIG;
  YTT.MESSAGES = MESSAGES;
  YTT.API_STATUS = API_STATUS;
})(typeof globalThis !== 'undefined' ? globalThis : this);
