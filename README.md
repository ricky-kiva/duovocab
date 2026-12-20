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

Browser extension to export your learned Duolingo words to Anki, Google Sheets, CSV, XLSX, or TSV, with optional romanization for non-Roman scripts.

## Supported Platforms

| Browser | Minimum Version | Notes |
| --- | --- | --- |
| Google Chrome (Desktop) | `>= 107`\* | Google Sheets and AnkiConnect desktop sync |
| Mozilla Firefox (Desktop) | `>= 140.0` | Google Sheets and AnkiConnect desktop sync |
| Mozilla Firefox (Android) | `>= 142.0` | Popup and `Extensions -> Duovocab -> Settings`; manual `.apkg` export only (no AnkiConnect sync) |

\*Not pinned in `manifest.json`; reflects the build target.

**Not included in V1:** Opera, iOS Safari, AnkiWeb login, non-Korean Simplify Romanization, and audio in `.apkg` files.

## Features

- **Duolingo Extraction:** Uses your logged-in Duolingo session, adds delays and retries to avoid rate limits, falls back to the Practice Hub Words page if needed, and switches back automatically after reading inactive courses ([ADR 0001](docs/adr/0001-duolingo-course-switch-restore.md)).
- **Romanization:** Added only for non-Roman scripts and can be turned off in **Settings**. Korean **Simplify Romanization** converts `ㅓ→ô`, `ㅕ→yô`, `ㅡ→ē`, `ㅐ→ê`, `ㅒ→yê`, `ㅙ→wê`, word-final `ㅢ→e`, and word-medial `ㅢ→ēi`. Changes apply on the next **Sanitize** or **Sync**.
- **Exports:** **CSV**, **XLSX**, **APKG**, and **TSV** (**TSV** is hidden by default; customize order and visibility in **Settings**).
- **Google Sheets (`SHEETS` tab):** Uses `Duovocab/Duovocab` on Google Drive with one tab per course (e.g., `EN -> KO`):
  - Keeps the read-only `duo` tag first and at the top of the sheet.
  - Bulk add/remove tags by range (ascending or descending, starting at row `2`).
  - **Sanitize** removes incomplete rows and outdated `duo` entries, updates romanization, and re-sorts.
  - **Fill Romanization** appears only for non-Roman courses.
  - **Import** supports `.csv`, `.tsv`, `.xlsx`, and `.xls` with `.csv` and `.xlsx` templates.
- **Sync & Field Priority:** Incremental sync (new words only) applies to Duolingo words; connected Google Sheets edits always sync. For Duolingo words, Duolingo owns **Word** and **Translation**, while Sheets owns **Tags** and customized **Romanization**. Turn on **Also export non-Duolingo words** to include manual rows.
- **Anki (Desktop):** Syncs through AnkiConnect into one deck per language (`<Language> [<Deck Title>]`, e.g., `Korean [Duovocab]`) using **Basic (and reversed card)**, with smaller romanization below the word on the back.
- **Runs in Background:** Sync, sanitize, and Google sign-in continue if you close the popup.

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

No `.env` file is needed; the public Google OAuth Client ID is in [src/models/settings.ts](src/models/settings.ts).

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

- **ADRs:** [ADR 0001 — Course Switch-and-Restore](docs/adr/0001-duolingo-course-switch-restore.md)
- **Design:** [DESIGN.md](DESIGN.md)
- **Specs:** [mission.md](specs/mission.md), [tech-stack.md](specs/tech-stack.md), [roadmap.md](specs/roadmap.md)
- **Release checklist:** [docs/RELEASE_CHECKLIST.md](docs/RELEASE_CHECKLIST.md)

> Some older docs may lag behind recent merges; treat the code, `package.json`, and `manifest.json` as authoritative.

## CI & Releases

- **CI** ([ci.yml](.github/workflows/ci.yml)): Checks pushes and PRs to `main` (skips docs-only changes).
- **Releases** ([release.yml](.github/workflows/release.yml)): Publishes tagged `v*` builds to GitHub Releases after version and quality checks pass.

## Privacy & Security

- Only accesses Duolingo, Google Drive/Sheets, and local AnkiConnect.
- Collects no user data and stores no Duolingo passwords or OAuth secrets.
- Escapes card text in Anki and restricts sheet links to HTTPS.

## Contributing

1. Create an issue.
2. Branch from `main` (`feat/...`, `fix/...`, `docs/...`).
3. Commit as `<type>: <summary>`, add or update tests, and run `lint`, `typecheck`, `test`, and `build`.
4. Open a PR linked to the issue. See [AGENTS.md](AGENTS.md) for full workflow rules.
