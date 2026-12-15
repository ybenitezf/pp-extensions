# Proposal

## Why

The owner books the time that Ai2iu work takes in the self-hosted Kimai at https://tracking.ai2iu.com. Today that
booking is manual: a session works on a project for an hour, and the owner must remember it, guess how long it took,
and post the entry by hand. Sessions happen many times a day, so time is lost, guessed, or never booked.

Pi Pocket already sees what the booking needs: which folder a session works in, when runs start and end, and the card
and issue references in the session's text. One module can turn that into Kimai entries with nothing for the owner to
do.

## What Changes

- Add the module `extensions/kimai-time-tracker/kimai-time-tracker.ts`. It listens to Pi Pocket's `run.started`,
  `run.ended`, and `message.sent` events and adds an `afterTool` hook, and it records how long sessions work on
  Ai2iu projects. The owner does nothing manual.
- Only sessions whose working folder is a git repository with a remote under the `ai2iu` organization on
  `git.ai2iu.com` are tracked. Every other folder produces no time record.
- Consecutive activity merges into one activity block. A gap longer than `gap_minutes` (setting, default 10) splits
  blocks. A block shorter than `min_block_minutes` (setting, default 15) is buffered, not posted, and flushed at day
  end.
- One Kimai timesheet entry per activity block: begin, end, project, activity, description. The description cites the
  evidence: repository, branch, and the Gitea issue, pull request, and FIZZY card references the session saw.
- A rule-based card mapping, in order: a `FIZZY-<number>` reference in the branch name or session text maps to the
  Kimai activity of that card; then Gitea issue references; then a repository-to-project table (a documented constant,
  such as `api-gateway` → project `Ai2iu-OCR-MVP`); when nothing matches, the entry goes to any available
  activity in Kimai of the project the table names (the default project `Ai2iu-OCR-MVP` for an unknown repository),
  because no card activity is guaranteed to stay open, and its description says that no card matched.
- Entries are posted to Kimai's `/api/timesheets` with an `Authorization: Bearer <token>` header (Kimai 2.61 answers
  403 to the old `X-AUTH` pair). Project and activity
  ids are resolved from `/api/projects` and `/api/activities` once and cached in durable state.
- A `dry_run` setting (default `true`) makes the module record what it would post, with the same blocks and the same
  mapping, in a durable log, and post nothing. The owner turns it off after reviewing that log.
- A daily digest shows the time booked or held that day per activity, through an owner route over the durable log.
- A browser part gives the owner a Kimai rail button and a panel beside the conversation. The panel calls the digest
  route, so opening it flushes the day, and it shows the day, its rows, and the failure notice, with a refresh
  control. Only the owner sees the button, and an older app without panels does nothing.
- Runs in subagent and linked sessions count as billable and inherit the parent session's project mapping.
- All state lives in Pi Durable documents named `x.kimai-time-tracker.*` or in call memos. Posting is idempotent
  behind `api.memo`, so a restart never posts an entry twice. Kimai calls are asynchronous and never block the event
  loop.
- 6 owner settings in Menu → Extensions: `kimai_url`, `kimai_token` (secret, the Bearer token), `gap_minutes`,
  `min_block_minutes`, `dry_run`, and `tz` (choice, default `America/Havana`: the zone of the day key, picked
  from a list of zone names with plain labels, `local` for the server's own zone).
- The module installs no tool and no command: 1 extension with events, a hook, 1 owner route, and 1 browser
  part for the owner.

## Capabilities

### New Capabilities

- `kimai-time-tracker`: automatic time booking of Pi Pocket sessions into the owner's Kimai. The capability covers
  which folders are billable, how activity merges into blocks, how a block maps to a Kimai project and activity, what
  the module posts, what dry-run holds back, what the owner sees, and how state and restarts stay safe.

### Modified Capabilities

None. No existing capability covers time tracking.

## Impact

- New files: `extensions/kimai-time-tracker/kimai-time-tracker.ts`, its browser part folder
  `extensions/kimai-time-tracker/kimai-time-tracker/` (`index.js` and `look.css`), and the module's own `README.md`.
- `scripts/check.sh` type-checks the new module. No script changes. The browser part is plain JavaScript and the
  script type-checks no browser part.
- The browser part guards with `typeof pocket.panel === "function"`: panels are experimental since Pi Pocket 0.19.0,
  and an older app adds no button.
- The module needs Pi Pocket 0.30.0. It uses the events API and `host.cwdOf` (experimental, since 0.22.0 and
  0.28.0), the `outcome` field of `run.ended` (0.28.0), `session.removed` (0.30.0), and settings with a secret. Every
  one of them is guarded with a `typeof` check, and an older server makes the module do nothing.
- From the server, with the owner's rights, the module talks HTTPS to `tracking.ai2iu.com` and runs `git` for the
  billable check. It sends Kimai only what a timesheet entry needs; the token is a secret setting and never leaves the
  server. The module's description says so.
- No change to Pi Pocket's own code. No gallery entry in this change.
