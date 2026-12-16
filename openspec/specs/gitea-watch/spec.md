# gitea-watch Specification

## Purpose

Watches one pull request on a configured Gitea instance and tells the session what needs doing until the pull request is merged or closed.

## Requirements

### Requirement: The module is one drop-in file with the names `gitea-watch`, `gitea_watch_pr`, and `/gitea-watch`
The extension SHALL be the one module `extensions/gitea-watch/gitea-watch.ts`, with extension name `gitea-watch`, tool name `gitea_watch_pr`, and command name `gitea-watch`. It MUST export `pocketApi = 2` at the top level, because the tool returns `output`. No name starts with `pocket-`.

#### Scenario: The module loads in Pi Pocket
- **WHEN** the owner turns `gitea-watch` on in Menu → Extensions
- **THEN** Pi Pocket loads the module with extension name `gitea-watch`, the tool `gitea_watch_pr`, and the command `/gitea-watch`

#### Scenario: The module passes the repository check
- **WHEN** `scripts/check.sh` runs on the repository
- **THEN** the script prints exit code 0

### Requirement: Owner settings configure the instance, the token, and the poll interval
The module SHALL declare its settings through `web.settings`: `gitea_url` (a text field, the base URL of the instance), `gitea_token` (a text field with `secret: true`), and `poll_minutes` (a number field, default 5). Without `gitea_url` or `gitea_token`, the module MUST poll nothing and the tool MUST report that the settings are missing.

#### Scenario: Settings are missing
- **WHEN** the tool runs while `gitea_url` or `gitea_token` is not set
- **THEN** the tool returns a clear error that names the missing settings, and no request goes to any instance

#### Scenario: Token is hidden
- **WHEN** a browser reads the module's settings
- **THEN** the `gitea_token` value is not sent to the browser

### Requirement: The tool accepts a pull request as a number, an address, or a URL of the configured instance
The tool `gitea_watch_pr` SHALL accept a pull request as a number (a pull request of the session's own repository), as `owner/repo#num`, or as a full pull request URL. A URL whose host does not match the configured `gitea_url` MUST give a clear error and start nothing.

#### Scenario: A number uses the session's repository
- **WHEN** the tool runs with `12` in a session whose repository is `owner/repo`
- **THEN** the watch is for `owner/repo#12` on the configured instance

#### Scenario: A URL for another host is refused
- **WHEN** the tool runs with a URL whose host is not the host of `gitea_url`
- **THEN** the tool returns a clear error that names the configured instance, and no watch starts

### Requirement: Each watch polls the pull request, its CI, and its comments
For each watch, the module SHALL request, with `host.fetchPublic` against the API v1 of the configured instance: the pull request (its state and whether it is merged), the commit statuses of its head commit (its CI), and the pull request comments. It MUST send the `gitea_token` as the bearer token of each request, and MUST NOT put the token in any message, result, or log line.

#### Scenario: A look reads the three endpoints
- **WHEN** a watch is due
- **THEN** the module makes GET requests to the pull request, the head-commit statuses, and the pull request comments, and reads their JSON

#### Scenario: The token stays hidden
- **WHEN** a request fails or a message is sent
- **THEN** the token does not appear in the error text, the message, or the server log

### Requirement: Only comments from the repository owner, its collaborators, and the account of the token count
A new comment SHALL count only when its author is the repository owner, a collaborator of the repository on the instance, or the account of the token. A comment from any other account MUST NOT be sent to the session.

#### Scenario: An outsider comments
- **WHEN** a new comment's author is not the repository owner, not a collaborator, and not the account of the token
- **THEN** the module sends nothing for that comment and marks it told

#### Scenario: The repository owner comments
- **WHEN** a new comment's author is the repository owner
- **THEN** the comment goes to the session in the next message

### Requirement: Findings reach the session through `host.inbox.deliver`
Every message to the session SHALL go through `host.inbox.deliver` with `mode: "followUp"`, `via` "Gitea PR watch", the finding as a fenced payload, one durable key for each finding (built from the watch and the comment or status id), and `limit.perHour` for an hourly bucket of the watch. A finding MUST be told once, also across a restart.

#### Scenario: One finding goes once
- **WHEN** a comment id goes to the session and the module looks again
- **THEN** the same comment id is not delivered again, also after a restart

#### Scenario: The hourly limit is reached
- **WHEN** the watch has sent its hourly bucket limit within the hour
- **THEN** `deliver` refuses with status 429, the module keeps the finding for the next look, and the watch does not fail

### Requirement: Watches and their told items persist in `watches.json`
The module SHALL keep the watches, the ids of the comments and statuses already told, and the message count of each watch in one file `watches.json` in `gitea-watch/` under `host.dataDir`. On module load, the module MUST re-arm the timer of each saved watch from that file, and MUST look at once, so a finding that came while the module was off arrives without waiting for the first interval.

#### Scenario: A module reload keeps the watches
- **WHEN** the module loads again after a reload or a server restart
- **THEN** each watch of `watches.json` polls again at its interval and tells no item that it told before

### Requirement: A watch ends on merge, on close, after 10 messages, after two weeks with nothing new, or after repeated failed looks
A watch SHALL end when the pull request is merged or closed, when it has sent 10 messages, or when two weeks pass with nothing new. It MUST stop after repeated failed looks. On each end, the module MUST report the end and its reason to the session.

#### Scenario: The pull request is merged
- **WHEN** a look finds that the pull request is merged
- **THEN** the watch ends, the module tells the session that it ended, and no further look is made

#### Scenario: Ten messages sent
- **WHEN** a watch sends its tenth message
- **THEN** the watch ends and reports the message limit as its reason

#### Scenario: Two weeks with nothing new
- **WHEN** two weeks pass without a new finding on the watch
- **THEN** the watch ends and reports that nothing was new

#### Scenario: Looks keep failing
- **WHEN** looks fail several times in a row
- **THEN** the watch ends and reports the reason of the failures

### Requirement: The command lists the watches and stops one
The command `/gitea-watch` SHALL list the active watches with their pull request and message count. With an argument that names one watch, it MUST stop that watch and report that it stopped.

#### Scenario: List the watches
- **WHEN** a person runs `/gitea-watch` with no argument
- **THEN** the command shows each watch with its repository, number, and message count

#### Scenario: Stop one watch
- **WHEN** a person runs `/gitea-watch` with the pull request address of a watch
- **THEN** the command stops that watch, removes it from `watches.json`, and reports it
