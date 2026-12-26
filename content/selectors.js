(function (global) {
  'use strict';

  const YTT = (global.YTT = global.YTT || {});

  /**
   * Selectors covering all major YouTube video-title surfaces:
   * - Home feed & recommendations (classic & modern yt-lockup-view-model)
   * - Search results
   * - Channel pages (videos, live, featured, shorts)
   * - Playlists & watch-page playlist queue panel
   * - Video watch page main title
   * - Shorts shelves & player titles
   * - Video endscreen recommendations
   * - Mobile YouTube (m.youtube.com)
   */
  const TITLE_SELECTORS = [
    // Watch / Video pages
    'ytd-watch-metadata #title h1 yt-formatted-string',
    'ytd-watch-metadata h1 yt-formatted-string',
    'ytd-video-primary-info-renderer h1.title yt-formatted-string',
    '#above-the-fold #title h1 yt-formatted-string',

    // Modern yt-lockup-view-model (Home, Recommendations, Subscriptions, Channels, Search)
    'yt-lockup-view-model .yt-lockup-metadata-view-model__title',
    'yt-lockup-view-model .ytLockupMetadataViewModelTitle',
    'yt-lockup-view-model h3 a[href*="/watch"]',
    'yt-lockup-view-model h3 a[href*="/shorts/"]',
    'yt-lockup-view-model h3 a[href*="/playlist"]',
    'yt-lockup-metadata-view-model .yt-lockup-metadata-view-model__title',
    'yt-lockup-metadata-view-model .ytLockupMetadataViewModelTitle',
    'yt-lockup-metadata-view-model h3 a',

    // Classic video cards (Home, Search, Channels, Playlists, Sidebar recommendations)
    'ytd-rich-grid-media #video-title',
    'ytd-rich-item-renderer #video-title',
    'ytd-video-renderer #video-title',
    'ytd-grid-video-renderer #video-title',
    'ytd-compact-video-renderer #video-title',
    'ytd-playlist-video-renderer #video-title',
    'ytd-playlist-panel-video-renderer #video-title',
    'ytd-playlist-renderer #video-title',
    'ytd-channel-featured-content-renderer #video-title',
    'ytd-channel-video-player-renderer #video-title',
    'ytd-watch-next-secondary-results-renderer #video-title',

    // Shorts cards & player
    'ytd-reel-item-renderer #video-title',
    'ytm-shorts-lockup-view-model .shortsLockupViewModelHostMetadataTitle',
    'ytm-shorts-lockup-view-model-v2 .shortsLockupViewModelHostMetadataTitle',
    'yt-shorts-video-title-view-model h2',

    // Endscreen recommendations inside the video player
    '.ytp-videowall-still-info-title',

    // Mobile YouTube
    'ytm-video-with-context-renderer .media-item-headline .yt-core-attributed-string',
    '.media-item-headline',
    '.slim-video-information-title .yt-core-attributed-string',
  ];

  const COMBINED_TITLE_SELECTOR = TITLE_SELECTORS.join(', ');

  // Elements where showing an extra line underneath would overlap video UI
  const NO_SUBTITLE_SELECTORS = [
    '.ytp-videowall-still-info-title',
  ];

  // Skip hidden/empty or editable elements and our own injected subtitles
  const IGNORE_CLOSEST_SELECTORS = [
    '.ytt-original-title',
    '[contenteditable="true"]',
    'ytd-comment-renderer',
    'ytd-comment-thread-renderer',
    'ytd-comment-view-model',
    '#chat',
    'yt-live-chat-app',
  ].join(', ');

  function findTitleElements(root) {
    if (!root || typeof root.querySelectorAll !== 'function') return [];
    const results = new Set();

    if (typeof root.matches === 'function' && root.matches(COMBINED_TITLE_SELECTOR)) {
      if (!isIgnored(root)) results.add(root);
    }

    if (typeof root.closest === 'function') {
      const ancestor = root.closest(COMBINED_TITLE_SELECTOR);
      if (ancestor && !isIgnored(ancestor)) {
        results.add(ancestor);
      }
    }

    const nodes = root.querySelectorAll(COMBINED_TITLE_SELECTOR);
    for (let i = 0; i < nodes.length; i += 1) {
      const el = nodes[i];
      if (!isIgnored(el)) results.add(el);
    }

    // Deduplicate nested matches (e.g. if both an ancestor and descendant matched)
    const filtered = [];
    for (const el of results) {
      let hasMatchedDescendant = false;
      for (const other of results) {
        if (other !== el && el.contains(other)) {
          hasMatchedDescendant = true;
          break;
        }
      }
      if (!hasMatchedDescendant) filtered.push(el);
    }
    return filtered;
  }

  function isIgnored(el) {
    if (!el || el.nodeType !== 1) return true;
    if (typeof el.closest === 'function' && el.closest(IGNORE_CLOSEST_SELECTORS)) {
      return true;
    }
    return false;
  }

  function shouldAllowSubtitle(el) {
    if (!el || typeof el.matches !== 'function') return false;
    for (let i = 0; i < NO_SUBTITLE_SELECTORS.length; i += 1) {
      if (el.matches(NO_SUBTITLE_SELECTORS[i])) return false;
    }
    return true;
  }

  function getTextTarget(el) {
    if (!el) return null;
    const inner =
      typeof el.querySelector === 'function'
        ? el.querySelector('yt-formatted-string, span.yt-core-attributed-string, span.ytAttributedStringHost')
        : null;
    if (inner && !inner.classList.contains('ytt-original-title')) {
      return inner;
    }
    return el;
  }

  function getPrimaryTextNode(target) {
    if (!target || !target.childNodes) return null;
    let best = null;
    for (let i = 0; i < target.childNodes.length; i += 1) {
      const node = target.childNodes[i];
      if (node.nodeType === 3 && node.nodeValue && node.nodeValue.trim().length > 0) {
        if (!best || node.nodeValue.length > best.nodeValue.length) {
          best = node;
        }
      }
    }
    return best;
  }

  function getSubtitleAnchor(el) {
    if (!el || !el.parentElement) return el;
    const tag = el.parentElement.tagName ? el.parentElement.tagName.toLowerCase() : '';
    if (tag === 'h1' || tag === 'h2' || tag === 'h3' || tag === 'a') {
      const grandParent = el.parentElement.parentElement;
      if (tag === 'a' && grandParent) {
        const gTag = grandParent.tagName ? grandParent.tagName.toLowerCase() : '';
        if (gTag === 'h1' || gTag === 'h2' || gTag === 'h3') {
          return grandParent;
        }
      }
      return el.parentElement;
    }
    return el;
  }

  YTT.selectors = {
    TITLE_SELECTORS,
    COMBINED_TITLE_SELECTOR,
    NO_SUBTITLE_SELECTORS,
    findTitleElements,
    isIgnored,
    shouldAllowSubtitle,
    getTextTarget,
    getPrimaryTextNode,
    getSubtitleAnchor,
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
