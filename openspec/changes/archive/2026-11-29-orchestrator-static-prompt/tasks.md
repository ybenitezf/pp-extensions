# Tasks

## 1. Module edit: 1 fixed prompt text

- [x] 1.1 In `extensions/orchestrator-mode/orchestrator-mode.ts`, reword body line 4 of `ORCHESTRATOR_PROMPT` from
  `4. If a step needs another tool: add that tool to the child's tools grant.` to
  `4. If a step needs a tool: add that tool to the child's tools grant.`
  Verify: `grep -n "another tool" extensions/orchestrator-mode/orchestrator-mode.ts` prints nothing.
- [x] 1.2 Remove the 2 header constants `ORCHESTRATOR_PROMPT_HEADER_ON` and `ORCHESTRATOR_PROMPT_HEADER_OFF`
  (lines 232-235) and the comment above them.
  Verify: `grep -n "ORCHESTRATOR_PROMPT_HEADER" extensions/orchestrator-mode/orchestrator-mode.ts` prints nothing.
- [x] 1.3 Remove the helper `orchestratorPrompt()` (line 332) and its comment block, so that no code joins a header
  with the body.
  Verify: `grep -n "orchestratorPrompt" extensions/orchestrator-mode/orchestrator-mode.ts` prints nothing.
- [x] 1.4 Make the `orchestrator_mode` section (line 337) return the fixed text `ORCHESTRATOR_PROMPT`. Keep the
  `isSubagentConversation` check first, so a subagent conversation still gets `undefined`.
  Verify: the section reads `if (isSubagentConversation(...)) { return undefined; }` and then
  `return ORCHESTRATOR_PROMPT;`, and it holds no other return.
- [x] 1.5 Remove the state read from the section now that the state is unused: drop the
  `await input.read.snapshot(OrchestratorModeDoc, input.conversationId, context)` line, and drop the `context`
  parameter of the callback when nothing else uses it.
  Verify: `grep -n "input.read.snapshot" extensions/orchestrator-mode/orchestrator-mode.ts` prints only the offer
  filter line, and the `orchestrator_mode` section holds no state read and no context parameter.
  `grep -c "isOn(" extensions/orchestrator-mode/orchestrator-mode.ts` prints `3`: the definition, the gate call, and
  the offer filter call. The gate and the 2 offer filters stay state-dependent. `scripts/check.sh` in group 2 must
  stay at exit code 0.
- [x] 1.6 Confirm that no line of `ORCHESTRATOR_PROMPT` claims a state, a gate, or a tool inventory.
  Verify: `grep -nEi` with a word boundary for `gate`, plus `mode is on`, `mode is off`, `read-only tools only`,
  and `you hold`, on the `ORCHESTRATOR_PROMPT` body range prints nothing. Use a word boundary for `gate` because
  `delegate` contains the letters `gate`.
- [x] 1.7 Update 1 sentence of `extensions/orchestrator-mode/README.md` line 3: replace "a conditional prompt for
  read-only orchestration" with "a fixed prompt for read-only orchestration".
  Verify: `grep -n "conditional prompt" extensions/orchestrator-mode/README.md` prints nothing.

## 2. Check the module

- [x] 2.1 Run `scripts/check.sh` and read the result.
  Verify: it prints `check.sh: 1 module(s) checked, exit code 0` or a larger module count with exit code 0, and it
  names no missing gate string.
- [x] 2.2 Confirm that the 5 gate strings of the check are still in the module, because the wave lines must not move.
  Verify: the check prints no `is missing the string` line for
  `extensions/orchestrator-mode/orchestrator-mode.ts`.

## 3. Copy the module into the drop-in folder

- [x] 3.1 Run playbook 1 of `.agents/skills/extension-dropin/SKILL.md` for the module `orchestrator-mode`: set
  `dropin="${PI_POCKET_DIR:-$HOME/.pi-pocket}/extensions"`, run `test -d "$dropin"`, run the ownership test
  `cmp -s extensions/orchestrator-mode/orchestrator-mode.ts "$dropin/orchestrator-mode.ts"`, then copy the module file
  with `cp` and copy the browser folder `extensions/orchestrator-mode/orchestrator-mode/` to
  `"$dropin/orchestrator-mode/"`. Do not copy `README.md`. Make no symbolic link.
  Verify: `test -d "$dropin"` exits 0 before the copy, and the ownership test exits 0 after the copy.
- [x] 3.2 Confirm the copy with the ownership test and the file type.
  Verify: `cmp -s extensions/orchestrator-mode/orchestrator-mode.ts "$dropin/orchestrator-mode.ts"` exits 0, and
  `ls -l "$dropin/orchestrator-mode.ts" "$dropin/orchestrator-mode/"` shows 1 regular file and 1 regular folder, with
  no link.
- [x] 3.3 Report the 2 facts of playbook 1 step 8: the copy holds the earlier on/off choice of its file name, and only
  the owner turns the module on in Menu → Extensions. Do not claim that the module runs.
  Verify: the report names the drop-in path and the owner step, and it makes no claim about a running module.

## 4. Integration check

- [x] 4.1 Confirm that the module copy in the drop-in folder and the module in this repository hold the same bytes
  after the full task list, so that the later commit and the loaded code agree.
  Verify: the ownership test of playbook 1 exits 0.
- [x] 4.2 Confirm that no other requirement of the capability lost a behavior: the gate, the 2 offer filters, the 2
  block messages, the chip, and the command are unchanged in `extensions/orchestrator-mode/orchestrator-mode.ts`.
  Verify: `git diff -- extensions/orchestrator-mode/orchestrator-mode.ts` holds no hunk in `blockedToolMessage`,
  `blockedSpawnGrantMessage`, `stripBlockedDeferredTools`, `stripBlockedCodemode`, the gate, or the chip code.
- [x] 4.3 Re-run `scripts/check.sh` after the copy, because the copy is the last write.
  Verify: it prints exit code 0.

## Workflow follow-up

- Commit the change as 1 commit of 1 module, with the message `fix: render 1 fixed orchestrator prompt text`.
- Push only the current branch, as `git push origin HEAD`.
- Archive the change after the review requirements of the project are satisfied.
