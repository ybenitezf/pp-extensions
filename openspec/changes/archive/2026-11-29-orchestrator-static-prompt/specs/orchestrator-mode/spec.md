# Spec Delta

## MODIFIED Requirements

### Requirement: Orchestrator mode prompt
The system MUST include the orchestrator-mode prompt section in every conversation that can hold the mode, whatever the mode state is, while the module is loaded. The section MUST hold 1 fixed text. It MUST NOT hold a state header, an on-state header text, or an off-state header text. That 1 text MUST bind in both states. It MUST describe the delegation workflow and MUST NOT state which tools the caller holds, whether the gate is on or off, or whether the mode is on or off. The section MUST direct the orchestrator to read and delegate, and never change files itself. It MUST direct the orchestrator to set an explicit, task-specific `tools` grant on every subagent spawn, including read-only tasks, and to include `codemode` in that grant. Each brief MUST state whether the child may change files and which paths it may touch. The section MUST preserve the host failure rule: retry a task-level failure at most once on the same model, but stop and report a model or provider failure.

#### Scenario: Prompt section is enabled
- **WHEN** the conversation has orchestrator mode on
- **THEN** its prompt includes the orchestrator-mode section, and that section holds no state header

#### Scenario: Prompt section is disabled
- **WHEN** the conversation has orchestrator mode off
- **THEN** its prompt includes the orchestrator-mode section, and that section holds no state header, states no gate state, and states no tool inventory

#### Scenario: One canonical body
- **WHEN** the section renders with the mode on or with the mode off
- **THEN** the section holds 1 and the same text, with no header above it

#### Scenario: The text names no state
- **WHEN** the section renders
- **THEN** no line states that the gate is on or off, that the mode is on or off, or which tools the caller holds

#### Scenario: The delegation rules bind in both states
- **WHEN** the conversation has the mode on, or has the mode off
- **THEN** the orchestrator reads and delegates, and changes no file itself

#### Scenario: Subagent calls omit the tools argument
- **WHEN** the orchestrator calls the subagent tool with `send`, `stop`, or `status`
- **THEN** it omits the `tools` argument because the argument applies only to `spawn`

#### Scenario: Every spawn has an explicit task grant
- **WHEN** the orchestrator spawns a child for any task, including a read-only task
- **THEN** it supplies an explicit grant containing only the tools needed for that task

#### Scenario: Every spawn grant includes codemode
- **WHEN** the orchestrator prepares the `tools` grant for a spawn
- **THEN** the prompt directs it to include `codemode` in that grant

#### Scenario: Brief keeps file-change limits
- **WHEN** the orchestrator prepares a brief for a child
- **THEN** the brief states whether the child may change files and which paths it may touch

#### Scenario: Task-level failure gets at most one corrected retry
- **WHEN** a child has a task-level failure that is not caused by its model or provider
- **THEN** the orchestrator may correct the brief and retry once on the same model

#### Scenario: Model or provider failure is reported
- **WHEN** a child fails because of its model or provider
- **THEN** the orchestrator stops and reports the failure without retrying the work on another model

### Requirement: Simplified Technical English for delegated communication
The `orchestrator_mode` prompt section MUST tell the orchestrator to write each brief to a subagent in ASD-STE100 and ask for the report in the same style. The section MUST NOT restate Pi Pocket's own Simplified Technical English rules or replace the core `subagents` or `guidelines` sections. Simplified Technical English applies only to text between agents. The orchestrator MUST answer the person in normal English and reduce the reports into that answer. These rules bind in both mode states.

#### Scenario: Brief and report use Simplified Technical English
- **WHEN** the orchestrator delegates work
- **THEN** it writes the brief in Simplified Technical English and asks for the report in Simplified Technical English

#### Scenario: Person receives a normal English summary
- **WHEN** the orchestrator reads a Simplified Technical English report and answers the person
- **THEN** it gives a normal English answer that reduces the report

### Requirement: Delegated child tool grant
The orchestrator MUST be able to grant a child tools beyond the set that the mode allows. Each spawn MUST include only tools needed for that task, and the grant MUST be limited to tools available to the parent. If later work needs a different grant, the orchestrator MUST spawn a new child because `send` cannot change an existing child's grant.

#### Scenario: A child receives a wider tool grant
- **WHEN** the orchestrator supplies a task-specific grant wider than the mode's allowlist
- **THEN** the built-in tool gives the child the supplied tools, if they are available to the parent

#### Scenario: A read-only task receives an explicit grant
- **WHEN** the orchestrator spawns a child for a read-only task that needs only `read`
- **THEN** it explicitly grants `read` and does not omit the `tools` argument

#### Scenario: A later task needs a different grant
- **WHEN** a later task for an existing child needs a different tool grant
- **THEN** the orchestrator spawns a new child with the needed grant instead of using `send` to change the grant

### Requirement: Cost-aware subagent model selection
The orchestrator-mode prompt section MUST direct the orchestrator to prefer the lowest-cost owner-allowed model capable of a delegated task. It MUST select a higher-cost model only for a task-specific capability reason. It MUST treat unknown price as unknown, not cheap, and choose such a model only when its capabilities justify the uncertainty. It MUST NOT select outside the owner's allowlist or invent a cheaper alternative when none is available. These rules bind in both mode states.

#### Scenario: Cheaper allowed model fits a simple task
- **WHEN** the orchestrator delegates a simple task and one owner-allowed model has lower known input and output prices than another allowed model for that task
- **THEN** it chooses the lower-priced model

#### Scenario: Higher-cost model chosen for a task-specific capability
- **WHEN** a delegated task needs a capability that only a higher-cost owner-allowed model provides
- **THEN** it chooses that higher-cost model and the reason is the task-specific capability need

#### Scenario: Unknown price is not treated as cheap
- **WHEN** an owner-allowed model has no known price and another allowed model has lower known prices for the expected task
- **THEN** the orchestrator does not choose the unknown-price model solely because it might be cheap

#### Scenario: No selection outside the allowlist
- **WHEN** the cheapest capable model is not in the owner's allowlist
- **THEN** the orchestrator chooses from the allowed models and does not invent an unallowed alternative

### Requirement: A logical wave is a completion barrier
The orchestrator MUST wait for each work unit in the current logical wave to return a terminal outcome. It MUST reduce and verify those outcomes before dispatching a later wave. This rule binds in both mode states.

#### Scenario: Every work unit returned
- **WHEN** every work unit in the current logical wave has returned a terminal outcome
- **THEN** the orchestrator reduces and verifies the wave outcomes before dispatching the next wave

#### Scenario: A work unit remains active
- **WHEN** any work unit in the current logical wave has not returned a terminal outcome
- **THEN** the orchestrator does not dispatch a later wave

### Requirement: Wave dispatch as a codemode script
The orchestrator MUST dispatch a wave with 2 or more steps as 1 codemode script that spawns every child of that wave. A wave with 1 step MUST stay a plain spawn call. The dependency graph and wave order MUST remain prose in conversation context. A wave script MUST NOT wait for the terminal outcome of a child, because spawn returns at once and the script ends. These rules bind in both mode states.

#### Scenario: A wave holds 2 or more steps
- **WHEN** the orchestrator dispatches a wave that holds 2 or more steps
- **THEN** it sends 1 codemode script that spawns every child of that wave

#### Scenario: A wave holds 1 step
- **WHEN** the orchestrator dispatches a wave that holds exactly 1 step
- **THEN** it uses a plain spawn call and sends no wave script

#### Scenario: The wave script ends
- **WHEN** a wave script has made its spawn calls
- **THEN** the script ends without waiting for terminal outcomes, and the dependency graph and wave order stay in prose

## REMOVED Requirements

### Requirement: The prompt states the mode rule
**Reason**: The code never satisfied this requirement. The fixed prompt holds no on-only rule, and after this change it holds no claim about the gate or the tool inventory in either state. The mode rule stays visible where it acts: the block message names it at the call, and the "The block message names the mode rule" requirement keeps that behavior.
**Migration**: No caller action. Read the mode rule from the block message of a blocked call. The prompt directs a step that needs another tool into the tools grant of a child, as the "Orchestrator mode prompt" requirement states.
