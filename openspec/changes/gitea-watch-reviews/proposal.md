# Proposal

## Why

The `gitea_watch_pr` extension reports new CI statuses and new issue comments, but it never reads pull-request
reviews. A submitted approval or request for changes is the event that tells a session what to do next, and line
comments attached only to a review are missed the same way. The watch also replays existing history when it starts
on an old pull request, and it sends clipped bodies that can lose the part the session needs.

## What Changes

- Each look also reads the pull request reviews from `/api/v1/repos/{owner}/{repo}/pulls/{index}/reviews`.
  Every unseen submitted review is reported once, whatever its reviewer. A re-review after a new push is a new id
  and is reported again. Reviews in state `PENDING` are skipped unmarked, so their submission reports with the
  same id later. A later `dismissed` or `stale` change on an already-seen review is not reported again.
- A watch starts quiet: the comments, the newest CI status of each context, and the reviews that the pages the
  look reads contain when the watch starts are marked told and not delivered. Existing watches ignore reviews
  submitted before their `startedAt`.
- A watch message is a minimal notification: the pull request, who or what changed, the review state and line
  comment count for a review, and the `html_url` plus API path(s) for the item. It does not carry comment or
  review body text. The session reads the full text on demand with the `tea` CLI, the browser, or `curl`. No
  new extension tool is added.
- The token account is not skipped: comments and reviews written by the owner through the same Gitea account stay
  valid findings.
- `extensions/gitea-watch/gitea-watch.ts` reads and reports reviews, stores the told review ids, applies the
  quiet start, and builds the minimal notification. Comments and reviews are read in 50-item pages: a look keeps
  the page-1 response and walks back from the last page until page 1, a valid pre-start candidate page, or 20 pages.
  Such a candidate page stops the walk even when its id was told; only a told id at or after the start second never
  stops it. Without the total header it reads forward until a short or repeated page or the 20-page cap. One
  `defang` layer goes over each outgoing payload, line breaks in remote fields become spaces, and a View link
  keeps only scheme, host, and path. The address and URL forms of the tool, and the names of the
  number form's remote, must name owner and repo segments with `[A-Za-z0-9_.-]+` that are not all dots, and the
  pull request number must be a positive safe integer in every form; otherwise the tool refuses the pull request.
  `gitea_url` must be an http or https URL; another scheme counts as not set. Its test and README change with it. On load, a
  malformed watch entry is skipped, a missing or non-array told list reads as an empty list, and a non-numeric told
  id is dropped.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `gitea-watch`: a look reads and reports pull-request reviews; a watch ignores history that exists at its start;
  findings carry minimal details with links and API paths instead of clipped body text.

## Impact

- `extensions/gitea-watch/gitea-watch.ts`, `extensions/gitea-watch/gitea-watch.test.ts`, and
  `extensions/gitea-watch/README.md`.
- `openspec/specs/gitea-watch/spec.md` when the change is archived.
- No new module, setting, tool, command, or dependency. Existing `watches.json` files stay readable; a missing
  told-review list defaults to empty, and `startedAt` already exists on every watch.
