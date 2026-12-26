# YouTube Title Translator

A lightweight **Manifest V3** Chrome extension that automatically translates non-English YouTube video titles into English using Chrome's built-in on-device **Translator** and **Language Detector** APIs.

No paid APIs, no API keys, and no backend server — everything runs locally in your browser.

## Features

- **Wide YouTube coverage**: Translates video titles across channel pages, playlists (including the watch-page playlist queue), search results, home/sidebar recommendations, Shorts shelves, endscreen recommendations, watch pages, and mobile YouTube (`m.youtube.com`). Supports both classic Polymer renderers and modern `yt-lockup-view-model` elements.
- **On-device Chrome AI**: Uses Chrome's built-in `LanguageDetector` and `Translator` APIs (with fallback support for earlier `self.ai` namespaces).
- **Dynamic content support**: Uses `MutationObserver` and YouTube SPA navigation events (`yt-navigate-finish`, `yt-page-data-updated`) to translate newly loaded titles while handling DOM recycling cleanly.
- **Local caching**: Caches translations in `chrome.storage.local` with LRU eviction (up to 2,000 entries, 30-day TTL) and debounced writes. Already-English titles are cached in memory for the session to avoid redundant detection calls.
- **English-skipping**: Skips empty/numeric/emoji-only titles and titles already detected as English.
- **Preserves YouTube layout**: Mutates title text nodes in place, keeps YouTube's typography and line clamping intact, and updates matching `title` attributes on hover.
- **Controls & original titles**: Popup includes toggles to enable/disable translation (cleanly restoring original titles when disabled) and to show or hide the original title underneath each translated title.
- **Graceful fallback & model setup**: Handles unsupported languages, missing APIs, and Chrome's user-gesture requirement for one-time model downloads via buttons directly inside the extension popup.

## Requirements

- **Google Chrome 138+ on desktop** (Windows, macOS, Linux, or ChromeOS) with support for the built-in [Translator API](https://developer.chrome.com/docs/ai/translator-api) and [Language Detector API](https://developer.chrome.com/docs/ai/language-detector-api).
- Local disk space for Chrome's on-device language detection and translation packs (downloaded once by Chrome on demand).

> **Note:** On older Chrome versions or browsers without these built-in APIs, the extension fails gracefully without breaking YouTube and reports the unavailable status in the popup.

## Installation (Unpacked Extension)

1. Clone or download this repository:
   ```bash
   git clone https://github.com/sangambartaula/YouTubeTitleTranslator.git
   ```
2. Open Google Chrome and navigate to:
   ```text
   chrome://extensions
   ```
3. Turn on **Developer mode** using the toggle in the top-right corner.
4. Click **Load unpacked**.
5. Select the `YouTubeTitleTranslator` folder (the directory containing `manifest.json`).
6. Open [YouTube](https://www.youtube.com) — non-English video titles will be translated automatically.
7. *(Optional)* Click the puzzle-piece Extensions icon in Chrome's toolbar and pin **YouTube Title Translator** for quick access to the toggles, cache controls, and status panel.

## First-Time Model Download (One-Click Popular Languages)

Chrome requires a user gesture before downloading on-device language models — extensions cannot silently download them in the background.

On install, YouTube Title Translator automatically opens a **Language Pack Setup** page (`setup/setup.html`), also accessible anytime from the popup via **Manage language packs**. From there, you can download the **Language Detector** plus popular languages (Simplified & Traditional Chinese, Spanish, Japanese, Korean, French, German, Portuguese, Hindi, Russian, Arabic, Italian, Vietnamese, Thai, Indonesian, Turkish, Polish, Dutch) in one click.

> English (`en`) is the target language, so it does not require a separate translation pack — it is detected automatically by the Language Detector.

Once downloaded, packs remain saved permanently in your Chrome profile and are shared across all YouTube tabs. You can inspect or manage them anytime at `chrome://on-device-translation-internals`.

## Controls

Open the extension popup to:

- **Translate titles** — Enable or disable automatic translation. Disabling immediately restores original titles and removes injected subtitle lines.
- **Show original underneath** — Display the original non-English title in muted text beneath each translation.
- **Re-scan page** — Re-check titles on the current YouTube tab (useful after downloading a new language pack).
- **Clear cache** — Clear locally cached translations and re-translate the current page.

## Privacy & Permissions

- Only requests the `storage` permission to save your toggle preferences and local translation cache.
- Runs only on `https://www.youtube.com/*` and `https://m.youtube.com/*`.
- Sends zero network requests to third-party servers.

## Project Structure

```text
YouTubeTitleTranslator/
├── manifest.json            # Manifest V3 configuration
├── background.js            # Opens one-time language pack setup on install
├── icons/                   # Extension icons (16, 48, 128)
├── shared/
│   ├── constants.js         # Defaults, popular languages, keys & message types
│   ├── cache.js             # Bounded LRU local translation cache
│   └── translator.js        # Chrome Translator & LanguageDetector wrapper
├── content/
│   ├── selectors.js         # YouTube DOM selectors & text-target helpers
│   ├── styles.css           # Subtle styling for original titles underneath
│   └── content.js           # MutationObserver, SPA navigation & DOM updates
├── popup/
│   ├── popup.html           # Extension popup markup
│   ├── popup.css            # Light/dark aware popup styles
│   └── popup.js             # Toggles, status, stats & quick actions
├── setup/
│   ├── setup.html           # One-time popular language pack installer
│   ├── setup.css            # Light/dark aware setup page styles
│   └── setup.js             # Batch availability checks & downloads
└── tests/
    └── extension.test.js    # Dependency-free Node.js unit tests
```

## Running Tests

Requires Node.js 20+ (zero npm dependencies):

```bash
node --test tests/extension.test.js
```

## Troubleshooting

- **Popup says "Unavailable"**: Verify you are on Chrome 138+ desktop, check `chrome://on-device-translation-internals`, and refresh the YouTube tab.
- **Some titles aren't translated**: Rare or unsupported language pairs are listed in the popup under *Unsupported on this device*. Very short ambiguous titles (e.g., acronyms, brand names, proper nouns) may be skipped to avoid inaccurate translations.
- **After updating the extension**: Go to `chrome://extensions`, click the refresh icon on **YouTube Title Translator**, and reload any open YouTube tabs.

## License

MIT
