# Validation: Phase 2 — Core Repositories & Services

## 1. Automated Gate Commands

All commands MUST pass after integrating Workers 2A, 2B, 2C, and 2D:

```powershell
npm run typecheck
npm run lint
npm test
npm run build
```

## 2. Module Verification Checklist

### 2A — Duolingo Extraction (`tests/duolingo.repo.test.ts`)
- [ ] `extractUserIdFromJwt` decodes base64url JWT `sub` without `eval` and handles malformed tokens safely.
- [ ] Logged-out state / `401` / `403` returns `{ authenticated: false }` cleanly without throwing.
- [ ] Mocked timer tests verify `[350, 750]` ms jitter bounds and exponential backoff on `429`/`5xx` (including `Retry-After`).
- [ ] `scrapePracticeHubDom` extracts word/translation pairs from `/practice-hub/words` DOM fixtures.

### 2B — Romanization, Anki Cards & Exports (`tests/romanize.service.test.ts`, `tests/export.service.test.ts`)
- [ ] `disableRomanization: true` and Latin-script words (`hello`, `café`) return `''`.
- [ ] Japanese pure-Kanji (`日本語`) and Kanji+Kana (`食べる`) never route to `pinyin-pro`; Kana (`にほんご`) converts via `wanakana`.
- [ ] Korean `simplifyRomanization` passes all 8 vowel rules (`ㅓ`, `ㅕ`, `ㅡ`, `ㅐ`, `ㅒ`, `ㅙ`, word-final `ㅢ`, word-medial `ㅢ`), preserves consonant assimilation (`독립`→`dongnip`), avoids cross-syllable false positives (`게오`, `가에`), and keeps `ui` on initial `의` (`의사`).
- [ ] `buildAnkiCardContent` sets `modelName: 'Basic (and reversed card)'`, escapes `<script>`/`&`/`"`/`'`, and places Back romanization in `<summary style="font-size: 0.8em;">`.
- [ ] CSV/TSV include UTF-8 BOM and RFC 4180 quoting; XLSX parses cleanly via `xlsx`; APKG unzips with `collection.anki2` containing valid `col`, `notes`, and 2 `cards` per note (`ord=0, 1`).
- [ ] 5,000-entry performance benchmark passes (`CSV/TSV/XLSX < 1,500ms`, `APKG < 3,000ms`).

### 2C — Google Sheets & Spreadsheet Ops (`tests/sheets.repo.test.ts`, `tests/spreadsheet.service.test.ts`)
- [ ] `ensureDuovocabSpreadsheet` finds/creates folder `Duovocab`, sheet `Duovocab`, and per-course tab `courseKey`; HTTP `401` throws `GoogleAuthError(401)`.
- [ ] `writeSanitizedSheet` supports 3-column and 4-column layouts and issues bold formatting for header row and `duo` prefixes.
- [ ] `bulkAssignTags` handles inclusive `index`, `word`, `translation` ranges, multi-tag input, `'duo'` index 0 preservation, and invalid-range error reporting.
- [ ] `sanitizeEntries` skips `duo` pruning with `duolingoCheckSkipped: true` when `duolingoLexemes === null`; removes incomplete and stale/mismatched `duo` rows; keeps tagless manual rows; re-inserts missing/updated Duolingo entries; sorts `duo` rows to top; respects `romanizationCustomized`.
- [ ] `fillMissingRomanization` updates only unromanized non-Roman manual words; `parseImportedSpreadsheetFile` strips `'duo'` and preserves existing Duolingo entries; `generateBaseCsvTemplate` emits UTF-8 BOM CSV.

### 2D — AnkiConnect & Sync (`tests/anki.repo.test.ts`, `tests/sync.service.test.ts`)
- [ ] `anki.repo.ts` enforces `5,000ms`/`15,000ms` timeouts and chunks `addNotes` by `100`.
- [ ] `SyncService` skips unchanged Duolingo entries via `knownDuolingoKeys`, always diffs connected Sheet entries via `contentHash`, enforces source-of-truth precedence, respects `includeNonDuolingoWords`, handles Google-only/Anki-only sync, recovers duplicate `addNotes` `null` and deleted `noteId`, and moves renamed deck cards.
- [ ] 5,000-entry `buildMergedEntriesAndDiff` benchmark passes in `< 1,500ms`.
