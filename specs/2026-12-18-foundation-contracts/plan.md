# Implementation Plan: Phase 1 — Foundation, Scaffold & Domain Contracts

Source specs: [requirements.md](./requirements.md), [mission.md](../mission.md), [tech-stack.md](../tech-stack.md), [roadmap.md](../roadmap.md)  
Tracker: GitHub Issues & PRs per `AGENTS.md` §4 (Issue `#4`, branch `feat/phase-1-foundation` → PR → merge to `main`).

## Overview

Initialize the TypeScript/Vite/Vitest/ESLint MV3 project scaffold and freeze all shared domain models, runtime message contracts, and `StorageRepository` prior to Phase 2 parallel fan-out.

## Architecture Decisions

- **IIFE Secondary Entry Points**: Bundle `content.js` and `background.js` via dedicated Vite configs (`formats: ['iife']`, `emptyOutDir: false`) so `dist/content.js` and `dist/background.js` contain zero top-level ES `import` statements.
- **Dependency Injection for Storage**: `StorageRepository` accepts an optional `StorageBackend` defaulting to `browser.storage.local` via `webextension-polyfill`, enabling fast unit testing without browser globals.
- **Dual-Browser Manifest**: Include both `background.service_worker` and `background.scripts` plus `gecko` / `gecko_android` settings in `manifest.json`.

## Task Groups

### Task 1.1: Project & MV3 Extension Scaffold

**Description:** Configure `package.json` dependencies/scripts, strict `tsconfig.json`, ESLint flat config, Vitest config, Vite build configs (popup + IIFE content/background + static asset copy), dual-browser `manifest.json`, and placeholder/extension PNG icons.

**Acceptance criteria:**
- [ ] `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`, and `npx web-ext lint --source-dir dist` succeed on minimal entry points.
- [ ] `manifest.json` includes required permissions (`storage`, `identity`, `tabs`, `cookies`), host permissions (`duolingo.com`, `googleapis.com`, `sheets.googleapis.com`, `127.0.0.1:8765`), CSP with `'wasm-unsafe-eval'`, and `browser_specific_settings.gecko` / `gecko_android`.
- [ ] `dist/content.js` and `dist/background.js` are self-contained IIFE bundles; `dist/assets/sql-wasm.wasm` and `dist/icons/*` are copied during build.

**Verification:**
- `npm run typecheck; npm run lint; npm run build; npx web-ext lint --source-dir dist`

**Dependencies:** None

**Exclusive owned files:**
- `package.json`
- `tsconfig.json`
- `vite.config.ts`
- `vite.content.config.ts`
- `vite.background.config.ts`
- `vitest.config.ts`
- `eslint.config.js`
- `manifest.json`
- `public/icons/*`

**Estimated scope:** L (9 config/asset files; broken into Task 1.1 scaffold + Task 1.2 contracts under Issue `#4`)

---

### Task 1.2: Domain Models, Service Interfaces & Storage Repo

**Description:** Implement frozen shared domain types and pure helpers (`src/models/vocab.ts`, `src/models/settings.ts`, `src/models/sync.ts`), plus `StorageRepository` (`src/repositories/storage.repo.ts`) and its unit test suite (`tests/storage.repo.test.ts`).

**Acceptance criteria:**
- [ ] `vocab.ts` exports `VocabSource`, `ExportFormat`, `DuolingoCourse`, `DuolingoLexeme`, `VocabEntry`, `normalizeWordKey`, `deduplicateLexemes`, and `computeEntryContentHash`.
- [ ] `settings.ts` exports `ExportOptionConfig`, `PlatformInfo`, `ConnectionState`, `AppSettings`, defaults (`DEFAULT_EXPORT_OPTIONS` with `tsv` hidden, `DEFAULT_APP_SETTINGS`, `DEFAULT_CONNECTION_STATE`), and `detectPlatform`.
- [ ] `sync.ts` exports `CourseSyncCache`, `SyncDiff`, `SyncResult`, `OperationStatus`, `BackgroundRequest`, and `BackgroundGoogleAuthResponse`.
- [ ] `StorageRepository` persists/merges settings, connection state (including `clearGoogleConnection`, `clearGoogleTokenOnly`, `clearAnkiConnection`), and per-course `CourseSyncCache` over `StorageBackend`.

**Verification:**
- `npm test -- tests/storage.repo.test.ts`
- `npm run typecheck; npm run lint`

**Dependencies:** Task 1.1

**Exclusive owned files:**
- `src/models/vocab.ts`
- `src/models/settings.ts`
- `src/models/sync.ts`
- `src/repositories/storage.repo.ts`
- `tests/storage.repo.test.ts`

**Estimated scope:** M (5 files)

---

### Checkpoint 1: Foundation Locked
- [ ] `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`, and `npx web-ext lint --source-dir dist` pass cleanly
- [ ] PR for Issue `#4` reviewed and merged to `main`; branch deleted
- [ ] All `src/models/*` and `StorageRepository` interfaces frozen before Phase 2 workers fan out

## Risks & Mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| Vite/Vitest/TypeScript peer version mismatch | High | Pin `typescript: ~5.9.3`, `vite: ^7.3.8`, `vitest: ^4.1.12`. |
| MV3 content script fails due to ES module `import` chunks | High | Separate IIFE build configs for `content.js` and `background.js`. |
| `addons-linter` rejects Firefox manifest fields | Medium | Include `data_collection_permissions.required: ["none"]` and verify via `npx web-ext lint --source-dir dist`. |
