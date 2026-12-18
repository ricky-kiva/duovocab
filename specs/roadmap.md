# Implementation Roadmap: Duovocab

Source specs: [mission.md](./mission.md), [tech-stack.md](./tech-stack.md)  
Target execution: **4 phases** structured for **Antigravity Swarm** parallel workers (< 1 hour total execution when run concurrently).  
Workflow rule: Track each task/phase via GitHub Issues, dedicated branches, and PRs per `AGENTS.md` §4.

---

## Dependency Graph

```text
Phase 1: Foundation & Contracts (Sequential — locks shared types & interfaces)
    ├── Worker A: Duolingo Extraction (content + duolingo.repo)
    ├── Worker B: Romanization, Anki Card & File Exporters (pure services)
    ├── Worker C: Google Sheets Repo & Spreadsheet Ops (sheets.repo + spreadsheet.service)
    └── Worker D: AnkiConnect Repo & Sync Engine (anki.repo + sync.service)
          │
          ▼
Phase 3: UI Shell, Views & Controllers (Parallel by Tab after Phase 2 contracts)
    ├── Worker E: Popup Shell + DESIGN.md CSS + Home Tab (controller + view)
    ├── Worker F: Spreadsheet Tab (controller + view)
    └── Worker G: Settings Tab + Background Worker (controllers + view)
          │
          ▼
Phase 4: Integration, Quality Gates & Cross-Browser Verification
```

---

## Phase 1: Foundation, Scaffold & Domain Contracts (~10 min)

Must complete first so parallel Phase 2 workers share frozen interfaces without merge conflicts.

- [ ] **Task 1.1: Project & MV3 Extension Scaffold**
  - **Description**: Initialize TypeScript, Vite, Vitest, ESLint, and dual-browser Manifest V3 config (Chrome Desktop + Firefox Desktop/Android).
  - **Acceptance**:
    - `npm run build`, `npm test`, `npx tsc --noEmit`, and `npm run lint` run cleanly on a minimal entry point.
    - Manifest includes required host permissions (`duolingo.com`, `googleapis.com`, `127.0.0.1`) and Firefox `browser_specific_settings.gecko`.
  - **Verify**: `npm run build; npx tsc --noEmit; npx web-ext lint --source-dir dist`
  - **Dependencies**: None
  - **Files**: `package.json`, `tsconfig.json`, `vite.config.ts`, `manifest.json`, `.eslintrc.*`
  - **Scope**: S (5 files)

- [ ] **Task 1.2: Domain Models, Service Interfaces & Storage Repo**
  - **Description**: Define all shared TypeScript models (`VocabEntry`, `AppSettings`, `ConnectionState`, `SyncDiff`) and implement `storage.repo.ts` over `browser.storage.local`.
  - **Acceptance**:
    - Models encode `source: 'duolingo' | 'manual'`, `romanizationCustomized`, `contentHash`, `disableRomanization`, `simplifyRomanization`, `hideHomeConnections`, `includeNonDuolingoWords`, and `exportOptions` (`tsv` hidden by default).
    - `storage.repo.ts` persists settings, known Duolingo word keys, sync hashes, and OAuth/connection state.
  - **Verify**: `npm test -- tests/storage.repo.test.ts` and `npx tsc --noEmit`
  - **Dependencies**: Task 1.1
  - **Files**: `src/models/vocab.ts`, `src/models/settings.ts`, `src/models/sync.ts`, `src/repositories/storage.repo.ts`, `tests/storage.repo.test.ts`
  - **Scope**: M (5 files)

### Checkpoint 1: Foundation Locked
- [ ] `npx tsc --noEmit` and `npm test` pass
- [ ] All model & repository interfaces frozen for Phase 2 Swarm fan-out

---

## Phase 2: Parallel Core Modules — Repositories & Services (~20 min)

Execute **Workers A, B, C, D in parallel** (file-disjoint ownership; use `workspace: "share"` if editing concurrently).

- [ ] **Task 2A (Worker A): Duolingo Anti-Ban Extraction**
  - **Description**: Build `duolingo.content.ts` and `duolingo.repo.ts` to check login state, fetch enrolled courses for the Language Chooser, paginate `learned-lexemes` with `350–750ms` randomized jitter + exponential backoff on `429`/`5xx`, and fall back to DOM scraping on `/practice-hub/words`.
  - **Acceptance**:
    - Returns `{ authenticated: false }` cleanly when logged out instead of throwing unhandled errors.
    - Respects jitter bounds and exponential backoff in mocked timer tests.
  - **Verify**: `npm test -- tests/duolingo.repo.test.ts`
  - **Dependencies**: Task 1.2
  - **Files**: `src/content/duolingo.content.ts`, `src/repositories/duolingo.repo.ts`, `tests/duolingo.repo.test.ts`
  - **Scope**: M (3 files)

- [ ] **Task 2B (Worker B): Romanization, Anki Card Formatting & File Exporters**
  - **Description**: Implement `romanize.service.ts`, `anki-card.service.ts`, and `export.service.ts`.
  - **Acceptance**:
    - Romanization runs only on non-Roman words when `disableRomanization` is false; Korean `simplifyRomanization` implements all 8 vowel rules (`ㅓ`→`ô`, `ㅕ`→`yô`, `ㅡ`→`ē`, `ㅐ`→`ê`, `ㅒ`→`yê`, `ㅙ`→`wê`, word-final `ㅢ`→`e`, word-medial `ㅢ`→`ēi`).
    - Anki card uses `Basic (and reversed card)`, minimalist clean CSS, and Back romanization below the non-romanized word in `<summary style="font-size: 0.8em;">`.
    - Exports APKG (`sql.js` + `jszip`), XLSX, CSV, TSV; processes 5,000+ entries reliably under benchmark threshold.
  - **Verify**: `npm test -- tests/romanize.service.test.ts tests/export.service.test.ts`
  - **Dependencies**: Task 1.2
  - **Files**: `src/services/romanize.service.ts`, `src/services/anki-card.service.ts`, `src/services/export.service.ts`, `tests/romanize.service.test.ts`, `tests/export.service.test.ts`
  - **Scope**: M (5 files)

- [ ] **Task 2C (Worker C): Google Sheets Repo & Spreadsheet Operations**
  - **Description**: Implement `sheets.repo.ts` (OAuth2, auto-locate/create native Sheet `Duovocab/Duovocab`, batch read/write, bold `duo` cell formatting) and `spreadsheet.service.ts`.
  - **Acceptance**:
    - Range Bulk Tagger supports inclusive word-to-word, translation-to-translation, and index-to-index ranges with multi-tag input on Duolingo and manual entries.
    - Sanitize runs an efficient single-pass O(N) pipeline with one Google Sheets batch write:
      1. Builds an O(1) `Map` of current Duolingo words (aborts/skips `duo` pruning with a warning if logged out or fetch fails).
      2. Removes incomplete rows (word without translation, translation without word, tags without words; keeps tagless words) and removes `duo`-tagged rows missing from Duolingo or with a mismatched translation.
      3. Re-updates the list by inserting missing/mismatched Duolingo entries with `duo` tag, bolds `duo`, places `duo` first in tags, sorts `duo` rows to the top, and applies current Simplify/Disable Romanization rules.
    - Fill Romanization fills unromanized non-Roman manual words.
    - Import parses `.csv`, `.tsv`, `.xlsx`, `.xls` cleanly; base template generator outputs `.csv`.
  - **Verify**: `npm test -- tests/spreadsheet.service.test.ts`
  - **Dependencies**: Task 1.2
  - **Files**: `src/repositories/sheets.repo.ts`, `src/services/spreadsheet.service.ts`, `tests/sheets.repo.test.ts`, `tests/spreadsheet.service.test.ts` (`spreadsheet.service.ts` also accepts injected Duolingo lookup map for `Sanitize` verification without redundant API calls)
  - **Scope**: M (4 files)

- [ ] **Task 2D (Worker D): AnkiConnect Repo & Incremental Sync Engine**
  - **Description**: Implement `anki.repo.ts` (AnkiConnect / AnkiConnectDroid ping/version check, chunked note add/update/tag sync) and `sync.service.ts`.
  - **Acceptance**:
    - Incremental Sync (new words only) applies strictly to Duolingo vocabulary.
    - Always syncs connected Google Spreadsheet, using content hashes to detect custom tags / customized romanization and update only changed Anki notes.
    - Enforces exact source-of-truth precedence (Duolingo Word/Translation; Spreadsheet customized Romanization & Tags) and `includeNonDuolingoWords` toggle.
  - **Verify**: `npm test -- tests/sync.service.test.ts`
  - **Dependencies**: Task 1.2
  - **Files**: `src/repositories/anki.repo.ts`, `src/services/sync.service.ts`, `tests/anki.repo.test.ts`, `tests/sync.service.test.ts`
  - **Scope**: M (4 files)

### Checkpoint 2: Core Logic Complete
- [ ] All Phase 2 unit & integration tests pass (`npm test`)
- [ ] `npx tsc --noEmit` and `npm run build` succeed

---

## Phase 3: Parallel UI (`DESIGN.md`) & Controllers (~15 min)

Execute **Task 3.1** briefly to lock shared CSS/popup shell, then **Workers E, F, G in parallel** (or bundle Task 3.1 with Worker E if shared CSS tokens are agreed first).

- [ ] **Task 3.1: Popup Shell, Tab Router & `DESIGN.md` Styles**
  - **Description**: Build `popup.html`, `popup.ts` (3-tab router: Home, conditional Spreadsheet, Settings; global loading indicator), and `styles.css` implementing [DESIGN.md](../DESIGN.md) tokens.
  - **Acceptance**:
    - Floating desktop popup + mobile-responsive layout; pure `#ffffff` canvas, `#58cc02` CTA pills, `#1cb0f6` secondary buttons, `DIN Round` / `Feather` font stack, global spinner visible during async operations.
    - Spreadsheet tab hidden whenever Google Spreadsheet is disconnected.
  - **Verify**: `npm run build; npx tsc --noEmit`
  - **Dependencies**: Checkpoint 2
  - **Files**: `src/ui/popup.html`, `src/ui/popup.ts`, `src/ui/styles.css`
  - **Scope**: S (3 files)

- [ ] **Task 3E (Worker E): Home Controller & View**
  - **Description**: Implement `home.controller.ts` and `home.view.ts`.
  - **Acceptance**:
    - Very top: **Language Chooser** fetched from Duolingo + logged-out warning banner if unauthenticated.
    - Connection section shows disconnected services only (or moves to Settings when `hideHomeConnections` is enabled).
    - AnkiConnect minimal setup guide + live install check; Firefox Mobile setup redirect + AnkiConnectDroid APK notice + APKG semi-automatic import notice; iOS hides AnkiConnectDroid option.
    - Sync button(s) shown only if Spreadsheet or AnkiConnect is connected; ordered/filtered Export buttons (APKG, CSV, XLSX, TSV); Spreadsheet custom-tags info notice; `Also export non-Duolingo words` toggle (when Spreadsheet connected).
  - **Verify**: `npm test -- tests/home.controller.test.ts` and `npm run build`
  - **Dependencies**: Task 3.1, Phase 2
  - **Files**: `src/controllers/home.controller.ts`, `src/ui/views/home.view.ts`, `tests/home.controller.test.ts`
  - **Scope**: M (3 files)

- [ ] **Task 3F (Worker F): Spreadsheet Controller & View**
  - **Description**: Implement `spreadsheet.controller.ts` and `spreadsheet.view.ts`.
  - **Acceptance**:
    - Displays/edits `Duovocab/Duovocab` rows, range Bulk Tag form, **Sanitize** button, **Fill Romanization** button, and **Import** button (`.csv, .tsv, .xlsx, .xls`) with mini notice below to download the base `.csv` template.
  - **Verify**: `npm test -- tests/spreadsheet.controller.test.ts` and `npm run build`
  - **Dependencies**: Task 3.1, Task 2C
  - **Files**: `src/controllers/spreadsheet.controller.ts`, `src/ui/views/spreadsheet.view.ts`, `tests/spreadsheet.controller.test.ts`
  - **Scope**: M (3 files)

- [ ] **Task 3G (Worker G): Settings Controller, View & Background Worker**
  - **Description**: Implement `settings.controller.ts`, `settings.view.ts`, and `background.controller.ts`.
  - **Acceptance**:
    - **Simplify Romanization** checkbox + informational note ("takes effect on next Sanitize or Sync"); **Disable Romanization** checkbox.
    - **Anki Deck Title** input (default `Duovocab`), **Export Visibility & Ordering** (`TSV` hidden by default), **Hide connection buttons in Home** checkbox (renders disconnected connection buttons directly below when checked), and Disconnect/Logout actions.
    - `background.controller.ts` coordinates OAuth2 flows and content-script messaging.
  - **Verify**: `npm test -- tests/settings.controller.test.ts` and `npm run build`
  - **Dependencies**: Task 3.1, Phase 2
  - **Files**: `src/controllers/settings.controller.ts`, `src/controllers/background.controller.ts`, `src/ui/views/settings.view.ts`, `tests/settings.controller.test.ts`
  - **Scope**: M (4 files)

### Checkpoint 3: Feature Complete
- [ ] Full test suite, type check, lint, and Chrome + Firefox builds pass

---

## Phase 4: Quality Gates, Security & Cross-Browser Verification (~10 min)

Execute mandatory review and verification per `AGENTS.md` §7–8:

- [ ] **Task 4.1: Automated Review & Hardening Pipeline**
  - **Description**: Run `code-review-and-quality` → `code-simplification` → `performance-optimization` (5,000-word export/sync memory & speed) → `security-and-hardening` (OAuth tokens, Anki HTML `<summary>` escaping/XSS check, content-script boundaries, manifest permissions).
  - **Verify**: `npm test; npx tsc --noEmit; npm run lint; npm run build`
  - **Dependencies**: Checkpoint 3
  - **Files**: Targeted fixes across `src/` & `tests/`
  - **Scope**: M

- [ ] **Task 4.2: Cross-Browser Manual QA**
  - **Description**: Verify in Chrome Desktop, Firefox Desktop, and Firefox Mobile (Android via `web-ext`), covering logged-out warning, Language Chooser, Spreadsheet ops, AnkiConnect/AnkiConnectDroid, and APKG/CSV/XLSX/TSV exports.
  - **Verify**: Manual checklist passed across both target browsers; prepare `shipping-and-launch` Go/No-Go checklist when ready to release.
  - **Dependencies**: Task 4.1
  - **Files**: None (verification)
  - **Scope**: S

### Checkpoint 4: Complete
- [ ] All acceptance criteria met, all PRs reviewed/merged, issues closed, branches deleted

---

## Risks & Mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| Duolingo internal `learned-lexemes` API changes or rate-limits | High | Use real browser session only, `350–750ms` jitter + exponential backoff, plus DOM scraper fallback on `/practice-hub/words`. |
| Merge conflicts across parallel Swarm workers | High | Lock all `src/models/*` and repo/service interfaces in Phase 1 before launching Phase 2 workers on disjoint files. |
| Large deck (5,000+ words) memory/latency spikes | Medium | Use `Map` indexing, content-hash diffing to skip unchanged rows, chunked AnkiConnect batches, and single-batch Google Sheets updates. |
| XSS via untrusted Duolingo/Spreadsheet text inside Anki `<summary>` HTML | High | Escape HTML entities in all word, translation, and romanization strings before templating into Anki notes. |
| Mobile Firefox lacks local AnkiConnectDroid APK | Medium | Show clear Firefox Mobile notice directing users to AnkiConnectDroid setup or semi-automatic `.apkg` export/import. |
