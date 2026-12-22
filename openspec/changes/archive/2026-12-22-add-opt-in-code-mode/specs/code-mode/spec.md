# code-mode Specification

## Purpose

Opt-in access to opencode Code Mode (the `execute` tool) for factory agents.

## ADDED Requirements

### Requirement: `codeMode.enabled` is an opt-in config switch

`factory.config.jsonc` SHALL accept an optional `codeMode` strict object with `enabled` boolean defaulting to `false`. Existing configs MUST load with `codeMode.enabled` `false`, with no `schemaVersion` bump or migration. `renderInitialConfig` SHALL emit `"codeMode": { "enabled": false }`; the generated editor schema SHALL include `codeMode.enabled` with default `false`. Enabling `codeMode` MUST NOT change the opencode floor or add an `OPENCODE_FEATURES` entry.

#### Scenario: default is disabled

- **WHEN** a config without `codeMode` is parsed
- **THEN** `config.codeMode` is `{ enabled: false }`

#### Scenario: enabled loads

- **WHEN** a config sets `codeMode: { enabled: true }`
- **THEN** config loading succeeds and `config.codeMode.enabled` is `true`

#### Scenario: unknown keys and wrong types are rejected

- **WHEN** a config sets `codeMode: { enabled: true, extra: 1 }` or `codeMode: { enabled: "yes" }`
- **THEN** config loading fails with a validation issue at `codeMode`

#### Scenario: initial config and schema expose the key

- **WHEN** `renderInitialConfig` renders a workspace or the generated config schema is read
- **THEN** the initial config contains `"codeMode": { "enabled": false }`
- **AND** the schema has `codeMode.enabled` with type `boolean` and default `false`

#### Scenario: no schema bump and no floor change

- **WHEN** the change is inspected
- **THEN** `CONFIG_SCHEMA_VERSION` is still `4` with no new migration entry
- **AND** the base opencode range is still `>= 2.1.2 < 3.0.0` and `OPENCODE_FEATURES` is unchanged

### Requirement: Enabled code mode allows `execute` for safe built-in roles

`agentRules` SHALL keep the deny-all baseline and append `{ action: "execute", resource: "*", effect: "allow" }` after the baseline and other allows and before `alwaysDeny` when `options.codeMode` is `true` and the role is not `orchestrator`. Enabled built-in architect, explorer, reviewer, contract-reviewer, tester and implementer rules SHALL allow `execute` for `*`. With `codeMode` disabled or omitted, every built-in role's rule list MUST equal today's list with `execute` denied.

#### Scenario: enabled non-orchestrator roles allow execute

- **WHEN** `agentRules` is called with `{ codeMode: true }` for architect, explorer, reviewer, contract-reviewer, tester and implementer
- **THEN** `ruleEffect(rules, "execute", "*")` is `"allow"` for each role
- **AND** the allow rule appears before the `alwaysDeny` rules

#### Scenario: the orchestrator never gets execute

- **WHEN** `agentRules("orchestrator", [], { codeMode: true })` is called
- **THEN** `ruleEffect(rules, "execute", "*")` is `"deny"`

#### Scenario: disabled built-in rules are unchanged

- **WHEN** `agentRules(role, globs)` and `agentRules(role, globs, { codeMode: false })` are compared for every built-in role
- **THEN** both rule lists are equal and deny `execute` for `*`

#### Scenario: protected denies still follow the execute allow

- **WHEN** an enabled architect rule list is read
- **THEN** the last rule is still `{ action: "external_directory", resource: "*", effect: "deny" }`
- **AND** edits to `openspec/specs/*` and reads of `.env*` still resolve to `"deny"`

### Requirement: Custom agents get `execute` only with web access

`customAgentRules` SHALL keep the deny-all baseline and append `{ action: "execute", resource: "*", effect: "allow" }` before `alwaysDeny` only when `options.codeMode` is `true`, `options.web` is `true` and `phase` is not `orchestrator`. Custom agents with `web: false`, disabled code mode or the orchestrator phase MUST deny `execute`. With `codeMode` disabled or omitted, custom agent rule lists MUST equal today's lists.

#### Scenario: web-enabled custom agents allow execute

- **WHEN** `customAgentRules("implementer", { codeMode: true, web: true })` is called
- **THEN** `ruleEffect(rules, "execute", "*")` is `"allow"`
- **AND** the allow rule appears before `alwaysDeny`

#### Scenario: web-disabled custom agents deny execute

- **WHEN** `customAgentRules("implementer", { codeMode: true, web: false })` is called
- **THEN** `ruleEffect(rules, "execute", "*")` is `"deny"`

#### Scenario: custom agents deny execute when code mode is disabled

- **WHEN** `customAgentRules("implementer", { codeMode: false, web: true })` or the option is omitted
- **THEN** `ruleEffect(rules, "execute", "*")` is `"deny"`
- **AND** the rule list equals the pre-change list

#### Scenario: custom orchestrator phase denies execute

- **WHEN** `customAgentRules("orchestrator", { codeMode: true, web: true })` is called
- **THEN** `ruleEffect(rules, "execute", "*")` is `"deny"`

### Requirement: Rendered agents and pipeline sessions share the code mode permission

`roleAccess` and `customAgentAccess` SHALL pass `config.codeMode.enabled` to the rule builders. Rendered `.opencode/agents/*.md` frontmatter `permissions` and pipeline `SessionSpec.permissions` SHALL allow `execute` for `*` on non-orchestrator built-ins and eligible `web: true` custom agents when enabled. With `codeMode` disabled, every rendered agent and session permission list MUST equal the pre-change list with `execute` denied.

#### Scenario: enabled rendered agents allow execute

- **WHEN** `renderWorkspace` runs with `codeMode.enabled` `true`
- **THEN** the frontmatter for architect, explorer, reviewer, contract-reviewer, tester and implementer allows `execute` for `*`
- **AND** the orchestrator frontmatter denies `execute`

#### Scenario: enabled custom agents follow web access

- **WHEN** `renderWorkspace` renders a custom implementer with `web: true` and a custom implementer with `web: false` while code mode is enabled
- **THEN** the `web: true` agent allows `execute` for `*`
- **AND** the `web: false` agent denies `execute`

#### Scenario: session permissions match rendered frontmatter

- **WHEN** a pipeline session opens for each built-in role and a custom agent with code mode enabled
- **THEN** `SessionSpec.permissions` equals the matching rendered `.opencode/agents/<agent>.md` frontmatter permissions
- **AND** `execute` is allowed only where the rendered frontmatter allows it

#### Scenario: disabled rendered and session permissions are unchanged

- **WHEN** `roleAccess` and `customAgentAccess` run with a config whose `codeMode.enabled` is `false`
- **THEN** their permission lists equal the pre-change `agentRules` and `customAgentRules` output
- **AND** every rendered agent and session permission list denies `execute` for `*`

### Requirement: Docs document the code mode key and default

`README.md` SHALL mention `codeMode.enabled` and its default `false`; `docs/guide/configuration.md` SHALL carry the `codeMode.enabled` row with default `false`. `packages/cli/README.md` is an uncommitted build copy of `README.md`. ADR `0064-code-mode.md` SHALL record the opt-in Code Mode decision, be indexed in `docs/decisions/README.md`, start `# 0064 — `, include Context, Decision and Consequences and MUST NOT contain `Loomwright`. A `.changeset/` entry SHALL mark `@loomwright/cli` minor.

#### Scenario: configuration guide lists the key and default

- **WHEN** `docs/guide/configuration.md` is read
- **THEN** the `codeMode.enabled` row contains `codeMode.enabled` and the default `false`

#### Scenario: README mentions the key and default

- **WHEN** `README.md` is read
- **THEN** it mentions `codeMode.enabled` and the default `false`
- **AND** `scripts/prepare-package.ts` copies `README.md` to `packages/cli/README.md` as an uncommitted build artifact

#### Scenario: ADR 0064 is valid and indexed

- **WHEN** `docs/decisions/0064-code-mode.md` and `docs/decisions/README.md` are read
- **THEN** the ADR starts `# 0064 — `, has `## Context`, `## Decision` and `## Consequences`, names `codeMode.enabled`, `execute` and default `false`, and does not contain `Loomwright`
- **AND** the index contains `| [0064](0064-code-mode.md)`

#### Scenario: the changeset is minor

- **WHEN** the new changeset file is parsed
- **THEN** it declares `@loomwright/cli` as `minor`
- **AND** its description mentions Code Mode and `codeMode.enabled`

### Requirement: Docs tests cover the new key, ADR and changeset

`test/docs.test.ts` SHALL include `codeMode.enabled` in the configuration key list, assert the `README.md` mention of `codeMode.enabled` and `false`, the ADR 0064 sections and index row, and the minor changeset. It MUST NOT assert a `packages/cli/README.md` table row. Existing docs assertions MUST stay in place without weakening.

#### Scenario: docs test checks the code mode material

- **WHEN** `test/docs.test.ts` is read
- **THEN** the configuration key list contains `codeMode.enabled` and the default `false`
- **AND** it asserts the `README.md` mention, the ADR 0064 index row and the minor changeset
