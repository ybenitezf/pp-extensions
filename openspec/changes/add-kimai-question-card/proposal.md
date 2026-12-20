# Proposal

## Why

A session in an Ai2iu repository that names no FIZZY card and no Gitea issue books its time by the repository
table or the default project, with a "no card matched" note. Some of those sessions are not client work at all,
so the owner has to correct entries in Kimai by hand. The owner wants one question at the moment the module would
book without a reference, and not another setting.

## What Changes

- The module asks the person Pi works for, at most once per session, on one `host.ask` card, the first time a
  block of a billable session would book by rule (c) or (d). A card-named branch or an issue reference never
  triggers the card.
- The card offers two choice buttons, "Track it" and "Not billable this session", plus `other: true` for a typed
  answer: a FIZZY card number or link (`FIZZY-142` or `142`), or a Gitea issue number or link.
- A typed card or issue becomes the first mapping rule for that session's blocks, and the entry description names
  the card. "Track it" leaves rules (b) to (d) unchanged. "Not billable this session" stops the session producing
  records.
- The answer applies to that session only. It is never remembered across sessions and never stored as a per-repo
  default.
- While the card waits, that session's unmatched blocks are held and not posted; their booking waits for the
  answer. If the day ends with no answer, the day flush books them by today's rules (c) and (d).
- On a server without `host.ask` or without choice fields (Pi Pocket < 0.27), the module asks nothing and behaves
  exactly as it does today.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `kimai-time-tracker`: the fixed mapping order gains the session answer as its first rule (a-prime); new
  requirements for the question card, the held-while-open behavior, and the not-billable gate.

## Impact

- `extensions/kimai-time-tracker/kimai-time-tracker.ts`: the only module that changes. The module still installs
  no tool and no command, and still never blocks or delays a run.
- `extensions/kimai-time-tracker/kimai-time-tracker.test.ts` and the module's `README.md`.
- Uses `host.ask` with `choices` and `other` (Pi Pocket 0.27 or later). Older servers keep today's behavior.
- `dry_run` keeps its meaning: with `dry_run` on, the answer applies to the would-post records.
