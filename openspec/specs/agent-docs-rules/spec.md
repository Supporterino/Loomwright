# agent-docs-rules Specification

## Purpose
TBD - created by archiving change require-docs-updates-in-agents. Update Purpose after archive.

## Requirements

### Requirement: Rendered workspace rules require docs upkeep

`AGENTS.md` rendered by `renderAgentsMd` in `packages/core/src/render/workspace.ts` SHALL include, under "Rules for every agent", a bullet stating that a user-visible change updates the matching `README.md` or `docs/` page in the same change. The bullet SHALL name `README.md` and `docs/`.

#### Scenario: rendered AGENTS.md block carries the docs rule

- **WHEN** `renderWorkspace` renders a workspace config
- **THEN** the `AGENTS.md` managed block contains a bullet under `Rules for every agent` requiring a user-visible change to update the matching `README.md` or `docs/` page in the same change

### Requirement: Implementer prompt requires docs updates within touches

The implementer prompt template SHALL require updating the matching docs files inside the task's `touches` when a task changes commands, flags, config keys, setup or behaviour. When the needed docs lie outside `touches`, the template SHALL require stopping with `status: "blocked"` and naming those docs files.

#### Scenario: implementer updates docs inside touches

- **WHEN** the rendered implementer prompt is read
- **THEN** it tells the implementer to update matching docs files inside the task's `touches` when a task changes commands, flags, config keys, setup or behaviour

#### Scenario: implementer blocks when docs lie outside touches

- **WHEN** the rendered implementer prompt is read
- **THEN** it tells the implementer to stop with `status: "blocked"` and name the needed docs files when they lie outside the task's `touches`

### Requirement: Reviewer prompt checks docs freshness

The reviewer prompt SHALL include a check that a user-visible change leaves the matching README or docs page updated. The prompt SHALL require stale documentation to be reported as a finding naming the stale file path.

#### Scenario: reviewer prompt includes the documentation check

- **WHEN** the rendered reviewer prompt is read
- **THEN** its check list includes an item that a user-visible change leaves the matching README or docs page updated

#### Scenario: reviewer prompt reports stale docs with the file path

- **WHEN** the rendered reviewer prompt is read
- **THEN** it requires stale documentation to be reported as a finding naming the stale file path

### Requirement: Architect prompt includes docs files in task touches

The architect prompt SHALL require that a change affecting user-visible behaviour includes the matching docs files in the relevant task's `touches` so the implementer can edit them.

#### Scenario: architect prompt states the touches rule

- **WHEN** the rendered architect prompt is read
- **THEN** it requires a change affecting user-visible behaviour to include the matching docs files in the relevant task's `touches`

### Requirement: Prompt text stays generic

The added workspace rule and prompt text SHALL stay generic and MUST NOT hard-code this repository's doc paths beyond the illustrative `README.md` and `docs/` names.

#### Scenario: docs rules name only generic locations

- **WHEN** the new workspace rule and prompt wording are read
- **THEN** they refer to `README.md`, `docs/` and the task's `touches`, and name no repository-specific docs page

### Requirement: Agent templates keep their line limit

Every template under `templates/agents/` SHALL stay at or below 150 lines after the documentation rules are added.

#### Scenario: every agent template is at most 150 lines

- **WHEN** the agent templates test reads every `.md` file under `templates/agents/`
- **THEN** each file has at most 150 lines

### Requirement: Render tests assert the docs rules

`packages/core/test/render.test.ts` SHALL assert that the rendered `AGENTS.md` block and the rendered implementer, reviewer and architect prompts contain their documentation-upkeep rule.

#### Scenario: render test covers block and prompts

- **WHEN** `bun test packages/core/test/render.test.ts` runs
- **THEN** the assertions for the rendered `AGENTS.md` block and the implementer, reviewer and architect prompts pass

### Requirement: Patch changeset covers the CLI

The change SHALL add a patch changeset under `.changeset/` with `"@loomwright/cli": patch` in its frontmatter and a summary describing the documentation-upkeep agent rules.

#### Scenario: changeset marks the CLI as patch

- **WHEN** the files under `.changeset/` are read
- **THEN** a changeset for this change marks `@loomwright/cli` as `patch` and its summary describes the documentation-upkeep agent rules

### Requirement: Protected files stay untouched and regeneration is reported

The change MUST NOT edit `AGENTS.md`, `.opencode/**`, `packages/core/src/plugin/**` or `packages/core/src/policy/**`. Its change report SHALL name the human follow-up: after landing, run `bun run build` and `loomwright update` on the base branch to regenerate `.opencode/agents/*.md` and the managed `AGENTS.md` block.

#### Scenario: rendered and protected files are unchanged

- **WHEN** the files changed outside `openspec/changes/require-docs-updates-in-agents/` are inspected
- **THEN** there is no edit to `AGENTS.md` or under `.opencode/**`

#### Scenario: change report names the regeneration follow-up

- **WHEN** the change report is read
- **THEN** it names `bun run build` and `loomwright update` on the base branch after landing as the follow-up that regenerates the rendered agents and `AGENTS.md` block
