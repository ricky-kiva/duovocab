# Implementation Plan: Phase 2 — Core Repositories & Services

Source specs: [requirements.md](./requirements.md), [mission.md](../mission.md), [tech-stack.md](../tech-stack.md), [roadmap.md](../roadmap.md)  
Tracker: GitHub Issues & PRs per `AGENTS.md` §4 (one dedicated Issue → Branch → PR per worker).

## Overview

Implement Duolingo extraction, romanization, Anki card formatting, file exporters, Google Sheets integration, Spreadsheet operations, AnkiConnect client, and the incremental Sync engine in 4 file-disjoint parallel task groups after Phase 1 contracts are locked.

## Architecture Decisions

- **Pure Services + Injected Repositories**: Keep `services/*` free of browser/network globals; inject `StorageRepository`, `SheetsRepository`, and `AnkiRepository` into `SyncService`, and accept `DuolingoLexeme[] | null` directly in `sanitizeEntries`.
- **O(1) Indexing & Single-Batch I/O**: Use `Map` lookups (`normalizeWordKey`), deterministic `contentHash` diffing, 100-note AnkiConnect chunks, and single-batch Google Sheets writes to sustain 5,000+ entries.

## Task Groups (Parallel Workers 2A–2D)

### Task 2A (Worker A): Duolingo Anti-Ban Extraction
- **Branch / PR**: `feat/2a-duolingo-extraction` (linked GitHub Issue)
- **Description:** Build `src/content/duolingo.content.ts` and `src/repositories/duolingo.repo.ts` to decode `jwt_token` user IDs, fetch enrolled courses, paginate `learned-lexemes` with `350–750ms` randomized jitter and exponential backoff on `429`/`5xx`, and fall back to DOM scraping on `/practice-hub/words`.
- **Acceptance criteria:**
  - [ ] Returns `{ authenticated: false, reason: 'logged_out' }` cleanly when logged out or on `401`/`403` without throwing or opening tabs.
  - [ ] Enforces `[350, 750]` ms pagination jitter, `429`/`5xx` exponential backoff (with `Retry-After` support), and DOM fallback (`scrapePracticeHubDom`).
- **Verification:** `npm test -- tests/duolingo.repo.test.ts`
- **Dependencies:** Phase 1 (Task 1.2)
- **Exclusive owned files:**
  - `src/content/duolingo.content.ts`
  - `src/repositories/duolingo.repo.ts`
  - `tests/duolingo.repo.test.ts`
- **Estimated scope:** M (3 files)

---

### Task 2B (Worker B): Romanization, Anki Card Formatting & File Exporters
- **Branch / PR**: `feat/2b-romanize-anki-export` (linked GitHub Issue)
- **Description:** Implement `romanize.service.ts`, `anki-card.service.ts`, and `export.service.ts` with unit and 5,000-entry performance tests.
- **Acceptance criteria:**
  - [ ] Implements non-Roman detection, pure-Kanji Japanese guard (never routes `ja` to `pinyin-pro`), and all 8 Korean simplification rules (`ㅓ`→`ô`, `ㅕ`→`yô`, `ㅡ`→`ē`, `ㅐ`→`ê`, `ㅒ`→`yê`, `ㅙ`→`wê`, word-final `ㅢ`→`e`, word-medial `ㅢ`→`ēi`) per Hangul run.
  - [ ] Formats `'Basic (and reversed card)'` notes with escaped HTML and `<summary style="font-size: 0.8em;">` romanization on Back.
  - [ ] Exports RFC 4180 CSV/TSV (UTF-8 BOM), XLSX, and valid `collection.anki2` APKG (`sql.js` + `jszip`) for 5,000+ entries within benchmark limits (`< 1,500ms` delimited/XLSX, `< 3,000ms` APKG).
- **Verification:** `npm test -- tests/romanize.service.test.ts tests/export.service.test.ts`
- **Dependencies:** Phase 1 (Task 1.2)
- **Exclusive owned files:**
  - `src/services/romanize.service.ts`
  - `src/services/anki-card.service.ts`
  - `src/services/export.service.ts`
  - `tests/romanize.service.test.ts`
  - `tests/export.service.test.ts`
- **Estimated scope:** M (5 files)

---

### Task 2C (Worker C): Google Sheets Repo & Spreadsheet Operations
- **Branch / PR**: `feat/2c-sheets-spreadsheet` (linked GitHub Issue)
- **Description:** Implement `sheets.repo.ts` (Drive `Duovocab/Duovocab` + per-course tabs, 3/4-col read/write, bold `duo` batch formatting, `GoogleAuthError`) and `spreadsheet.service.ts` (Bulk Tagging, single-pass Sanitize, Fill Romanization, Import, Base CSV template).
- **Acceptance criteria:**
  - [ ] Auto-locates/creates `Duovocab/Duovocab` and per-course tabs (`courseKey`), bolding headers and `duo` tags in a single `batchUpdate`.
  - [ ] Range Bulk Tagger handles inclusive `index`, `word`, and `translation` ranges with multi-tag deduplication and `'duo'` first.
  - [ ] `sanitizeEntries` skips `duo` pruning when `duolingoLexemes === null`, removes incomplete and stale/mismatched `duo` rows, re-inserts/updates Duolingo entries, sorts `duo` first, and applies current Romanization toggles.
  - [ ] `fillMissingRomanization`, `.csv/.tsv/.xlsx/.xls` Import (stripping `duo`, preserving existing Duolingo entries), and `generateBaseCsvTemplate` pass tests.
- **Verification:** `npm test -- tests/sheets.repo.test.ts tests/spreadsheet.service.test.ts`
- **Dependencies:** Phase 1 (Task 1.2)
- **Exclusive owned files:**
  - `src/repositories/sheets.repo.ts`
  - `src/services/spreadsheet.service.ts`
  - `tests/sheets.repo.test.ts`
  - `tests/spreadsheet.service.test.ts`
- **Estimated scope:** M (4 files)

---

### Task 2D (Worker D): AnkiConnect Repo & Incremental Sync Engine
- **Branch / PR**: `feat/2d-anki-sync` (linked GitHub Issue)
- **Description:** Implement `anki.repo.ts` (version check, deck/model setup, chunked `addNotes`, updates, `changeDeck`, `AbortController` timeouts) and `sync.service.ts` (incremental Duolingo + full Sheet hash diffing, precedence, recovery).
- **Acceptance criteria:**
  - [ ] `anki.repo.ts` enforces `5,000ms`/`15,000ms` timeouts and `100`-note batching.
  - [ ] `SyncService` enforces Duolingo incremental skip, always-sync Spreadsheet hash diffing, exact field precedence, `includeNonDuolingoWords`, Google-only/Anki-only partial syncs, duplicate `null` note recovery, deleted `noteId` recovery, and deck rename moves.
- **Verification:** `npm test -- tests/anki.repo.test.ts tests/sync.service.test.ts`
- **Dependencies:** Phase 1 (Task 1.2)
- **Exclusive owned files:**
  - `src/repositories/anki.repo.ts`
  - `src/services/sync.service.ts`
  - `tests/anki.repo.test.ts`
  - `tests/sync.service.test.ts`
- **Estimated scope:** M (4 files)

---

### Checkpoint 2: Core Logic Complete
- [ ] All 4 Worker PRs (`2A`, `2B`, `2C`, `2D`) reviewed and merged to `main`; issues closed and branches deleted
- [ ] `npm run typecheck; npm run lint; npm test; npm run build` pass across the integrated codebase

## Risks & Mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| Duolingo `learned-lexemes` API changes or throttling | High | Randomized `350–750ms` jitter, backoff on `429`/`5xx`, and `scrapePracticeHubDom` fallback. |
| XSS via malicious Duolingo/Sheet text in Anki cards | High | Enforce `escapeHtml()` on all fields inside `anki-card.service.ts`. |
| `sql.js` WASM load mismatch between Node/Vitest and MV3 browser | Medium | Explicit `sqlWasmUrl` + `chrome.runtime.getURL` guard in `export.service.ts`. |
