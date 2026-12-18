# Spec: Duovocab — Tech Stack & Constraints (V1)

## Objective

Define the approved technology stack, layered project structure, commands, testing strategy, performance targets, and operational boundaries for **Duovocab**.

---

## Tech Stack

| Layer / Concern | Choice | Notes |
|---|---|---|
| **Language** | TypeScript (`strict: true`) | Zero `any` in domain/service layers |
| **Extension Standard** | Manifest V3 (WebExtensions) | Targets **Chrome (Desktop)** & **Firefox (Desktop & Mobile)** |
| **Build & Bundling** | Vite | Multi-entry build (`popup`, `background`, `content`) |
| **Testing** | Vitest | Unit, integration, and 5,000-entry performance tests |
| **UI & Styling** | Vanilla TypeScript + CSS | Minimal footprint; implements [DESIGN.md](../DESIGN.md) |
| **Romanization** | `hangul-romanization`, `wanakana`, `pinyin-pro`, `transliteration` | Verify exact APIs via Context7/official docs before coding |
| **Export / Import** | `xlsx` (SheetJS), `sql.js` + `jszip` (APKG), RFC 4180 CSV/TSV | UTF-8 BOM for spreadsheet compatibility |
| **External APIs** | Duolingo same-origin API/DOM, Google Drive v3 & Sheets v4, AnkiConnect HTTP (`127.0.0.1:8765`) | OAuth2 via `identity.launchWebAuthFlow` |

---

## Commands

Verify against `package.json` once scaffolded:

```text
Build:      npm run build
Test:       npm test
Type check: npx tsc --noEmit
Lint:       npm run lint
Firefox QA: npx web-ext lint --source-dir dist
```

---

## Project Structure

Layered Architecture separating I/O, business logic, orchestration, and UI:

```text
src/
├── models/        # Domain types, schemas, interfaces (VocabEntry, AppSettings, SyncDiff)
├── repositories/  # External I/O (duolingo.repo, storage.repo, sheets.repo, anki.repo)
├── services/      # Pure business logic (romanize, sync, spreadsheet, anki-card, export)
├── controllers/   # UI & background orchestration + loading-state management
├── ui/            # Popup shell, styles.css (DESIGN.md), Home/Spreadsheet/Settings views
└── content/       # Same-origin Duolingo page bridge (duolingo.content.ts)
tests/             # Unit, integration, and performance tests mirroring src/
specs/             # Project constitution (mission, tech-stack, roadmap) and module specs
docs/adr/          # Architecture Decision Records for critical features
```

---

## Code Style

Keep services pure and repository boundaries explicit via dependency injection:

```typescript
export interface RomanizeOptions {
  readonly disableRomanization: boolean;
  readonly simplifyRomanization: boolean;
}

export function formatVocabRomanization(
  word: string,
  opts: RomanizeOptions
): string {
  if (opts.disableRomanization || !isNonRomanScript(word)) return '';
  const base = transliterateWord(word);
  return opts.simplifyRomanization && isKorean(word)
    ? applyKoreanSimplification(base, word)
    : base;
}
```

- **Naming**: Kebab-case files (`sync.service.ts`), PascalCase types, camelCase functions.
- **UI**: Follow [DESIGN.md](../DESIGN.md) (`#ffffff` canvas, `#58cc02` primary CTA pills with `#58a700` bottom-shadow lip, `#1cb0f6` secondary buttons, `DIN Round` / `Feather` font stack, uppercase `0.8px`-tracked CTAs).

---

## Testing Strategy

- **Unit Tests (`tests/*.service.test.ts`)**: Cover Korean Simplify Romanization (all 8 vowel rules), Disable Romanization, non-Roman detection, Sanitize rules, range Bulk Tagging, `.csv`/`.tsv`/`.xlsx`/`.xls` Import + base `.csv` template, Incremental Sync & precedence, Anki card `<summary>` `0.8em` HTML, and CSV/TSV/XLSX/APKG outputs.
- **Integration Tests**: Mock `storage.repo`, `sheets.repo`, and `anki.repo` to verify end-to-end Sync, hash change detection, and `Also export non-Duolingo words`.
- **Performance Benchmark**: Assert export and diffing of 5,000+ entries completes fast without excessive memory allocation.
- **Manual QA**: Chrome Desktop unpacked load, Firefox Desktop & Firefox Android (`web-ext`), live Duolingo session, Google Sheets OAuth, and AnkiConnect / AnkiConnectDroid / APKG import.

---

## Constraints & Boundaries

- **Anti-Ban**: Never scrape headless or store Duolingo passwords; use active browser session only with `350–750ms` randomized pagination jitter and exponential backoff on `429`/`5xx`.
- **Performance**: Use `Map`-based O(1) lookups, content hashing to skip unchanged rows, chunked AnkiConnect requests, and single-batch Google Sheets `batchUpdate` calls.
- **Always**: Run `npm test` and `npx tsc --noEmit` before commits; verify external library/API behavior via official docs/Context7; follow Issue → Branch → PR workflow.
- **Ask First**: Adding npm dependencies, expanding `manifest.json` host permissions, or altering Drive/Anki schemas.
- **Never**: Commit OAuth client secrets/tokens/`.env`, store Duolingo credentials, weaken TypeScript/lint rules, or skip/delete failing tests.
