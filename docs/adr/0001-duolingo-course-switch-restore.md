# ADR 0001: Automatic Duolingo Course Switch-and-Restore for Inactive Courses

- **Status**: Accepted
- **Date**: 2026-12-20
- **Issue**: [#43](https://github.com/ricky-kiva/duovocab/issues/43)

## Context

Duolingo's `GET /2017-06-30/users/{id}?fields=id,currentCourseId,courses,currentCourse` endpoint only returns `pathSectioned` (required to build `progressedSkills`) for the user's currently active `currentCourseId`. For any inactive enrolled course:
- `GET .../learned-lexemes` returns `404 No static resource`.
- `POST .../learned-lexemes` returns `200 OK` with `learnedLexemes: []` when `progressedSkills` is empty.
- The legacy `/vocabulary/overview` endpoint is deprecated.

## Decision

When the course selected in Duovocab differs from Duolingo's active `currentCourseId`, Duovocab automatically switches to the target course inside the extension request, fetches its vocabulary, and restores the original active course:

1. **Serialize** switches with an in-process promise queue so concurrent syncs cannot race or restore the wrong `currentCourseId`.
2. **Switch**: `PATCH /2017-06-30/users/{userId}` with `{ currentCourseId: targetCourseId }`.
3. **Read target context & lexemes**: Re-fetch `currentCourse` (with one brief retry if Duolingo reports the old course due to eventual consistency), then `POST .../courses/{learning}/{from}/learned-lexemes`.
4. **Restore in `finally`**: Always `PATCH` back to `originalCourseId`, retrying up to 2 times (`300ms`, `600ms`) on transient failure.
5. **Origin/Referer DNR rule**: Extend the `declarativeNetRequestWithHostAccess` session rules to cover `PATCH /2017-06-30/users/*` so background service worker requests carry `Origin: https://www.duolingo.com`.

## Safety Invariants

- Never switch when the requested course is already active or when `originalCourseId` / `targetCourseId` cannot be verified from Duolingo's `courses` payload.
- Never scrape an open `/practice-hub/words` tab DOM when switching courses (the open tab still renders the original course).
- Never swallow restore failures: return synced words with an explicit `warning` (or append the restore error to the thrown error) instructing the user to switch back on `duolingo.com`.
- Never log or persist `jwt_token` values.

## Trade-Offs

- Temporarily mutates the user's live `currentCourseId` for ~1–2 seconds; a browser crash or extended network outage during restore could leave Duolingo on the target course until switched back manually.
- Running the switch inside `background.js` (or content script) prevents popup dismissal from aborting the restore.
