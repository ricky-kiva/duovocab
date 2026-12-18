# Validation: Phase 4 — Quality Gates, Cross-Browser Verification & Release Readiness

## 1. Automated Gate Commands

All commands MUST exit `0` with zero warnings/errors blocking release:

```powershell
npm run typecheck
npm run lint
npm test
npm run build
npx web-ext lint --source-dir dist
npm audit --audit-level=high
```

---

## 2. Cross-Browser Manual QA Matrix (Task 4.2)

Verify on **Chrome Desktop** (unpacked `dist/`), **Firefox Desktop** (`npx web-ext run --source-dir dist`), and **Firefox Android** (`npx web-ext run --target=firefox-android --source-dir dist`):

| Flow / Scenario | Chrome Desktop | Firefox Desktop | Firefox Android |
|---|---|---|---|
| Extension loads with 0 console / MV3 CSP errors (`sql-wasm.wasm` OK) | [ ] | [ ] | [ ] |
| Logged-out Duolingo shows `#logged-out-banner`; never auto-opens a tab | [ ] | [ ] | [ ] |
| Logged-in Duolingo populates `#language-chooser` and persists course selection | [ ] | [ ] | [ ] |
| Google Sheets OAuth (`launchWebAuthFlow`) creates/opens `Duovocab/Duovocab` + per-course tab | [ ] | [ ] | [ ] |
| Spreadsheet tab hidden when disconnected; visible when connected | [ ] | [ ] | [ ] |
| Range Bulk Tagging (`index`, `word`, `translation`) + bold `duo` in Google Sheet | [ ] | [ ] | [ ] |
| Sanitize (logged-in updates/sorts; logged-out warns & skips `duo` pruning) | [ ] | [ ] | [ ] |
| Fill Romanization, Import (`.csv/.tsv/.xlsx/.xls`), & Base `.csv` Template download | [ ] | [ ] | [ ] |
| AnkiConnect / AnkiConnectDroid live check, setup guide, & mobile APKG notice | [ ] | [ ] | [ ] |
| Incremental Sync + Sheet custom tag/romanization propagation + `<summary style="font-size: 0.8em;">` | [ ] | [ ] | [ ] |
| Manual Exports: APKG, CSV, XLSX, TSV (hidden by default; order/visibility in Settings) | [ ] | [ ] | [ ] |
| Settings: Simplify Romanization (8 Korean rules on next Sanitize/Sync), Disable Romanization, Hide Home Connections | [ ] | [ ] | [ ] |

---

## 3. Launch-Readiness & Go/No-Go Checklist (`AGENTS.md` §8)

> **Gate Rule**: Do NOT publish to Chrome Web Store or Mozilla Add-ons (AMO) until the user reviews this completed checklist and approves the Go/No-Go recommendation.

### Code Quality & Verification (`§7`)
- [ ] `code-review-and-quality` completed; all findings resolved
- [ ] `code-simplification` completed after review
- [ ] `performance-optimization` verified for 5,000+ entries (`CSV/TSV/XLSX/diff < 1,500ms`, `APKG < 3,000ms`)
- [ ] `security-and-hardening` verified (HTML escaping in Anki cards, `textContent` UI, no `eval`)
- [ ] `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`, and `npx web-ext lint --source-dir dist` pass

### Security & Privacy
- [ ] Zero secrets, OAuth client secrets, tokens, or `.env` files in repository or `dist/`
- [ ] `npm audit --audit-level=high` reports 0 critical/high vulnerabilities
- [ ] Minimal MV3 `permissions` (`storage`, `identity`, `tabs`, `cookies`) and `host_permissions`
- [ ] `data_collection_permissions.required` set to `["none"]` in `manifest.json`

### Accessibility & UI (`DESIGN.md`)
- [ ] Keyboard navigation (`Tab` / `Enter` / `Space`) works across tabs, forms, toggles, and modals
- [ ] Text contrast meets WCAG 2.1 AA (`4.5:1`) on `#ffffff` canvas
- [ ] Responsive layout verified at desktop popup width and Firefox Android viewport

### Distribution Packaging (Chrome Web Store & AMO Desktop/Android)
- [ ] `manifest.json` version bumped per SemVer and matched to Git tag (`v1.0.0`)
- [ ] Extension icons (`48x48`, `128x128`) and store listing screenshots/privacy policy text prepared
- [ ] Clean production ZIP artifact built from `dist/` (`npx web-ext build --source-dir dist`)
- [ ] Changelog updated for initial release

### Rollback Plan
- **Trigger Conditions**: Crash/CSP failure in production extension, Duolingo API breakage causing data loss, or OAuth regression.
- **Steps**:
  1. Halt staged rollout / unpublish or revert version in Chrome Web Store & AMO Developer Hub.
  2. Roll back `main` via `git revert <commit>` and tag hotfix release (`v1.0.1`).
  3. Communicate known issue and workaround (e.g., manual `.apkg` / `.csv` export) in GitHub Releases.

### Go / No-Go Recommendation
- **Decision**: `[ ] GO` / `[ ] NO-GO` *(complete after Task 4.2)*
- **Summary of Evidence**: _(attach test counts, benchmark timings, `web-ext lint` output, and QA pass status)_
- **Blocking Issues (if any)**: _(list or state "None")_
- **User Sign-Off**: Pending user review per `AGENTS.md` §8.
