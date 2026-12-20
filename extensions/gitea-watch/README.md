# gitea-watch

Watches one pull request on a Gitea instance and tells the session what needs doing on it. One module: one tool, one
command, and no browser part. It needs Pi Pocket 0.29.0 (for `host.inbox`); on an older server it installs nothing and
does nothing.

## The 3 settings (Menu → Extensions → Installed)

| Setting         | What it is                                                                                  |
| --------------- | ------------------------------------------------------------------------------------------- |
| `gitea_url`     | The http or https base URL of the Gitea instance, for example `https://git.ai2iu.com`.      |
| `gitea_token`   | A Gitea API token, sent as the bearer token of each request. A secret setting.              |
| `poll_minutes`  | The minutes between two looks. Default 5.                                                   |

A setting name holds letters, digits, and `_`, so the names end in `_url`, `_token`, and `_minutes`. Until
`gitea_url` and `gitea_token` are both set, the module polls nothing and the tool says which settings are missing.
A `gitea_url` whose scheme is not http or https, or that holds a username or password, counts as not set. Query,
fragment, and trailing slash are dropped from the base URL, and surrounding whitespace in `gitea_url` or
`gitea_token` is trimmed. `poll_minutes` uses whole minutes from 1 to 35791; another value uses 5.

## The tool `gitea_watch_pr`

It starts a watch of one pull request and names it in 3 ways:

- a number, such as `12`: a pull request of the repository of the session, read from the Git remote of its folder;
- `owner/repo#12`;
- the URL of a pull request, such as `https://git.ai2iu.com/owner/repo/pulls/12`. A URL of another host is refused,
  and the error names the configured instance. Owner and repo segments in `owner/repo#12`, in a URL, and in the
  session remote used by the number form hold letters, digits, `_`, `.`, and `-` only, and must not be all dots;
  otherwise the tool refuses the pull request. For the number form, an invalid Git remote on the instance gives the
  error that the session's folder has no Git remote on the configured instance, not the name-rule error. The
  remote parser reads `git@host:owner/repo.git` and `https://host/owner/repo`; an `ssh://host:22/...` remote
  with an explicit port is not recognized by the number form. A URL needs exactly the path
  `/owner/repo/pulls/<number>`. The pull request number must be a positive whole number.

## The command `/gitea-watch`

Without an argument it lists the watches with their pull request, their state, and their message count. With
`owner/repo#12` it stops that watch.

## What a watch reads and sends

Every `poll_minutes` the module reads, with `host.fetchPublic` and the token as the bearer token:

- `/api/v1/repos/{owner}/{repo}/pulls/{index}`: the state of the pull request and whether it is merged;
- `/api/v1/repos/{owner}/{repo}/commits/{sha}/statuses?limit=50`: the CI of its head commit;
- `/api/v1/repos/{owner}/{repo}/issues/{index}/comments?limit=50`: its comments;
- `/api/v1/repos/{owner}/{repo}/pulls/{index}/reviews?limit=50`: its reviews.

Both list endpoints report `X-Total-Count` and use 50-item pages. A look always collects the first page-1
response, reads the last page, and walks back page by page until page 1, a valid pre-start candidate page, or 20
pages. A candidate is a comment or a verdict review with a valid time before the start second. Such a page stops the
walk even when that item's id was told; a told id at or after the start second, a non-verdict review, or a row
without a valid time never stops it, so a kept item on an earlier page is found. An empty page from an overreported
total steps back a page. Without a valid header (missing, negative, fractional, or non-numeric), it reads forward
from page 1 until a page is not full, repeats ids already read, or reaches 20 pages. Only a 404 on the first
reviews request is treated as no reviews; a 404 on a later reviews page fails the look. A look for a watch that is
already running returns at once, so the slower paged reads never overlap for one watch.

The head commit sha must be 7 to 64 hex characters; otherwise the statuses request is skipped. The newest record of
each CI context is the state of that check. A comment counts when its author is the owner of the
repository, a collaborator of it, or the account of the token when the `/api/v1/user` read succeeds. Every review
verdict counts, whatever its author:
states `APPROVED`, `REQUEST_CHANGES`, and `COMMENT`, ignoring case. A `PENDING` draft is skipped unmarked, so
its submission reports later with the same id. Every other state, such as a `REQUEST_REVIEW` row or
`DISMISSED`, is skipped and marked told; a non-string state is treated as a non-verdict and marked told too. A
`dismissed` or `stale` change on a review already told sends nothing more.

A watch starts quiet. Comments, the newest status of each CI context, and the comments and reviews the look reads
that already exist when the watch starts are marked told and not sent. API timestamps have second resolution, so the
rule uses the second of `startedAt`: an item whose `created_at` or `submitted_at` is before that second, or
missing or not a date, is old, and an item in the start second counts as new. An older saved watch ignores reviews
submitted before the second of its `startedAt`. A `PENDING` review stays untold.

Each finding goes to the session that started the watch through `host.inbox.deliver`, once, with a key that keeps
it from going twice, also after a restart. Within one look, review verdicts are sent before comments and CI
statuses, so a full message cap does not starve a review. Review verdicts count toward the 10-message cap of the
watch and the 10-messages-per-hour bucket of the session, together with comments and statuses. Remaining findings
stay untold and the watch ends after the tenth message, so they are not delivered later.

## What a message holds, and how to read the full text

A message is a minimal notification. It gives the pull request address, what changed, and links, and it carries no
comment or review body text.

- A comment message gives the author, the `html_url` of the comment, and its API path
  `/api/v1/repos/{owner}/{repo}/issues/comments/{id}`.
- A review message gives the reviewer, the review state with its `dismissed` and `stale` flags when true
  (for example `REQUEST_CHANGES (dismissed, stale)`), the line-comment count when the instance gives one, the
  `html_url` of the review, its API path `/api/v1/repos/{owner}/{repo}/pulls/{index}/reviews/{id}`, and the
  line-comments API path `/api/v1/repos/{owner}/{repo}/pulls/{index}/reviews/{id}/comments` when the count is
  positive or unknown. A negative or fractional `comments_count` counts as unknown: no count line, and the
  line-comments API path is kept. The older `/pulls/{index}/comments` path answers 404 on the instance.
- A CI status message gives the check context, the status, and its description when present.

A View link is kept only when `html_url` is an http or https URL whose origin (scheme, host, and port) matches the
configured `gitea_url` origin; otherwise the message shows the pull request page of the instance. A View link keeps
only the scheme, host, and path; user info, query, and fragment are dropped. Read the full text on demand: open the
link in the browser, run `tea api <path>` where there is a `tea` login to the instance, or use `curl` with the
token and the API path.

A watch ends when the pull request is merged or closed, after 10 messages, after two weeks with nothing new, or after
5 looks that failed in a row. The session gets the reason.

## The known limits

- Nothing polls while the module is off or reloads. A finding that came then arrives at the first look after the module
  loads again.
- The instance must be publicly resolvable, because the module reads it with `host.fetchPublic`. An instance on a
  private address cannot be watched.
- The list of the collaborators of a repository does not hold the members of its teams, so a person with write rights
  through a team counts only when the API lists them. The account of the token counts when the `/api/v1/user` read
  succeeds.
- The token never leaves the server: it is a secret setting, it goes only in the header of a request, and core hides it.
- The statuses list keeps `?limit=50` and Gitea returns statuses newest-first, so the module reads the newest page
  of statuses only and does not page back through older status records.
- The comments and reviews lists use 50-item pages. A look reads at most 20 pages (1000 items) per list and
  stops at the cap without failing, so a long or busy list costs more requests per look and pages more than 20
  from the end are not read in that look. Without a valid `X-Total-Count`, the look reads forward until a page is
  not full, repeats ids already read, or reaches the cap.
- A page with a valid pre-start candidate (a comment or verdict review with a finite non-zero time before the start
  second) stops the backward walk even when that id was told; a told id at or after the start second never stops
  it. A much older `PENDING` draft on a page between page 1 and the stop page is permanently missed.
- An under-reported `X-Total-Count` can leave newest items unread until the total is correct. An over-reported
  total steps back over empty pages and spends the 20-page budget, so an over-report larger than the budget leaves
  newest items unread until the total is correct.
- The page walk assumes the instance honors `limit=50`. If Gitea clamps the page size lower, a page looks
  shorter than 50 and newer items can be missed.
- A 404 on the first reviews request is treated as no reviews, for an older Gitea. A 404 on a later reviews page
  fails the look so earlier findings stay untold; any other failed read fails the look and counts toward the 5 failed
  looks that end a watch.
- A server clock that differs from Gitea's clock moves the quiet-start boundary by the difference, around the start of
  a watch.
- A comment, status, or verdict review with a missing or invalid `created_at` or `submitted_at` is treated as
  old, marked told, and not reported; a CI status with a missing or invalid `created_at` stays silent after that.

## The file of the watches

`gitea-watch/watches.json` in Pi Pocket's data folder holds the watches, the ids of the statuses, comments, and
reviews already told, and the message count of each watch. An older file lacks only `toldReviewIds`, while its
status and comment lists exist; a missing or non-array told list reads as an empty list, and a told id
that is not a finite number is dropped. A malformed watch entry, one that lacks a required field, has an invalid
`startedAt`, has an `owner` or `repo` that fails the name rule, or has a `host` that is empty or holds
whitespace, control characters, or path separators, is skipped on load and does not survive the next write of the
file. An old entry with an invalid `owner`, `repo`, or `host` is skipped the same way. The file is
written to a temporary file and renamed, so a crash never leaves half a file.
