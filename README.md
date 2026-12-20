<p align="center">
  <img src="docs/assets/readme-logo.png" alt="Duovocab" width="192">
</p>

<h1 align="center">Duovocab</h1>

<p align="center">
  <a href="https://github.com/ricky-kiva/duovocab/actions/workflows/ci.yml"><img src="https://github.com/ricky-kiva/duovocab/actions/workflows/ci.yml/badge.svg" alt="CI status"></a>
  <a href="https://www.typescriptlang.org/"><img src="https://img.shields.io/badge/-5.9-3178C6?logo=typescript&amp;logoColor=white" alt="TypeScript 5.9"></a>
  <a href="https://vite.dev/"><img src="https://img.shields.io/badge/7.3-646CFF?logo=vite&amp;logoColor=white" alt="Vite 7.3"></a>
  <a href="https://developer.chrome.com/docs/extensions/develop/migrate/what-is-mv3"><img src="https://img.shields.io/badge/Manifest-V3-58CC02" alt="Manifest V3"></a>
  <a href="https://www.google.com/chrome/"><img src="https://img.shields.io/badge/107%2B-4285F4?logo=googlechrome&amp;logoColor=white" alt="Chrome 107+"></a>
  <a href="https://www.mozilla.org/firefox/"><img src="https://img.shields.io/badge/140%2B-FF7139?logo=firefoxbrowser&amp;logoColor=white" alt="Firefox Desktop 140+"></a>
  <a href="https://www.mozilla.org/firefox/"><img src="https://img.shields.io/badge/Android%20142%2B-7542E5?logo=firefoxbrowser&amp;logoColor=white" alt="Firefox Android 142+"></a>
</p>

Browser extension to export your learned Duolingo words to Anki, Google Sheets, CSV, XLSX, APKG, or TSV, with optional romanization for non-Roman scripts.

## Features
- **Duolingo Extraction:** Extracts words from your logged-in Duolingo account.
- **Exports:** Supports **CSV**, **XLSX**, **APKG**, and **TSV**. TSV is hidden by default; customize export order and visibility in **Settings**.
- **Romanization:** Automatically added for non-Roman languages and can be disabled in **Settings**. Korean **Simplify Romanization** makes certain vowel combinations easier to read. Changes apply the next time you click **Sanitize** or **Sync**.
- **Google Sheets (`SHEETS` tab):** Stores each course in a separate tab in your Google Drive.
  - Keeps Duolingo words clearly identified with a `duo` tag.
  - Add or remove tags from multiple words at once.
  - **Sanitize** removes incomplete or outdated entries, updates romanization, and organizes the list.
  - **Fill Romanization** is available for non-Roman languages.
  - Import CSV, TSV, XLSX, and XLS files using the provided CSV or XLSX templates.
- **Sync & Field Priority:** Each sync adds only new words from Duolingo and also applies your latest Google Sheets changes. Words and translations come from Duolingo, while tags and customized romanization come from Google Sheets. Enable **Also export non-Duolingo words** to include manually added entries.
- **Anki (Desktop):** Sends words to Anki using one deck per language, with standard and reversed cards. Romanization appears below the word when available.
- **Runs in Background:** Syncing, cleaning your word list, and Google sign-in continue even after closing the popup.

## Screenshots

| Home Tab | Sheets Tab | Settings Tab |
| :---: | :---: | :---: |
| ![Home Tab](docs/assets/screenshots/home-tab.jpg) | ![Sheets Tab](docs/assets/screenshots/sheets-tab.jpg) | ![Settings Tab](docs/assets/screenshots/settings-tab.jpg) |

| Google Sheet Entries Preview | Anki Deck Entries Preview |
| :---: | :---: |
| ![Google Sheet Entries Preview](docs/assets/screenshots/google-sheet-preview.jpg) | ![Anki Deck Entries Preview](docs/assets/screenshots/anki-deck-preview.jpg) |

## Supported Platforms

| Browser | Minimum Version | Notes |
| --- | --- | --- |
| Google Chrome (Desktop) | `>= 107`\* | Google Sheets and AnkiConnect desktop sync |
| Mozilla Firefox (Desktop) | `>= 140.0` | Google Sheets and AnkiConnect desktop sync |
| Mozilla Firefox (Android) | `>= 142.0` | Popup and `Extensions -> Duovocab -> Settings`; manual `.apkg` export only (no AnkiConnect sync) |

\*Not pinned in `manifest.json`; reflects the build target.

## Quick Start

1. Clone and install:
   ```bash
   git clone https://github.com/ricky-kiva/duovocab.git
   cd duovocab
   npm ci
   ```
2. Build into `dist/`:
   ```bash
   npm run build
   ```
3. Load the extension:
   - **Chrome Desktop:** `chrome://extensions` → **Developer mode** → **Load unpacked** → select `dist/`.
   - **Firefox Desktop:** `npx web-ext run --source-dir dist` (or load `dist/manifest.json` in `about:debugging`).
   - **Firefox Android:** `npx web-ext run --target=firefox-android --source-dir dist` with USB debugging enabled.

## Commands

| Command | Purpose |
| --- | --- |
| `npm run build` | Build the extension into `dist/` |
| `npm run dev` | Watch-rebuild the popup |
| `npm test` | Run unit, integration, performance, and BDD tests |
| `npm run test:bdd` | Run BDD tests |
| `npm run test:e2e` | Run Chromium E2E tests |
| `npm run typecheck` | Type-check TypeScript |
| `npm run lint` | Run ESLint |
| `npm run lint:ext` | Lint `dist/` with `web-ext` |
| `npm run verify:archive` | Build `.zip` and verify contents, version, icons, and secrets |

## Architecture

Layered TypeScript layout separating I/O, logic, orchestration, and UI:

```text
src/
├── models/        # Types, schemas, constants
├── repositories/  # Duolingo, storage, Google Drive/Sheets, AnkiConnect
├── services/      # Romanization, sync, sheets, Anki cards, exports
├── controllers/   # UI and background orchestration
├── ui/            # Popup HTML/CSS, flags, Home/Sheets/Settings views
└── content/       # Duolingo page bridge
```

## Privacy & Security

- Only accesses Duolingo, Google Drive/Sheets, and local AnkiConnect.
- Collects no user data and stores no Duolingo passwords or OAuth secrets.

## Contributing

1. Create an issue.
2. Branch from `main` (`feat/...`, `fix/...`, `docs/...`).
3. Commit as `<type>: <summary>`, add or update tests, and run `lint`, `typecheck`, `test`, and `build`.
4. Open a PR linked to the issue.

© 2026 Ricky Fadel M. All rights reserved.
