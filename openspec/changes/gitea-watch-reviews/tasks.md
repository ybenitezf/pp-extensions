# Tasks

## 1. Review state and quiet-start findings

- [x] 1.1 Add the review fields to the module's API types and `toldReviewIds: number[]` to `Watch`. In `readState`, default a missing told review list to an empty list so an existing `watches.json` loads. Verify with `./scripts/check.sh` printing exit code 0 and a check that an old watch object without `toldReviewIds` reads with an empty list.

- [x] 1.2 Extend `findingsOf` to accept reviews, `toldReviewIds`, and `startedAt`. Ignore comments, statuses, and reviews whose `created_at` or `submitted_at` is before the start second of `startedAt` or has no valid time, and mark those ids told, except a `PENDING` review, which stays untold. An item in the start second counts as new. Report every unseen review verdict (`APPROVED`, `REQUEST_CHANGES`, `COMMENT`, ignoring case) regardless of its author; skip `PENDING` unmarked, and skip and mark told every other state such as `REQUEST_REVIEW` or `DISMISSED`. Do not report an already-told review again when its `dismissed` or `stale` flag changes. Verify with `node extensions/gitea-watch/gitea-watch.test.ts` covering quiet start, a pending review at start and after submission, a review from a non-collaborator, a told review, and a re-review id.

- [x] 1.3 Update the findings fixture and tests so existing comment-author and CI checks still pass with the new `findingsOf` signature and the started-time values. Verify with `node extensions/gitea-watch/gitea-watch.test.ts` passing and the token account's own comment still counted.

## 2. Polling, links, and delivery

- [x] 2.1 Add the reviews GET (`/api/v1/repos/{owner}/{repo}/pulls/{index}/reviews?limit=50`) to `look`, pass the reviews and `watch.startedAt` into `findingsOf`, and store returned review ids in `toldReviewIds` only after delivery or ignoring. Verify with `./scripts/check.sh` printing exit code 0 and a test look or unit check with fixture reviews.

- [x] 2.2 Change review and comment findings to the minimal notification: no body text; review payload names reviewer, state with its `dismissed` and `stale` flags when true, line-comment count when present, `html_url`, review API path, and line-comments API path when the count is positive or unknown; comment payload names author, `html_url`, and comment API path. Keep CI status messages as they are. Use the new durable review key `gitea-watch-<owner>-<repo>-<index>-review-<id>`. Verify with the test that review and comment payloads contain the links and no body text.

- [x] 2.3 Update `extensions/gitea-watch/README.md` and the module comment at the top of `gitea-watch.ts`: reviews endpoint, quiet start, minimal notifications, and on-demand reading with `tea api`, the browser, or `curl`. Verify with `grep` that the page names the reviews endpoint and `tea api`, and with `./scripts/check.sh` printing exit code 0.

## 3. Change checks

- [x] 3.1 Run `node extensions/gitea-watch/gitea-watch.test.ts`, `./scripts/check.sh`, and `openspec validate gitea-watch-reviews --strict`; all must pass. Then run `git diff --check` to confirm no whitespace errors.

## Workflow follow-up

- Commit the change artifacts as `chore: add openspec change for gitea-watch-reviews`.
- Review with `dual-team-code-review` until no issues remain, then simplify if needed.
- Commit the module as `fix: report PR reviews in gitea-watch` after `./scripts/check.sh` prints exit code 0.
- Push only the current branch as `git push origin HEAD`.
- Archive the change after the review, if requested.
