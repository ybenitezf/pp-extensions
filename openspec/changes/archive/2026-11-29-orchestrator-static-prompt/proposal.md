# Proposal

## Why

The `orchestrator_mode` prompt section gives the agent 1 of 2 state headers. The off-state header claims that the
agent holds write tools. That claim is false when the caller's tools grant omits them. A wrong inventory misleads the
agent about what it can do, and the delegation rules below the header then read as conditional on the header text.
The section must hold 1 fixed text that is true in both states, and the gate stays the only source of truth for what a
call may do.

## What Changes

- The `orchestrator_mode` section renders 1 fixed text in both states. The 2 header constants
  (`ORCHESTRATOR_PROMPT_HEADER_ON`, `ORCHESTRATOR_PROMPT_HEADER_OFF`) are removed.
- The body stays the current canonical `ORCHESTRATOR_PROMPT` text, as 1 text, with 1 wording fix: no body line claims
  which tools the caller holds, that the gate is on or off, or that the mode is on or off.
- The `deferred_tools` and codemode offer filters stay state-dependent. The gate, the composer chip, and the mode
  state storage stay unchanged.
- Spec cleanup folded in: the requirement "The prompt states the mode rule" is removed. The code never satisfied it,
  and a fixed prompt holds no on-only rule.
- The requirement "Orchestrator mode prompt" is modified: no state header, no on-state or off-state header text, and
  the whole body binds in both states.
- The delegation-discipline requirements become state-agnostic. The waves, the DAG audit, the verifier rules, the
  ASD-STE100 briefs and reports, the cost-aware model choice, and the plan reporting bind the agent in both states.
  Requirements about the gate, the 2 offers, and the block message keep their "while mode is on" condition.
- Behavioral change for a reader of the prompt: with the mode off, the section now also binds the delegation
  discipline, and the agent no longer reads a claim about its own tool set.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `orchestrator-mode`: the "Orchestrator mode prompt" requirement drops the state header and binds 1 fixed body in both
  states. The ASD-STE100 requirement, the "Delegated child tool grant" requirement, the "Cost-aware subagent model
  selection" requirement, the "A logical wave is a completion barrier" requirement, and the "Wave dispatch as a
  codemode script" requirement lose their "while orchestrator mode is on" condition. The requirement "The prompt
  states the mode rule" is removed.

## Impact

- `extensions/orchestrator-mode/orchestrator-mode.ts`: the prompt section, the 2 header constants, and
  `orchestratorPrompt()`. A state read that no longer serves the section is removed.
- No change to the gate, the offers, the block messages, the composer chip, the command, the mode state doc, or the
  owner setting.
- No new tool, command, setting, or dependency. The module keeps `pocketApi` as it is.
- No change to the Pi Pocket app. The check step `scripts/check.sh` and the drop-in copy procedure stay the same.
