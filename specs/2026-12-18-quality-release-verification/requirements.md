# Requirements: Phase 4 — Quality Gates, Cross-Browser Verification & Release Readiness

Source specs: [mission.md](../mission.md), [tech-stack.md](../tech-stack.md), [roadmap.md](../roadmap.md), [AGENTS.md](../../AGENTS.md) (§7–8)

## 1. Scope

Phase 4 verifies end-to-end quality, performance, security, cross-browser runtime behavior, and release readiness before any store submission or distribution:

- **Task 4.1**: Mandatory `AGENTS.md` §7 review & hardening pipeline (`code-review-and-quality` → `code-simplification` → `performance-optimization` → `security-and-hardening`).
- **Task 4.2**: Cross-browser manual QA across **Google Chrome (Desktop)**, **Mozilla Firefox (Desktop)**, and **Mozilla Firefox (Android)** via `web-ext`.
- **Task 4.3 (`AGENTS.md` §8)**: `shipping-and-launch` launch-readiness checklist, rollback plan, and **Go/No-Go recommendation** presented to the user before launch.

## 2. Quality, Security & Performance Invariants

1. **Mandatory §7 Review Order**:
   - Execute `code-review-and-quality`, then `code-simplification`, then `performance-optimization` (5,000+ entries sync/export memory & speed), then `security-and-hardening`.
2. **Performance Targets (5,000+ Entries)**:
   - O(1) `Map` indexing (`normalizeWordKey`), deterministic `contentHash` skipping unchanged Anki notes, 100-note AnkiConnect chunks, and single-batch Google Sheets writes.
   - Benchmarks pass without UI freeze or memory spikes (`CSV/TSV/XLSX/diff < 1,500ms`, `APKG < 3,000ms`).
3. **Security & Hardening Boundaries**:
   - Zero committed OAuth client secrets, access tokens, Duolingo credentials, or `.env` files (`git diff` & `npm audit` clean of high/critical issues).
   - Minimal OAuth scopes (`drive.file` and `spreadsheets`) and host permissions (`duolingo.com`, `googleapis.com`, `sheets.googleapis.com`, `127.0.0.1:8765`).
   - Strict XSS prevention: `escapeHtml()` on all Anki `<summary style="font-size: 0.8em;">` and Front/Back note templates; `createElement`/`textContent` only in UI views; no `eval` or `<all_urls>` `web_accessible_resources`.
   - MV3 CSP (`script-src 'self' 'wasm-unsafe-eval'; object-src 'self';`) verified with `sql-wasm.wasm` loading cleanly.
4. **Cross-Browser Packaging**:
   - Clean `dist/` build passes `npx web-ext lint --source-dir dist` with zero errors.
   - Works on Chrome Desktop (unpacked MV3), Firefox Desktop (`web-ext run`), and Firefox Android (`web-ext run --target=firefox-android`).
5. **Release Gate (`AGENTS.md` §8)**:
   - Do **NOT** publish or distribute to Chrome Web Store or Mozilla Add-ons (AMO) until the user reviews the completed launch-readiness checklist and Go/No-Go recommendation.
