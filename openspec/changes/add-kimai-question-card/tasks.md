# Tasks

## 1. Confirm the ask surface in a hook

- [x] 1.1 Confirm that a card can be shown from the module's `ToolTask` `afterTool` hook: check that `host.ask` in
      `_pocket.d.ts` takes `api.conversationId` and `api.taskId`, and that `ToolHookCall` carries a call id
      for `AskRequest.callId`. Write the confirmed call site in design.md under "The card call site", or, when
      the hook context cannot show the card, the nearest surface that can. Verify: the sentence in design.md names
      the call used and the fields it passes.
- [x] 1.2 Confirm the fail-soft check: `AskField` in `_pocket.d.ts` has `choices` and `other`, and
      `host.ask` is checked with `typeof currentHost?.ask === "function"`. Verify: `scripts/check.sh` prints
      exit code 0.

## 2. The question card asks once per billable session

- [x] 2.1 Add the per-session question state in memory (not asked, waiting, answered with `tracking`, answered
      with `not-billable`) and open one card per session when a block would book by rule (c) or (d). The card is
      not awaited by the hook, and a server without the ask surface or choice fields asks nothing and books as
      today. Verify: `scripts/check.sh` prints exit code 0, and the module test that a session with a resolving
      FIZZY card reaches no card.
- [x] 2.2 Build the card: title "Book this session's time?", one field with the choices "Track it" and "Not
      billable this session", `other: true`, and a placeholder naming a card or issue number. Verify: the
      `AskRequest` in the module carries the two choices, `other: true`, and a unique `id` per waiting card;
      `scripts/check.sh` prints exit code 0.
- [x] 2.3 Parse the typed answer into a reference: `FIZZY-142`, a bare `142`, a FIZZY card link, `#42`,
      `repo#42`, or a Gitea issue link, else `undefined`. Export the parser and add checks to
      `extensions/kimai-time-tracker/kimai-time-tracker.test.ts` for each accepted form and for an unreadable
      answer. Verify: `node extensions/kimai-time-tracker/kimai-time-tracker.test.ts` passes.

## 3. The answer becomes the first mapping rule

- [x] 3.1 Pass the session's answer into `mapBlock` as rule (a′) before rule (a), resolved the same way as rule
      (a), and name the typed card or issue in `describe`. "Track it" passes no reference, so rules (b) to (d)
      stay as they are. Export `mapBlock` and `describe` for the check. Verify: the module test asserts that a
      block with the answer `FIZZY-142` maps to the activity of FIZZY-142, its description names `FIZZY-142`,
      and a block of a session with no answer still maps by the repository table.
- [x] 3.2 Keep the answer out of durable state: pass it only through memory keyed by session, never into a day
      document and never into the block's stored `refs`. Verify: no write of the answer appears in `changeDay`
      or `api.memo`; the module test that a second session maps by its own rules, not by the first session's
      answer.

## 4. Held blocks, the day-end flush, and the not-billable gate

- [x] 4.1 Hold a session's blocks that would book by rule (c) or (d) while its card waits: `processQueuedDay`
      skips them, and the digest shows their time as held. Verify: the module test on the hold helper, and the
      digest route's held minutes for a day with a held block.
- [x] 4.2 Apply the answer at the next durable writer (the next fold of any session or a digest request), with
      `dry_run` on and off, so the held blocks book under the answer's card. Verify: the module test that the
      released blocks map to the typed card's activity, and that a dry-run record carries the same activity and
      description.
- [x] 4.3 Make the day-end flush ignore the hold, so held blocks of an ended day with no answer book by rules (c)
      and (d) as today. Verify: the module test that an ended day with a waiting card books its held blocks by
      the repository table or the fallback, with the "no card matched" note for rule (d).
- [x] 4.4 Add the not-billable gate: an answer of "Not billable this session" removes the session's held blocks
      before they post and makes later folds of that session produce no block; it ends with the session. Verify:
      the module test that no block of that session remains queued and that no dry-run record is made.
- [x] 4.5 Update `extensions/kimai-time-tracker/README.md` with the question card, its answers, the hold, the
      not-billable gate, and the Pi Pocket 0.27 requirement for the card. Verify: the README names the card, both
      choices, the typed forms, and the older-server behavior.

## 5. Integration checks

- [x] 5.1 Run `scripts/check.sh` and `node extensions/kimai-time-tracker/kimai-time-tracker.test.ts`. Verify:
      both exit 0.
- [ ] 5.2 Copy the module into Pi Pocket's drop-in folder with `.agents/skills/extension-dropin/SKILL.md` and
      confirm in Pi Pocket that a session without a reference shows one card, the digest shows held minutes while
      it waits, and a session with a FIZZY branch shows none. Verify: the owner sees the card and the digest rows.

## Workflow follow-up

- Commit the module change in one commit on the current branch, with the message form `feat: <what>`, after
  `scripts/check.sh` prints exit code 0.
- Archive this change after the review requirements are satisfied.
