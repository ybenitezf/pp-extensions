# kimai-time-tracker

Books the time of Pi Pocket sessions into the owner's self-hosted Kimai, so that the owner posts no time by hand.
One module: no tool, no command, one owner route, and one browser part for the owner. It needs Pi Pocket 0.30.0;
on an older server it installs nothing and does nothing.

## The 6 settings (Menu → Extensions → Installed)

| Setting            | What it is                                                                       |
| ------------------ | -------------------------------------------------------------------------------- |
| `kimai_url`       | The Kimai instance, for example `https://tracking.ai2iu.com`.                             |
| `kimai_token`     | That user's Kimai API token. A secret setting: the sheet shows only that it is set. |
| `gap_minutes`     | A pause longer than this splits one block into two. Default 10.                    |
| `min_block_minutes` | A block shorter than this is held in the day's buffer until the day ends. Default 15. |
| `dry_run`         | On by default: the module records what it would post and posts nothing.            |
| `tz`             | The zone of the day key, chosen from a dropdown: Cuba (default), Same as server, UTC, Spain, US East, Mexico, or Germany. |

Until `kimai_url` and `kimai_token` are both set, the module captures nothing and calls nothing. Kimai 2.61 takes the token as an `Authorization: Bearer` header; the old `X-AUTH-USER`/`X-AUTH-TOKEN` pair answers 403.

## The day key and its zone

A day document holds the blocks of one day in the zone of the `tz` setting, and the evening work of a zone behind
the server's zone lands in the day it belongs to there. The begin and end of a block, and every time sent to Kimai,
are absolute times: they do not change with `tz`. A change of `tz` applies to new activity; the day documents that
are already stored keep their keys.

## Which folders are tracked

Only sessions whose working folder is a git repository with a remote under the `ai2iu` organization on
`git.ai2iu.com`. Every other folder produces no record. The module runs `git` on the server for that check, and it
talks HTTPS to Kimai as the owner. Only timesheet fields leave the machine: begin, end, project, activity, and a
description with the repository, the branch, and the references the session showed. Subagent and linked-session runs
tick their parent session's clock and book under its mapping.

## The mapping order

A card or issue that the person typed into the session's question card comes before the rules below, and resolves as
a FIZZY card or a Gitea issue reference does. Each block maps to a Kimai project and activity by the first rule that
resolves:

1. A `FIZZY-<number>` reference in the branch or the session's text maps to the activity that carries that card.
2. A Gitea issue reference (`repo#42`, or a bare `#42` in the repository's context) maps to an activity of the
   repository's project that carries it.
3. The repository table: `api-gateway`, `ai-api-core`, `ocr-api`, `ai-event-flow-orchestrator`, and
   `event-manager` map to project `Ai2iu-OCR-MVP`; `infraestructure`, `infraestructure-aws`,
   `api-validate-files`, `valkey-backup-sidecar`, and `ai2pm` map to project `Ai2iu-Infrastructure`. The
   activity is the one named like the repository inside that project, else the project's first activity.
4. The fallback: any available activity in Kimai of that project — of the default project `Ai2iu-OCR-MVP` for an
   unknown repository — and the entry's description says that no card matched.

Project and activity ids are resolved from Kimai once and cached; a settings change clears the cache.

## The question card

The first time a block of a billable session would book by the repository table or the fallback — no FIZZY card and
no issue reference resolves — the module shows the person Pi works for one question card for that session, titled
"Book this session's time?". A branch with a FIZZY card or an issue reference that resolves shows no card. The module
asks at most once per session.

The card has one field with 2 choices and a typed answer:

- **Track it** books the session by the rules above, the same as today.
- **Not billable this session** books nothing for the session: its held blocks are removed, and later blocks of the
  session produce no entry and no dry-run record, until the session ends. Entries it already posted stay in Kimai.
- A typed answer names a card or an issue: `FIZZY-142`, a bare `142`, a pasted FIZZY card link, `#42`, `repo#42`,
  or a Gitea issue link. The typed reference is the first mapping rule of that session, and the entry's description
  names it.

The answer applies to that session only. It is not remembered for another session or as a per-repository default,
and it is kept in memory only: a restart drops it, and held blocks then book by the rules above at the day-end flush.
While the card waits, the session's unmatched blocks are held and not posted, and the digest shows their time as
held. The answer applies at the next fold or digest request, in live and dry-run mode. When the day ends with no
answer, the day-end flush books the held blocks by the repository table or the fallback.

The card needs `host.ask` with choice fields, which Pi Pocket 0.27 added. On an older server the module shows no
card and books every block as it does without it. The card never delays or stops a run, a tool call, or a message.

## Dry run and the digest

While `dry_run` is on, the module resolves ids from Kimai and records what it would post, with the same fields, in
its day documents, and posts nothing. The owner reviews that, then turns `dry_run` off.

The digest route answers the owner, at `GET /api/x/kimai-time-tracker/digest?day=YYYY-MM-DD` (today when no day is
given). It flushes that day first — a past day's open block is closed and its buffer is booked — then answers one
row per activity: the booked minutes, the held minutes, and why the held time is held (buffered, dry-run, or not
posted yet). A day whose first posting failed says so, once.

## The panel: the Kimai rail button

The owner gets a rail button titled "Kimai". It opens a panel beside the conversation with the day's digest: the
day, one row per activity with the booked minutes and the held minutes (and why the time is held), and the day's
failure notice if present. A refresh button reads the day again, and Prev and Next step one day. Opening the panel
calls the digest route through `pocket.api`, so it flushes the day first. Only the owner sees the button, because
the digest route is owner access. Panels are experimental since Pi Pocket 0.19.0: on an older app the browser part
does nothing.
