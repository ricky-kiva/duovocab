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
| Google Chrome (Desktop) | `>= 107`\* | Google Sheets sync and AnkiConnect desktop sync |
| Mozilla Firefox (Desktop) | `>= 140.0` | Google Sheets sync and AnkiConnect desktop sync |
| Mozilla Firefox (Android) | `>= 142.0` | Popup and `Extensions -> Duovocab -> Settings`; tab-based Google sign-in; manual `.apkg` export only (no AnkiConnect auto-sync) |

\*Based on Vite 7's default build target (`manifest.json` does not set `minimum_chrome_version`).

**Not included in V1:** Opera, iOS Safari, AnkiWeb login, non-Korean Simplify Romanization, and audio in `.apkg` files.

## Features

- **Duolingo Extraction:** Uses your logged-in `duolingo.com` session with `350–750ms` request jitter, retry backoff on `429`/`5xx`, a fallback on `/practice-hub/words`, and automatic course switch-and-restore for inactive courses ([ADR 0001](docs/adr/0001-duolingo-course-switch-restore.md)).
- **Romanization:** Added only for non-Roman scripts and can be turned off in **Settings**. Korean **Simplify Romanization** converts `ㅓ→ô`, `ㅕ→yô`, `ㅡ→ē`, `ㅐ→ê`, `ㅒ→yê`, `ㅙ→wê`, word-final `ㅢ→e`, and word-medial `ㅢ→ēi`. Changes apply on the next **Sanitize** or **Sync**.
- **Exports:** **CSV**, **XLSX**, **APKG**, and **TSV** (**TSV** is hidden by default; visibility and order are customizable in **Settings**).
- **Google Sheets (`SHEETS` tab):** Stores data at Drive `Duovocab/Duovocab` with one sheet per course (e.g., `EN -> KO`). Supports:
  - Read-only `duo` tag sorted first and kept at the top of the sheet.
  - Bulk add/remove tags by ascending or descending range (index starts at row `2`).
  - **Sanitize** (removes incomplete rows and stale `duo` entries, updates romanization, re-sorts).
  - **Fill Romanization** (shown only for non-Roman courses).
  - **Import** (`.csv`, `.tsv`, `.xlsx`, `.xls`) with `.csv` and `.xlsx` templates.
- **Sync & Field Priority:** Incremental sync (new words only) applies to Duolingo words; connected Google Sheets edits are always synced. For Duolingo words, Duolingo owns **Word** and **Translation**, while Sheets owns **Tags** and customized **Romanization**. Toggle **Also export non-Duolingo words** to include manual rows.
- **Anki (Desktop):** Uses AnkiConnect (`http://127.0.0.1:8765`), creates one deck per language (`<Language> [<Deck Title>]`, e.g., `Korean [Duovocab]`), uses **Basic (and reversed card)**, and puts romanization in `<summary style="font-size: 0.8em;">` on the back.
- **Runs in Background:** Sync, sanitize, and Google sign-in continue even if you close the popup.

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
| `npm run build` | Build popup, content script, and background worker into `dist/` |
| `npm run dev` | Watch-rebuild the popup |
| `npm test` | Run unit, integration, performance, and BDD tests |
| `npm run test:bdd` | Run Gherkin BDD tests (`tests/bdd`) |
| `npm run test:e2e` | Run Chromium MV3 Playwright tests (`tests/e2e/extension.spec.ts`) |
| `npm run typecheck` | Run TypeScript check (`tsc --noEmit`) |
| `npm run lint` | Run ESLint |
| `npm run lint:ext` | Run `web-ext lint` on `dist/` |
| `npm run verify:archive` | Build `.zip` and check contents, version, icon dimensions, and secrets |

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

> Some lines in `specs/mission.md`, `specs/tech-stack.md`, and `docs/RELEASE_CHECKLIST.md` predate recent merges (e.g., Firefox Android AnkiConnectDroid removal, PR `#58–#66`). Treat source code, `package.json`, and `manifest.json` as authoritative.

## CI & Releases

- **CI** ([ci.yml](.github/workflows/ci.yml)): Runs `lint`, `typecheck`, `test`, `build`, `lint:ext`, `verify:archive`, `npm audit --omit=dev --audit-level=high`, and Chromium `e2e` on pushes/PRs to `main` (skips docs/markdown changes).
- **Releases** ([release.yml](.github/workflows/release.yml)): On `v*` tags, checks version parity (`package.json` and `manifest.json`), runs quality checks, and publishes the `.zip` and `SHA256SUMS.txt` to GitHub Releases (prerelease if the tag contains `-`).

## Security & Privacy

- Permissions: `storage`, `identity`, `tabs`, `cookies`, `declarativeNetRequestWithHostAccess`.
- Hosts: `duolingo.com`, `googleapis.com`, `sheets.googleapis.com`, `http://127.0.0.1:8765/*`.
- Local `assets/sql-wasm.wasm` under `script-src 'self' 'wasm-unsafe-eval'; object-src 'self';`.
- `data_collection_permissions.required: ["none"]`; no Duolingo passwords or OAuth secrets stored or committed.
- Escapes HTML in Anki cards and enforces safe HTTPS URLs on sheet links.

## Contributing

1. Create an issue for the change.
2. Branch from `main` (`feat/...`, `fix/...`, `docs/...`).
3. Commit with `<type>: <short description>`, add/update tests, and run `lint`, `typecheck`, `test`, and `build`.
4. Open a PR linked to the issue. See [AGENTS.md](AGENTS.md) for full workflow rules.
