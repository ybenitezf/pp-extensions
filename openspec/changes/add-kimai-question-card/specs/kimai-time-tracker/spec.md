# Spec Delta: kimai-time-tracker

## MODIFIED Requirements

### Requirement: The card mapping applies in a fixed order

The module SHALL map each block to a Kimai project and activity by the first rule that resolves to a Kimai activity, in this order: (a′) the card or issue that the person typed into the session's question card; (a) a `FIZZY-<number>` reference maps to that card's activity; (b) a Gitea issue reference seen in the session; (c) the repository-to-project table; (d) any available activity of the project rule (c) named, or of the default project `Ai2iu-OCR-MVP` for an unknown repository. A block booked by rule (d) SHALL carry a description note that no card matched.

#### Scenario: A typed card reference wins

- **WHEN** the person typed `FIZZY-142` into the session's question card, and the activity of card FIZZY-142 resolves
- **THEN** the session's held blocks are booked to the activity of FIZZY-142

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

#### Scenario: The fallback is last

- **WHEN** a block's repository is not in the table and no card or issue reference resolves
- **THEN** the block is booked to an available activity of the default project, and the entry's description says
  that no card matched

### Requirement: A restart never posts an entry twice

All module state SHALL be held in Pi Durable documents whose kind names start with `x.kimai-time-tracker.`, or in
call memos, and never in memory only. The posting of an entry SHALL be idempotent behind `api.memo` or an
idempotency key, so that a restart, a replay, or a retry cannot post the same block twice. The per-session question
state — a waiting card and its answer — SHALL be the one exception: it lives in memory only, a restart that loses
it SHALL book the session's held blocks by rules (b) to (d) at the day flush, and no entry SHALL be posted twice
by it.

#### Scenario: A restart during a post

- **WHEN** the server restarts while the module posts a block
- **THEN** Kimai holds at most 1 entry for that block, and the block is either posted or still queued

#### Scenario: A retried post

- **WHEN** the module posts the same block again after a failure
- **THEN** Kimai holds 1 entry for that block, not 2

#### Scenario: A restart drops the question answer

- **WHEN** the server restarts while a session's question card waits or after its answer
- **THEN** the session's held blocks are booked by rules (b) to (d) at the day flush, and Kimai holds no second
  entry for any block

## ADDED Requirements

### Requirement: The question card asks once for a block without a reference

The module SHALL show the person Pi works for one question card per session, the first time a block of a billable session would book by rule (c) or (d). A card in the branch or an issue reference seen in the session SHALL NOT trigger the card. The module SHALL ask through Pi Pocket's host ask surface and SHALL NOT depend on one call site.

#### Scenario: A block with no reference asks

- **WHEN** a session in `ocr-api` on branch `main` produces a block with no FIZZY card and no issue reference
- **THEN** the module shows one question card for that session, and no second card for the session

#### Scenario: A card or issue reference never asks

- **WHEN** a session's branch is `FIZZY-142-parser`, and the activity of card FIZZY-142 resolves
- **THEN** the module shows no question card for that session

### Requirement: The question card and its answers

The card SHALL have a title that asks whether to book the session's time, and one field with the 2 choices "Track it" and "Not billable this session", plus a typed answer. A typed answer SHALL be accepted as a FIZZY card number (`FIZZY-142` or `142`), a pasted FIZZY card link, or a Gitea issue number or link, in the forms the module reads as issue references today.

#### Scenario: The card shows the choices

- **WHEN** the question card shows in a session
- **THEN** it has one field with the buttons "Track it" and "Not billable this session", and the person can type an answer instead

#### Scenario: A typed FIZZY form names the card

- **WHEN** the person answers `FIZZY-142`, `142`, or a FIZZY card link
- **THEN** the answer names card FIZZY-142

#### Scenario: A typed issue form names the issue

- **WHEN** the person answers `#42` or a Gitea issue link of the repository
- **THEN** the answer names that issue reference

#### Scenario: Track it keeps today's rules

- **WHEN** the person taps "Track it"
- **THEN** the session's blocks book by rules (b) to (d), as they do today

### Requirement: An answer applies to its session only

The answer SHALL apply only to the session that asked. The module SHALL NOT remember an answer for another session, and SHALL NOT store it as a per-repository default. A typed card or issue SHALL resolve as rule (a) resolves a FIZZY reference, and the entry's description SHALL name the card or issue.

#### Scenario: A new session asks again

- **WHEN** a session got an answer and a new session starts in the same repository
- **THEN** the new session shows its own question card, and the earlier answer does not apply to it

#### Scenario: The description names the typed card

- **WHEN** a session was booked by a typed answer naming FIZZY-142
- **THEN** the entry's description names FIZZY-142, the repository, and the branch

### Requirement: Unmatched blocks are held while the card waits

The module SHALL hold a session's blocks that would book by rule (c) or (d), and SHALL NOT post them, while the session's question card waits. When the answer arrives, the held blocks SHALL book under it. When the day ends with no answer, the day flush SHALL book the held blocks by today's rules (c) and (d).

#### Scenario: A held block is not posted

- **WHEN** a block would book by rule (c) and the session's card waits with no answer
- **THEN** the module posts nothing for that block, and the digest shows its time as held

#### Scenario: The answer releases the held blocks

- **WHEN** the person types FIZZY-142 while the session's blocks are held
- **THEN** the held blocks are posted to the activity of FIZZY-142

#### Scenario: Day end books a held block with no answer

- **WHEN** the day ends and the session's card got no answer
- **THEN** the day flush books the held blocks by rule (c) or (d), and no tracked time of the day is lost

### Requirement: The not-billable answer stops a session's records

After an answer of "Not billable this session", the module SHALL post no entry and record no would-post entry for that session's held blocks and its later blocks, until the session ends.

#### Scenario: Not billable posts nothing

- **WHEN** the person taps "Not billable this session" while the session has held blocks
- **THEN** the module books none of them, and no later block of that session produces an entry or a dry-run record

### Requirement: The question card fails soft

The module SHALL show no card and SHALL book every block as it does today when the server has no host ask surface or when a card field cannot carry choices (Pi Pocket before 0.27). The card SHALL never delay or stop a run, a tool call, or a message. With `dry_run` on, the answer SHALL apply to the would-post record as it does to a live post.

#### Scenario: An older server asks nothing

- **WHEN** the module loads on a server without the host ask surface or without choice fields
- **THEN** no card shows, and every block books by rules (a) to (d)

#### Scenario: The card does not stop work

- **WHEN** a session runs tools and messages while its question card waits
- **THEN** the session's work continues without delay

#### Scenario: The answer applies in dry-run

- **WHEN** `dry_run` is on and the person types FIZZY-142
- **THEN** the dry-run record carries the activity and the description of FIZZY-142, and Kimai receives no entry
