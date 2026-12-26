'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

// Load extension scripts into globalThis in manifest order
function loadExtensionModules() {
  globalThis.YTT = {};
  delete require.cache[require.resolve('../shared/constants.js')];
  delete require.cache[require.resolve('../shared/cache.js')];
  delete require.cache[require.resolve('../shared/translator.js')];
  delete require.cache[require.resolve('../content/selectors.js')];
  delete require.cache[require.resolve('../content/content.js')];
  require(path.resolve(__dirname, '../shared/constants.js'));
  require(path.resolve(__dirname, '../shared/cache.js'));
  require(path.resolve(__dirname, '../shared/translator.js'));
  require(path.resolve(__dirname, '../content/selectors.js'));
  require(path.resolve(__dirname, '../content/content.js'));
  return globalThis.YTT;
}

function createMemoryStorage(initial = {}) {
  const store = { ...initial };
  return {
    store,
    async get(key) {
      return { [key]: store[key] };
    },
    async set(obj) {
      Object.assign(store, obj);
    },
    async remove(key) {
      delete store[key];
    },
  };
}

describe('TranslationCache', () => {
  it('stores, retrieves, normalizes keys, and persists translations', async () => {
    const { TranslationCache } = loadExtensionModules();
    const storage = createMemoryStorage();
    const cache = new TranslationCache({ storage, saveDebounceMs: 0, maxEntries: 10 });
    await cache.load();

    cache.set('  こんにちは   世界 ', 'Hello World', 'ja');
    await cache.flush();

    const hit = cache.get('こんにちは 世界');
    assert.deepEqual(hit, { translated: 'Hello World', sourceLanguage: 'ja' });
    assert.equal(cache.size(), 1);
    assert.ok(storage.store.ytt_translation_cache['こんにちは 世界']);

    // New cache instance loads persisted data
    const cache2 = new TranslationCache({ storage, saveDebounceMs: 0 });
    await cache2.load();
    assert.deepEqual(cache2.get('こんにちは 世界'), {
      translated: 'Hello World',
      sourceLanguage: 'ja',
    });
  });

  it('evicts least recently used entries when exceeding maxEntries', async () => {
    const { TranslationCache } = loadExtensionModules();
    let clock = 1000;
    const cache = new TranslationCache({
      storage: createMemoryStorage(),
      maxEntries: 2,
      saveDebounceMs: 0,
      now: () => ++clock,
    });
    await cache.load();

    cache.set('one', '1', 'es');
    cache.set('two', '2', 'es');
    // Touch "one" so "two" becomes oldest
    assert.ok(cache.get('one'));
    cache.set('three', '3', 'es');

    assert.equal(cache.size(), 2);
    assert.ok(cache.get('one'));
    assert.equal(cache.get('two'), null);
    assert.ok(cache.get('three'));
  });

  it('expires entries past TTL and keeps skipped English titles in memory only', async () => {
    const { TranslationCache } = loadExtensionModules();
    const storage = createMemoryStorage();
    let clock = 1000;
    const cache = new TranslationCache({
      storage,
      ttlMs: 500,
      saveDebounceMs: 0,
      now: () => clock,
    });
    await cache.load();

    cache.set('hola', 'hello', 'es');
    cache.markSkipped('English video title', 'en');
    await cache.flush();

    assert.equal(cache.isSkipped('English video title'), true);
    assert.equal(storage.store.ytt_translation_cache['English video title'], undefined);

    clock = 2000;
    assert.equal(cache.get('hola'), null);

    await cache.clear();
    assert.equal(cache.size(), 0);
    assert.equal(cache.isSkipped('English video title'), false);
    assert.equal(storage.store.ytt_translation_cache, undefined);
  });
});

describe('TitleTranslator', () => {
  it('handles missing built-in AI APIs gracefully', async () => {
    const { TitleTranslator } = loadExtensionModules();
    const translator = new TitleTranslator({ env: {} });
    const status = await translator.checkAvailability();
    assert.equal(status.apiStatus, 'unavailable');

    const result = await translator.translateTitle('こんにちは');
    assert.equal(result.status, 'unavailable');
    assert.equal(result.translated, 'こんにちは');
  });

  it('skips English and trivial titles without invoking Translator.create', async () => {
    const { TitleTranslator, TranslationCache } = loadExtensionModules();
    let translateCalls = 0;
    const env = {
      LanguageDetector: {
        async availability() {
          return 'available';
        },
        async create() {
          return {
            async detect(text) {
              if (/hello/i.test(text)) return [{ detectedLanguage: 'en', confidence: 0.98 }];
              return [{ detectedLanguage: 'es', confidence: 0.92 }];
            },
          };
        },
      },
      Translator: {
        async availability() {
          return 'available';
        },
        async create() {
          translateCalls += 1;
          return {
            async translate(text) {
              return text === 'Hola mundo' ? 'Hello world' : text;
            },
          };
        },
      },
    };

    const cache = new TranslationCache({ storage: null });
    const translator = new TitleTranslator({ env, cache });

    const trivial = await translator.translateTitle('12345 !!! 🔥');
    assert.equal(trivial.status, 'skipped_trivial');

    const english = await translator.translateTitle('Hello everyone welcome back');
    assert.equal(english.status, 'skipped_english');
    assert.equal(translateCalls, 0);

    const spanish = await translator.translateTitle('Hola mundo');
    assert.equal(spanish.status, 'translated');
    assert.equal(spanish.translated, 'Hello world');
    assert.equal(spanish.sourceLanguage, 'es');
    assert.equal(translateCalls, 1);

    // Second call hits local cache
    const cached = await translator.translateTitle('Hola mundo');
    assert.equal(cached.status, 'translated');
    assert.equal(cached.fromCache, true);
  });

  it('tracks downloadable models without throwing NotAllowedError', async () => {
    const { TitleTranslator } = loadExtensionModules();
    const env = {
      LanguageDetector: {
        async availability() {
          return 'available';
        },
        async create() {
          return {
            async detect() {
              return [{ detectedLanguage: 'ja', confidence: 0.99 }];
            },
          };
        },
      },
      Translator: {
        async availability({ sourceLanguage }) {
          return sourceLanguage === 'ja' ? 'downloadable' : 'unavailable';
        },
        async create() {
          throw new Error('Should not call create() when downloadable in background');
        },
      },
    };

    const translator = new TitleTranslator({ env });
    const res = await translator.translateTitle('日本の料理');
    assert.equal(res.status, 'download_required');
    assert.deepEqual(translator.getStatus().pendingDownloads, ['ja']);
    assert.equal(translator.getStatus().apiStatus, 'download_required');
  });

  it('tracks downloading languages separately from downloadable ones', async () => {
    const { TitleTranslator, POPULAR_LANGUAGES } = loadExtensionModules();
    const codes = POPULAR_LANGUAGES.map((l) => l.code);
    assert.ok(codes.includes('zh'));
    assert.ok(codes.includes('zh-Hant'));
    assert.ok(codes.includes('es'));
    assert.ok(codes.includes('ja'));
    assert.ok(codes.includes('ko'));

    const env = {
      LanguageDetector: {
        async availability() {
          return 'available';
        },
        async create() {
          return {
            async detect() {
              return [{ detectedLanguage: 'zh', confidence: 0.99 }];
            },
          };
        },
      },
      Translator: {
        async availability({ sourceLanguage }) {
          return sourceLanguage === 'zh' ? 'downloading' : 'unavailable';
        },
        async create() {
          throw new Error('Should not call create() while already downloading');
        },
      },
    };

    const translator = new TitleTranslator({ env });
    const res = await translator.translateTitle('满级神厨随机出摊4');
    assert.equal(res.status, 'downloading');
    assert.deepEqual(translator.getStatus().pendingDownloads, []);
    assert.deepEqual(translator.getStatus().downloadingLanguages, ['zh']);
    assert.equal(translator.getStatus().apiStatus, 'downloading');
  });

  it('handles unsupported languages and legacy self.ai API gracefully', async () => {
    const { TitleTranslator } = loadExtensionModules();
    const env = {
      ai: {
        languageDetector: {
          async capabilities() {
            return { available: 'readily' };
          },
          async create() {
            return {
              async detect(text) {
                if (text.includes('გამარჯობა')) return [{ detectedLanguage: 'ka', confidence: 0.95 }];
                return [{ detectedLanguage: 'fr', confidence: 0.95 }];
              },
            };
          },
        },
        translator: {
          async capabilities() {
            return {
              available: 'readily',
              languagePairAvailable(src, tgt) {
                return src === 'fr' && tgt === 'en' ? 'readily' : 'no';
              },
            };
          },
          async create() {
            return {
              async translate() {
                return 'Good morning everyone';
              },
            };
          },
        },
      },
    };

    const translator = new TitleTranslator({ env });
    const ka = await translator.translateTitle('გამარჯობა');
    assert.equal(ka.status, 'unsupported');
    assert.deepEqual(translator.getStatus().unsupportedLanguages, ['ka']);

    const fr = await translator.translateTitle('Bonjour à tous');
    assert.equal(fr.status, 'translated');
    assert.equal(fr.translated, 'Good morning everyone');
  });

  it('deduplicates concurrent requests for identical titles', async () => {
    const { TitleTranslator } = loadExtensionModules();
    let calls = 0;
    const env = {
      LanguageDetector: {
        async availability() {
          return 'available';
        },
        async create() {
          return {
            async detect() {
              return [{ detectedLanguage: 'ko', confidence: 0.99 }];
            },
          };
        },
      },
      Translator: {
        async availability() {
          return 'available';
        },
        async create() {
          return {
            async translate() {
              calls += 1;
              await new Promise((r) => setTimeout(r, 20));
              return 'Korean Cooking Vlog';
            },
          };
        },
      },
    };

    const translator = new TitleTranslator({ env });
    const [a, b, c] = await Promise.all([
      translator.translateTitle('한국 요리 브이로그'),
      translator.translateTitle('한국 요리 브이로그'),
      translator.translateTitle('한국 요리 브이로그'),
    ]);

    assert.equal(calls, 1);
    assert.equal(a.translated, 'Korean Cooking Vlog');
    assert.equal(b.translated, 'Korean Cooking Vlog');
    assert.equal(c.translated, 'Korean Cooking Vlog');
  });

  it('falls back from zh to zh-Hans and surfaces detection errors', async () => {
    const { TitleTranslator } = loadExtensionModules();
    const env = {
      LanguageDetector: {
        async availability() {
          return 'available';
        },
        async create() {
          return {
            async detect() {
              return [{ detectedLanguage: 'zh', confidence: 0.99 }];
            },
          };
        },
      },
      Translator: {
        async availability({ sourceLanguage }) {
          return sourceLanguage === 'zh-Hans' ? 'available' : 'unavailable';
        },
        async create({ sourceLanguage }) {
          assert.equal(sourceLanguage, 'zh-Hans');
          return {
            async translate() {
              return 'Reborn as a Chef';
            },
          };
        },
      },
    };

    const translator = new TitleTranslator({ env });
    const res = await translator.translateTitle('满级神厨随机出摊4');
    assert.equal(res.status, 'translated');
    assert.equal(res.translated, 'Reborn as a Chef');
    assert.equal(res.sourceLanguage, 'zh-Hans');

    const failingEnv = {
      LanguageDetector: {
        async availability() {
          return 'available';
        },
        async create() {
          return {
            async detect() {
              throw new Error('Model crashed');
            },
          };
        },
      },
      Translator: {
        async availability() {
          return 'available';
        },
        async create() {
          return { async translate(t) { return t; } };
        },
      },
    };

    const failingTranslator = new TitleTranslator({ env: failingEnv });
    const errRes = await failingTranslator.translateTitle('满级神厨随机出摊4');
    assert.equal(errRes.status, 'error');
    assert.match(errRes.error, /Model crashed/);
    assert.match(failingTranslator.getStatus().lastError, /Model crashed/);
  });
});

describe('Content controller DOM lifecycle', () => {
  function createFakeNode(tagName, text = '') {
    const attrs = new Map();
    const el = {
      nodeType: 1,
      tagName: tagName.toUpperCase(),
      childNodes: [],
      parentNode: null,
      get parentElement() {
        return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null;
      },
      get nextSibling() {
        if (!this.parentNode) return null;
        const idx = this.parentNode.childNodes.indexOf(this);
        return idx >= 0 && idx + 1 < this.parentNode.childNodes.length
          ? this.parentNode.childNodes[idx + 1]
          : null;
      },
      isConnected: true,
      dataset: {},
      className: '',
      classList: {
        contains(cls) {
          return el.className.split(/\s+/).includes(cls);
        },
      },
      get textContent() {
        return this.childNodes.map((n) => (n.nodeType === 3 ? n.nodeValue : n.textContent)).join('');
      },
      set textContent(val) {
        this.childNodes = val
          ? [{ nodeType: 3, nodeValue: String(val), parentNode: this, parentElement: this }]
          : [];
      },
      appendChild(child) {
        if (child.parentNode) {
          const oldIdx = child.parentNode.childNodes.indexOf(child);
          if (oldIdx >= 0) child.parentNode.childNodes.splice(oldIdx, 1);
        }
        child.parentNode = this;
        child.isConnected = this.isConnected;
        this.childNodes.push(child);
        return child;
      },
      insertBefore(node, ref) {
        if (node.parentNode) {
          const oldIdx = node.parentNode.childNodes.indexOf(node);
          if (oldIdx >= 0) node.parentNode.childNodes.splice(oldIdx, 1);
        }
        node.parentNode = this;
        node.isConnected = this.isConnected;
        if (!ref) {
          this.childNodes.push(node);
        } else {
          const idx = this.childNodes.indexOf(ref);
          if (idx >= 0) this.childNodes.splice(idx, 0, node);
          else this.childNodes.push(node);
        }
        return node;
      },
      removeChild(child) {
        const idx = this.childNodes.indexOf(child);
        if (idx >= 0) {
          this.childNodes.splice(idx, 1);
          child.parentNode = null;
        }
        return child;
      },
      getAttribute(name) {
        return attrs.has(name) ? attrs.get(name) : null;
      },
      setAttribute(name, val) {
        attrs.set(name, String(val));
      },
      removeAttribute(name) {
        attrs.delete(name);
      },
      contains(other) {
        if (other === this) return true;
        return this.childNodes.some((c) => c.nodeType === 1 && c.contains(other));
      },
      matches(selector) {
        return selector.split(',').some((s) => {
          const trimmed = s.trim();
          if (trimmed === '.ytt-original-title') return el.classList.contains('ytt-original-title');
          if (trimmed === '.ytp-videowall-still-info-title') {
            return el.classList.contains('ytp-videowall-still-info-title');
          }
          if (trimmed.includes('#video-title')) return el.getAttribute('id') === 'video-title';
          return false;
        });
      },
      closest(selector) {
        let cur = this;
        while (cur && cur.nodeType === 1) {
          if (cur.matches(selector)) return cur;
          cur = cur.parentElement;
        }
        return null;
      },
      querySelector(selector) {
        if (selector.includes('yt-formatted-string')) {
          return this.childNodes.find((c) => c.nodeType === 1 && c.tagName === 'YT-FORMATTED-STRING') || null;
        }
        return null;
      },
      querySelectorAll(selector) {
        const out = [];
        const walk = (node) => {
          for (const child of node.childNodes) {
            if (child.nodeType !== 1) continue;
            if (child.matches(selector)) out.push(child);
            walk(child);
          }
        };
        walk(this);
        return out;
      },
    };
    if (text) {
      el.textContent = text;
    }
    return el;
  }

  it('translates title, toggles original underneath, restores on disable, and handles recycled DOM', async () => {
    const { createController, TranslationCache } = loadExtensionModules();

    const body = createFakeNode('body');
    const card = createFakeNode('ytd-rich-grid-media');
    const h3 = createFakeNode('h3');
    const titleEl = createFakeNode('a', '猫の動画');
    titleEl.setAttribute('id', 'video-title');
    titleEl.setAttribute('title', '猫の動画');
    h3.appendChild(titleEl);
    card.appendChild(h3);
    body.appendChild(card);

    const fakeDoc = {
      body,
      createElement: (tag) => createFakeNode(tag),
      querySelectorAll: (sel) => body.querySelectorAll(sel),
      addEventListener() {},
      removeEventListener() {},
    };

    const translations = new Map([
      ['猫の動画', 'Cat Video'],
      ['犬の動画', 'Dog Video'],
    ]);

    const fakeTranslator = {
      async checkAvailability() {
        return { apiStatus: 'ready' };
      },
      getStatus() {
        return {
          apiStatus: 'ready',
          hasLanguageDetector: true,
          hasTranslator: true,
          detectorAvailability: 'available',
          pendingDownloads: [],
          unsupportedLanguages: [],
        };
      },
      async translateTitle(text) {
        if (translations.has(text)) {
          return { status: 'translated', text, translated: translations.get(text), sourceLanguage: 'ja' };
        }
        return { status: 'skipped_english', text, translated: text, sourceLanguage: 'en' };
      },
      resetPending() {},
      destroy() {},
    };

    const cache = new TranslationCache({ storage: null });
    const controller = createController({
      document: fakeDoc,
      window: {},
      cache,
      translator: fakeTranslator,
      settings: { enabled: true, showOriginal: true },
    });

    await controller.start();
    controller.scheduleScan(body);
    await controller.flushScanQueue();

    // Title translated, original line shown underneath h3
    assert.equal(titleEl.textContent, 'Cat Video');
    assert.equal(titleEl.getAttribute('title'), 'Cat Video\n(猫の動画)');
    assert.equal(card.querySelectorAll('.ytt-original-title').length, 1);
    assert.equal(card.querySelectorAll('.ytt-original-title')[0].textContent, '猫の動画');

    // Toggle showOriginal off
    await controller.applySettings({ enabled: true, showOriginal: false });
    assert.equal(card.querySelectorAll('.ytt-original-title').length, 0);
    assert.equal(titleEl.textContent, 'Cat Video');

    // Toggle showOriginal back on
    await controller.applySettings({ enabled: true, showOriginal: true });
    assert.equal(card.querySelectorAll('.ytt-original-title').length, 1);

    // YouTube recycles the DOM element with a new title
    titleEl.textContent = '犬の動画';
    controller.scheduleScan(body);
    await controller.flushScanQueue();
    assert.equal(titleEl.textContent, 'Dog Video');
    assert.equal(card.querySelectorAll('.ytt-original-title')[0].textContent, '犬の動画');

    // Disable extension restores original title & removes subtitle
    await controller.applySettings({ enabled: false, showOriginal: true });
    assert.equal(titleEl.textContent, '犬の動画');
    assert.equal(card.querySelectorAll('.ytt-original-title').length, 0);
  });

  it('preserves span.ytAttributedStringHost inside yt-lockup-metadata-view-model and records errors', async () => {
    const { selectors, createController, TranslationCache } = loadExtensionModules();

    const body = createFakeNode('body');
    const meta = createFakeNode('yt-lockup-metadata-view-model');
    const textContainer = createFakeNode('div');
    textContainer.className = 'ytLockupMetadataViewModelTextContainer';
    const h3 = createFakeNode('h3');
    h3.className = 'ytLockupMetadataViewModelHeadingReset';
    const anchor = createFakeNode('a');
    anchor.className = 'ytLockupMetadataViewModelTitle';
    anchor.setAttribute('href', '/watch?v=UmIt_BICiMg');
    const span = createFakeNode('span', '第二季');
    span.className = 'ytAttributedStringHost ytAttributedStringWhiteSpacePreWrap';

    // Extend fake matcher for ytLockupMetadataViewModelTitle and span.ytAttributedStringHost
    const origMatches = anchor.matches;
    anchor.matches = (sel) => sel.includes('.ytLockupMetadataViewModelTitle') || origMatches.call(anchor, sel);
    anchor.querySelector = (sel) => (sel.includes('ytAttributedStringHost') ? span : null);

    anchor.appendChild(span);
    h3.appendChild(anchor);
    textContainer.appendChild(h3);
    meta.appendChild(textContainer);
    body.appendChild(meta);

    assert.equal(selectors.getTextTarget(anchor), span);

    const fakeDoc = {
      body,
      createElement: (tag) => createFakeNode(tag),
      querySelectorAll: (sel) => body.querySelectorAll(sel),
      addEventListener() {},
      removeEventListener() {},
    };

    const fakeTranslator = {
      async checkAvailability() { return { apiStatus: 'ready' }; },
      getStatus() {
        return {
          apiStatus: 'ready',
          hasLanguageDetector: true,
          hasTranslator: true,
          detectorAvailability: 'available',
          pendingDownloads: [],
          unsupportedLanguages: [],
          lastError: '',
        };
      },
      async translateTitle(text) {
        return { status: 'translated', text, translated: 'Season 2', sourceLanguage: 'zh' };
      },
      resetPending() {},
      destroy() {},
    };

    const controller = createController({
      document: fakeDoc,
      window: {},
      cache: new TranslationCache({ storage: null }),
      translator: fakeTranslator,
      settings: { enabled: true, showOriginal: true },
    });

    await controller.start();
    controller.scheduleScan(body);
    await controller.flushScanQueue();

    // Inner span preserved and updated in place
    assert.equal(anchor.childNodes[0], span);
    assert.equal(span.textContent, 'Season 2');
    assert.equal(textContainer.querySelectorAll('.ytt-original-title').length, 1);
    assert.equal(textContainer.querySelectorAll('.ytt-original-title')[0].textContent, '第二季');
    assert.equal(controller.getStatusSnapshot().stats.matched, 1);
    assert.equal(controller.getStatusSnapshot().stats.translated, 1);

    // Error surfacing
    const errController = createController({
      document: fakeDoc,
      window: {},
      cache: new TranslationCache({ storage: null }),
      translator: {
        ...fakeTranslator,
        async translateTitle(text) {
          return { status: 'error', text, translated: text, sourceLanguage: '', error: 'Boom error' };
        },
      },
      settings: { enabled: true, showOriginal: true },
    });
    span.textContent = '第二季';
    await errController.start();
    errController.scheduleScan(body);
    await errController.flushScanQueue();
    const snap = errController.getStatusSnapshot();
    assert.equal(snap.stats.errors, 1);
    assert.equal(snap.stats.lastError, 'Boom error');
  });
});
