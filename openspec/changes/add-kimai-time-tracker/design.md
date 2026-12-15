# Design

## Context

See [proposal.md](proposal.md) for the problem. These facts shape the approach.

**The repository.** 1 module is 1 file, `extensions/kimai-time-tracker/kimai-time-tracker.ts`, in a folder of the
same name. `scripts/check.sh` type-checks it against `_pocket.d.ts` and must print exit code 0 before a commit.
The template is `extensions/_template`. The module reaches Pi Pocket only as a copy through
`.agents/skills/extension-dropin/SKILL.md`, Playbook 1.

**The API (Pi Pocket 0.30, verified).** `host.on` carries the 7 app events (experimental, 0.22.0); `run.ended` has
`outcome` (0.28.0); `session.removed` came in 0.30.0. `host.cwdOf(conversationId)` reads a conversation's folder
fresh each call (0.28.0, experimental). `web.settings` declares fields; a `text` field with `secret: true` never
leaves the server; only the owner changes settings. The events API is experimental: every member is guarded with a
`typeof` check.

**Durable state.** Pi Durable documents are read with `snapshot(Doc, ...)` and written in a commit with
`tx.doc(Doc, ...)`. Scopes: `conversation` (addressed by conversation id, as `orchestrator-mode` uses),
`session`, and `task`. A **session-scoped** document is addressed by its kind and key alone, so it is the
module's own store: a family, `scope: "session"` with `family: true`, holds one member per key. Kind names follow
the `x.<module>...` rule. A route handler (`request.commit`), a command handler (`ctx.commit`), and a tool's
`execute` (`api.commit`) can write documents. An event listener gets only the event data. A hook's public
`HookApi` type lists `memo` and reads but no `commit` - yet Pi Durable calls each hook with the task's runtime,
which is a `TaskRuntime` and has `commit` (the `call` phase of `dist/harness/tool.js` passes `runtime` to
every hook). The house precedent is `orchestrator-mode.ts`, which reads `runtime.agent` off the hook's `api`
through a guard. Memos are durable and replay-safe: `api.memo(name, value, context)` finds the value again after a
restart.

**Kimai (2.61, https://tracking.ai2iu.com).** REST API with an `Authorization: Bearer <token>` header (2.61 answers
403 to the old `X-AUTH-USER`/`X-AUTH-TOKEN` pair), the token an
API password the owner mints in their Kimai profile. `POST /api/timesheets` creates 1 entry from `begin`, `end`,
`project`, `activity`, `description`. `GET /api/projects` and `GET /api/activities` resolve the ids; both
paginate, so a resolver pages through with a large page size and caches. Kimai has no client-side idempotency key, so
a retry after an ambiguous POST reconciles by reading the day's entries back.

**Rights.** A drop-in runs in the server as the owner (security model S1). It runs `git` for the billable check,
talks HTTPS to Kimai, and sends only what a timesheet entry needs. The token is a secret setting. The module's
description says what leaves the machine.

## Goals / Non-Goals

**Goals:**

- Nothing for the owner to do: work on Ai2iu repositories books itself, first as dry-run records, then as entries.
- Nothing lost and nothing doubled: every block that closes is posted or buffered, and a restart never posts one
  twice.
- Cheap per event: 1 git check per folder (cached), 1 small document commit per tool call, no per-event Kimai call.

**Non-Goals:**

- No editing, deleting, or re-reading of entries that the module did not post, and no creation of Kimai projects or
  activities.
- No tool, command, browser module, or gallery entry. 1 owner route for the digest.
- No billable rates, exports, or per-person timesheets: the owner's own Kimai reports cover that.
- No tracking outside the `ai2iu` organization on `git.ai2iu.com`.
- No timer-based posting: every write moment is an event that already happened.

## Decisions

### D1. Events and a hook for capture; the hook is the durable writer

`host.on("run.started" | "run.ended" | "message.sent")` listeners and an `afterTool` hook
(`hook(ToolTask, { afterTool })`) see the work. The event listeners get only data, so they never write: they tick
an in-memory "activity happened" clock and keep the `conversationId` to `session` map that `run.started` gives.
The `afterTool` hook is the module's durable writer: it folds the pending ticks into the day document through the
task runtime's `commit`, guarded by `typeof api.commit === "function"`, and does nothing that run when the guard
fails.

Rejected: a write-capable tool of the module's own (it would sit in every session's prompt for bookkeeping), and
writing from the listeners (they have no commit).

### D2. Blocks are per session, fed by every conversation of that session

A block belongs to a **session** (the `session` field of the events), not to a conversation. The session's own
conversation, its subagents, and its linked sessions all tick the same clock, and a subagent conversation inherits the
parent session's folder, repository, and mapping. One wall-clock hour is therefore never 2 overlapping entries.

Rejected: blocks per conversation (a session and its subagents would post overlapping entries and double-count the
same wall time).

### D3. State: 2 session-scoped documents

- `x.kimai-time-tracker.day`, a family keyed by the day `YYYY-MM-DD` of the activity time in the owner's zone -
  the `tz` setting, an IANA zone name, or `local` (the default) for the server's own zone, computed with
  `Intl.DateTimeFormat`: the day's blocks - open, closed, buffered, queued, posted (with the Kimai entry id), and
  dry-run records - plus the digest rows per activity. A `tz` behind the server's zone therefore keeps an evening's
  work in the day it belongs to there. Block begin and end, and every time sent to Kimai, are absolute: they do not
  change with `tz`. A change of `tz` applies to new activity: the day documents that are already stored keep their
  keys.
- `x.kimai-time-tracker.ids`, a singleton: the resolved project and activity ids, and the day each mapping last
  resolved.

Both are `scope: "session"`, `checkpointWhen: () => true`, so each commit stores a small base and no delta chain
grows. Day documents accumulate, one per day; they are small (a few KB) and serve as the durable log.

Rejected: per-conversation conversation-scoped documents (the digest and the buffer span conversations), and
memory-only state (a restart would lose or double-post; the specs forbid it).

### D4. Billable check: `git remote -v`, matched against one pattern

`host.cwdOf(conversationId)` gives the folder fresh at each event. The module runs `git -C <cwd> remote -v` and
is billable when any remote URL matches `git\\.ai2iu\\.com[/:]ai2iu/`, which covers
`git@git.ai2iu.com:ai2iu/x.git` and `https://git.ai2iu.com/ai2iu/x.git`. The repository name is the path segment
after `ai2iu/` without `.git`. The branch comes from `git -C <cwd> branch --show-current`. The verdict is cached
per folder path in memory - a derivation, not tracked time, so a restart recomputes it without loss - and a folder
change gets its own check.

Rejected: reading `.git/config` directly (git owns its format, as `git-identity` established).

### D5. Blocks build from activity times; events never close them

Each durable write records the activity time of the session that ran the tool (or the folded ticks from
`message.sent` and the run events). A block extends while the gap since its last activity is at most
`gap_minutes`; a longer gap closes it and opens the next. A block's end is its last activity time, so closing needs
no event: it is a computation over the tick times. A closed block shorter than `min_block_minutes` moves to the
day's buffer instead of posting.

### D6. Mapping rules in the fixed order, resolved from the id cache

Rule (a): a `FIZZY-<number>` reference from the branch name or the session's evidence resolves the activity whose
name carries `FIZZY-<number>`. Rule (b): a Gitea issue reference resolves an activity of the repository's project
whose name carries the reference. Rule (c): the repository table (`api-gateway`, `ai-api-core`, `ocr-api`,
`ai-event-flow-orchestrator`, `event-manager` -> project `Ai2iu-OCR-MVP`; `infraestructure`,
`infraestructure-aws`, `api-validate-files`, `valkey-backup-sidecar`, `ai2pm` -> project
`Ai2iu-Infrastructure`) is a documented constant in the module; it names the project, and the activity is the one
named like the repository inside that project, else the project's first non-global activity. Rule (d): any available (visible) activity in Kimai of the project that rule (c) named for the repository, or of
the default project `Ai2iu-OCR-MVP` for an unknown repository - no card activity is guaranteed to stay open, so the
fallback never depends on a fixed card - with a description note that no card matched. A rule that resolves nothing
falls through to the next. Resolved ids are cached in `x.kimai-time-tracker.ids`; a cache miss or a settings change
re-resolves.

**Assumption to verify in dry-run:** the owner's Kimai names activities after the cards (`FIZZY-<number>`) and
repositories, as the owner's convention suggests. The dry-run digest shows each rule's result, so a wrong assumption
shows before anything posts.

### D7. Posting: intent memo, POST, posted marker, reconciliation on ambiguity

When a block closes (or the day flushes) with `dry_run` off, the next durable writer posts it: it writes the Kimai
intent to `api.memo` (durable, in the writing task), POSTs to `/api/timesheets`, and commits the `posted`
marker with the Kimai entry id in the same document change as the block's state. If a restart cuts the POST from the
marker, the block stays queued with an intent memo; the next attempt first reads the day's entries back and adopts a
match on begin, project, activity, and description as posted instead of posting again. A refused POST stays queued and
is retried on the next durable write or digest read, with 1 notice for the day's first failure.

### D8. Day end is lazy: the next write or digest read flushes

Nothing in the API wakes a module at midnight. The flush of a day - its still-open block closed, its buffer posted or
recorded - runs on the first durable write after the day has ended, and on the digest route's read of that day, which
may commit. In practice the owner's first session of the morning, or opening the digest, closes yesterday.

### D9. The digest: 1 owner route over the day document

`web.route("GET", "digest", ...)` with the default `access: "owner"` answers `/api/x/kimai-time-tracker/digest`
with `?day=YYYY-MM-DD` (today when absent). It flushes the day first, then answers the digest rows: per activity,
the booked minutes and the held minutes, with the held rows saying why (buffered, dry-run, or failed).

### D10. Settings and the inert default state

The 7 settings of the specs, declared with `web.settings`. `tz` is a `choice` field, and not free text: a
dropdown of 7 zone names with plain labels such as "Cuba (America/Havana)", default `America/Havana`. The app
validates the value, so the owner never types an IANA name that he cannot remember, and the module never gets a
zone that `Intl` refuses. A stored value that is 1 of the choices stays valid: no migration. `tz` is read at fold
time, as the other settings are. Until `kimai_url` and `kimai_token` are both set, the module
captures nothing and calls nothing: an empty token must not produce failed requests. A settings change clears the
id cache. On a server without the events API (`typeof host.on !== "function"`), the
module installs nothing and stays silent.

### D11. Browser part: a panel in the owner's tab

The digest route needs the `X-Pocket` header and the signed-in owner's cookie, so no bookmark or external URL can
call it, and no external URL can force the day's flush. A browser part calls the route through `pocket.api` from
the owner's tab, which sends both. It adds a rail button (title "Kimai") that opens a panel beside the conversation
through `pocket.panel` (experimental since 0.19.0, so the part returns early when `pocket.panel` is not a
function), and it checks `pocket.me()?.role === "owner"` because the route is owner access. The browser call is
`pocket.api("digest")` (module-relative, as `pocket.api` always is), and that one call is the flush. On the server,
`web.client("kimai-time-tracker")` registers the folder `extensions/kimai-time-tracker/kimai-time-tracker/` with
the default owner access.

Rejected: changing the route to accept a query-string token or to drop `X-Pocket` (it would let another site call
the flush), and a status item instead of a panel (the digest has rows that need the room).

## Risks / Trade-offs

- **The hook's `commit` is not in the public `HookApi` type.** It is a runtime fact of Pi Durable's tool task,
  used in-house by `orchestrator-mode` (`runtime.agent`). -> Guarded with `typeof`; if absent, the module
  records nothing and the empty digest shows it.
- **Ticks from `message.sent` and the run events are folded only by the next hook write.** A run where no tool ever
  runs leaves a memory tick that a restart loses. -> Accepted: such a run produced no tool work; the loss is bounded
  to that run and visible in the dry-run digest as a shorter block.
- **A restart loses the subagent -> parent map.** -> The subagent's own folder gives the same repository in the
  normal case, and the next `run.started` restores the map.
- **The Kimai naming assumptions may not hold.** -> Dry-run is the default; the owner reviews the digest before going
  live, and the table is a constant that a later change can turn into a setting.
- **Reconciliation could adopt a similar entry that the owner posted by hand.** -> The match needs the same begin,
  project, activity, and description, and the description carries the module's evidence text.
- **Day documents accumulate forever.** -> A few KB a day; a retention rule can come later without a spec change.
- **The events API is experimental.** -> Every member guarded; an older server silently disables the whole module.
- **Panels are experimental since 0.19.0.** -> The browser part checks `typeof pocket.panel === "function"` and does
  nothing on an older app.

## Migration Plan

Nothing to migrate: the module is new, and a new module starts off. The rollout is in tasks.md: build with `dry_run`
on, install with Playbook 1, turn the module on, observe real sessions against the digest, then turn `dry_run` off.
To roll back, the owner turns the module off, or the module is removed with Playbook 2. Dry-run records stay in the
day documents and cost nothing.

## Open Questions

- Should the repository table become a setting once the convention is stable? A setting means editing JSON in a text
  field; a constant means a code change. Decide when the table first needs an edit.
- Should a later version post a daily summary to the owner (a notice or an inbox message) instead of waiting for the
  digest to be opened? It does not change the specs.
