# Design

## Context

See `proposal.md` — Why. The watch is still 1 module, `extensions/gitea-watch/gitea-watch.ts`, with the tool
`gitea_watch_pr`, the command `/gitea-watch`, and `watches.json` under `gitea-watch/` in `host.dataDir`. A look
already reads the pull request, the head-commit statuses, and the issue comments. It filters comments by an allowed
set of logins, delivers through `host.inbox.deliver` with durable keys, and arms a timer per watch on module load.

The verified Gitea API facts that shape this design:
- `GET /api/v1/repos/{owner}/{repo}/pulls/{index}/reviews` returns reviews with `id`, `state`, `body`,
  `user.login`, `submitted_at`, `dismissed`, `stale`, `comments_count`, and `html_url`.
- A submitted review on the owner's instance had `state` `APPROVED` with `dismissed: true` and `stale: true`
  after a new commit; those flags change on the same id.
- `GET /api/v1/repos/{owner}/{repo}/pulls/{index}/reviews/{id}/comments` lists the review's line comments, and
  `GET /api/v1/repos/{owner}/{repo}/pulls/{index}/reviews/{id}` reads one review. The older
  `/pulls/{index}/comments` path answers 404 on the instance, so line comments must use the review path.
- `GET /api/v1/repos/{owner}/{repo}/issues/comments/{id}` reads one issue comment.
- Gitea lists comments and reviews ascending by id and returns the list total in `X-Total-Count`, so the last page
  holds the newest items.
- Each record of the head-commit statuses and the issue comments carries `created_at`, used for the quiet-start
  boundary.
- The `tea` CLI is installed in this environment, logged in to `git.ai2iu.com`, and `tea api <path>` returns the
  authenticated JSON; the `tea` login may not exist for another configured instance.

## Goals / Non-Goals

**Goals:**
- Report unseen submitted reviews once, with every reviewer counted and line comments discoverable.
- Start quiet: only activity after the second of `startedAt` reaches the session.
- Keep payloads small: identity, state or status, and links, with full text available on demand.
- Keep one module, the same tool and command, and backward-readable `watches.json` files.

**Non-Goals:**
- No new extension tool, command, setting, or dependency.
- No request for every review's line comments during a look; the session fetches them on demand.
- No skip of the token account's own comments or reviews.
- No reporting of `PENDING` drafts or later `dismissed`/`stale` changes on an already-seen review.
- No pagination beyond the backward and forward page walk of the comments and reviews lists.

## Decisions

**Settings.** `gitea_url` must be an http or https URL without a username or password; another scheme or
userinfo counts as not set, so the module polls nothing and the tool names `gitea_url` as missing. The base URL
uses origin and path only, without query, fragment, or trailing slash. `poll_minutes` accepts whole minutes from 1
to 35791 and otherwise uses 5. `gitea_token` is a secret setting and core hides it. The look requests the statuses
only when `pull.head.sha` is 7 to 64 hex characters; another sha skips the statuses request without failing.

**Pull request argument.** The 3 forms of the tool name a pull request. The owner and repo names in the address,
URL, and session remote forms must match `[A-Za-z0-9_.-]+` and not be all dots. The pull request number must be a
positive safe integer in every form. A URL needs exactly the path `/owner/repo/pulls/<number>`; extra segments are
refused. A bad name, number, or path gives the tool an error.

**Delivery order.** A look delivers review verdict findings before comments and CI statuses, so a message cap that
fills during the look does not starve a review verdict; the remaining findings stay untold and the watch ends after
the tenth message, so they are not delivered later.

**Read reviews in each look.** Add a 4th GET in `look`:
`/api/v1/repos/{owner}/{repo}/pulls/{index}/reviews?limit=50`. The review type reads `id`, `state`,
`user.login`, `submitted_at`, `comments_count`, `dismissed`, `stale`, and `html_url`. Only the verdict
states `APPROVED`, `REQUEST_CHANGES`, and `COMMENT`, ignoring case, become findings; the state is stored
uppercase. A review in state `PENDING` is skipped unmarked: it is never added to `toldReviewIds`, so its later submitted
state reports with the same id. A 404 from the first reviews request is treated as no reviews for an older Gitea;
a 404 on a later reviews page fails the look, like any other failed read, and counts toward the failure end. Every other state, such as the `REQUEST_REVIEW`
rows that Gitea returns for review requests, is skipped and marked told. The allowed-login set is not applied,
because the issue asks for every verdict review and a team member may not be listed as a direct collaborator.
`dismissed` and `stale` ride on the finding and show in the state line; an id is told once, so a later flag change
on a told id sends nothing.

Both list endpoints (comments and reviews) use 50-item pages and carry `X-Total-Count`. One helper reads a list.
With a valid total it collects the first page-1 response, reads the last page (`ceil(total/50)`), and walks back
page by page, collecting and deduping items, until page 1 or a valid pre-start candidate page, capped at 20 pages
without failing. A candidate is a comment or a verdict review with a valid non-zero time before the start second.
Such a page stops the walk even when that item's id was told; a told id at or after the start second, a non-verdict
row, or a row without a valid time never stops the walk, so a kept untold item on an earlier page is still found.
An empty last page from an overreported total steps back a page. This covers new items that span a page boundary,
and the page-1 response is kept even when the walk stops earlier. Without a valid header it reads forward from page 1 until a
page is not full, repeats ids already read, or reaches the 20-page cap. Only a 404 on the first reviews request
counts as no reviews; a 404 on a later reviews page fails the look so earlier findings stay untold.

**One look at a time for each watch.** An in-flight set holds the ids of looks that are running. A look for a
watch that is already in flight returns at once, because the paged comments and reviews reads make a look slower and
two overlapping looks of one watch could read the same pages and send the same findings twice.

**Quiet start by time.** Keep `startedAt` as the boundary instead of adding a persisted baseline flag or snapshot.
API timestamps have second resolution, so the boundary is the start second: `Math.floor(startedAt / 1000) * 1000`.
In `findingsOf`, an item whose time is before the start second, missing, or invalid is ignored and its id is marked
told (a `PENDING` review stays unmarked). An item in the same second as `startedAt` counts as new. Times are
`created_at` for comments and statuses and `submitted_at` for reviews. A new watch therefore starts with empty told
lists and still ignores existing history on its first look. An existing watch after the upgrade has no
`toldReviewIds`; `readState` defaults the list to empty, and the same time filter ignores its older reviews while
reporting later ones. Alternative considered: fetch a baseline snapshot at watch start. It costs extra requests in
the tool call and does not handle downtime as cleanly; the timestamp rule reuses a field already on every saved
watch.

**Minimal notification with links.** Remove body text from findings and from `payloadFor`; remove `quoteLines` and
`BODY_MAX`. A comment finding carries `author`, `html_url`, and the API path; a review finding carries
`reviewer`, `state`, `commentsCount` when given, `html_url`, the review API path, and the line-comments API
path. Build absolute API links from `settings.url`. The notification lists the PR address, what changed, the
review state with its `dismissed` and `stale` flags when true, the line-comment count when present for a
review, `View: <html_url>`, and `API: <path>` (plus the line-comments API path for a review when the count is
positive or unknown). CI status notifications stay as they
are. The payload text comes from outside, so one `defang` layer goes over the final message when the host gives
one. A `View` link is kept only when `html_url` is http(s) on the configured `gitea_url` origin, using its
scheme, host, and path; a missing, invalid, or off-origin `html_url` falls back to the pull request page of the
instance. `payloadFor` takes the settings
(or base URL) so tests can check the links; it is exported for the test. The durable key for a review is
`gitea-watch-<owner>-<repo>-<index>-review-<id>`; comment and status keys are unchanged.

**Fetching on demand is not an extension tool.** No new tool is added. The message's `html_url` opens in the
browser, and its API path works with `tea api <path>` where a `tea` login exists or with `curl` and the token
otherwise. The README records this and the path shapes.

**Persistence stays compatible.** Add `toldReviewIds: number[]` to `Watch`. Keep `version: 1` in the JSON.
`parseState` checks the required fields of each watch entry and skips a malformed one; a missing or non-array
told list reads as an empty array, and non-number or non-finite told ids are dropped. Writes keep the existing temporary-file and rename sequence and the existing lock
chain.

## Risks / Trade-offs

- **The backward walk assumes ascending order.** It stops at the first page with a pre-start item, so it relies on
  Gitea listing comments and reviews ascending by id and time. → Verified on the owner instance; a server that
  returned another order could stop early.
- **A wrong `X-Total-Count` can leave newest items unread.** An under-reported total leaves them unread until the
  total is correct; an over-reported total steps back over empty pages and spends the 20-page budget, so an
  over-report larger than the budget leaves newest items unread until the total is correct. → Accepted; Gitea
  returns an accurate total in practice.
- **The page walk assumes the instance honors `limit=50`.** If Gitea clamps the page size lower, a page looks
  shorter than 50 and newer items can be missed. → Accepted known limit; the owner instance honors `limit`.
- **A pre-start candidate stops the backward walk**, even when its id was told. A much older `PENDING` draft on a
  page between page 1 and the stop page is permanently missed, because that page is never read. → Accepted; page 1
  is always collected, and new pages after the pre-start boundary are read.
- **A skipped non-verdict review state marks its id told**, including a verdict that arrived under the same id
  earlier. Gitea uses separate ids for submitted reviews, so the common case is safe, but an instance that reused
  the id would suppress that verdict. → Accepted; the id is the review's stable identity in the API.
- **Clock skew between Pi Pocket and Gitea** moves the quiet-start boundary: the boundary is the start second, so
  an item near `startedAt` can fall on the wrong side by the skew. → Accepted; Gitea and the server are time-synced
  hosts, and the error window is seconds around a watch start. A server Date header calibration would add
  complexity for little gain.
- **Paging costs more requests per look and caps at 20 pages per list.** A look reads the last page of the
  comments and reviews lists and walks back until page 1 or a page with a pre-start item, at most 20 pages with no
  failure. → Accepted; the cap prevents a bad server from looping, and a kept item more than 20 pages from the end is
  not read by that look.
- **A non-retryable inbox error drops the finding.** `deliver` returns `dropped`, the finding id is marked told,
  and no message is counted. → Accepted; retrying a permanent refusal would block the watch. Statuses 429, 409,
  503, and 410 keep the item untold and retry at the next look.
- **Older saved watches may report reviews submitted since their `startedAt`** on the first look after the
  upgrade. → Matches quiet-start semantics (activity after start counts); the two-week idle and ten-message caps
  still bound the watch.
- **The session cannot fetch if it has neither `tea` login nor browser access to the instance** and no token.
  → The links stay useful to the owner, and the existing secret in the session environment or a `tea` login
  covers the configured owner instance; no new tool keeps the extension surface small.
- **Body-level details are no longer in the session context** and a session that does not fetch can miss
  nuance. → The user chose minimal notifications; the message names the item and gives the exact links, so one
  read brings the full text.

## Migration Plan

1. Update `extensions/gitea-watch/gitea-watch.ts`, its test, and README. Run
   `node extensions/gitea-watch/gitea-watch.test.ts` and `scripts/check.sh`. The module exports `look`,
   `parseState`, `payloadFor`, and the pure helpers for the test.
2. Copy the module into the drop-in folder with `.agents/skills/extension-dropin/SKILL.md` Playbook 1, and turn it
   on if it is not on. Existing `watches.json` files load with an empty `toldReviewIds`. An old entry with an
   invalid `owner` or `repo` name is skipped on load.
3. Rollback: turn the module off in Menu → Extensions and remove the drop-in copy with Playbook 2. Older code
   ignores `toldReviewIds` in the file; nothing else changes.
