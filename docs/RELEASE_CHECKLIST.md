# Duovocab Release Readiness Checklist (`v1.0.0`)

Release readiness, automated BDD coverage, bare-minimum manual smoke checks, rollback strategy, and `AGENTS.md` §8 Go/No-Go gate for **Duovocab** (`manifest_version: 3`, `version: 1.0.0`).

> **Launch Gate Rule (`AGENTS.md` §8)**: Do **not** proceed with Chrome Web Store or Mozilla Add-ons (AMO) submission or public distribution until the user has reviewed this completed checklist and approved the Go/No-Go recommendation.

---

## 1. Distribution Targets

| Target Store | Platform / Browser | Manifest & Runtime Requirements | Status |
|---|---|---|---|
| **Chrome Web Store** | Google Chrome Desktop (MV3) | `background.service_worker: "background.js"`, `action.default_popup: "popup.html"`, `content_scripts` on `https://www.duolingo.com/*` | `[ ]` Ready |
| **Mozilla Add-ons (AMO)** | Mozilla Firefox Desktop (`>= 140.0`) | `browser_specific_settings.gecko.id: "duovocab@duovocab.ext"`, `strict_min_version: "140.0"`, `background.scripts: ["background.js"]`, `data_collection_permissions.required: ["none"]` | `[ ]` Ready |
| **Mozilla Add-ons (AMO)** | Mozilla Firefox Android (`>= 142.0`) | `browser_specific_settings.gecko_android.strict_min_version: "142.0"`, verified via `npx web-ext run --target=firefox-android --source-dir dist` | `[ ]` Ready |

**Out of Scope (V1)**: Opera, iOS Safari (`AnkiConnectDroid` instructions are omitted on iOS and removed on Firefox Android), direct AnkiWeb cloud login, non-Korean Simplify Romanization, and APKG audio/TTS bundling.

---

## 2. Automated Pre-Launch Verification (Verified on `feat/59-close-ext-tab-on-oauth`, stacked on PR #58 / `main` @ `d6d897d`)

### 2.1 Code Quality, Build & Packaging Gates
- [x] `npm run typecheck` (`npx tsc --noEmit`) exits `0`
- [x] `npm run lint` (`eslint .`) exits `0` (`0` errors, `0` warnings)
- [x] `npm test` (`vitest run`) passes **`17/17`** test files, **`361/361`** tests in `6.45s` (includes **`3/3`** BDD feature suites / **`82/82`** Gherkin steps via `npm run test:bdd`)
- [x] `npm run test:e2e` (`playwright test`) passes **`2/2`** real Chromium MV3 extension E2E tests (`4.3s`): popup boot with `0` console/page/CSP errors, real `sql-wasm.wasm` compilation under MV3 CSP, `declarativeNetRequestWithHostAccess` session rules `[1, 2]` registered, and real MV3 service-worker `addNotes` completion after `popup.close()` mid-flight + hydrated status on reopen
- [x] `npm run verify:archive` passes: runs `npx web-ext build`, verifies `duovocab-1.0.0.zip` (`9` required files, `manifest.version === package.json` `1.0.0`, real `48×48` & `128×128` PNG IHDR dimensions, zero `.env`/`.map`/`.ts`/`node_modules`/secrets)
- [x] `npm run build` produces clean `dist/` (`popup.html`, `content.js`, `background.js`, `manifest.json`, `icons/`, `assets/sql-wasm.wasm`)
- [x] `npx web-ext lint --source-dir dist` exits `0` (`0` errors, `0` notices, `1` expected dual-MV3 `BACKGROUND_SERVICE_WORKER_IGNORED` warning)
- [x] `manifest.json` and `package.json` versions match (`1.0.0`) with verified `48×48` and `128×128` icons

### 2.2 Security & Privacy
- [x] Zero committed OAuth client secrets, access tokens, Duolingo credentials, or `.env` files
- [x] `npm audit --omit=dev` reports **`0` vulnerabilities** (`xlsx` pinned to `0.20.3` tarball)
- [x] Minimal MV3 `permissions`: `["storage", "identity", "tabs", "cookies", "declarativeNetRequestWithHostAccess"]`
- [x] Minimal `host_permissions`: `["https://www.duolingo.com/*", "https://www.googleapis.com/*", "https://sheets.googleapis.com/*", "http://127.0.0.1:8765/*"]`
- [x] `browser_specific_settings.gecko.data_collection_permissions.required` is `["none"]`
- [x] MV3 CSP (`script-src 'self' 'wasm-unsafe-eval'; object-src 'self';`) with bundled local `assets/sql-wasm.wasm`
- [x] XSS prevention: `escapeHtml()` on Anki card fields, `createElement` + `textContent` in views, `isSafeHttpsUrl()` + `rel="noopener noreferrer"` on Sheets links and `OPEN` button, and sanitized Google OAuth error copy (`toFriendlyGoogleAuthError()`)

### 2.3 Performance & Anti-Ban
- [x] 5,000-entry export benchmarks pass (`CSV/TSV/XLSX` `307ms < 1,500ms`, `APKG` `594ms < 3,000ms`)
- [x] O(1) `Map` lookups via `normalizeWordKey()`, chunked `addNotes` (100/batch) + `notesInfo` (200/batch) with `AbortController` timeouts
- [x] Single-flight background execution (`DUOVOCAB_RUN_SYNC`, `DUOVOCAB_RUN_SANITIZE`, `DUOVOCAB_CONNECT_GOOGLE`, `DUOVOCAB_CONNECT_ANKI`) survives popup close and hydrates status on reopen
- [x] Duolingo pagination jitter (`350–750ms`) and exponential backoff on `429`/`5xx`

### 2.4 Automated BDD Coverage Matrix (`npm run test:bdd`)

All former manual QA matrix scenarios (`#1–#12`) are now covered by executable Gherkin specs running inside Vitest (`@amiceli/vitest-cucumber`):

| Area | Automated BDD Feature File | Verified Scenarios | Status |
|---|---|---|---|
| Boot, Manifest, CSP, Icons & Auth | [auth_and_connections.feature](../tests/bdd/features/auth_and_connections.feature) | MV3 `1.0.0` + WASM CSP + `data_collection_permissions: ["none"]` + icons; logged-out clickable Duolingo link without auto-opening tabs; course selection persistence; background Google OAuth provisioning + Sheets tab reveal; friendly session-expired message without internal flags; platform-specific Anki behavior (Desktop `2055492159`, Firefox Android disables `AnkiConnectDroid`/auto-sync, iOS hides `AnkiConnectDroid`) | `[x]` Pass |
| Sheets, Tagging, Sanitize & Import | [sheets_and_tagging.feature](../tests/bdd/features/sheets_and_tagging.feature) | White `OPEN` button at end of Actions row; single read-only yellow `duo` chip protected on row edit; ascending/descending 2-based bulk tagging + `duo` removal guard with warning; Sanitize incomplete/stale cleanup + logged-out guard + top-ordered `duo`; reactive Romanization hiding for Roman scripts (`de` vs `ko`); `.csv`/`.xlsx` templates (`EN -> KO`), strict CSV header rejection, partial XLSX import skipping `Notes` with warning | `[x]` Pass |
| Sync, Exports, Settings & A11y | [sync_export_and_settings.feature](../tests/bdd/features/sync_export_and_settings.feature) | Per-language deck isolation (`Korean [Duovocab]`, `German [Duovocab]`) + synonym dedup (`allowDuplicate: true, duplicateScope: 'deck'`); target-deck wipe recovery; background single-flight job deduplication & completion hydration; CSV/XLSX/TSV/APKG exports + `includeNonDuolingoWords` filter; all 8 Korean simplification vowels; keyboard tab navigation (`ArrowRight`/`End`/`Home`) and `aria-selected` states | `[x]` Pass |

---

## 3. Bare-Minimum Manual Smoke Checks

Everything automatable (unit, integration, BDD, real Chromium MV3 CSP/WASM/DNR/service-worker E2E, and store `.zip` + PNG dimension checks) is now **automated**. Only checks that genuinely require live third-party credentials, real Anki apps, or unsupported Playwright targets (unsigned Firefox extension loading) remain manual:

| # | Check | What Is Automated | Remaining Manual Action | Chrome Desktop | Firefox Desktop | Firefox Android |
|---|---|---|---|---|---|---|
| 1 | **Live Extension Load, Duolingo & Google OAuth** | Chromium load, `0` console/CSP errors, `sql-wasm.wasm`, DNR rules (`npm run test:e2e`); Firefox manifest lint (`npm run lint:ext`). *(Note: Playwright does not natively load unsigned WebExtensions in Firefox.)* | Open live Duolingo session & complete real Google OAuth consent once (also confirm popup boots cleanly in Firefox via `npx web-ext run [--target=firefox-android] --source-dir dist`). | `[x]` Pass | `[x]` Pass | `[x]` Pass |
| 2 | **Live Anki Sync / Import** | Popup-close mid-flight resilience + AnkiConnect v6 `addNotes` wire format in real Chromium MV3 service worker (`npm run test:e2e`). | One live sync against real Anki desktop (`127.0.0.1:8765`). *(Auto-sync removed on Firefox Android; manual `.apkg` export available.)* | `[x]` Pass | `[x]` Pass | N/A *(removed)* |
| 3 | **Store Submission** | `web-ext build` zip contents, `v1.0.0` match, zero forbidden files/secrets, and real `48×48` / `128×128` PNG IHDR dimensions (`npm run verify:archive`). | Upload archive, store listing copy, screenshots, and privacy justification (`data_collection_permissions: ["none"]`). | `[ ]` *(upload only)* | `[ ]` *(upload only)* | `[ ]` *(upload only)* |

---

## 4. Rollback Strategy

### Trigger Conditions
Initiate rollback immediately if post-release:
- Popup or background worker crashes or triggers MV3 CSP/WASM errors.
- Duolingo API/DOM change causes incorrect `duo` row pruning or data loss during Sync/Sanitize.
- OAuth `launchWebAuthFlow` or Google Sheets `batchUpdate` regression affects > 1% of syncs or corrupts user sheets.
- High/critical security vulnerability is discovered in bundled code or dependencies.

### Rollback Procedure
1. **Halt Distribution**: Pause rollout or revert to the last signed package in Chrome Web Store Developer Dashboard and AMO Developer Hub (Desktop & Android).
2. **Revert & Hotfix**: On `main`, run `git revert <offending-commit>` (never force-push `main`), re-run `typecheck`, `lint`, `test`, `build`, `lint:ext`, and tag `v1.0.1`.
3. **User Fallback**: Publish a release notice recommending manual **Export APKG** / **Export CSV** until fixed.

---

## 5. `AGENTS.md` §8 Go / No-Go Sign-Off Block

> **Reminder (`AGENTS.md` §8)**: *"Do not proceed with the launch until the user has reviewed the checklist and the Go/No-Go recommendation."*

### Automated Gate Status
- `npx tsc --noEmit`: EXIT `0`
- `npm run lint`: EXIT `0` (`0` errors, `0` warnings)
- `npm test`: **`17/17` test files, `361/361` tests passed** (`6.45s`; includes **`3/3` BDD feature suites / `82/82` steps**)
- `npm run test:e2e`: **`2/2` real Chromium MV3 E2E tests passed** (`4.3s`)
- `npm run verify:archive`: **PASS** (`duovocab-1.0.0.zip`, `9` files, `v1.0.0`, icons `48×48` & `128×128`, zero forbidden files)
- `npm run build`: EXIT `0` (`dist/` rebuilt)
- `npx web-ext lint --source-dir dist`: `0` errors, `0` notices (`1` pre-existing `BACKGROUND_SERVICE_WORKER_IGNORED` warning)
- `npm audit --omit=dev`: `0` vulnerabilities

### Go / No-Go Recommendation
- **Current Recommendation**: `[x] GO (Pending Merge of PR #58/#60, Store Upload & User Approval per AGENTS.md §8)` / `[ ] NO-GO (HOLD)`
- **Rationale**: All automated gates (unit, integration, performance, security, packaging-lint, archive, BDD, real Chromium MV3 E2E) and all live manual smoke checks pass across Chrome Desktop, Firefox Desktop, and Firefox Android (Anki auto-sync is N/A on Firefox Android — removed in #54, manual `.apkg` export available). Only merging PR #58/#60, uploading store packages/listings, and explicit user sign-off remain before submission.
- **User Approval (`AGENTS.md` §8)**:
  - Reviewer: ______________________
  - Decision: `[ ] Approved for Chrome Web Store & AMO Launch` / `[ ] Hold`
  - Date: ______________________
