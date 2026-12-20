<p align="center">
  <img src="docs/assets/readme-logo.png" alt="Duovocab" width="192">
</p>

<h1 align="center">Duovocab</h1>

<p align="center">
  <a href="https://github.com/ricky-kiva/duovocab/actions/workflows/ci.yml"><img src="https://github.com/ricky-kiva/duovocab/actions/workflows/ci.yml/badge.svg" alt="CI status"></a>
  <a href="https://www.typescriptlang.org/"><img src="https://img.shields.io/badge/TypeScript-5.9-3178C6?logo=typescript&amp;logoColor=white" alt="TypeScript 5.9"></a>
  <a href="https://vite.dev/"><img src="https://img.shields.io/badge/Vite-7.3-646CFF?logo=vite&amp;logoColor=white" alt="Vite 7.3"></a>
  <a href="https://developer.chrome.com/docs/extensions/develop/migrate/what-is-mv3"><img src="https://img.shields.io/badge/Manifest-V3-58CC02" alt="Manifest V3"></a>
  <a href="https://www.google.com/chrome/"><img src="https://img.shields.io/badge/Chrome-Desktop-4285F4?logo=googlechrome&amp;logoColor=white" alt="Chrome Desktop"></a>
  <a href="https://www.mozilla.org/firefox/"><img src="https://img.shields.io/badge/Firefox-140%2B%20%7C%20Android%20142%2B-FF7139?logo=firefoxbrowser&amp;logoColor=white" alt="Firefox Desktop 140+ and Android 142+"></a>
</p>

Cross-platform Manifest V3 browser extension for extracting learned Duolingo vocabulary, romanizing non-Roman scripts, exporting flashcard/spreadsheet files, and syncing with Google Sheets and Anki.

## Supported Platforms

| Browser / Platform | Minimum Version | Notes |
| --- | --- | --- |
| Google Chrome (Desktop) | MV3 | Popup toolbar action, Google Sheets OAuth (`identity`), AnkiConnect desktop sync |
| Mozilla Firefox (Desktop) | `>= 140.0` | `gecko.id: duovocab@duovocab.ext`, Google Sheets OAuth, AnkiConnect desktop sync |
| Mozilla Firefox (Android) | `>= 142.0` | Accessible via popup and `options_ui` tab (`Extensions -> Duovocab -> Settings`); uses tab-based Google OAuth fallback; AnkiConnect auto-sync is omitted in favor of manual `.apkg` export |

**Out of scope (V1):** Opera, iOS Safari, direct AnkiWeb cloud login, non-Korean Simplify Romanization, and bundled audio/TTS in `.apkg` exports.

## Features

- **Session-Based Extraction:** Reads enrolled courses and learned lexemes from the active logged-in `duolingo.com` session using `350–750ms` randomized pagination jitter, exponential backoff on `429`/`5xx`, a DOM fallback on `/practice-hub/words`, and serialized course switch-and-restore for inactive courses ([ADR 0001](docs/adr/0001-duolingo-course-switch-restore.md)).
- **Romanization & Korean Simplification:** Generates romanization for non-Roman scripts (`hangul-romanization`, `wanakana`, `pinyin-pro`, `transliteration`) with toggles to disable romanization or enable Korean vowel simplification (`ㅓ→ô`, `ㅕ→yô`, `ㅡ→ē`, `ㅐ→ê`, `ㅒ→yê`, `ㅙ→wê`, word-final `ㅢ→e`, word-medial `ㅢ→ēi`). Changes apply on the next **Sanitize** or **Sync**.
- **Exports:** Generates **CSV**, **XLSX**, **APKG** (`sql.js` + `jszip` with local `assets/sql-wasm.wasm`), and **TSV** (hidden by default; visibility and ordering configurable in **Settings**).
- **Google Sheets Sync & Management (`SHEETS` tab):** Uses a native spreadsheet at Drive path `Duovocab/Duovocab` with standardized course sheet tabs (e.g., `EN -> KO`), custom tags with a protected read-only `duo` tag sorted first, ascending/descending range-based bulk tag assignment and removal (row `2+`), **Sanitize**, **Fill Romanization** (non-Roman courses only), and `.csv`/`.tsv`/`.xlsx`/`.xls` **Import** with `.csv` and `.xlsx` templates.
- **Incremental Sync & Precedence:** Incremental sync (new words only) applies to Duolingo-origin words while connected Google Sheets edits are always checked. For Duolingo entries, **Word** and **Translation** always come from Duolingo, **Romanization** preserves explicitly customized spreadsheet values, and **Tags** come from the spreadsheet. Use **Also export non-Duolingo words** to include or exclude manually added sheet entries.
- **Anki Integration (Desktop):** Connects to AnkiConnect (`http://127.0.0.1:8765`), organizes notes into per-language decks (`<Language> [<Deck Title>]`, e.g., `Korean [Duovocab]`), uses **Basic (and reversed card)**, and places romanization below the target word inside `<summary style="font-size: 0.8em;">`.
- **Popup-Close Resilience:** Sync, sanitize, and Google OAuth run in the background worker so closing the popup does not interrupt in-flight operations.

## Quick Start

1. Clone the repository and install dependencies:
   ```bash
   git clone https://github.com/ricky-kiva/duovocab.git
   cd duovocab
   npm ci
   ```
2. Build the extension into `dist/`:
   ```bash
   npm run build
   ```
3. Load the unpacked extension:
   - **Chrome Desktop:** Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select `dist/`.
   - **Firefox Desktop:** Run `npx web-ext run --source-dir dist` (or load `dist/manifest.json` from `about:debugging`).
   - **Firefox Android:** Run `npx web-ext run --target=firefox-android --source-dir dist` with USB debugging enabled.

No `.env` file is required to build; the public Google OAuth Client ID is configured in [src/models/settings.ts](src/models/settings.ts).

## Commands

| Command | Description |
| --- | --- |
| `npm run build` | Build popup, content script, and background worker into `dist/` |
| `npm run dev` | Rebuild popup in watch mode (`vite build --watch`) |
| `npm test` | Run unit, integration, performance, and BDD tests with Vitest |
| `npm run test:bdd` | Run Gherkin BDD feature suites (`tests/bdd`) |
| `npm run test:e2e` | Run Chromium MV3 Playwright E2E tests (`tests/e2e/extension.spec.ts`) |
| `npm run typecheck` | Run strict TypeScript check (`tsc --noEmit`) |
| `npm run lint` | Run ESLint across the repository |
| `npm run lint:ext` | Validate `dist/` with `web-ext lint` |
| `npm run verify:archive` | Build `.zip` via `web-ext build` and verify contents, version, PNG dimensions, and secret exclusions |

## Architecture

Layered TypeScript architecture separating external I/O, pure business logic, orchestration, and UI:

```text
src/
├── models/        # Domain types, schemas, constants (vocab, settings, sync)
├── repositories/  # External I/O (Duolingo API/DOM, storage, Google Drive/Sheets, AnkiConnect)
├── services/      # Pure logic (romanize, sync, spreadsheet, anki-card, export)
├── controllers/   # UI & background orchestration + single-flight job state
├── ui/            # Popup HTML/CSS, flag components, Home/Sheets/Settings views
└── content/       # Same-origin Duolingo page bridge
```

- **Architecture decisions:** [ADR 0001 — Automatic Duolingo Course Switch-and-Restore](docs/adr/0001-duolingo-course-switch-restore.md)
- **Design system:** [DESIGN.md](DESIGN.md)
- **Specifications:** [specs/mission.md](specs/mission.md), [specs/tech-stack.md](specs/tech-stack.md), [specs/roadmap.md](specs/roadmap.md)
- **Release checklist:** [docs/RELEASE_CHECKLIST.md](docs/RELEASE_CHECKLIST.md)

> **Note:** Several historical lines in `specs/mission.md`, `specs/tech-stack.md`, and `docs/RELEASE_CHECKLIST.md` predate recent merges (such as Firefox Android AnkiConnectDroid removal and PR `#58–#66`). Treat the source code and `package.json` / `manifest.json` as authoritative.

## CI & Releases

- **CI** ([.github/workflows/ci.yml](.github/workflows/ci.yml)): Runs on pushes and pull requests to `main` (skipping docs/markdown changes). Executes `quality` (`lint`, `typecheck`, `test`, `build`, `lint:ext`, `verify:archive`, `npm audit --omit=dev --audit-level=high`) and `e2e` (Playwright Chromium MV3).
- **Releases** ([.github/workflows/release.yml](.github/workflows/release.yml)): Triggered on `v*` tags. Verifies the tag matches `package.json` and `manifest.json`, runs all quality gates, packages the `.zip` and `SHA256SUMS.txt`, and publishes a GitHub Release (marked prerelease when the tag contains `-`).

## Security & Privacy

- Minimal MV3 permissions: `storage`, `identity`, `tabs`, `cookies`, `declarativeNetRequestWithHostAccess`.
- Host permissions restricted to `duolingo.com`, `googleapis.com`, `sheets.googleapis.com`, and `http://127.0.0.1:8765/*`.
- Strict extension CSP (`script-src 'self' 'wasm-unsafe-eval'; object-src 'self';`) with bundled local `assets/sql-wasm.wasm`.
- Firefox `data_collection_permissions.required` is `["none"]`; Duolingo passwords and OAuth client secrets are never stored or committed.
- HTML-escaped Anki card fields and safe HTTPS URL checks for spreadsheet links.

## Contributing

1. Open an issue describing the intended work.
2. Create a dedicated branch from `main` (e.g., `feat/...`, `fix/...`, `docs/...`).
3. Implement changes with focused commits (`<type>: <short description>`) and add/update tests as needed.
4. Run `npm run lint`, `npm run typecheck`, `npm test`, and `npm run build` before opening a Pull Request linked to the issue.
5. Follow the full project guidelines in [AGENTS.md](AGENTS.md).
