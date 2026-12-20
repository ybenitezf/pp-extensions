# Design

## Context

See proposal.md — Why, and the delta spec at `specs/kimai-time-tracker/spec.md` for the required behavior.

Today `extensions/kimai-time-tracker/kimai-time-tracker.ts` books time from the `afterTool` hook of a `ToolTask`
(`fold`), which is the module's durable writer, and from the owner digest route, which flushes a day. Blocks live
in the `x.kimai-time-tracker.day` documents in the states `open`, `buffered`, `queued`, `posted`, and `dry`.
`mapBlock` applies the mapping order (a) FIZZY card, (b) Gitea issue, (c) repository table, (d) fallback.

The card is built on `host.ask` (`AskRequest` with an `AskField` that has `choices` and `other`, Pi Pocket 0.27
or later). `host.ask` needs a `conversationId` and a `taskId`, and the hook's `api` is a `HookApi`, which has
`conversationId` and `taskId` but no `callId` (`ToolHookCall` carries the call's own id). The documentation shows
`host.ask` from a tool context only, and the module listens through hooks.

## Goals / Non-Goals

**Goals:**

- One card per billable session, only when a block would book by rule (c) or (d).
- The answer changes the mapping of that session's blocks and nothing else.
- No run, tool call, or message waits for the answer.
- The change stays inside the one module, plus its test and README.

**Non-Goals:**

- No change to the settings form, the digest route, the digest panel, or the bookkeeping of posted entries.
- No deletion or edit of Kimai entries that were already posted.
- No per-repository, per-person, or remembered choice.

## Decisions

### Where the card is opened

The card is opened from the module's durable writer, when a block that would book by rule (c) or (d) becomes
`queued` for a session that has not asked yet. Blocks whose refs resolve by rule (a) or (b) never reach that
point, so they never ask. The check sits beside `mapBlock`, where the rule that resolves is already known.

Alternative: ask from the `run.started` listener. Rejected: the listener has no commit and cannot read the day
document, and most sessions name a card or an issue in their branch and need no question.

### The card call site

The card is shown from the module's `ToolTask` `afterTool` hook through Pi Pocket's host ask surface. The
hook's `api` is a `HookApi`, which carries `conversationId` and `taskId`, and `ToolHookCall` extends
`ToolCall`, whose `id` is the call's id. `Host.ask(request, context)` in `_pocket.d.ts` takes an
`AskRequest` with those fields and a `Context`. The confirmed call is `currentHost.ask({ conversationId:
api.conversationId, id: `${api.taskId}:${call.id}`, taskId: api.taskId, callId: call.id, title, fields,
submit }, BACKGROUND_CONTEXT)`, with the answer awaited in the background. The hook's own `context` aborts when
the tool task's invocation ends, as soon as the hook returns, so the call passes `BACKGROUND_CONTEXT` (from
`@earendil-works/chord/context`) and the waiting card is not cancelled.

### The card never delays work

The card's promise is not awaited by the hook. The hook records the block as held and returns. The answer is
applied by the next durable writer — the next fold of any session, or a digest request — so the code needs no new
writer and no commit context outside the existing ones.

Trade-off: the released time lands a few seconds later, on that next write, not at the instant of the tap.

### Hold is a gate in memory, not a new block state

A held block keeps its existing state (`queued`, or `buffered` while short) and a per-session gate says that a
card waits. `processQueuedDay` skips a block whose session has a waiting card, and the day-end flush ignores the
gate, so a day with no answer books its held blocks by rules (c) and (d) exactly as today. This keeps the digest,
the buffer, and the flush unchanged. Alternative: a new `held` state. Rejected: every state reader would change.

### The answer's lifetime is the life of the process

The answer is held in memory, keyed by session: `tracking`, `not-billable`, or a typed reference. It is never
written to a day document or a memo, as Pi Pocket asks for the values of `host.ask`, and it dies with the
session and with the process. The spec delta therefore carves this one state out of the existing "A restart never
posts an entry twice" requirement, which otherwise says all module state is durable, never in memory only. A restart therefore loses the answer, and the session's held blocks book by rules
(c) and (d) at day end, as they would with no answer. Nothing tracked is lost.

For the same reason the typed reference is passed to mapping and to the description as an extra reference of that
session, not added to the block's stored `refs`.

### What the typed answer accepts

One parser reads the typed value and gives a reference in the forms the module already reads: `FIZZY-142`, a bare
`142` on a field that asks for a card or an issue, a pasted FIZZY card link (the number after the card in the
link), `#42`, `repo#42`, or a Gitea issue link (the number and the repository in the link, else the session's
repository). The resulting reference feeds rule (a′) with the same resolution as rule (a). An unreadable answer is
not accepted as an answer: the gate stays open and the block stays held, and the day-end flush remains the backstop.

### The not-billable gate

The answer marks the session not billable in the same memory table. Its held blocks are removed from the day
document before they post, and later folds of that session produce no block. Blocks of the session that were
already posted stay in Kimai, because the module changes no entry it did not post in this flow.

### Fail-soft on an older server

The card is offered only when `typeof currentHost?.ask === "function"` and the field can carry `choices` with
`other` (Pi Pocket 0.27 or later). Otherwise the module records nothing about a question and books by today's
rules, which is exactly its current behavior. A declined or unanswered card counts as no answer.

## Assumptions

- The card goes to the person Pi works for. A guest who steers a billable session can therefore get the card, and
  `host.ask` allows only the original requester to send it; a session without that person gets no card and stays
  on today's rules.
- The typed field accepts a Gitea issue form as well as a FIZZY card form, since the module already reads both as
  references.
- A card is asked once per session, even when the first block booked by rule (c) or (d) is short and buffered.

## Risks / Trade-offs

- **`host.ask` may not be callable from a hook context** → confirm it in the first implementation task. If it is
  not, use the nearest surface that can show the card, or fall back to today's behavior; no spec changes.
- **A restart drops the answer** → held blocks book by rules (c) and (d) at day end, so no time is lost; the
  person may see one entry booked by the fallback and correct it in Kimai.
- **The release of held blocks waits for the next write** → the next fold or digest read applies the answer; the
  day-end flush is the last resort.
- **A typed answer the parser cannot read** → it is not taken as an answer; the hold stays and the day flush
  books by today's rules.
- **A restart before the card answers asks nothing more for that session** → same as today's behavior.

## Migration Plan

No data migration: no document kind or version changes, and no setting is added. Deploy by copying the module
into Pi Pocket's drop-in folder with the repository's extension-dropin skill; roll back by copying the previous
copy back. On Pi Pocket before 0.27 the module behaves as it does today.
