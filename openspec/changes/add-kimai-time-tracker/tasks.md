# Tasks

## 1. The module and its settings

- [x] 1.1 Copy `extensions/_template` to `extensions/kimai-time-tracker`, rename the file to
      `kimai-time-tracker.ts`, and remove the template's tool, command, and browser module. The default export
      returns `defineExtension({ name: "kimai-time-tracker" })` with the afterTool hook and the route. Export no
      `pocketApi`: no tool of this module returns `output`. Write the comment at the top in full: what the module
      does, that it tracks only repositories whose remote is under `ai2iu` on `git.ai2iu.com`, that it runs
      `git` and talks HTTPS to Kimai as the owner, that only timesheet fields leave the machine, that the token is
      a secret setting, and that `dry_run` is on by default. Verify: `./scripts/check.sh` prints
      `check.sh: N module(s) checked, exit code 0`.

- [x] 1.2 Replace the template's `README.md` with the module's own page: the settings, the billable-folder rule,
      the mapping order, dry-run, and the digest route. Verify: the page names `kimai_token`,
      `tracking.ai2iu.com`, and the any-available fallback rule, and repeats no step of the template.

- [x] 1.3 Declare the settings with `web.settings`: `kimai_url` (text, placeholder
      `https://tracking.ai2iu.com`), `kimai_token` (text, `secret: true`),
      `gap_minutes` (number, default 10, min 1), `min_block_minutes` (number, default 15, min 1),
      `dry_run` (boolean, default `true`), and `tz` (choice, default `America/Havana`). Add the load guard: when
      `host.on`, `host.cwdOf`, or `web.settings` is not a function, install nothing and stay silent. Until url,
      user, and token are all set, capture nothing and call nothing. Verify: `./scripts/check.sh` prints exit code
      0, and on a server without the events API the module loads and does nothing.

- [x] 1.4 Compute the day key in the zone of `tz`: read `tz` with `web.setting` at fold time, and re-read it on a
      settings change like the other settings. An IANA zone name gives the day `YYYY-MM-DD` of the activity time in
      that zone through `Intl.DateTimeFormat`; `local` (the default), an empty value, or a name that `Intl`
      refuses keeps the server's own zone. The begin and end of a block, and the times sent to Kimai, stay absolute
      times. Verify: `node extensions/kimai-time-tracker/kimai-time-tracker.test.ts` passes, where an activity at
      `2026-12-12T02:44+01:00` gets the day key `2026-12-11` with `tz` = `America/Havana`, and the day key of a
      local noon with `tz` = `local` is that day's key.

- [x] 1.5 Make `tz` a dropdown for the owner: change the field to `choice`, default `America/Havana`, with the 7
      options `local` "Same as server", "Cuba (America/Havana)", "UTC", "Spain (Europe/Madrid)", "US East
      (America/New_York)", "Mexico (America/Mexico_City)", and "Germany (Europe/Berlin)". Update the module's
      `README.md` row, and the proposal, spec, and design to match. Leave `dayKey` and the fold logic as they are.
      Verify: `./scripts/check.sh` prints exit code 0, `node extensions/kimai-time-tracker/kimai-time-tracker.test.ts`
      passes with no change, `openspec validate add-kimai-time-tracker --strict` exits 0, and the owner's stored
      value `America/Havana` stays valid.

## 2. Billable detection and evidence

- [x] 2.1 Add the billable check: `git -C <cwd> remote -v`, billable when a remote URL matches
      `git.ai2iu.com[/:]ai2iu/`; the repository name is the segment after `ai2iu/` without `.git`; the branch
      from `git -C <cwd> branch --show-current`. Cache the verdict per folder path in memory. Export the check
      function so a check can call it. Verify, with throwaway repositories in /tmp: remotes
      `git@git.ai2iu.com:ai2iu/api-gateway.git` and `https://git.ai2iu.com/ai2iu/ocr-api.git` are billable;
      `https://github.com/ai2iu/other.git`, `https://git.ai2iu.com/other-org/repo.git`, and no remote are not.

- [x] 2.2 Add the evidence extraction: `FIZZY-<number>` references from the branch name and the session's text, and
      Gitea issue references (`repo#42`, `#42` inside the repository's context) from the session's recent entries
      and the tool call's text. Verify: a fixture text with `FIZZY-142`, `api-gateway#42`, and a bare `#7`
      yields the right references, and a text with none yields an empty list.

## 3. Capture: events, hook, and the day document

- [x] 3.1 Wire the listeners with `web.onDispose(host.on(...))`: `run.started` and `run.ended` (its `session`
      field maps a subagent conversation to its parent), `message.sent`, and `session.removed` to drop what the
      module keeps. The listeners tick an in-memory activity clock and never write. Verify: run a real session in a
      billable folder in dry-run and confirm the ticks fold into the day document at the next tool call.

- [x] 3.2 Add the afterTool hook with the guarded runtime commit (`typeof api.commit === "function"`): fold the
      pending ticks, extend or close the session's block in the day document
      `x.kimai-time-tracker.day` (family, key = local day), move a closed block shorter than
      `min_block_minutes` to the day's buffer, and return `undefined` always. Verify: with `gap_minutes` = 1 and
      `min_block_minutes` = 1 in dry-run, a session with a 2 minute pause produces 2 blocks in the day document,
      and no tool call is delayed or blocked.

- [x] 3.3 Make subagent and linked-session runs tick the parent session's clock: a tool call in a conversation whose
      id is not its session id feeds that session's blocks and mapping. Verify: run a subagent inside a billable
      session in dry-run and confirm the digest shows 1 block fed by both conversations, with the parent's repository
      and branch.

## 4. Mapping and the Kimai client

- [x] 4.1 Add the mapping rules in order: FIZZY reference, Gitea issue reference, the repository table constant
      (`api-gateway`, `ai-api-core`, `ocr-api`, `ai-event-flow-orchestrator`, `event-manager` ->
      `Ai2iu-OCR-MVP`; `infraestructure`, `infraestructure-aws`, `api-validate-files`,
      `valkey-backup-sidecar`, `ai2pm` -> `Ai2iu-Infrastructure`), then the fallback: any available activity in
      Kimai of the table's project (default project `Ai2iu-OCR-MVP` for an unknown repository), with the no-card
      note. Resolve project and activity ids from `/api/projects` and `/api/activities` (page through), cache
      them in `x.kimai-time-tracker.ids`, and clear the cache on a settings change. Verify in dry-run against the
      real Kimai: a `FIZZY-142` session, a table repository, and an unknown repository each map as the rules say,
      the fallback picks an available activity of the project, and a rule that resolves nothing falls through to
      the next.

- [x] 4.2 Add the writer: POST to `/api/timesheets` with `Authorization: Bearer <token>` (Kimai 2.61 answers 403 to
      the old X-AUTH pair), a request timeout,
      the intent memo before the POST, the posted marker (with Kimai's entry id) committed with the block's state, and
      the reconciliation read-back for an ambiguous retry. A refused POST stays queued and is retried on the next
      durable write or digest read, with 1 notice for the day's first failure. Verify: post 1 test block with dry-run
      off, confirm the entry in Kimai; restart the server before the marker lands and confirm Kimai holds 1 entry for
      the block; post with a wrong token and confirm the block stays queued with 1 notice.

- [x] 4.3 Make `dry_run` the branch point: on, the module records would-post entries (same fields) in the day
      document and calls Kimai only to resolve ids; off, it posts. Verify: a fresh install (settings untouched)
      produces no Kimai entries, and turning `dry_run` off moves later blocks to Kimai.

## 5. The digest route and the notices

- [x] 5.1 Add `web.route("GET", "digest", ...)` with the default owner access: the `day` query parameter (today
      when absent), a flush of that day before the answer, and the digest rows per activity with booked and held
      minutes and the held reason. Verify: `curl` the route as the owner for a day with a posted block and a
      buffered block, and confirm the rows; then for an empty day, and confirm an answer with no rows and no error.

- [x] 5.2 Finish the notice policy: 1 notice for the day's first posting failure, no notice when nothing failed, and
      silence while url, user, or token is missing. Verify: stop capture by clearing the token and confirm the log
      shows no Kimai requests and the digest shows the held blocks; restore the token and confirm capture resumes.

- [x] 5.3 Add the browser part: the folder `extensions/kimai-time-tracker/kimai-time-tracker/` with `index.js`
      and `look.css`, and `web.client("kimai-time-tracker")` in the module. The part guards with
      `typeof pocket.panel === "function"` and returns on an older app, and it does nothing for a person whose role
      is not `owner`. It adds a rail button (title "Kimai") that opens a panel, and the panel calls
      `pocket.api("digest")` (the flush), shows the day, the rows with booked and held minutes, and the failure
      notice, with a refresh control and previous/next day buttons. Update the module header comment, `README.md`,
      the proposal, the spec, and the design. Verify: `./scripts/check.sh` prints exit code 0,
      `node extensions/kimai-time-tracker/kimai-time-tracker.test.ts` passes unchanged, and
      `openspec validate add-kimai-time-tracker --strict` exits 0. On a running app, the owner taps Kimai, the day
      is flushed, and the rows show; a guest sees no button.

## 6. Rollout on the real machine

The tasks of sections 3 to 5 are implemented. Their live checks need the module on, which is task 6.1. Every step of
this section is the owner's: the agent never turns the module on, never uses the Kimai token, and never posts to Kimai.

- [ ] 6.1 Build in dry-run: install the module with `.agents/skills/extension-dropin/SKILL.md` Playbook 1, and the
      owner turns it on in Menu → Extensions, group **Yours**. Verify: the sheet shows the settings with the token
      hidden, and the digest route answers an empty day.

- [ ] 6.2 Observe several real sessions against the digest, on more than one day: Ai2iu repositories and folders that
      are not Ai2iu, with and without card references, and at least one subagent run. Verify: only Ai2iu folders
      produce blocks; the evidence names the right repository, branch, and references; short blocks are held; nothing
      was posted to Kimai.

- [ ] 6.3 Go live: the owner reviews the dry-run output, adjusts what the mapping got wrong, and turns `dry_run`
      off. Verify: the next closed blocks appear in Kimai with the right project and activity, the digest shows them
      as booked, and a server restart between two posts produces no duplicate entry.

## Workflow follow-up

- Commit the change artifacts on their own: `chore: add openspec change for kimai-time-tracker`.
- Commit the module on its own, after `./scripts/check.sh` prints exit code 0: `feat: add kimai-time-tracker`.
- Push only the current branch: `git push origin HEAD`.
- No gallery entry in this change.
