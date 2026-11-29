# Design

## Context

See `proposal.md` - Why for the motivation. The current state that shapes the approach:

- `extensions/orchestrator-mode/orchestrator-mode.ts` holds the prompt section at `section("orchestrator_mode", ...)`
  (near line 337). It returns `orchestratorPrompt(state)` (line 332), which joins 1 of 2 header constants
  (`ORCHESTRATOR_PROMPT_HEADER_ON`, `ORCHESTRATOR_PROMPT_HEADER_OFF`, lines 232-235) with the fixed body
  `ORCHESTRATOR_PROMPT` (lines 237-305).
- The off-state header states that the caller holds write tools. That claim is false when the tools grant of the
  caller omits them.
- `isOn(state)` (line 63) is used by the section, the deferred-offer filter (line 405), and the codemode-offer filter
  (line 509). The gate and the 2 offer filters stay state-dependent.
- The module has no test file. `scripts/check.sh` type-checks it against `_pocket.d.ts` in the drop-in folder.

## Goals / Non-Goals

**Goals:**

- The `orchestrator_mode` section renders 1 fixed text, the same in both states, and reads no mode state.
- No line of that text claims which tools the caller holds, whether the gate is on or off, or whether the mode is on
  or off.
- The delegation discipline binds the agent in both states.

**Non-Goals:**

- The gate, the 2 offer filters, the block messages, the composer chip, the `/orchestrator-mode` command, and the mode
  state doc stay unchanged. Their requirements keep their "while mode is on" condition.
- No reword of the model-selection, plan-reporting, verifier, or DAG-audit rules. They already state no mode claim.
- No new setting to choose a prompt variant, and no change to the Pi Pocket app.

## Decisions

### D1. 1 fixed text, no header

The section returns the body constant `ORCHESTRATOR_PROMPT` directly. The 2 header constants and the helper
`orchestratorPrompt()` are removed.

- Alternative: 1 fixed header that names no state. Rejected, because such a header carries no information, and a
  header that names the delegation stance repeats the body.
- Alternative: keep 2 headers and correct the off-state wording. Rejected, because a useful off-state header needs a
  claim about the tool inventory, and no inventory claim is true in both states.

### D2. Stance 3: the text describes the delegation workflow only

The text makes no claim about (a) which tools the caller holds, (b) the gate, or (c) the active state. All 71 numbered
lines of the body were audited. 1 line makes a claim of kind (a) and is reworded:

| Line | Before | After |
| --- | --- | --- |
| 4 | `If a step needs another tool: add that tool to the child's tools grant.` | `If a step needs a tool: add that tool to the child's tools grant.` |

Reason: "another tool" presupposes that the caller does not hold the tool, which is a claim about the inventory. The new
line states the same delegation rule without that presupposition. Line 7 keeps the rule that the grant holds the
smallest set that the task needs.

Lines audited and kept, with the reason:

- Line 3, `Change no file yourself: delegate every file change to a child.` It is a directive. It states no tool, no
  gate, and no state. It binds in both states, which is the owner's decision.
- Line 9, `Use the exact tool names available to you.` It is a naming rule for the grant. It claims nothing about
  which tools the caller holds.
- Line 42, `check each result with read`. It names `read`, which the allowlist holds in the on state and which a
  reading grant holds in the off state. It claims no exclusive inventory.
- Lines 36-36.4, the codemode wave script. The rule that `codemode` goes into every tools grant is already
  state-independent. It stays untouched.

No line of the body names the gate, "orchestrator mode is on", "read-only tools only", or the tools that the caller
holds (grep of the body range). After the change the prompt cannot hold a wrong inventory claim, which is the defect
the proposal records.

### D3. The section reads no mode state

After D1, nothing in the section depends on the state. The snapshot read of `OrchestratorModeDoc` leaves the section
and `isOn` stays in use by the gate and the 2 offer filters.

- Effect: the prompt path no longer resolves `default_on`. The requirement "Mode is on by default" constrains how a
  read-only path resolves the setting ("MUST resolve the current setting only while the conversation stores no record").
  It does not require the prompt path to resolve it, and that path never wrote a record. The gate keeps resolving the
  current setting, so a conversation still captures `default_on` at its first gate call, first chip read, or first
  toggle. The requirement and its scenarios stay true, so this change needs no delta for it.
- Alternative: keep the snapshot read and ignore its value. Rejected, because it does dead work on every prompt render
  and it looks like a wiring mistake.

### D4. The offers stay state-dependent, because the prompt is guidance

- The `deferred_tools` offer and the codemode offer filter by the gate's own decision, tool by tool. They stay
  state-dependent to keep a truthful inventory: a fixed offer would either advertise a tool that the gate blocks, or
  hide a tool that the gate allows in the off state. Each of those is the same class of defect this change removes
  from the prompt.
- The prompt is guidance for how to work. It cannot know the caller's tool grant, and the model's own tool list in the
  request already tells it what it holds. The 2 offers are the sections that name tools to the model, so they carry the
  truthful, state-dependent inventory.
- The gate is the only source of truth for what a call may do. A wrong prompt costs a wasted call; a wrong gate would
  let a blocked action run. Enforcement stays in 1 place, and the prompt must not read as the enforcement point.

### D5. Spec cleanup in the same change

- The requirement "The prompt states the mode rule" is removed. The code never satisfied it, and a fixed text cannot
  hold an on-only rule without a state header. The mode rule stays visible where it acts: the block message, which the
  requirement "The block message names the mode rule" keeps.
- The delegation requirements lose the condition "While orchestrator mode is on": ASD-STE100, the delegated child tool
  grant, the cost-aware model choice, the completion barrier, and the wave dispatch. The requirements about the gate,
  the 2 offers, and the block message keep their condition, because those behaviors stay state-dependent.

## Risks / Trade-offs

- [The off state still binds delegation] With the mode off, the fixed text still tells the agent to change no file
  itself. This is the owner's decision, and it is the price of 1 text. An explicit instruction from the person stays
  the strongest signal in the conversation.
- [The header was a reminder that the gate is on] The agent no longer reads "the gate is on" in the prompt. →
  Mitigation: the gate blocks the call and the block message names the rule at the moment it matters. The 2 offers
  also stop advertising blocked tools.
- [The prompt path no longer resolves `default_on`] → Mitigation: the gate, the chip, and the toggle still resolve it,
  and a conversation that stores no record follows the current setting by definition. No stored value changes.
- [A reader may expect the prompt to describe the state] → Mitigation: the composer chip shows the state, and the
  requirements keep the state visible in the chip and in the block messages.

## Migration Plan

- 1 change of 1 module. No data migration: the mode state doc keeps its shape, and no stored value depends on the
  prompt text.
- Deploy: run `scripts/check.sh`, then copy the module into the drop-in folder with playbook 1 of
  `.agents/skills/extension-dropin/SKILL.md`. Pi Pocket loads the new copy about 300 ms later while the module is on.
- Rollback: revert the module edit and copy it again. The stored mode state needs no action.

## Open Questions

None.
