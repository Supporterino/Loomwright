## Why

Loomwright's orchestration (phases, task DAG, gates, merge queue, run state) and `doctor` call opencode-specific code directly: server startup, private SQLite database, credential copying, SSE parsing, model-id parsing, permission rejection, feature version floors and model/credential probes. That coupling makes the planned move to self-built agents (for example an ADK adapter) a rewrite of orchestration rather than a new adapter. This change introduces an `AgentRuntime` port and moves every opencode-specific behaviour behind an opencode adapter with no user-visible behaviour change, using the bench baseline delivered in request 02 to prove parity.

## What Changes

- Extend `packages/core/src/runtime/types.ts` into the full `AgentRuntime` port: start/stop (with `close` as an alias), availability check, session turn with complete request/result types, cancellation/interrupt, model and credential listing without secret values, clarification `ask`, and capability flags (`mcp`, `skills`, `webSearch`, `variants`, `structuredHandoff`).
- Move all opencode-specific code into `packages/core/src/runtime/adapters/opencode/`: server lifecycle, private runtime database and credential sync, SSE-to-`SessionActivity` mapping, permission rejection, `mcp.roles`/skills/websearch handling, plugin/session lifecycle, model-id parsing, version feature floors and doctor model/credential probes.
- Add a neutral `runtime/registry.ts` that selects the adapter by `config.runtime.kind`; route both composition roots (`factory.ts` and the CLI pipeline command) and `doctor` through it.
- Add `runtime.kind` to `factory.config.jsonc` (`"opencode"` default). Existing configs need no migration and `CONFIG_SCHEMA_VERSION` stays 4.
- Convert the scripted test double into `StubRuntime` implementing the port, keeping `ScriptedRuntime` as an alias so existing fixture tests run through it unchanged.
- Add a dependency-boundary test that fails when orchestration or the TUI imports opencode-adapter modules.
- Add `docs/runtime-adapters.md` (adapter author guide), ADR 0063 and a patch changeset; document `runtime.kind`.
- Keep CLI surface, exit codes, prompts, default models, lockfile shape, `.opencode/` rendering, plugin bundle and the run event protocol unchanged.

## Capabilities

### New Capabilities

- `agent-runtime-port`: the `AgentRuntime` port contract; normalised session events; cancellation and timeout classification; model/credential listings for `doctor`; capability flags and clean refusal; clarification through the port; the opencode adapter boundary; `runtime.kind` config selection; `StubRuntime`; the dependency-boundary test; documentation and ADR; unchanged-behaviour guarantees.

### Modified Capabilities

- none

## Impact

- Repo: `loomwright` only.
- Code: `packages/core/src/runtime/**`, `packages/core/src/factory.ts`, `packages/core/src/doctor/doctor.ts`, `packages/core/src/workspace/sync.ts`, `packages/core/src/pipeline/design.ts`, `packages/core/src/pipeline/clarify.ts`, `packages/core/src/config/schema.ts`, `packages/core/src/config/render.ts`, `packages/cli/src/commands/{pipeline-commands,init,update}.ts`, and `test/fixtures/scripted-runtime.ts`.
- Tests: new port/stub/config/capability tests; import-only updates in adapter tests; `context-v3.test.ts` updated for the new default `runtime.kind`; baseline counts and `test/timings.json` refreshed; no test deleted or weakened.
- Data/config: optional `runtime.kind` key; no schema-version bump, no migration, no lockfile shape change, no `.opencode/` or `factory.config.jsonc` edits in this repo.
- APIs/contracts: none (no workspace contracts configured). CLI output and exit codes unchanged.
- Manual verification after landing: opt-in real-opencode E2E on 2.1.2 and 2.2.0, `docs/e2e/` transcript re-record with no semantic diff, and `bench run --repeat 3` + `bench compare` against the pre-change baseline.
