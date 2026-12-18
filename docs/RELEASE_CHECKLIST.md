# Duovocab Release Readiness Checklist (`v1.0.0`)

Release readiness, cross-browser manual QA matrix, rollback strategy, and `AGENTS.md` §8 Go/No-Go gate for **Duovocab** (`manifest_version: 3`, `version: 1.0.0`).

> **Launch Gate Rule (`AGENTS.md` §8)**: Do **not** proceed with Chrome Web Store or Mozilla Add-ons (AMO) submission or public distribution until the user has reviewed this completed checklist and approved the Go/No-Go recommendation.

---

## 1. Distribution Targets

| Target Store | Platform / Browser | Manifest & Runtime Requirements | Status |
|---|---|---|---|
| **Chrome Web Store** | Google Chrome Desktop (MV3) | `background.service_worker: "background.js"`, `action.default_popup: "popup.html"`, `content_scripts` on `https://www.duolingo.com/*` | `[ ]` Ready |
| **Mozilla Add-ons (AMO)** | Mozilla Firefox Desktop (`>= 140.0`) | `browser_specific_settings.gecko.id: "duovocab@duovocab.ext"`, `strict_min_version: "140.0"`, `background.scripts: ["background.js"]`, `data_collection_permissions.required: ["none"]` | `[ ]` Ready |
| **Mozilla Add-ons (AMO)** | Mozilla Firefox Android (`>= 142.0`) | `browser_specific_settings.gecko_android.strict_min_version: "142.0"`, verified via `npx web-ext run --target=firefox-android --source-dir dist` | `[ ]` Ready |

**Out of Scope (V1)**: Opera, iOS Safari (`AnkiConnectDroid` instructions are automatically hidden when `platform.isIos` is true), direct AnkiWeb cloud login, non-Korean Simplify Romanization, and APKG audio/TTS bundling.

---

## 2. Pre-Launch Engineering Verification Checklist

Aligned with `shipping-and-launch` (`SKILL.md`), `AGENTS.md` §7–8, and `specs/2026-12-18-quality-release-verification/requirements.md`.

### 2.1 Code Quality & Build Gates (Verified on `main` @ `e1633d2`)
- [x] `npm run typecheck` (`npx tsc --noEmit`) exits `0` on merged `main` (`e1633d2`)
- [x] `npm run lint` (`eslint .`) exits `0` with zero warnings/errors
- [x] `npm test` (`vitest run`) passes all unit, integration, and performance suites (`12/12` test files, `191/191` tests passed in `4.78s`)
- [x] `npm run build` produces clean `dist/` (`popup.html`, `content.js` IIFE, `background.js` IIFE, `manifest.json`, `icons/`, `assets/sql-wasm.wasm`)
- [x] `npx web-ext lint --source-dir dist` exits `0` (`0` errors, `0` notices, `1` expected dual-MV3 `BACKGROUND_SERVICE_WORKER_IGNORED` warning, `0` `DANGEROUS_EVAL` warnings)
- [x] Zero `any` types in domain/service layers and zero `console.log` debug statements in `src/` (Gate 2 Reviewers Shards 1 & 2 + Empirical Challenger: **PASS** on `e1633d2`)
- [x] No unresolved launch-blocking `TODO` / `FIXME` comments in `src/`
- [x] Error handling covers expected failures (logged-out Duolingo, `429`/`5xx`, OAuth expiry `401`, AnkiConnect offline/timeout, malformed import files)

### 2.2 Security & Privacy (Verified on `main` @ `e1633d2`)
- [x] Zero committed OAuth client secrets, access tokens, Duolingo credentials, or `.env` files in repository or `dist/`
- [x] `npm audit --omit=dev` reports `0` vulnerabilities (`xlsx` pinned to patched `0.20.3` tarball)
- [x] Minimal MV3 `permissions`: `["storage", "identity", "tabs", "cookies"]`
- [x] Minimal `host_permissions`: `["https://www.duolingo.com/*", "https://www.googleapis.com/*", "https://sheets.googleapis.com/*", "http://127.0.0.1:8765/*"]`
- [x] `browser_specific_settings.gecko.data_collection_permissions.required` is `["none"]`
- [x] MV3 CSP (`script-src 'self' 'wasm-unsafe-eval'; object-src 'self';`) verified with bundled local `assets/sql-wasm.wasm` (zero remote scripts, remote fonts, or `eval`; `0` `DANGEROUS_EVAL` warnings in `web-ext lint`)
- [x] Strict XSS prevention verified (Gate 2 Reviewers + Empirical Challenger: **PASS**):
  - `escapeHtml()` applied to all Anki card `Front`, `Back`, and `<summary style="font-size: 0.8em;">` content (`src/services/anki-card.service.ts`)
  - UI views use `createElement` + `textContent` (no `innerHTML` with untrusted strings)
  - Spreadsheet external link guarded by `isSafeHttpsUrl()` (`https:` only, `rel="noopener noreferrer"`)
- [x] Implicit OAuth2 uses minimal scopes (`drive.file` and `spreadsheets`) via `identity.launchWebAuthFlow`

### 2.3 Performance & Anti-Ban (Verified on `main` @ `e1633d2`)
- [x] 5,000+ word benchmarks pass within budget (`CSV/TSV/XLSX/diff < 1,500ms`, `APKG < 3,000ms`; verified 5,000-entry APKG export at `520ms`) without UI freeze or memory spikes
- [x] O(1) `Map` lookups via `normalizeWordKey()` in sync, sanitization, and deduplication paths
- [x] Deterministic `contentHash` skips unchanged Anki notes on incremental sync
- [x] AnkiConnect `addNotes` requests chunked (100 notes/batch) with `AbortController` timeouts (`5s` ping / `15s` op)
- [x] Google Sheets `writeSanitizedSheet` persists data and bold `duo` formatting in a single `values` PUT + `batchUpdate`
- [x] Duolingo extraction enforces `350–750ms` randomized pagination jitter and exponential backoff on `429`/`5xx` (`Retry-After` honored)

### 2.4 Accessibility & UI (`DESIGN.md`)
- [ ] Keyboard navigation (`Tab`, `Enter`/`Space`, `ArrowLeft`/`ArrowRight`/`Home`/`End` on `[role="tablist"]`) works across all 3 tabs, forms, toggles, and buttons
- [ ] Color contrast meets WCAG 2.1 AA (`>= 4.5:1` text on `#ffffff` canvas)
- [ ] Responsive layout verified at desktop popup width (`360px–420px`) and Firefox Android viewport
- [ ] Global loading indicator (`#global-loading`) and status/error banners (`role="alert"`, `role="status"`) announce async state changes clearly

### 2.5 Documentation & Store Packaging
- [ ] `manifest.json` and `package.json` versions match release tag (`1.0.0`)
- [ ] Required icons present in `dist/icons/`: `icon-48.png` (`48x48`) and `icon-128.png` (`128x128`)
- [ ] Production archive built from clean `dist/` (`npx web-ext build --source-dir dist`) and verified for both Chrome Web Store (`.zip`) and AMO (`.zip`/`.xpi` + source archive if requested by AMO review)
- [ ] Store listing description, screenshots, privacy justification (`data_collection_permissions: ["none"]`, single-purpose vocabulary export/sync), and release notes prepared

---

## 3. Manual Cross-Browser QA Matrix

### Environment Launch Commands
- **Chrome Desktop**: Build (`npm run build`), open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select `dist/`.
- **Firefox Desktop**: Run `npx web-ext run --source-dir dist`.
- **Firefox Android**: Connect Android device/emulator over ADB with USB debugging enabled, then run `npx web-ext run --target=firefox-android --source-dir dist`.

| # | Area & Scenario | Step-by-Step Verification | Chrome Desktop | Firefox Desktop | Firefox Android |
|---|---|---|---|---|---|
| 1 | **Extension Boot & CSP** | Open popup (`popup.html`). Verify 0 console errors, 0 CSP errors, header/brand/tabs render cleanly per `DESIGN.md`, and `sql-wasm.wasm` initializes on APKG export. | `[ ]` | `[ ]` | `[ ]` |
| 2 | **Logged-Out Duolingo Warning** | Sign out of `duolingo.com` in the browser and open the popup. Verify `#logged-out-banner` appears with login instructions and **no Duolingo tab is auto-opened**. | `[ ]` | `[ ]` | `[ ]` |
| 3 | **Language Chooser** | Log into `duolingo.com` and reopen popup. Verify `#language-chooser` populates enrolled courses, switching a chip updates active course (`aria-pressed="true"`), and selection persists across popup reopen. | `[ ]` | `[ ]` | `[ ]` |
| 4 | **Google OAuth2 & Sheet Provisioning** | Open **Settings**, verify `#google-redirect-url` is populated, enter OAuth Client ID in `#input-google-client-id` (or use build default), then click **Connect Google Sheets**. Complete `launchWebAuthFlow` consent. Verify Google Drive `Duovocab/Duovocab` spreadsheet and per-course tab (`<from>-><learning>`) are created/opened. | `[ ]` | `[ ]` | `[ ]` |
| 5 | **AnkiConnect / AnkiConnectDroid / iOS Rule** | With desktop Anki + AnkiConnect (`2055492159`) at `127.0.0.1:8765`, click **Connect Anki** (`#btn-connect-anki`). Verify live version check succeeds; when offline, verify `#anki-guide` shows setup steps. On Firefox Android, verify `#firefox-mobile-notice` mentions `AnkiConnectDroid` APK + semi-automatic `.apkg` import. Verify `AnkiConnectDroid` step is hidden when `isIos` is true (verified in unit/UA override check). | `[ ]` | `[ ]` | `[ ]` |
| 6 | **Spreadsheet Tab Visibility & Inline Edit** | Verify `#tab-spreadsheet` is hidden when Google Sheets is disconnected and visible once connected. Open Spreadsheet tab, verify rows load, edit a word/translation/romanization/tag inline, and verify change persists to the Google Sheet. | `[ ]` | `[ ]` | `[ ]` |
| 7 | **Bulk Tagging (`index` / `word` / `translation`)** | In `#bulk-tag-form`, apply multi-tags (e.g., `unit1, core`) using `#bulk-tag-kind` = `Index (1-based)` (inclusive range), `Word` (inclusive range), and `Translation` (inclusive range). Verify matching rows update in UI and Google Sheet. | `[ ]` | `[ ]` | `[ ]` |
| 8 | **Sanitize (Logged-In & Logged-Out Guard)** | Add incomplete rows (word without translation, translation without word, tags without word), remove a `duo` row, and modify a `duo` translation in Sheet. Click **Sanitize** (`#btn-sanitize`) while logged in: verify incomplete rows removed, words without tags kept, stale/mismatched `duo` rows pruned, missing Duolingo words re-inserted, `duo` placed first & **bolded** in Sheet, and `duo` rows sorted to the top. Repeat **Sanitize** while logged out of Duolingo: verify incomplete rows are still cleaned, login warning appears, and **`duo` rows are NOT pruned**. | `[ ]` | `[ ]` | `[ ]` |
| 9 | **Fill Romanization & Import + Base Template** | Add an unromanized non-Roman manual word, click **Fill Romanization** (`#btn-fill-romanization`), and verify romanization fills. Click **Download base format (.csv)** (`#btn-download-template`) -> verify `duovocab-template.csv` downloads. Import `.csv`, `.tsv`, `.xlsx`, and `.xls` files via `#input-import-file` -> verify rows merge cleanly. | `[ ]` | `[ ]` | `[ ]` |
| 10 | **Incremental Sync & Precedence** | Click **Sync Vocabulary** (`#btn-sync`). Verify Duolingo extraction fetches incrementally (`knownDuolingoKeys`), Google Sheet always syncs, custom tags & explicitly customized romanization propagate to Anki, Duolingo-origin `Word`/`Translation` take precedence over Sheet edits, unchanged entries are skipped via `contentHash`, and Anki notes use `Basic (and reversed card)` with `<summary style="font-size: 0.8em;">` on Back. | `[ ]` | `[ ]` | `[ ]` |
| 11 | **Exports (`APKG`, `CSV`, `XLSX`, `TSV`) & Scale** | Verify `#export-buttons` shows `APKG`, `CSV`, `XLSX` (`TSV` hidden by default). Export each format and inspect output (`.apkg` imports cleanly into Anki; `.csv`/`.tsv` have UTF-8 BOM; `.xlsx` opens cleanly). Toggle **Also export non-Duolingo words** (`#toggle-include-non-duo`) and verify manual rows are included/excluded. Test export/sync responsiveness with 5,000+ entries (no popup hang/crash). | `[ ]` | `[ ]` | `[ ]` |
| 12 | **Settings & Disconnect** | Toggle **Simplify Korean romanization** (`#chk-simplify-romanization`) and verify **no retroactive rewrite** occurs until next **Sanitize** or **Sync**, then verify all 8 Korean vowel rules (`ㅓ`->`ô`, `ㅕ`->`yô`, `ㅡ`->`ē`, `ㅐ`->`ê`, `ㅒ`->`yê`, `ㅙ`->`wê`, word-final `ㅢ`->`e`, word-medial `ㅢ`->`ēi`). Toggle **Disable romanization** (`#chk-disable-romanization`), update **Anki Deck Title** (`#input-anki-deck`), toggle/reorder exports in `#export-options-list` (enable `TSV`, move up/down), toggle **Hide connection buttons on Home** (`#chk-hide-home-connections`), and verify **Disconnect Google Sheets** (`#btn-disconnect-google`) / **Disconnect AnkiConnect** (`#btn-disconnect-anki`). | `[ ]` | `[ ]` | `[ ]` |

---

## 4. Rollback Strategy

### Trigger Conditions
Initiate rollback immediately if any of the following occur post-release:
- Extension popup or background service worker fails to boot, crashes, or triggers MV3 CSP/WASM errors.
- Duolingo API/DOM change causes incorrect `duo` row pruning or data loss during Sync/Sanitize.
- OAuth `launchWebAuthFlow` or Google Sheets `batchUpdate` regression affects > 1% of sync attempts or corrupts user sheets.
- High/critical security vulnerability discovered in bundled code or dependencies.

### Rollback Procedure
1. **Halt Store Distribution**:
   - **Chrome Web Store**: Pause staged rollout or unpublish/revert the active package in the Chrome Web Store Developer Dashboard; re-upload the last known-good signed `.zip` artifact if immediate downgrade is required.
   - **Mozilla Add-ons (AMO)**: Disable or revert the broken version in AMO Developer Hub (Desktop & Android listings) and restore/promote the prior signed `.xpi` release.
2. **Revert Repository & Cut Hotfix**:
   - On `main`, run `git revert <offending-commit>` (never force-push `main`), verify all automated gates (`typecheck`, `lint`, `test`, `build`, `web-ext lint`), and tag hotfix `v1.0.1`.
3. **User Communication & Data Safety**:
   - Publish a GitHub Release / store notice detailing the issue, affected versions, and safe fallback (manual **Export APKG** / **Export CSV** on Home without running destructive Sync/Sanitize).

---

## 5. `AGENTS.md` §8 Go / No-Go Sign-Off Block

> **Reminder (`AGENTS.md` §8)**: *"Do not proceed with the launch until the user has reviewed the checklist and the Go/No-Go recommendation."*

### Automated Gate Status (Verified Post-Hardening on `main` @ `e1633d2`)
- **Gate 1 — Automated Checks (`main` @ `e1633d2`)**:
  - `npx tsc --noEmit`: exit `0`
  - `npm run lint`: exit `0`
  - `npm test`: `12/12` test files, `191/191` tests passed (`4.78s`; 5,000-entry APKG export `520ms`)
  - `npm run build`: clean `dist/` (`popup.html`, `content.js` IIFE, `background.js` IIFE, `assets/sql-wasm.wasm`)
  - `npx web-ext lint --source-dir dist`: exit `0` (`0` errors, `0` notices, `1` expected dual-MV3 `BACKGROUND_SERVICE_WORKER_IGNORED` warning, `0` `DANGEROUS_EVAL` warnings)
  - `npm audit --omit=dev`: `0` vulnerabilities
- **Gate 2 — Review & Challenge (`main` @ `e1633d2`)**:
  - Gate 2 Reviewers (Shards 1 & 2) + Empirical Challenger: **PASS**

### Manual QA Sign-Off Status
- **Chrome Desktop**: `[ ]` Pending user manual QA
- **Firefox Desktop (`>= 140.0`)**: `[ ]` Pending user manual QA
- **Firefox Android (`>= 142.0`)**: `[ ]` Pending user manual QA

### Go / No-Go Recommendation
- **Current Recommendation**: **`[x] NO-GO (HOLD)` — Pending User Manual Cross-Browser QA & Store Packaging Sign-Off (`AGENTS.md` §8)** / `[ ] GO`
- **Rationale**:
  1. All Phase 4 automated quality, security, performance, and packaging-lint gates (Gate 1 & Gate 2 Reviewers Shards 1 & 2 + Empirical Challenger) have **PASSED** on `main` (`e1633d2`).
  2. Live Manual Cross-Browser QA (§3) on Chrome Desktop, Firefox Desktop, and Firefox Android (`web-ext run --target=firefox-android`), along with final store packaging/listing items (§2.4, §2.5) and explicit user approval per `AGENTS.md` §8, remain pending before store submission.
- **User Approval (`AGENTS.md` §8)**:
  - Reviewer: ______________________
  - Decision: `[ ] Approved for Chrome Web Store & AMO Launch` / `[ ] Hold`
  - Date: ______________________
