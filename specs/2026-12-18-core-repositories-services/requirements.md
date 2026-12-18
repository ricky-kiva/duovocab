# Requirements: Phase 2 — Core Repositories & Services

Source specs: [mission.md](../mission.md), [tech-stack.md](../tech-stack.md), [roadmap.md](../roadmap.md), [Phase 1 Requirements](../2026-12-18-foundation-contracts/requirements.md)

## 1. Scope

Phase 2 implements all external I/O repositories and pure business-logic services across 4 file-disjoint parallel task groups:

- **2A (Worker A)**: Duolingo anti-ban extraction (`duolingo.content.ts`, `duolingo.repo.ts`).
- **2B (Worker B)**: Non-Roman romanization + Korean simplification, Anki card formatting, and APKG/XLSX/CSV/TSV exporters (`romanize.service.ts`, `anki-card.service.ts`, `export.service.ts`).
- **2C (Worker C)**: Google Drive/Sheets OAuth2 repository and Spreadsheet operations (`sheets.repo.ts`, `spreadsheet.service.ts`).
- **2D (Worker D)**: AnkiConnect/AnkiConnectDroid repository and incremental Sync engine (`anki.repo.ts`, `sync.service.ts`).

## 2. Architectural Decisions & Invariants

### 2A. Duolingo Anti-Ban Extraction
- **Active Session Only**: Never store Duolingo passwords, scrape headless, or auto-open `duolingo.com` tabs on popup init.
- **Auth & Course Discovery**: Decode `userId` (`sub` claim via base64url, no `eval`) from `jwt_token` cookie and query `GET /2017-06-30/users/${userId}?fields=id,username,courses,currentCourseId` with `{ credentials: 'include' }`. Fall back to existing `duolingo.com` tabs via `duolingo.content.ts`.
- **Logged-Out Handling**: Missing cookie/session or HTTP `401`/`403` returns `{ authenticated: false, reason: 'logged_out', ... }` cleanly without throwing unhandled errors.
- **Pagination & Rate-Limit Resilience**: Paginate `learned-lexemes` (`limit=50`) with randomized `350–750ms` inter-page jitter and exponential backoff on `429`/`5xx` (honoring numeric `Retry-After`), plus `scrapePracticeHubDom` fallback on `/practice-hub/words`.

### 2B. Romanization, Anki Card Formatting & File Exporters
- **Non-Roman Guard**: Generate romanization only when `disableRomanization === false` and `isNonRomanScript(word)` is true (returns `''` for Latin-script languages).
- **Pure-Kanji Japanese Guard**: Never route Japanese (`learningLanguage === 'ja'` or Kana-containing) words—including pure-Kanji (`"日本語"`) or mixed Kanji+Kana (`"食べる"`)—to `pinyin-pro`. Convert Kana via `wanakana.toRomaji`; return `''` cleanly for Kanji words without a reading dictionary.
- **Korean Simplify Romanization (All 8 Rules)**:
  - `ㅓ`→`ô`, `ㅕ`→`yô`, `ㅡ`→`ē`, `ㅐ`→`ê`, `ㅒ`→`yê`, `ㅙ`→`wê`, word-final `ㅢ`→`e`, word-medial `ㅢ`→`ēi`.
  - Evaluate per Hangul run (`[\uAC00-\uD7A3]+`), aligned syllable-by-syllable with `hangul-romanization` output so consonant assimilation (`독립`→`dongnip`) is preserved and accidental cross-syllable digraphs (`게오`, `가에`) are not replaced. Initial `ㅇ+ㅢ` in multi-syllable runs (`의사`) keeps `ui`.
- **Anki Card Formatting & XSS Safety**:
  - Model: `'Basic (and reversed card)'` with minimalist clean CSS.
  - Escape `&`, `<`, `>`, `"`, `'` via `escapeHtml()` on all fields before HTML templating.
  - Front = `escapeHtml(translation)`; Back = `<div class="duovocab-word">${escapeHtml(word)}</div>` plus `\n<summary style="font-size: 0.8em;">${escapeHtml(romanization)}</summary>` when non-empty.
- **Exporters (CSV, TSV, XLSX, APKG)**:
  - CSV/TSV follow RFC 4180 escaping with UTF-8 BOM; XLSX via SheetJS; APKG via `sql.js` + `jszip` writing `collection.anki2` (`col`, `notes`, `cards` with `ord=0` & `ord=1`) in one SQLite `BEGIN TRANSACTION; ... COMMIT;` with `stmt.free()` in `finally`.
  - WASM `locateFile` uses `options?.sqlWasmUrl`, else `chrome.runtime?.getURL('assets/sql-wasm.wasm')`, else Node fallback.
  - Performance: 5,000+ entries export in `< 1,500ms` (CSV/TSV/XLSX) and `< 3,000ms` (APKG).

### 2C. Google Sheets Repo & Spreadsheet Operations
- **Drive/Sheets Layout**: Locate or create Drive folder `Duovocab`, native Google Sheet `Duovocab`, and per-course worksheet tab (`courseKey`, e.g., `en->ko`) so languages remain isolated.
- **Adaptive Columns & Formatting**: 3 columns (`Word, Translation, Tags`) when `disableRomanization` is true, 4 columns (`Word, Translation, Romanization, Tags`) when false. Reader inspects header row to support both. `writeSanitizedSheet` performs one value write + one `spreadsheets.batchUpdate` bolding header row `0` and `duo` via `textFormatRuns`.
- **Auth Error Contract**: Throw `GoogleAuthError(401)` on HTTP `401` so controllers clear stale tokens and prompt reconnect.
- **Bulk Tagging**: Inclusive ranges by 1-based `index`, `word`, or `translation`; validates bounds (returns structured `error` with `matchedCount: 0` if invalid); deduplicates tags and keeps `'duo'` at index `0`.
- **Sanitize (Single-Pass O(N) & Data-Loss Guard)**:
  1. Build O(1) `Map` of current Duolingo lexemes. If `duolingoLexemes === null` (logged out or fetch failed), skip `duo` pruning and return `duolingoCheckSkipped: true` + warning.
  2. Remove incomplete rows (word without translation, translation without word, tags without words; keep tagless words) and remove `duo`-tagged rows absent from Duolingo or with mismatched translation.
  3. Re-insert missing/updated Duolingo entries with `'duo'` first, sort `duo` entries to top, and apply current Simplify/Disable Romanization rules (preserving `romanizationCustomized` entries).
- **Fill Romanization & Import**: `fillMissingRomanization` populates unromanized non-Roman manual words. `parseImportedSpreadsheetFile` supports `.csv`, `.tsv`, `.xlsx`, `.xls` (strips `'duo'`, marks `source: 'manual'`, never overwrites existing Duolingo rows); `generateBaseCsvTemplate` outputs UTF-8 BOM CSV.

### 2D. AnkiConnect Repo & Incremental Sync Engine
- **HTTP Resilience**: `anki.repo.ts` uses `AbortController` timeouts (`5,000ms` for `version`, `15,000ms` for note/card calls), checks `json.error !== null`, and chunks `addNotes` (default `100` notes/request).
- **Incremental Sync & Source-of-Truth Precedence**:
  - `knownDuolingoKeys` incremental skip applies strictly to Duolingo vocabulary; connected Google Spreadsheet always syncs and detects custom tags / customized romanization via `computeEntryContentHash`.
  - Precedence for Duolingo entries: **Word & Translation** = Duolingo; **Romanization** = Spreadsheet if `romanizationCustomized`, else Duolingo; **Tags** = Spreadsheet (`'duo'` + custom tags). Manual entries use Spreadsheet and respect `includeNonDuolingoWords`.
  - Supports Google-only sync, Anki-only sync, duplicate `addNotes` `null` recovery via `findNotes` + `updateNoteFields`/`updateNoteTags`, deleted `noteId` recovery, and deck rename via `findCards` + `changeDeck`.
