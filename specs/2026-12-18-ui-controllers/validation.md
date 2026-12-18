# Validation: Phase 3 — UI Shell, Views & Controllers

## 1. Automated Gate Commands

All commands MUST pass after merging Tasks 3.1, 3E, 3F, and 3G:

```powershell
npm run typecheck
npm run lint
npm test
npm run build
npx web-ext lint --source-dir dist
```

## 2. Shell & `DESIGN.md` Checklist

- [ ] `styles.css` contains zero remote `@import` rules and implements `#ffffff` canvas, `#58cc02` primary CTA pills with `#58a700` bottom lip, `#1cb0f6` secondary outline buttons, `#042c60` / `#58cc02` headings, and uppercase `0.8px`-tracked button labels.
- [ ] `#tab-spreadsheet` is hidden when `googleSheetsConnected === false` and revealed immediately upon connection.
- [ ] `#global-loading` displays during async extraction, sheet operations, sync, and export generation.
- [ ] All views construct DOM nodes using `createElement` / `textContent` (zero untrusted `innerHTML`).

## 3. Controller & View Tests

### Home (`tests/home.controller.test.ts`)
- [ ] `init()` never calls `tabs.create` to open `duolingo.com`; displays `#logged-out-banner` when unauthenticated and `#language-chooser` when authenticated.
- [ ] Disconnected connection buttons render in `#home-connections` unless `hideHomeConnections` is `true`.
- [ ] `detectPlatform()` hides AnkiConnectDroid on iOS and shows Firefox Mobile APK + APKG notices on Firefox Android.
- [ ] `#btn-sync` hides when neither Google Sheets nor AnkiConnect is connected.
- [ ] `#export-buttons` respects visibility/order (`tsv` hidden by default); `#toggle-include-non-duo` appears only when Google Sheets is connected.

### Spreadsheet (`tests/spreadsheet.controller.test.ts`)
- [ ] `updateRow` marks `romanizationCustomized = true`, saves to `CourseSyncCache.customRomanizedKeys`, and writes to Google Sheets.
- [ ] `bulkTag`, `sanitize` (including logged-out `null` warning), `fillRomanization`, `importFile`, and `downloadBaseTemplate` call services/repos cleanly and handle `GoogleAuthError(401)` by clearing stale tokens.

### Settings & Background (`tests/settings.controller.test.ts`)
- [ ] Toggling `simplifyRomanization` / `disableRomanization` saves settings without retroactively rewriting existing entries; informational note is visible.
- [ ] Export visibility/reordering and `ankiDeckTitle` persist via `StorageRepository`.
- [ ] Checking `hideHomeConnections` moves disconnected connection buttons into `#settings-connections`.
- [ ] `#input-google-client-id` and `#google-redirect-url` function without hardcoded client secrets.
