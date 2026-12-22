# agent-runtime-port Specification

## Purpose

TBD - created by archiving change introduce-agent-runtime-port-2. Update Purpose after archive.

## Requirements

### Requirement: The port defines lifecycle, turns, cancellation and listings

`packages/core/src/runtime/types.ts` SHALL define `AgentRuntime` with `kind`, `capabilities`, `start()`, `stop()` (`close()` as an alias), `checkAvailability()`, `open(spec)`, `listModels()`, `listCredentials()` and `ask(...)`, and `AgentSession` with `prompt()` and `cancel()`. Availability, model and credential results SHALL be value types; credential summaries MUST omit key, token, refresh/access and secret metadata values.

#### Scenario: StubRuntime satisfies the port

- **WHEN** a port-conformance test calls `start`, `checkAvailability`, `listModels`, `listCredentials` and `stop` on `StubRuntime`
- **THEN** `start` and `stop` succeed and are idempotent
- **AND** availability is `ok`, the list results are defined and `kind` is `"stub"`

#### Scenario: the port type requires the full surface

- **WHEN** a TypeScript test assigns a stub literal missing `capabilities`, `checkAvailability`, `listModels`, `listCredentials`, `ask` or `AgentSession.cancel`
- **THEN** typechecking fails
- **AND** a conforming object typechecks

### Requirement: A turn request carries role, model, permissions, skills, MCP and timeout

An agent turn SHALL receive role, agent id, prompt, model id, working directory, tool permissions, skills, MCP grants, timeout and progress callback. Model ids SHALL keep the `provider/model#variant` format; the adapter SHALL parse them and orchestration MUST NOT. The opencode adapter SHALL map the request onto the existing rendered `.opencode` permissions and session creation.

#### Scenario: request fields reach the runtime unchanged

- **WHEN** a pipeline session opens for an implementer with model `anthropic/claude-sonnet-5-5#fast`, configured permissions, skills, MCP grants and turn timeout
- **THEN** `StubRuntime` receives the role, the unmodified model string, the working directory, the permission set, skills, MCP grants and timeout

#### Scenario: the adapter owns model-id parsing

- **WHEN** the opencode adapter parses `provider/model#variant`
- **THEN** it yields provider `provider`, model `model` and variant `variant` exactly as the pre-change `splitModel` did
- **AND** the pipeline passes the original model string through the port

### Requirement: A turn result carries reply, handoff, usage, activity and failure class

A turn result SHALL carry reply text and optional handoff payload, outcome (`succeeded`, `failed`, `interrupted`), per-turn usage and normalised tool-call activity. Failures SHALL carry a classification (`rate-limit`, `timeout`, `provider`, `interrupted`, `protocol`, `unknown`) while keeping the existing error text that retry and rate-limit logic reads.

#### Scenario: a rate-limited turn is classified and retried

- **WHEN** a scripted turn fails with `429 rate limited`
- **THEN** the result outcome is `failed`, the failure kind is `rate-limit`, and the error text still contains `429`
- **AND** `limited` still applies its wait and retry path

#### Scenario: usage and tool activity survive the port

- **WHEN** a scripted turn emits tool activity and usage `USAGE_PER_TURN`
- **THEN** the result carries the same usage and the progress stream shows `tool` and `tool-done` activities

### Requirement: Runtime events are normalised before orchestration and TUI

Runtime-specific events SHALL be mapped in the adapter to the existing `SessionActivity` kinds (`step-started`, `tool`, `tool-done`, `step-done`, `retry`). Orchestration SHALL map them to existing `agent.activity` and `agent.retry` run events with no protocol change; orchestration and TUI MUST NOT import adapter modules or parse runtime events.

#### Scenario: opencode SSE events map to existing activity kinds

- **WHEN** the adapter receives opencode `session.step.started`, `session.tool.called`, `session.tool.success`, `session.step.ended` and `session.retry.scheduled` events
- **THEN** the normalised `SessionActivity` values are the existing kinds with the same tool names, usage and retry reason
- **AND** the pipeline emits the existing `agent.activity` and `agent.retry` events and `PROTOCOL_VERSION` stays `1`

#### Scenario: TUI only sees normalised run events

- **WHEN** the dependency scan reads `packages/tui/src`
- **THEN** no file imports an opencode adapter or opencode-specific runtime module
- **AND** the TUI consumes only the existing protocol/event and core factory APIs

### Requirement: Cancel and interrupt stop a running turn

Aborting the signal passed to `prompt()` or calling `session.cancel()` SHALL interrupt the running turn through the adapter's interrupt path and return outcome `interrupted`. Cancelling an idle session SHALL be a no-op; a turn timeout SHALL be classified `timeout` with the existing `turn timed out` error.

#### Scenario: abort and explicit cancel interrupt a turn

- **WHEN** a delayed `StubRuntime` turn is aborted through its signal or `session.cancel()`
- **THEN** the turn resolves with outcome `interrupted`
- **AND** with the opencode adapter the private server receives exactly one interrupt request and the turn reports `interrupted`

#### Scenario: cancelling an idle session is a no-op

- **WHEN** `session.cancel()` is called before any turn or after a completed turn
- **THEN** no interrupt request is sent and the next turn still runs

#### Scenario: a timeout is classified

- **WHEN** a turn exceeds the configured timeout
- **THEN** the turn outcome is `interrupted` or `failed` as before
- **AND** its failure kind is `timeout` and the error mentions `turn timed out`

### Requirement: Model and credential listings feed doctor without exposing secrets

`listModels()` SHALL return available model ids or a problem string; `listCredentials()` SHALL return provider, label and active summaries or a problem string, never secret values. The opencode adapter SHALL keep its existing `opencode auth export`, throwaway-database credential import and model-list behaviour. `doctor` SHALL use these port methods and keep its current messages and statuses.

#### Scenario: credential summaries contain no secret values

- **WHEN** the adapter lists a stored credential whose key is `sk-secret` or whose OAuth fields contain `secret-refresh`
- **THEN** the returned summary contains provider, label and active state
- **AND** the serialised result does not contain `sk-secret`, `secret-refresh`, key, refresh or access fields

#### Scenario: doctor output is unchanged

- **WHEN** `doctor` runs through a runtime with stored credentials and available models
- **THEN** the stored-credential count/providers, model availability rows and failure warnings match the pre-change text
- **AND** the temporary database is removed and the user's database is not written

### Requirement: Capability flags gate configured features cleanly

`capabilities` SHALL report `mcp`, `skills`, `webSearch`, `variants` and `structuredHandoff`. Before a run, orchestration SHALL check configured needs: non-empty MCP patterns need `mcp`, configured skills need `skills`, enabled `websearch` needs `webSearch`, and a `#variant` model needs `variants`. A missing required capability SHALL refuse with an error naming runtime kind, capability and config key; no session SHALL open.

#### Scenario: opencode reports the feature flags and runs unchanged

- **WHEN** the opencode adapter exposes its capabilities
- **THEN** `mcp`, `skills`, `webSearch` and `variants` are `true`
- **AND** an existing config with those features runs with no refusal

#### Scenario: unsupported MCP is refused

- **WHEN** a `StubRuntime` reports `mcp: false` and the config maps `mcp.roles.implementer` to `["mantine_*"]`
- **THEN** the run fails before opening a session with a message naming `stub`, `mcp` and `mcp.roles`
- **AND** `StubRuntime.calls` is empty

#### Scenario: unsupported web search is refused only when enabled

- **WHEN** a `StubRuntime` reports `webSearch: false` and `websearch` is `{ "provider": "random" }`
- **THEN** the run fails naming `webSearch` and `websearch`
- **AND** with `websearch: false` the same runtime is allowed

#### Scenario: skills and variants are checked

- **WHEN** a runtime reports `skills: false` with configured skills, or `variants: false` with a `#variant` model
- **THEN** it refuses naming the capability and the skills/variant setting respectively

### Requirement: `structuredHandoff: false` uses the existing handoff flow

When `structuredHandoff` is false, orchestration SHALL use the existing handoff instruction, JSON extraction and one repair prompt. A runtime with `structuredHandoff: true` SHALL be able to return a handoff payload directly. Opencode and the current text-JSON stub path SHALL keep identical handoff behaviour.

#### Scenario: text-only runtimes keep extraction and one repair

- **WHEN** a runtime with `structuredHandoff: false` returns a valid JSON handoff block
- **THEN** the handoff is accepted without a repair prompt
- **AND** when the first reply is invalid, one repair prompt runs and its usage is added

#### Scenario: structured runtime returns a handoff directly

- **WHEN** a `StubRuntime` with `structuredHandoff: true` supplies a handoff payload on its turn
- **THEN** the pipeline records that handoff without parsing a JSON fence or issuing a repair prompt

### Requirement: Clarification asks through the port while waiting state stays orchestration-owned

The port SHALL expose `ask(question, initial?, signal?)` returning an answer or `undefined`. Orchestration SHALL use an injected `Ask` when provided and otherwise the runtime's `ask`. Pending records, timeout, Ctrl-C guidance, waiting heartbeat, events and `questions.md` rendering SHALL remain in orchestration and behave unchanged; the opencode adapter SHALL delegate to the existing TTY prompt.

#### Scenario: runtime ask answers a clarify round

- **WHEN** a `StubRuntime` with an `ask` hook returning `Postgres` runs a design clarification with no injected `Ask`
- **THEN** the question is answered `Postgres`, the clarification record is `answered` and no pending record remains
- **AND** `question.raised`/`question.answered` and `questions.md` match the existing flow

#### Scenario: injected ask takes precedence

- **WHEN** a test or CLI passes its own `ask` while the runtime also implements `ask`
- **THEN** the injected `ask` is called and existing clarification tests pass unchanged

#### Scenario: no TTY leaves the question unanswered

- **WHEN** the runtime `ask` returns `undefined`
- **THEN** the question is recorded `unanswered` and the run continues

### Requirement: The opencode adapter owns all opencode-specific behaviour

All opencode behaviour SHALL live under `packages/core/src/runtime/adapters/opencode/`: version bounds/feature floors, private database and credential copy, permission mapping and rejection, `mcp.roles`/skills/websearch mapping, plugin and session lifecycle, model parsing, SSE mapping, availability and doctor listings. Neutral `runtime/handoff.ts`, `rate-limit.ts` and credential scrubbing SHALL keep their exports, env var names and behaviour.

#### Scenario: opencode modules exist only in the adapter

- **WHEN** the source tree is scanned
- **THEN** there is no `runtime/opencode.ts`, `runtime/auth.ts` or `opencode-features.ts` outside `packages/core/src/runtime/adapters/opencode/`
- **AND** `.opencode/plugins/factory.js` keeps its path and id and `AI_FACTORY_SCRUB` keeps its name

#### Scenario: private DB, credentials and permission rejection are unchanged

- **WHEN** the adapter starts its private server and syncs credentials
- **THEN** `OPENCODE_DB` still points at `.factory/opencode/opencode.db`, the sync summary is logged the same way and the user database is not written
- **AND** permission prompts are still rejected and logged as `permission-rejected`

#### Scenario: rendering stays opencode-specific for now

- **WHEN** the ADR and adapter guide are read
- **THEN** `.opencode/agents`, `.opencode/opencode.jsonc`, plugin and standards rendering are named as opencode-specific, to be generalised later
- **AND** rendered `.opencode` output is unchanged in this change

### Requirement: Version floors and availability checks run through the active adapter

OpenCode version floors SHALL stay behaviourally identical. Base `OPENCODE` bounds stay neutral external-tool metadata consulted through the registry; the opencode adapter owns `OPENCODE_FEATURES`, `opencodeRequirement` and `checkAvailability` behind the registry. `init`, `update`, workspace sync, lock writing and `doctor` SHALL consult the active adapter; lock keys, `2.1.2`/`2.2.0` rules, `@opencode/cli@2.2.0` messages and exit codes MUST stay unchanged.

#### Scenario: feature requirement results are unchanged

- **WHEN** the adapter computes the requirement for non-empty `mcp.roles`
- **THEN** it returns minimum `2.2.0` and a reason naming `mcp.roles`
- **AND** an empty map or agent-level MCP patterns return `undefined` and the base floor stays `2.1.2`

#### Scenario: init, update, sync and doctor floors are unchanged

- **WHEN** the existing opencode-compatibility tests run against the adapter-backed registry
- **THEN** a below-floor `init` exits 4 naming the feature and `@opencode/cli@2.2.0`
- **AND** locks record `tools.opencode.min` `2.2.0` with `mcp.roles` and `2.1.2` without it
- **AND** `doctor` fails/warns with the same messages for unmet or stale floors

#### Scenario: the availability hook reports status

- **WHEN** `checkAvailability()` runs with an installed opencode inside or outside the supported range
- **THEN** it returns `ok` with the version, or `ok: false` with the existing problem and fix
- **AND** it does not start the private server

### Requirement: `runtime.kind` selects the adapter and existing configs are unchanged

`factory.config.jsonc` SHALL accept `runtime.kind`, an enum containing `"opencode"` and defaulting to `"opencode"`; the rendered config and generated schema SHALL include it. Existing configs SHALL load with kind `opencode` with no schema-version bump, no new migration and unchanged validation; `CONFIG_SCHEMA_VERSION` stays `4`. An unknown kind SHALL fail validation naming `runtime.kind`.

#### Scenario: an existing config loads with the opencode default

- **WHEN** a schema version 3 or 4 config without `runtime.kind` is loaded
- **THEN** `config.runtime.kind` is `"opencode"` and `turnTimeoutMinutes` keeps its value/default
- **AND** no new migration entry is added and `CONFIG_SCHEMA_VERSION` is still `4`

#### Scenario: rendered config and schema expose the key

- **WHEN** `renderInitialConfig` renders a workspace or the generated config schema is read
- **THEN** the runtime object contains `"kind": "opencode"` and the schema has `runtime.kind` with enum `["opencode"]` and default `"opencode"`

#### Scenario: an unknown kind is rejected

- **WHEN** `factory.config.jsonc` sets `runtime.kind` to `"unknown-runtime"`
- **THEN** config loading fails with a validation issue at `runtime.kind`

#### Scenario: the registry selects the adapter by kind

- **WHEN** `createRuntime` is called with the default kind
- **THEN** it returns an opencode adapter instance typed as `AgentRuntime`
- **AND** both composition roots and `doctor` obtain runtime instances through the registry

### Requirement: `StubRuntime` replaces the scripted double and runs existing tests

`test/fixtures/scripted-runtime.ts` SHALL export `StubRuntime` implementing the full port with scripted edits, handoffs, delays, activities, cancellation, ask and overridable capabilities; `ScriptedRuntime` MAY remain as an alias so existing fixture tests run through `StubRuntime` unchanged. No existing test may be deleted or weakened.

#### Scenario: existing fixture scripts run through StubRuntime

- **WHEN** a fixture test imports `ScriptedRuntime`
- **THEN** it is the same class as `StubRuntime`
- **AND** its edits, handoff text, usage and activity stream match the pre-change scripted behaviour

#### Scenario: StubRuntime implements the new port operations

- **WHEN** `StubRuntime` is constructed with capability overrides and an ask hook
- **THEN** it reports those capabilities, answers through `ask`, lists no models/credentials by default and supports abort/cancel of a delayed turn
- **AND** `start`/`stop` are idempotent and availability is `ok`

#### Scenario: the test baseline holds

- **WHEN** the architecture and suite-layout tests run
- **THEN** the baseline test file/case counts are not lower
- **AND** no existing test was deleted or weakened

### Requirement: A dependency-boundary test blocks orchestration imports of the adapter

A test SHALL fail when orchestration code (`pipeline`, `scheduler`, `gates`, `state`, `usage`, `events` or `packages/tui/src`) imports the opencode adapter or opencode-specific modules. Only the adapter, the neutral registry/composition seam and tests MAY import adapter modules. The real tree SHALL pass and synthetic violations SHALL fail with file and specifier.

#### Scenario: the real tree passes the boundary scan

- **WHEN** the boundary test scans the repository sources
- **THEN** no orchestration or TUI file imports `runtime/adapters/opencode`, `runtime/opencode`, `runtime/auth` or `opencode-features`
- **AND** neutral imports of `runtime/types.ts`, `runtime/handoff.ts`, `runtime/rate-limit.ts` and `runtime/registry.ts` are accepted

#### Scenario: a synthetic violation fails

- **WHEN** the checker is given `{ file: "packages/core/src/pipeline/x.ts", specifier: "../runtime/adapters/opencode/index.ts" }` or a TUI file importing the adapter
- **THEN** it reports a violation naming the file, specifier and boundary rule

### Requirement: CLI behaviour, outputs and protocol are unchanged

`bun run check` SHALL pass with no dropped or weakened tests; modified tests SHALL be limited to import paths, new expected defaults and port-shape updates and be listed in the final report. CLI commands, flags, stdout/stderr, exit codes, prompts, default model ids, lockfile shape, `.opencode` rendering, plugin bundle and `PROTOCOL_VERSION` SHALL be unchanged.

#### Scenario: the gate and baselines pass

- **WHEN** `bun run check` runs
- **THEN** typecheck, lint, format check and tests pass
- **AND** the plugin bundle test passes and `PROTOCOL_VERSION` is `1`

#### Scenario: CLI golden and exit-code behaviour is unchanged

- **WHEN** the baseline/event golden, status JSON and CLI exit-code suites run
- **THEN** their expected output and exit codes match the pre-change postures
- **AND** no prompt, template, default model or rendered `.opencode` output changes

#### Scenario: only expected tests are modified

- **WHEN** the final report lists modified tests
- **THEN** each entry names the import-path, `runtime.kind` default or port-shape reason
- **AND** no test assertion is weakened or deleted

### Requirement: Adapter author guide documents how to build a second adapter

`docs/runtime-adapters.md` SHALL be the adapter author guide: port methods, capability flags, normalised events, model-id format, availability/doctor hooks, registry registration, `StubRuntime` usage, what remains opencode-specific (`.opencode/` rendering, plugin bundle) and what a second adapter must provide. It SHALL state that `.opencode/agents`, `.opencode/opencode.jsonc`, plugin and standards rendering stay opencode-specific for now.

#### Scenario: the guide covers a second adapter

- **WHEN** `docs/runtime-adapters.md` is read
- **THEN** it names lifecycle, turns, cancellation, events, permission/MCP/skill mapping, model-id parsing, model/credential listings, capabilities, availability/doctor hooks, `ask`, registry registration and stub testing
- **AND** it states that `.opencode/agents`, `.opencode/opencode.jsonc`, plugin and standards rendering stay opencode-specific for now

### Requirement: ADR 0063 records the port decision

ADR `docs/decisions/0063-agent-runtime-port.md` SHALL record the port and capability model under Context/Decision/Consequences and be indexed in `docs/decisions/README.md`.

#### Scenario: the ADR is valid and indexed

- **WHEN** the ADR file and decisions index are read
- **THEN** the ADR starts `# 0063 — `, has `## Context`, `## Decision` and `## Consequences`, and does not contain `Loomwright`
- **AND** `docs/decisions/README.md` contains a row linking `0063-agent-runtime-port.md`

### Requirement: Config key documentation is updated

`docs/guide/configuration.md` and `docs/cli.md` SHALL document `runtime.kind` with its default `"opencode"`; `docs/cli.md` SHALL mention it without documenting a CLI surface change.

#### Scenario: config key docs are updated

- **WHEN** `docs/guide/configuration.md` and `docs/cli.md` are read
- **THEN** the `runtime` config row in `docs/guide/configuration.md` documents `runtime.kind` with default `"opencode"`
- **AND** `docs/cli.md` mentions `runtime.kind` without documenting a CLI surface change

### Requirement: The internal refactor ships a patch changeset

The change SHALL add a changeset under `.changeset/` declaring a patch release for `@loomwright/cli` and describing the internal runtime-port refactor with no feature change.

#### Scenario: the changeset exists and is a patch

- **WHEN** the new changeset file is parsed
- **THEN** it declares `@loomwright/cli` as `patch`
- **AND** its description names the internal runtime port/adapter refactor
