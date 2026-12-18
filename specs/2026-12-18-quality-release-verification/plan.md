# Implementation Plan: Phase 4 — Quality Gates, Cross-Browser Verification & Release Readiness

Source specs: [requirements.md](./requirements.md), [mission.md](../mission.md), [tech-stack.md](../tech-stack.md), [roadmap.md](../roadmap.md), [AGENTS.md](../../AGENTS.md) (§7–8)  
Tracker: GitHub Issues & PRs per `AGENTS.md` §4 (Issue `chore/4-quality-release-gate` → Branch → PR → merge `main`).

## Overview

Run the mandatory `AGENTS.md` §7 review, simplification, performance, and security hardening pipeline across the completed codebase, execute cross-browser manual QA on Chrome Desktop and Firefox Desktop/Android, and produce the `AGENTS.md` §8 launch-readiness checklist and Go/No-Go recommendation for user approval.

## Architecture Decisions

- **Sequential §7 Pipeline**: Run `code-review-and-quality` before `code-simplification` so simplification never obscures review findings, followed by `performance-optimization` and `security-and-hardening`.
- **Release Gate Freeze**: Present the completed Go/No-Go checklist and rollback plan in `validation.md` (and PR/summary) for explicit user sign-off prior to store upload or Git release tagging.

## Task Groups

### Task 4.1: Automated Review & Hardening Pipeline (`AGENTS.md` §7)
- **Branch / PR**: `chore/4-quality-release-gate` (linked GitHub Issue)
- **Description:** Execute `code-review-and-quality` → `code-simplification` → `performance-optimization` → `security-and-hardening`, applying targeted fixes across `src/` and `tests/` and verifying `npm audit` and 5,000-entry benchmarks.
- **Acceptance criteria:**
  - [ ] All 4 §7 skills executed with findings resolved or documented; zero `any`, zero `console.log` debug statements, and clean error handling across repositories/controllers.
  - [ ] 5,000-entry diff & export benchmarks pass (`CSV/TSV/XLSX/diff < 1,500ms`, `APKG < 3,000ms`).
  - [ ] Security audit confirms XSS escaping in Anki HTML & UI views, minimal MV3 permissions/CSP, zero leaked secrets, and clean `npm audit` (no unresolved high/critical CVEs).
- **Verification:** `npm run typecheck; npm run lint; npm test; npm run build; npx web-ext lint --source-dir dist`
- **Dependencies:** Phase 3 Checkpoint
- **Exclusive owned files:**
  - Targeted hardening/simplification fixes in `src/` & `tests/`
  - `docs/adr/*` (if any new architectural decision arises)
- **Estimated scope:** M

---

### Task 4.2: Cross-Browser Manual QA
- **Description:** Execute the Cross-Browser Manual QA matrix in Chrome Desktop (unpacked), Firefox Desktop (`web-ext run`), and Firefox Mobile Android (`web-ext run --target=firefox-android`), testing logged-out warning, Language Chooser, Google Sheets OAuth + Spreadsheet ops, AnkiConnect/AnkiConnectDroid/APKG notices, and all 4 exports.
- **Acceptance criteria:**
  - [ ] Chrome Desktop unpacked extension loads and passes all end-to-end flows with zero console/CSP errors.
  - [ ] Firefox Desktop and Firefox Android (`gecko >= 140.0`, `gecko_android >= 142.0`) load cleanly via `web-ext` and pass platform-specific checks (Firefox Mobile notice + AnkiConnectDroid flow, iOS hiding verified).
- **Verification:** All items in `validation.md` §2 Cross-Browser Manual QA Matrix marked Pass with browser/version evidence.
- **Dependencies:** Task 4.1
- **Exclusive owned files:** None (verification evidence recorded in `validation.md` / PR)
- **Estimated scope:** S

---

### Task 4.3: Release Readiness & Go/No-Go Gate (`AGENTS.md` §8)
- **Description:** Execute the `shipping-and-launch` skill to complete the Chrome Web Store & Mozilla AMO (Desktop + Android) launch-readiness checklist, document the rollback plan, and deliver a clear **Go/No-Go recommendation** to the user.
- **Acceptance criteria:**
  - [ ] Launch-readiness checklist (Code Quality, Security, Performance, Accessibility, Store Packaging, Documentation/Changelog, Rollback Plan) completed.
  - [ ] Clear **Go/No-Go recommendation** presented to the user; release/submission held pending user approval.
- **Verification:** User reviews completed `validation.md` §3 Go/No-Go checklist and approves launch.
- **Dependencies:** Task 4.2
- **Exclusive owned files:** `specs/2026-12-18-quality-release-verification/validation.md` (evidence sign-off)
- **Estimated scope:** S

---

### Checkpoint 4: Release Ready & Complete
- [ ] All automated gates and manual QA matrices green
- [ ] PR for `chore/4-quality-release-gate` reviewed and merged to `main`; all issues closed and branches deleted
- [ ] User has reviewed and approved the `AGENTS.md` §8 checklist and Go/No-Go recommendation

## Risks & Mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| `xlsx` or `sql.js` dependency CVE flagged by `npm audit` | High | Pin patched `xlsx` (`0.20.3` tarball) and verify `npm audit` before launch. |
| Firefox Android `launchWebAuthFlow` or `AnkiConnectDroid` loopback quirks | Medium | Test on actual Android device/emulator via `web-ext` and verify APKG semi-automatic notice fallback. |
| Store rejection due to broad permissions or remote code | High | Minimal `host_permissions`, `data_collection_permissions: ["none"]`, zero remote scripts/fonts. |
