# Implementation Plan: Phase 3 — UI Shell, Views & Controllers

Source specs: [requirements.md](./requirements.md), [mission.md](../mission.md), [tech-stack.md](../tech-stack.md), [roadmap.md](../roadmap.md), [DESIGN.md](../../DESIGN.md)  
Tracker: GitHub Issues & PRs per `AGENTS.md` §4 (Shell PR first, then parallel Worker PRs `3E`, `3F`, `3G`).

## Overview

Build the `DESIGN.md`-compliant popup shell (`Task 3.1`) to lock shared CSS tokens and tab routing, then implement the Home (`3E`), Spreadsheet (`3F`), and Settings + Background (`3G`) controllers and views in parallel on disjoint files.

## Architecture Decisions

- **ControllerContext Injection**: Controllers receive repositories, `SyncService`, `sendBackgroundMessage`, and loading/state callbacks via `ControllerContext`, enabling fast `jsdom` Vitest tests without live browser APIs.
- **TabView Lifecycle**: Views implement `TabView` (`mount(container)`, `unmount()`) using safe DOM APIs (`createElement`/`textContent`).

## Task Groups

### Task 3.1: Popup Shell, Tab Router & `DESIGN.md` Styles
- **Branch / PR**: `feat/3-popup-shell` (linked GitHub Issue)
- **Description:** Build `popup.html`, `popup.ts` (3-tab router with conditional `#tab-spreadsheet` visibility and `#global-loading` state), and `styles.css` implementing `DESIGN.md` tokens.
- **Acceptance criteria:**
  - [ ] Desktop popup + mobile-responsive layout on `#ffffff` canvas with `#58cc02` CTA pills (`#58a700` bottom lip, uppercase `0.8px`-tracked labels) and `#1cb0f6` secondary buttons.
  - [ ] Zero remote `@import` statements in `styles.css`.
  - [ ] `#tab-spreadsheet` hidden when `googleSheetsConnected === false`; `#global-loading` toggles with `OperationStatus`.
- **Verification:** `npm run build; npm run typecheck; npm run lint`
- **Dependencies:** Phase 2 Checkpoint
- **Exclusive owned files:**
  - `src/ui/popup.html`
  - `src/ui/popup.ts`
  - `src/ui/styles.css`
- **Estimated scope:** S (3 files)

---

### Task 3E (Worker E): Home Controller & View
- **Branch / PR**: `feat/3e-home-tab` (linked GitHub Issue)
- **Description:** Implement `home.controller.ts`, `home.view.ts`, and `tests/home.controller.test.ts`.
- **Acceptance criteria:**
  - [ ] Language Chooser loads enrolled courses at top of Home without opening `duolingo.com` tabs; renders `#logged-out-banner` when unauthenticated.
  - [ ] Renders only disconnected connection buttons (or hides when `hideHomeConnections === true`); renders AnkiConnect guide + live ping check and platform-aware Firefox Mobile / iOS notices.
  - [ ] Renders Sync button only if Spreadsheet or AnkiConnect is connected; filters/orders export buttons (`apkg`, `csv`, `xlsx`, `tsv`); shows Spreadsheet tags notice and `includeNonDuolingoWords` toggle when Spreadsheet is connected.
- **Verification:** `npm test -- tests/home.controller.test.ts` and `npm run build`
- **Dependencies:** Task 3.1, Phase 2
- **Exclusive owned files:**
  - `src/controllers/home.controller.ts`
  - `src/ui/views/home.view.ts`
  - `tests/home.controller.test.ts`
- **Estimated scope:** M (3 files)

---

### Task 3F (Worker F): Spreadsheet Controller & View
- **Branch / PR**: `feat/3f-spreadsheet-tab` (linked GitHub Issue)
- **Description:** Implement `spreadsheet.controller.ts`, `spreadsheet.view.ts`, and `tests/spreadsheet.controller.test.ts`.
- **Acceptance criteria:**
  - [ ] Loads, renders, and updates `Duovocab/Duovocab` rows (`#spreadsheet-table`), setting `romanizationCustomized = true` and updating `CourseSyncCache.customRomanizedKeys` on romanization edits.
  - [ ] Supports range Bulk Tagging (`#bulk-tag-form`), **Sanitize** (`#btn-sanitize`, forwarding Duolingo lexemes or `null` on logged-out), **Fill Romanization** (`#btn-fill-romanization`), `.csv/.tsv/.xlsx/.xls` Import (`#input-import-file`), and base `.csv` template download (`#btn-download-template`).
- **Verification:** `npm test -- tests/spreadsheet.controller.test.ts` and `npm run build`
- **Dependencies:** Task 3.1, Task 2C
- **Exclusive owned files:**
  - `src/controllers/spreadsheet.controller.ts`
  - `src/ui/views/spreadsheet.view.ts`
  - `tests/spreadsheet.controller.test.ts`
- **Estimated scope:** M (3 files)

---

### Task 3G (Worker G): Settings Controller, View & Background Worker
- **Branch / PR**: `feat/3g-settings-background` (linked GitHub Issue)
- **Description:** Implement `settings.controller.ts`, `settings.view.ts`, `background.controller.ts`, and `tests/settings.controller.test.ts`.
- **Acceptance criteria:**
  - [ ] Renders `#chk-simplify-romanization` (with "takes effect on next Sanitize or Sync" note), `#chk-disable-romanization`, `#input-anki-deck`, `#export-options-list` (visibility & order), `#chk-hide-home-connections` (with `#settings-connections` below when checked), `#input-google-client-id`, `#google-redirect-url`, and disconnect buttons.
  - [ ] `background.controller.ts` handles `DUOVOCAB_GOOGLE_AUTH`, `DUOVOCAB_CHECK_DUOLINGO_AUTH`, and `DUOVOCAB_FETCH_DUOLINGO` (cookie `jwt_token` + active tab content-script fallback).
- **Verification:** `npm test -- tests/settings.controller.test.ts` and `npm run build`
- **Dependencies:** Task 3.1, Phase 2
- **Exclusive owned files:**
  - `src/controllers/settings.controller.ts`
  - `src/controllers/background.controller.ts`
  - `src/ui/views/settings.view.ts`
  - `tests/settings.controller.test.ts`
- **Estimated scope:** M (4 files)

---

### Checkpoint 3: Feature Complete
- [ ] PRs for `3.1`, `3E`, `3F`, `3G` reviewed and merged to `main`; issues closed and branches deleted
- [ ] `npm run typecheck; npm run lint; npm test; npm run build; npx web-ext lint --source-dir dist` pass

## Risks & Mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| Popup CSP rejects inline scripts or remote fonts | High | External bundled JS in `popup.html`; local/system rounded fonts only. |
| XSS via spreadsheet or Duolingo strings in DOM | High | Use `createElement` + `textContent` strictly; forbid `innerHTML` with data. |
| OAuth `launchWebAuthFlow` token expiry during active session | Medium | Pre-call expiry buffer (60s) + `GoogleAuthError(401)` token clear & reconnect prompt. |
