# Spec Delta

## ADDED Requirements

### Requirement: Each watch polls the pull request, its CI, its comments, and its reviews
For each watch, the module SHALL request, with `host.fetchPublic` against the API v1 of the configured instance: the
pull request (its state and whether it is merged), the commit statuses of its head commit (its CI), the pull request
comments, and the pull request reviews. It MUST send the `gitea_token` as the bearer token of each request, and MUST
NOT put the token in any message, result, or log line.

#### Scenario: A look reads the four endpoints
- **WHEN** a watch is due
- **THEN** the module makes GET requests to the pull request, the head-commit statuses, the pull request comments,
  and the pull request reviews, and reads their JSON

#### Scenario: A malformed head sha skips the statuses request
- **WHEN** the pull request head sha is not 7 to 64 hex characters
- **THEN** the look skips the statuses request and still reads the comments and reviews

#### Scenario: The token stays hidden
- **WHEN** a request fails or a message is sent
- **THEN** the token does not appear in the error text, the message, or the server log

### Requirement: Each watch reports every submitted pull-request review once
Each look SHALL read the reviews of the pull request and report every unseen verdict review, whatever its
reviewer: states `APPROVED`, `REQUEST_CHANGES`, or `COMMENT`, ignoring case. A `PENDING` review MUST NOT be
marked told. Every other state, such as `REQUEST_REVIEW` or `DISMISSED`, and any non-string state SHALL be skipped
and marked told. A told review id MUST NOT be reported again, also when its `dismissed` or `stale` flag later
changes.

#### Scenario: A submitted review is reported
- **WHEN** a look finds a review whose id was not told, submitted in or after the start second of the watch
- **THEN** one review finding is delivered to the session

#### Scenario: Every reviewer counts
- **WHEN** an unseen submitted review's author is not the repository owner, a collaborator, or the token account
- **THEN** the review is still delivered

#### Scenario: A pending draft is skipped unmarked
- **WHEN** a look finds a review in state `PENDING`
- **THEN** nothing is sent and the review id stays untold

#### Scenario: A pending draft is submitted later
- **WHEN** the same review id later has a verdict state (`APPROVED`, `REQUEST_CHANGES`, or `COMMENT`)
- **THEN** the review is delivered once

#### Scenario: A re-review is reported
- **WHEN** a new review id is submitted after a new push
- **THEN** that review is delivered once

#### Scenario: A review request row is skipped
- **WHEN** a look finds a review in state `REQUEST_REVIEW`
- **THEN** nothing is sent and the review id is marked told

#### Scenario: A non-string state is not a verdict
- **WHEN** a review has a numeric, object, or null state
- **THEN** nothing is sent and the review id is marked told

#### Scenario: A comment verdict is reported
- **WHEN** a look finds an unseen review in state `COMMENT` after the start second
- **THEN** one review finding is delivered

#### Scenario: A dismissed or stale review is not repeated
- **WHEN** an already told review later becomes `dismissed` or `stale`
- **THEN** nothing more is sent for that review id

#### Scenario: Reviews are delivered before comments and statuses
- **WHEN** a look has a review verdict and comments or statuses and the message cap is near
- **THEN** the review verdict is sent first and the other findings stay untold

#### Scenario: A verdict counts toward the message limits
- **WHEN** a review verdict is delivered
- **THEN** it counts toward the 10-message cap of its watch and the 10-messages-per-hour bucket of its session,
  like a comment or a status

### Requirement: A malformed watch entry is skipped on load
On load, a watch entry MUST be a non-null, non-array object with string `id`, `host`, `owner`,
`repo`, `by`, `state`, and `nextEndReason`, finite numeric `conversationId`, `lastNewAt`, `messages`,
and `failures`, `startedAt` finite and at least 1000000000000, a positive safe integer `index`, `owner` and
`repo` matching `[A-Za-z0-9_.-]+` and not all dots, and a non-empty `host` without whitespace, control
characters, or path separators; other entries MUST be skipped.

#### Scenario: A malformed entry is skipped
- **WHEN** the watches file holds a null, an array, or an entry with a missing field or an invalid `startedAt`
- **THEN** that entry is skipped and the valid watches still load

#### Scenario: Missing told lists read empty
- **WHEN** a valid watch has no told status, comment, or review list
- **THEN** each missing list reads as an empty list

#### Scenario: Non-number told ids are dropped
- **WHEN** a told list holds a string, `null`, or a non-finite number beside valid ids
- **THEN** only the valid finite number ids are kept

### Requirement: Findings carry minimal details with links and API paths
Each finding SHALL give PR address and change. Links replace body text: a review gives reviewer, state with
`dismissed`/`stale` flags, line-comment count when given, and its review and line-comments API paths when positive
or unknown; a comment gives author and comment API path. View is kept only when `html_url` is http(s) on the
`gitea_url` origin, scheme, host, and path; else the PR page. A payload MUST NOT carry body text. A CI status gives
context, status, optional description, no link.

#### Scenario: A review finding points to the full review
- **WHEN** a new review with a positive line-comment count is delivered
- **THEN** the payload names the reviewer and state, shows the line-comment count, includes the review API path and
  line-comments API path, and gives View as a link built from the scheme, host, and path of `html_url` (or the PR
  page fallback), with no review body text

#### Scenario: A review finding with no count keeps the comments path
- **WHEN** a new review arrives without a line-comment count
- **THEN** the payload includes the line-comments API path, with no review body text

#### Scenario: A review finding with zero line comments omits the comments path
- **WHEN** a new review arrives with a line-comment count of zero
- **THEN** the payload shows zero and omits the line-comments API path

#### Scenario: A dismissed or stale verdict is flagged
- **WHEN** a new review is delivered with `dismissed` or `stale` true
- **THEN** the state line lists the true flags in parentheses, dismissed before stale

#### Scenario: A View link drops unsafe parts
- **WHEN** `html_url` holds userinfo, a query, or a fragment
- **THEN** View is built only from its scheme, host, and path

#### Scenario: A missing, invalid, or off-origin link falls back
- **WHEN** a finding has no `html_url`, an invalid one, a non-http one, or one whose origin differs from `gitea_url`
- **THEN** the payload shows the instance pull request page instead, built from scheme, host, and path only

#### Scenario: A comment finding points to the full comment
- **WHEN** a new comment is delivered
- **THEN** the payload names the author, includes the comment API path, and gives View as a link built from the
  scheme, host, and path of `html_url` (or the PR page fallback), with no comment body text

#### Scenario: A CI status finding stays short
- **WHEN** a new CI status is delivered
- **THEN** the payload names the check context and status, and includes its description when present

### Requirement: A watch starts quiet and ignores history from before its start
A new watch SHALL mark the existing comments, the newest status per CI context, and the comments and reviews the
look reads as told and MUST NOT deliver them. An item whose `created_at` or `submitted_at` is before the second of
`startedAt`, or has no valid time, MUST be ignored and its id marked told, except a `PENDING` review, which stays
untold. An item in the start second counts as new. An older watch MUST ignore reviews submitted before the second of
its `startedAt`.

#### Scenario: Existing history is ignored at start
- **WHEN** a watch starts on a pull request with existing comments, submitted reviews, and CI status records
- **THEN** none of those items is delivered; the newest status of each CI context, the old comments, and the
  reviews the look reads are marked told, while older status records need no told mark

#### Scenario: Activity after the start is delivered
- **WHEN** a comment, submitted review, or status is created or submitted after the second of `startedAt`
- **THEN** it is delivered once

#### Scenario: An item in the start second counts as new
- **WHEN** a comment, submitted review, or status has a time in the same second as `startedAt`
- **THEN** it is delivered once

#### Scenario: An older watch ignores reviews from before its start
- **WHEN** a saved watch loads with no told review ids and finds a review submitted before the second of its
  `startedAt`
- **THEN** that review is not delivered and its id is marked told

### Requirement: A long list reads across its pages
Each look SHALL read `X-Total-Count` of both lists. With a valid total it collects page 1 and walks back from the
last page at most 20 pages per list (page 1 plus 19 walk fetches) without failure, until page 1 or a valid pre-start
candidate page, told or not. A told id from the start on, non-verdict reviews, and no-time rows never stop it; an
empty overreported page steps back. Without a valid header it reads forward until a short or repeated page or the
cap. Only a first reviews 404 means none.

#### Scenario: The page-1 probe is collected
- **WHEN** a valid total makes the walk stop before page 1 and page 1 holds a `PENDING` draft
- **THEN** the draft stays untold and reports later when submitted with the same id

#### Scenario: New items across a page boundary are read
- **WHEN** newer pages hold told ids, or non-verdict or no-time rows, and an earlier page holds an untold new item
  in ascending order
- **THEN** the module keeps walking back, finds the kept item, and reports every new item

#### Scenario: A later reviews page 404 fails the look
- **WHEN** a reviews page after the first request answers 404
- **THEN** the look fails and no new finding is marked told

#### Scenario: An overreported last page steps back
- **WHEN** the reported last page is empty
- **THEN** the module steps back one page and continues the walk

#### Scenario: The page cap stops without failure
- **WHEN** a list needs more than 20 pages
- **THEN** the look stops at the cap, keeps the pages it read, and does not fail

#### Scenario: A missing total reads forward
- **WHEN** the comments or reviews response has no valid `X-Total-Count`
- **THEN** the module reads pages forward from page 1 until a page is not full, repeats ids already read, or
  reaches the 20-page cap

### Requirement: A look for a watch already in flight returns without another
A look SHALL keep an in-flight set of watch ids. A look that starts for a watch whose look is still running MUST
return without a request or a save, so overlapping looks never double-fetch or double-send.

#### Scenario: An overlapping look returns at once
- **WHEN** a second look starts for a watch while its look is still running
- **THEN** the second look returns without a request or a save

## MODIFIED Requirements

### Requirement: Findings reach the session through `host.inbox.deliver`
Every message to the session SHALL go through `host.inbox.deliver` with `mode: "followUp"`, `via` "Gitea PR watch", the finding as the payload (fenced by the inbox), one durable key for each finding (built from the watch and the comment, status, or review id), and `limit.perHour` for an hourly bucket of the session's watches. A finding MUST be told once, also across a restart. A 429, 409, 503, or 410 refusal keeps it untold for the next look; any other inbox error drops it and marks it told.

#### Scenario: One finding goes once
- **WHEN** a comment id goes to the session and the module looks again
- **THEN** the same comment id is not delivered again, also after a restart

#### Scenario: A dropped finding is marked told
- **WHEN** the inbox throws a non-retryable error for a finding
- **THEN** the finding is not retried and its id is marked told

#### Scenario: The hourly limit is reached
- **WHEN** the watch has sent its hourly bucket limit within the hour
- **THEN** `deliver` refuses with status 429, the module keeps the finding for the next look, and the watch does not fail

### Requirement: Watches and their told items persist in `watches.json`
The module SHALL keep the watches, the ids of the comments, statuses, and reviews already told, and the message count
of each watch in one file `watches.json` in `gitea-watch/` under `host.dataDir`. On module load, the module MUST
re-arm the timer of each saved watch from that file, and MUST look at once, so a finding that came while the module
was off arrives without waiting for the first interval. A file without told review ids MUST be read with that list
empty.

#### Scenario: A module reload keeps the watches
- **WHEN** the module loads again after a reload or a server restart
- **THEN** each watch of `watches.json` polls again at its interval and tells no item that it told before

#### Scenario: An older file without told review ids loads
- **WHEN** the module loads a `watches.json` whose watches have no told review ids
- **THEN** each watch keeps its other state and starts with an empty told review list

### Requirement: The tool accepts a pull request as a number, an address, or a URL of the configured instance
The tool `gitea_watch_pr` SHALL accept a pull request as a number (of the session's own repository), as
`owner/repo#num`, or as a full pull request URL. A URL whose host does not match `gitea_url` MUST give a clear error
and start nothing. Owner and repo names in the address, URL, and session remote forms MUST use `[A-Za-z0-9_.-]+`
and not be all dots. The pull request number MUST be a positive safe integer in every form. A bad name or number
gives a clear error and no watch starts.

#### Scenario: A number uses the session's repository
- **WHEN** the tool runs with `12` in a session whose repository is `owner/repo`
- **THEN** the watch is for `owner/repo#12` on the configured instance

#### Scenario: A URL for another host is refused
- **WHEN** the tool runs with a URL whose host is not the host of `gitea_url`
- **THEN** the tool returns a clear error that names the configured instance, and no watch starts

#### Scenario: A bad owner or repo segment is refused
- **WHEN** the tool runs with an all-dot owner, or a URL with an all-dot or invalid repo segment
- **THEN** the tool returns a clear error and no watch starts

#### Scenario: A URL with extra path segments is refused
- **WHEN** the tool runs with a URL such as `https://git.ai2iu.com/owner/repo/pulls/12/files`
- **THEN** the tool returns a clear error and no watch starts

#### Scenario: A bad pull request number is refused
- **WHEN** the tool runs with 0, a fraction, or an unsafe integer in a number, address, or URL form
- **THEN** the tool returns a clear error and no watch starts

### Requirement: Owner settings configure the instance, the token, and the poll interval
The module SHALL declare its settings through `web.settings`: `gitea_url` (a text field, the http or https base
URL of the instance), `gitea_token` (a text field with `secret: true`), and `poll_minutes` (a number field,
default 5, whole minutes 1 to 35791). Without a valid http or https `gitea_url` without userinfo, or without
`gitea_token`, the module MUST poll nothing and the tool MUST report the settings missing. Query, fragment, and
trailing slash are dropped from the base URL.

#### Scenario: Settings are missing
- **WHEN** the tool runs while `gitea_url` or `gitea_token` is not set
- **THEN** the tool returns a clear error that names the missing settings, and no request goes to any instance

#### Scenario: Token is hidden
- **WHEN** a browser reads the module's settings
- **THEN** the `gitea_token` value is not sent to the browser

#### Scenario: A non-http URL is refused
- **WHEN** `gitea_url` uses a scheme other than http or https
- **THEN** the module polls nothing and the tool reports `gitea_url` as missing

## REMOVED Requirements

### Requirement: Each watch polls the pull request, its CI, and its comments
**Reason**: Each look now also reads the pull request reviews, so the polling requirement names four endpoints.
**Migration**: No caller action. The module keeps reading the pull request, its CI, and its comments, and adds the
reviews endpoint.
