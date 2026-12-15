# kimai-time-tracker Specification

## Purpose

Pi Pocket records by itself how long sessions work on Ai2iu repositories, and books that time into the owner's
self-hosted Kimai as timesheet entries, so that the owner posts no time by hand and no worked time is lost.

## Requirements

### Requirement: Only Ai2iu repository folders are tracked

The module SHALL record time only for a session whose working folder is a git repository with a remote URL that
points at the `ai2iu` organization on `git.ai2iu.com`. Every other folder SHALL produce no activity, no block, and no
Kimai entry. A session's folder SHALL be read fresh at each event, not cached across folder changes.

#### Scenario: A billable repository

- **WHEN** a session works in a git repository whose remote is `git@git.ai2iu.com:ai2iu/api-gateway.git`
- **THEN** the module records the session's activity

#### Scenario: A billable repository over HTTPS

- **WHEN** a session works in a git repository whose remote is `https://git.ai2iu.com/ai2iu/ocr-api.git`
- **THEN** the module records the session's activity

#### Scenario: A repository of another host or organization

- **WHEN** a session works in a git repository whose remote is `https://github.com/ai2iu/other.git` or
  `https://git.ai2iu.com/other-org/repo.git`
- **THEN** the module records nothing for that session

#### Scenario: A folder that is not a repository

- **WHEN** a session works in a folder that is not a git repository, or has no remote
- **THEN** the module records nothing for that session

### Requirement: Consecutive activity merges into one block

The module SHALL merge a session's consecutive activity into one activity block. A gap between two pieces of activity
that is longer than `gap_minutes` (setting, default 10) SHALL end the earlier block and start a new one. Blocks of
different sessions SHALL stay separate.

#### Scenario: A short gap keeps one block

- **WHEN** a session has activity at 10:00 and again at 10:05, with `gap_minutes` = 10
- **THEN** the module holds one block from 10:00 to past 10:05

#### Scenario: A gap longer than the setting splits the block

- **WHEN** a session has activity at 10:00 and again at 10:15, with `gap_minutes` = 10
- **THEN** the module holds two blocks: one that ends near 10:00 and one that starts near 10:15

#### Scenario: Two sessions stay separate

- **WHEN** two billable sessions are active in the same minutes
- **THEN** each holds its own blocks, and neither merges into the other's

### Requirement: A short block is buffered, not posted

A block shorter than `min_block_minutes` (setting, default 15) SHALL NOT be posted and SHALL NOT count as booked
while the day runs. The module SHALL keep it in a durable buffer. When the day has ended, the module SHALL flush
the buffer on the module's next durable write or on the next digest read, so that no tracked time of the day is
lost.

#### Scenario: A 5 minute block in the day

- **WHEN** a session produces a 5 minute block, with `min_block_minutes` = 15
- **THEN** the block is not posted, and the digest shows it as held

#### Scenario: Day end flushes the buffer

- **WHEN** the day has ended, and the module next writes a block or the owner opens the digest
- **THEN** the buffered blocks are posted or, in dry-run, recorded as would-post entries, and the buffer is empty

#### Scenario: A restart does not lose the buffer

- **WHEN** the server restarts after a short block was buffered and before the day has ended
- **THEN** the buffer still holds the block, and the day's flush empties it

### Requirement: One Kimai entry per block, with the evidence

For each block the module posts, it SHALL create exactly one Kimai timesheet entry with the block's begin, end,
project, activity, and a description that names the repository, the branch, and the Gitea issue, pull request, and
FIZZY card references that the session showed during the block.

#### Scenario: The entry matches the block

- **WHEN** the module posts a block that ran from 10:00 to 10:30 on branch `FIZZY-142-parser` of `api-gateway`
- **THEN** Kimai has 1 timesheet entry that begins at 10:00, ends at 10:30, and its description names `api-gateway`,
  the branch, and `FIZZY-142`

#### Scenario: A block without references

- **WHEN** the module posts a block whose session showed no card or issue reference
- **THEN** the entry's description still names the repository and the branch

### Requirement: The card mapping applies in a fixed order

The module SHALL map each block to a Kimai project and activity by the first rule that resolves to a Kimai activity,
in this order: (a) a `FIZZY-<number>` reference maps to that card's activity; (b) a Gitea issue reference seen in
the session; (c) the repository-to-project table; (d) any available activity of the project rule (c) named, or of
the default project `Ai2iu-OCR-MVP` for an unknown repository. A block booked by rule (d) SHALL carry a description
note that no card matched.

#### Scenario: A FIZZY card reference wins

- **WHEN** a block's branch is `FIZZY-142-parser` on `api-gateway`, and the activity of card FIZZY-142 resolves
- **THEN** the block is booked to the activity of FIZZY-142

#### Scenario: A Gitea issue reference is next

- **WHEN** a block has no FIZZY reference, but the session showed the issue reference `#42` of a repository, and the
  activity for that issue resolves
- **THEN** the block is booked to the activity of that issue

#### Scenario: The repository table is next

- **WHEN** a block has no card or issue reference, and its repository is `ocr-api`
- **THEN** the block is booked to project `Ai2iu-OCR-MVP` and that project's default activity

### Requirement: The repository-to-project table

The module SHALL hold the repository-to-project table as a setting or as a documented constant in the module:
`api-gateway`, `ai-api-core`, `ocr-api`, `ai-event-flow-orchestrator`, and `event-manager` map to project
`Ai2iu-OCR-MVP`; `infraestructure`, `infraestructure-aws`, `api-validate-files`, `valkey-backup-sidecar`, and
`ai2pm` map to project `Ai2iu-Infrastructure`.

#### Scenario: A table repository maps to its project

- **WHEN** a block's repository is `valkey-backup-sidecar`
- **THEN** the table names project `Ai2iu-Infrastructure` for it

#### Scenario: The fallback is last

- **WHEN** a block's repository is not in the table and no card or issue reference resolves
- **THEN** the block is booked to an available activity of the default project, and the entry's description says
  that no card matched

### Requirement: Entries go to Kimai through its REST API

The module SHALL create timesheet entries by a POST to Kimai's `/api/timesheets`, with an `Authorization: Bearer
<token>` header taken from the `kimai_token` setting. It SHALL resolve Kimai project and activity ids from
`/api/projects` and `/api/activities`, cache them in durable state, and reuse the cache. A settings change that
affects the cache SHALL clear it.

#### Scenario: A posted entry appears in Kimai

- **WHEN** the module posts a block with dry-run off and the token is valid
- **THEN** Kimai's timesheets hold the entry with the block's begin, end, project, and activity

#### Scenario: A failed post does not lose the block

- **WHEN** Kimai refuses a post or is unreachable
- **THEN** the module keeps the block and tries the post again later, and reports the failure

### Requirement: Dry run is the default

The module SHALL record what it would post, with the same blocks, the same mapping, and the same evidence, in a
durable log, and SHALL post nothing to Kimai, while `dry_run` (setting, default `true`) is on. Each log record SHALL
say that it is a dry-run record.

#### Scenario: A fresh install posts nothing

- **WHEN** the module is turned on and the owner has changed no setting
- **THEN** Kimai receives no entry, and the dry-run log holds what the module would post

#### Scenario: A dry-run record looks like the entry it stands for

- **WHEN** the module would post a block from 10:00 to 10:30 on `api-gateway`
- **THEN** the log holds 1 record with the same begin, end, project, activity, and description that the entry would
  have

#### Scenario: The owner goes live

- **WHEN** the owner turns `dry_run` off after reviewing the log
- **THEN** later blocks are posted to Kimai

### Requirement: A daily digest shows booked and held time

The module SHALL keep a durable daily digest per day that shows, per Kimai activity, the time of that day that is
booked and the time that is held (buffered, or dry-run records). An owner route SHALL return the digest of a day.

#### Scenario: The digest of a day with work

- **WHEN** the day had blocks on 2 activities, one posted and one buffered
- **THEN** the digest shows 2 activities, with the booked minutes of the first and the held minutes of the second

#### Scenario: The digest of an empty day

- **WHEN** no billable activity happened on a day
- **THEN** its digest holds no activity, and the route answers it without an error

### Requirement: The owner digest panel

The module SHALL ship a browser part with a Kimai rail button for the owner only. The panel SHALL open beside the conversation, call the digest route, show the day, the rows with booked and held minutes, and the failure notice, and SHALL have a refresh control. On an app without `pocket.panel` the part SHALL do nothing.

#### Scenario: The owner opens the digest panel

- **WHEN** the owner taps the Kimai rail button
- **THEN** the panel calls the digest route, the day flushes, and the panel shows the day and its rows

#### Scenario: The digest route fails

- **WHEN** the digest route rejects
- **THEN** the panel shows the error message and keeps the refresh control

#### Scenario: A person who is not the owner

- **WHEN** a guest or a viewer loads the module
- **THEN** no Kimai button shows

#### Scenario: An older app without panels

- **WHEN** the browser part loads on an app without `pocket.panel`
- **THEN** the part adds no button and throws no error

### Requirement: Subagent and linked session runs are billable

Activity of a subagent run or a linked session SHALL count as billable when the session it belongs to works in a
billable folder, and SHALL be booked with the project mapping of that parent session.

#### Scenario: A subagent of a billable session

- **WHEN** a session works in `ai2iu/ocr-api` and starts a subagent that runs for 20 minutes
- **THEN** the module records those 20 minutes under the parent session's mapping

#### Scenario: A subagent of a session that is not billable

- **WHEN** a session works in a folder with no ai2iu remote and starts a subagent
- **THEN** the module records nothing for that subagent

### Requirement: A restart never posts an entry twice

All module state SHALL be held in Pi Durable documents whose kind names start with `x.kimai-time-tracker.`, or in
call memos, and never in memory only. The posting of an entry SHALL be idempotent behind `api.memo` or an
idempotency key, so that a restart, a replay, or a retry cannot post the same block twice.

#### Scenario: A restart during a post

- **WHEN** the server restarts while the module posts a block
- **THEN** Kimai holds at most 1 entry for that block, and the block is either posted or still queued

#### Scenario: A retried post

- **WHEN** the module posts the same block again after a failure
- **THEN** Kimai holds 1 entry for that block, not 2

### Requirement: The owner's settings

The module SHALL declare 6 settings that only the owner changes: `kimai_url` (text), `kimai_token` (text,
secret, sent as the Bearer token), `gap_minutes` (number, default 10, at least 1), `min_block_minutes` (number,
default 15, at least 1), `dry_run` (boolean, default `true`), and `tz` (choice, default `America/Havana`). A missing
setting SHALL fall back to its default. The key of a day document SHALL be the day of the activity time in the
zone of `tz`.

#### Scenario: The form shows the settings

- **WHEN** the owner opens the module in Menu → Extensions → Installed
- **THEN** the sheet shows the 7 fields, and the token field shows only that it is set

#### Scenario: Defaults without values

- **WHEN** the owner has filled nothing and the module builds its first blocks
- **THEN** `gap_minutes` = 10, `min_block_minutes` = 15, `dry_run` is on, and `tz` = `America/Havana`

#### Scenario: The zone is a dropdown

- **WHEN** the owner chooses the zone of the day key
- **THEN** the field offers these 7 choices with a plain label each: "Same as server" (`local`), "Cuba
  (America/Havana)", "UTC", "Spain (Europe/Madrid)", "US East (America/New_York)", "Mexico
  (America/Mexico_City)", and "Germany (Europe/Berlin)"
- **AND** the owner cannot type a zone name, so the module never receives a zone that it cannot resolve
- **AND** a value stored by an earlier version of the module stays valid when it is one of the choices

#### Scenario: The day key follows the configured zone

- **WHEN** an activity happens at `2026-12-12T02:44+01:00` on a server in CET, and `tz` = `America/Havana`
- **THEN** the module stores its block under the day key `2026-12-11`, and the block's begin and end are the same
  instants as they were before

### Requirement: The module never blocks work and fails soft

The module SHALL make its Kimai and git calls asynchronously and SHALL NOT delay or stop a run, a tool call, or a
message. On a server without the events API it SHALL install nothing and do nothing. A failure of Kimai or of git
SHALL change no session's work.

#### Scenario: An older server

- **WHEN** the module loads on a Pi Pocket without the events API
- **THEN** it does nothing, and the app keeps working as before

#### Scenario: Kimai is down

- **WHEN** `tracking.ai2iu.com` does not answer while sessions run
- **THEN** the sessions keep working, and the module reports the failure and keeps its blocks

### Requirement: The module changes nothing else

The module SHALL create no project and no activity in Kimai, and SHALL change no timesheet entry that it did not
post itself. It SHALL install no tool and no command.

#### Scenario: Kimai keeps its catalog

- **WHEN** the module resolves project and activity ids
- **THEN** Kimai's projects and activities are exactly as they were

#### Scenario: Pi keeps its tools

- **WHEN** a session lists the tools it can call
- **THEN** the module's name is not among them