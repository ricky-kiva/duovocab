# Validation: Phase 1 — Foundation, Scaffold & Domain Contracts

## 1. Automated Gate Commands

All commands MUST exit `0` with zero errors or skipped tests:

```powershell
npm run typecheck
npm run lint
npm test
npm run build
npx web-ext lint --source-dir dist
```

## 2. Build & Manifest Verification

- [ ] `dist/manifest.json` exists, is valid MV3 JSON, and passes `web-ext lint` with 0 errors.
- [ ] `dist/popup.html` sits at `dist/` root matching `action.default_popup`.
- [ ] `dist/content.js` and `dist/background.js` exist as standalone IIFE bundles with zero top-level `import` statements.
- [ ] `dist/assets/sql-wasm.wasm` and `dist/icons/icon-48.png`, `dist/icons/icon-128.png` are present.
- [ ] Zero secrets, OAuth client secrets, or `.env` files are tracked by Git.

## 3. Unit Test & Contract Checklist

- [ ] `normalizeWordKey` trims whitespace, normalizes Unicode NFC, and lowercases consistently.
- [ ] `deduplicateLexemes` merges distinct non-empty translations with `', '` in deterministic first-seen order.
- [ ] `computeEntryContentHash` produces deterministic hashes sensitive to changes in `word`, `translation`, `romanization`, and `tags`.
- [ ] `detectPlatform` accurately identifies Firefox, Firefox Mobile (`Android` + `Firefox`), and iOS user agents.
- [ ] `StorageRepository.getSettings()` merges partial/corrupt stored objects with `DEFAULT_APP_SETTINGS` and preserves all 4 `exportOptions` (`apkg`, `csv`, `xlsx`, `tsv` hidden by default).
- [ ] `StorageRepository.clearGoogleTokenOnly()` clears only token and expiry while retaining spreadsheet metadata; `clearGoogleConnection()` resets full Google connection state.
- [ ] `StorageRepository.getCourseSyncCache()` / `saveCourseSyncCache()` / `clearCourseSyncCache()` isolate state per `courseKey`.

## 4. Merge Readiness

- [ ] All Phase 1 acceptance criteria checked off.
- [ ] PR linked to Issue `#4` (`Closes #4`) reviewed and ready for merge to `main`.
