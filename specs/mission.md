# Spec: Duovocab — Mission (V1)

## Objective

### Why
Duolingo's Practice Hub (`https://www.duolingo.com/practice-hub/words`) locks learned vocabulary behind a paginated web UI with no native export, no romanization export, and no Anki or Google Sheets sync. Learners cannot back up, tag, or study their learned words in spaced-repetition tools without fragile manual scraping.

### Vision
Deliver **Duovocab**, a fast, anti-ban, cross-platform Manifest V3 browser extension that reliably extracts Duolingo learned vocabulary, enriches it with optional non-Roman romanization and Google Sheets metadata, exports clean flashcard/spreadsheet files, and syncs incrementally to Anki.

### Target Audience
- Duolingo learners on **Google Chrome (Desktop)** and **Mozilla Firefox (Desktop & Android)** who review vocabulary in **Anki** or spreadsheets.
- Learners of non-Roman scripts (e.g., Korean, Japanese, Chinese) who want optional, customizable romanization.

---

## Assumptions

1. Users access Duolingo through an active logged-in session in Chrome Desktop or Firefox Desktop/Mobile.
2. Google Spreadsheet integration uses a native Google Sheet at Drive path `Duovocab/Duovocab` for fast Google Sheets API v4 edits and bold `duo` formatting.
3. No backend server is hosted; all extraction, romanization, sync, and file generation run client-side in the extension.

---

## Scope (V1)

### In Scope
1. **Reliable, Anti-Ban Extraction**:
   - Same-origin fetch of enrolled courses and `learned-lexemes` using the user's active `duolingo.com` session with randomized `350–750ms` pagination jitter, exponential backoff on `429`/`5xx`, and a DOM scraper fallback on `/practice-hub/words`.
   - Top-of-Home **Language Chooser** fetching enrolled Duolingo courses, with a clear warning when logged out of Duolingo.
2. **Romanization & Korean Simplification**:
   - Generate romanization only for non-Roman script words when **Disable Romanization** is off.
   - **Simplify Romanization** toggle (Korean V1): `ㅓ` → `ô`, `ㅕ` → `yô`, `ㅡ` → `ē`, `ㅐ` → `ê`, `ㅒ` → `yê`, `ㅙ` → `wê`, `ㅢ` (word-final) → `e`, `ㅢ` (word-medial) → `ēi`.
   - Toggle changes take effect on the next **Sanitize** or **Sync**, not retroactively on click.
3. **Incremental Sync & Source-of-Truth Precedence**:
   - **Incremental Sync (New Words Only)** applies exclusively to Duolingo vocabulary.
   - Connected **Google Spreadsheet** always syncs during Sync, detecting edits (custom tags, explicitly customized romanization) without reprocessing unchanged entries.
   - Precedence for Duolingo-origin entries: **Word** & **Translation** = always Duolingo; **Romanization** = Spreadsheet if explicitly customized, else Duolingo; **Tags** = Spreadsheet (`duo` default + custom tags). Manual entries use Spreadsheet for all fields.
   - **Also export non-Duolingo words** toggle (available only when Spreadsheet is connected).
4. **Spreadsheet Management Tab** *(visible only when Google Spreadsheet is connected)*:
   - View/edit entries; range-based **Bulk Tagging** (word-to-word, translation-to-translation, index-to-index inclusive, multi-tag).
   - **Sanitize**: fetch current Duolingo words into an O(1) lookup map (if logged out/fetch fails, skip `duo` pruning with a login warning to prevent data loss), then in a single in-memory pass: remove incomplete rows (word without translation, translation without word, tags without words; keep words without tags); remove `duo`-tagged rows whose word is absent from Duolingo or whose translation mismatches Duolingo; re-insert missing/updated Duolingo words (re-updating the list); bold `duo`, place `duo` first in tags, sort `duo` entries to the top, apply current Simplify/Disable Romanization rules, and persist in one Google Sheets batch write.
   - **Fill Romanization**: populate romanization for unromanized non-Roman manual words.
   - **Import** (`.csv`, `.tsv`, `.xlsx`, `.xls`) + mini notice to download the base `.csv` format template.
5. **Anki Integration & Exports**:
   - **AnkiConnect** (Desktop) & **AnkiConnectDroid** (Firefox Mobile; hidden on iOS) with minimal setup guide, live install check, and mobile APKG semi-automatic import notice.
   - Note type: **Basic (and reversed card)**; minimalist clean styling; Back places romanization below the non-romanized word inside `<summary>` at `0.8em`. Customizable deck title (default `Duovocab`).
   - Manual exports: **APKG**, **CSV**, **XLSX**, **TSV** (`TSV` hidden by default; export visibility/order configurable).
6. **Three-Tab Extension UI** (`Home`, `Spreadsheet`, `Settings`) following [DESIGN.md](../DESIGN.md), with global loading indicator and **Hide connection buttons in Home** toggle.

### Out of Scope (Deferred to V2)
- **Opera / iOS Safari packaging**: Deferred to keep V1 focused on Chrome Desktop and Firefox Desktop/Mobile.
- **Direct AnkiWeb cloud login helper**: Deferred because AnkiWeb's binary sync protocol requires a separate backend/Python helper (`fastanki`).
- **Simplify Romanization for non-Korean scripts**: V1 supports Korean vowel simplification only; other non-Roman scripts use standard romanization.
- **Audio/TTS bundling in APKG**: Deferred to keep initial sync/export fast and memory-light for thousands of words.

---

## Success Criteria

- Extracts, exports (APKG/CSV/XLSX/TSV), and syncs 5,000+ words reliably without UI freeze or memory spikes.
- Incremental sync skips already-synced Duolingo words while propagating Spreadsheet tag and customized romanization edits to Anki.
- All 8 Korean Simplify Romanization rules, Disable Romanization behavior, Sanitize rules, range Bulk Tagging, Import parsing, and Anki `<summary>` `0.8em` formatting pass automated tests.
- Extension runs cleanly on Google Chrome (Desktop) and Mozilla Firefox (Desktop & Android).

---

## Open Questions

- None for V1 (native Google Sheet at `Duovocab/Duovocab` and dual Romanization toggles are confirmed).
