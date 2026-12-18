# Requirements: Phase 3 — UI Shell, Views & Controllers

Source specs: [mission.md](../mission.md), [tech-stack.md](../tech-stack.md), [roadmap.md](../roadmap.md), [DESIGN.md](../../DESIGN.md)

## 1. Scope

Phase 3 delivers the cross-platform popup UI, `DESIGN.md` visual system, tab controllers, and background OAuth/messaging worker:

- **Task 3.1**: Popup shell, 3-tab router (`Home`, conditional `Spreadsheet`, `Settings`), global loading indicator, and `styles.css`.
- **Task 3E (Worker E)**: `home.controller.ts` & `home.view.ts`.
- **Task 3F (Worker F)**: `spreadsheet.controller.ts` & `spreadsheet.view.ts`.
- **Task 3G (Worker G)**: `settings.controller.ts`, `settings.view.ts`, and `background.controller.ts`.

## 2. Architectural & Product Decisions

### Visual Design System (`DESIGN.md`)
- **Canvas & Palette**: Pure `#ffffff` canvas; `#58cc02` owl-green primary CTA pills (`16px` radius, `3–4px` `#58a700` bottom-shadow lip, uppercase `15px` bold `0.8px`-tracked labels); `#1cb0f6` macaw-blue outline secondary buttons; `#042c60` navy display / `#58cc02` section headings; `#ff4b4b` errors; `#ff9600` notices; `#e5e5e5` `1px` hairlines.
- **Typography & CSP**: Font stack `'DIN Round', 'Quicksand', 'Nunito', ui-rounded, 'SF Pro Rounded', system-ui, sans-serif` (weights `500` body, `700` headings/UI). Zero remote `@import` rules so MV3 `style-src`/`font-src 'self'` never fails.
- **Responsive Layout**: Floating desktop popup (`380–420px` min width) + mobile-responsive layout for Firefox Android.

### Shell & Global Navigation (`Task 3.1`)
- Stable global IDs: `#global-loading`, `#tab-home`, `#tab-spreadsheet`, `#tab-settings`.
- `#tab-spreadsheet` is hidden whenever `googleSheetsConnected === false`.
- `#global-loading` displays a visible spinner/status indicator whenever any controller reports `OperationStatus.loading === true`.

### Home Tab (`Task 3E`)
- **Top Language Chooser** (`#language-chooser`): Fetches enrolled courses on `init()` without auto-opening a `duolingo.com` tab; shows `#logged-out-banner` with login prompt if unauthenticated.
- **Connections** (`#home-connections`, `#btn-connect-google`, `#btn-connect-anki`): Renders only disconnected services; hidden from Home when `hideHomeConnections === true`.
- **Anki Setup & Mobile Notices** (`#anki-guide`, `#firefox-mobile-notice`): Minimal AnkiConnect setup guide + live install check; uses `detectPlatform()` to hide `AnkiConnectDroid` on iOS and show Firefox Mobile APK setup + semi-automatic `.apkg` import notice.
- **Sync & Export** (`#home-sync-section`, `#btn-sync`, `#export-buttons`, `#spreadsheet-tags-notice`, `#toggle-include-non-duo`): Sync shown only when Google Sheets or AnkiConnect is connected; export buttons filtered & ordered by `AppSettings.exportOptions`; `Also export non-Duolingo words` toggle visible only when Google Sheets is connected.
- **Export Data Sourcing**: Merges Duolingo + Spreadsheet (if connected, respecting `includeNonDuolingoWords`, custom tags, `romanizationCustomized`) or exports Duolingo-only (`['duo']`).

### Spreadsheet Tab (`Task 3F`)
- Visible only when Google Sheets is connected; displays/edits `Duovocab/Duovocab` rows (`#spreadsheet-table`) for the active course tab.
- Editing a row's romanization sets `romanizationCustomized = true`, persists to `CourseSyncCache.customRomanizedKeys`, and writes back to Google Sheets.
- Includes range **Bulk Tagging** (`#bulk-tag-form`), **Sanitize** (`#btn-sanitize`), **Fill Romanization** (`#btn-fill-romanization`), and **Import** (`#input-import-file` for `.csv, .tsv, .xlsx, .xls`) with mini notice below to download the base `.csv` template (`#btn-download-template`).

### Settings Tab & Background Worker (`Task 3G`)
- **Romanization Settings**: `#chk-simplify-romanization` with explicit note ("takes effect on next Sanitize or Sync") and `#chk-disable-romanization`.
- **Anki & Export Config**: `#input-anki-deck` (default `Duovocab`), `#export-options-list` (visibility toggle + reordering; `TSV` hidden by default), `#chk-hide-home-connections` (renders disconnected connection buttons directly below in `#settings-connections` when checked).
- **OAuth Config & Disconnect**: `#input-google-client-id` + `#google-redirect-url` (`browser.identity.getRedirectURL()`, optional `VITE_GOOGLE_CLIENT_ID` fallback, zero hardcoded secrets), `#btn-disconnect-google`, `#btn-disconnect-anki`.
- **Background Controller (`background.controller.ts`)**: Handles `DUOVOCAB_GOOGLE_AUTH` (`browser.identity.launchWebAuthFlow` `response_type=token`), `DUOVOCAB_CHECK_DUOLINGO_AUTH`, and `DUOVOCAB_FETCH_DUOLINGO`.

## 3. Invariants

- **Strict XSS Safety**: All UI views MUST construct dynamic nodes via `document.createElement` and `textContent`; NEVER assign untrusted Duolingo/Spreadsheet strings to `innerHTML`.
- **Token Expiry & `401` Recovery**: Controllers check `googleTokenExpiresAt` (60s buffer), attempt silent `interactive: false` refresh, and on failure or `GoogleAuthError(401)` call `clearGoogleTokenOnly()` and prompt reconnect.
- **Stable DOM IDs**: All frozen IDs (`#global-loading`, `#tab-*`, `#logged-out-banner`, `#language-chooser`, etc.) MUST match `SPEC.md` §3.13 for integration tests.
