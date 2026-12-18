# Requirements: Phase 1 — Foundation, Scaffold & Domain Contracts

Source specs: [mission.md](../mission.md), [tech-stack.md](../tech-stack.md), [roadmap.md](../roadmap.md)

## 1. Scope

Phase 1 locks the project build/test toolchain, dual-browser Manifest V3 configuration, frozen domain contracts (`src/models/*`), and `browser.storage.local` persistence (`src/repositories/storage.repo.ts`) so Phase 2 workers can execute in parallel without interface drift or merge conflicts.

- **In Scope**:
  - Task 1.1: TypeScript, Vite (popup + IIFE content/background bundles), Vitest, ESLint flat config, dual-browser `manifest.json`, and extension icons (`public/icons/*`).
  - Task 1.2: Domain models (`vocab.ts`, `settings.ts`, `sync.ts`), runtime message types, deterministic helpers (`normalizeWordKey`, `deduplicateLexemes`, `computeEntryContentHash`, `detectPlatform`), and `StorageRepository` with unit tests.
- **Out of Scope**:
  - External API I/O (`duolingo.repo`, `sheets.repo`, `anki.repo`), business logic services, and UI views/controllers (Phases 2–3).

## 2. Architectural & Product Decisions

1. **Layered Architecture & Strict Typing**:
   - Separate `models/`, `repositories/`, `services/`, `controllers/`, `ui/`, and `content/`.
   - TypeScript (`~5.9.3`, `<6.1.0` for `typescript-eslint` compatibility) runs with `strict: true`, `noImplicitAny: true`, `noUncheckedIndexedAccess: true`, `noEmit: true`.
   - ESLint enforces `@typescript-eslint/no-explicit-any: "error"` and unused-vars checks across `src/` and `tests/`.
2. **Multi-Entry Vite Build for MV3 Compatibility**:
   - `vite.config.ts` builds `src/ui/popup.html` into `dist/popup.html` and copies `manifest.json`, `node_modules/sql.js/dist/sql-wasm.wasm` (`dist/assets/sql-wasm.wasm`), and `public/icons/*` (`dist/icons/*`).
   - `vite.content.config.ts` and `vite.background.config.ts` output self-contained IIFE bundles (`dist/content.js` and `dist/background.js`) with zero top-level ES module `import` statements, ensuring classic MV3 `content_scripts` and dual-browser `background` compatibility.
3. **Dual-Browser Manifest V3 (Chrome Desktop + Firefox Desktop/Android)**:
   - `background` declares both `"service_worker": "background.js"` (Chrome) and `"scripts": ["background.js"]` (Firefox).
   - `browser_specific_settings.gecko` (`id`, `strict_min_version: "140.0"`, `data_collection_permissions.required: ["none"]`) and `gecko_android` (`strict_min_version: "142.0"`).
   - Permissions limited to `storage`, `identity`, `tabs`, `cookies`; host permissions limited to `https://www.duolingo.com/*`, `https://www.googleapis.com/*`, `https://sheets.googleapis.com/*`, `http://127.0.0.1:8765/*`.
   - `content_security_policy.extension_pages`: `"script-src 'self' 'wasm-unsafe-eval'; object-src 'self';"` to permit `sql.js` WASM without unsafe web-accessible `<all_urls>` exposure.
4. **Frozen Domain Contracts**:
   - `VocabEntry` encodes `id` (`normalizeWordKey(word)`), `source: 'duolingo' | 'manual'`, `romanizationCustomized`, `tags` (with `'duo'` at index `0` for Duolingo entries), and `contentHash`.
   - `AppSettings` encodes `simplifyRomanization` (`false`), `disableRomanization` (`false`), `ankiDeckTitle` (`'Duovocab'`), `exportOptions` (`apkg`, `csv`, `xlsx` visible; `tsv` hidden by default), `hideHomeConnections` (`false`), `includeNonDuolingoWords` (`true`), selected course fields, and optional user-configured `googleClientId`.
   - `CourseSyncCache` stores per-course (`${fromLanguage}->${learningLanguage}`) `knownDuolingoKeys`, `customRomanizedKeys`, `syncedNoteHashes`, and `syncedNoteIds`.
   - `BackgroundRequest` defines the frozen Popup ↔ Background message union (`DUOVOCAB_GOOGLE_AUTH`, `DUOVOCAB_CHECK_DUOLINGO_AUTH`, `DUOVOCAB_FETCH_DUOLINGO`).

## 3. Invariants

- **Credential Safety**: Never store Duolingo passwords, OAuth `client_secret`, or `.env` files in repo or `StorageRepository`.
- **Defensive Storage Merging**: `getSettings()` and `getConnectionState()` merge stored partial/corrupt data with `DEFAULT_APP_SETTINGS` / `DEFAULT_CONNECTION_STATE` without throwing; `exportOptions` preserves all 4 formats (`apkg`, `csv`, `xlsx`, `tsv`).
- **Token-Only Reset**: `clearGoogleTokenOnly()` clears only `googleAccessToken` and `googleTokenExpiresAt`, preserving `googleSpreadsheetId`, `googleSpreadsheetUrl`, `googleSheetTabs`, and `googleSheetsConnected` state as needed for token refresh vs full disconnect (`clearGoogleConnection()`).
- **Deterministic Keys & Hashing**: `normalizeWordKey` applies `word.trim().normalize('NFC').toLowerCase()`; `deduplicateLexemes` merges distinct non-empty translations in first-seen order; `computeEntryContentHash` produces a fast deterministic hash of `word|translation|romanization|tags`.
- **No Remote Font Imports**: MV3 CSP prohibits remote style/font fetches; UI relies on local/system rounded fallbacks.
