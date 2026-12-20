# 0063 — Agent runtime port and capability model

## Context

The pipeline couples opencode into orchestration and diagnostics: `runtime/types.ts` held a
two-method `AgentRuntime` (`open`, `close`), both composition roots constructed
`OpencodeRuntime` directly, `doctor` called opencode auth/models commands and read opencode
server environment helpers, and `opencode-features.ts` held the opencode feature floors. Adding a
second agent runtime would mean touching orchestration, diagnostics and config in many places and
could silently mis-map a runtime that lacks MCP, skills, web search or model variants.

The existing behaviour must not change: CLI commands, flags, prompts, default models, event
protocol (`PROTOCOL_VERSION` stays `1`), lockfile shape and rendered `.opencode/` output stay
identical. `runtime.kind` is an additive config key with default `"opencode"`, no schema-version
bump and no migration.

## Decision

1. **The port lives in `packages/core/src/runtime/types.ts`.** `AgentRuntime` has `kind`,
   `capabilities`, `start()`, `stop()` (`close()` as an alias), `checkAvailability()`,
   `open(spec)`, `listModels()`, `listCredentials()` and `ask(question, initial?, signal?)`.
   `AgentSession` has `id`, `prompt(text, signal?)` and `cancel()`. `SessionSpec` keeps its
   existing fields and gains optional `role`, `workingDir`, `permissions`, `skills`,
   `mcpGrants` and `timeoutMs`; the pipeline populates them. `Turn` adds an optional failure
   classification (`rate-limit`, `timeout`, `provider`, `interrupted`, `protocol`, `unknown`) and
   optional structured `handoff`, while keeping `text`, `outcome`, `usage` and `error` so retry
   and rate-limit logic reads the same strings. Availability, model and credential listings are
   value types: a listing is `ok` with data or `ok: false` with a problem string, and credential
   summaries carry only `{ provider, label, active }`, never keys, tokens or secret metadata.
   `checkAvailability()` never starts the private server.

2. **Capabilities gate configured features cleanly.** `Capabilities` reports `mcp`, `skills`,
   `webSearch`, `variants` and `structuredHandoff`. `runtime/capabilities.ts` runs before a
   pipeline starts from both composition roots and refuses any configured need the active runtime
   does not report with an error naming runtime kind, capability and config key; no session
   opens. `mcp` covers non-empty `mcp.roles` and agent `mcp` lists, `skills` covers configured
   skill ids, `webSearch` covers `websearch` not set to `false`, and `variants` covers a model id
   containing `#`. `structuredHandoff` is informational: `false` uses the existing handoff
   instruction, JSON extraction and one repair prompt in `runtime/handoff.ts`; `true` lets a
   runtime return a validated `Handoff` on the turn directly. The opencode adapter reports the
   first four `true` and `structuredHandoff: false`, so existing configs are unchanged.

3. **Adapter layout and registry.** All opencode-specific code lives under
   `packages/core/src/runtime/adapters/opencode/` (server lifecycle, private database and
   credential copy, permission rejection, session context file, model-id parsing, SSE mapping,
   `ask`, model and credential listings, feature floors). Neutral modules stay where they are:
   `runtime/handoff.ts`, `runtime/rate-limit.ts`, `runtime/credentials.ts`. The registry in
   `packages/core/src/runtime/registry.ts` maps `RuntimeAdapterDescriptor` entries keyed by
   `runtime.kind`, each with `create(options)`, `checkAvailability(...)` and
   `requirement(config)`. Both composition roots (`packages/core/src/factory.ts` and
   `packages/cli/src/commands/pipeline-commands.ts`), workspace sync and `doctor` select the
   runtime through the registry instead of importing an adapter. `runtime.kind` is
   `z.enum(["opencode"]).default("opencode")`; a future adapter adds its kind to the enum and the
   registry. `CONFIG_SCHEMA_VERSION` stays `4`.

4. **Version floors and availability/doctor hooks move behind the adapter.** `OPENCODE_FEATURES`,
   `enabledOpencodeFeatures` and `opencodeRequirement` keep their semantics and messages
   (`mcp.roles` → 2.2.0, base range `2.1.2`–`< 3.0.0`, tested 2.2.0, npm
   `@opencode/cli@2.2.0`) inside the opencode adapter. `init`, `update`, workspace sync and
   `doctor` read the requirement from the active adapter, while generic tool metadata and lock
   key `tools.opencode` stay unchanged. `doctor` lists models and credentials through the port;
   the opencode adapter keeps `opencode auth export`, the scoped credential import into a
   throwaway database and `opencode models --standalone` with the curated environment, removing
   the temporary database and never writing the user database.

5. **Normalised events stop at the adapter.** The opencode adapter maps its SSE events
   (`session.step.started`, `session.tool.*`, `session.step.ended`, `session.retry.scheduled`)
   into the existing `SessionActivity` kinds (`step-started`, `tool`, `tool-done`, `step-done`,
   `retry`). Orchestration maps those to the existing `agent.activity` / `agent.retry` events with
   no protocol change and `PROTOCOL_VERSION` stays `1`. Orchestration directories (`pipeline`,
   `scheduler`, `gates`, `state`, `usage`, `events`) and `packages/tui/src` must not import
   adapter modules or parse runtime events; `test/architecture.test.ts` enforces the
   dependency boundary with a synthetic violator and a real-tree scan.

6. **Clarification asks through the port, while waiting state stays orchestration-owned.**
   `Ask` is a neutral function type exported from `runtime/types.ts`. `AgentRuntime.ask` is the
   port's question transport; `createRuntime` accepts an injected `ask` and the adapter delegates
   to it, while `StubRuntime` answers through an `ask` hook. Orchestration prefers an injected
   `deps.ask` and otherwise calls the runtime's `ask`. Pending records, timeouts, the waiting
   heartbeat, events, Ctrl-C guidance and `questions.md` remain in `pipeline/clarify.ts` and
   `pipeline/design.ts`.

7. **`StubRuntime` replaces the scripted double.** `test/fixtures/scripted-runtime.ts` exports
   `StubRuntime` implementing the full port: scripted edits, handoffs, text, delays and activity
   are unchanged; cancellation of delayed turns, a configurable `ask` hook, overridable
   capabilities defaulting to opencode's feature flags, idempotent `start`/`stop`, availability
   and listing methods are added. `ScriptedRuntime` remains as an alias so existing tests run
   unchanged.

8. **Rendering remains opencode-specific for now.** `.opencode/agents`,
   `.opencode/opencode.jsonc`, `.opencode/skills`, `.opencode/schemas`, standards rendering, the
   plugin bundle (`templates/plugin/factory-plugin.txt`, `.opencode/plugins/factory.js`) and
   opencode policy paths/sandbox exceptions stay as they are and are labelled opencode-specific
   in `docs/runtime-adapters.md`, to be generalised later. A second adapter need not render
   `.opencode/`. The guide documents what an adapter must provide and the second-adapter
   checklist.

9. **Docs and release bookkeeping.** `docs/runtime-adapters.md` is the adapter author guide;
   `README.md` and `docs/cli.md` document `runtime.kind` (default `"opencode"`) without
   documenting a CLI surface change; ADR 0063 is indexed; a patch changeset covers the internal
   refactor.

## Consequences

- A second runtime adapter can be added behind `runtime.kind` with lifecycle, turns,
  cancellation, event mapping, permission/MCP/skill mapping, model-id parsing, listings,
  `ask`, capability flags and registry registration, without touching orchestration.
- An unsupported configured feature fails fast with one error naming runtime kind, capability
  and config key before any session opens.
- Behaviour parity is preserved for opencode: CLI commands, outputs, exit codes, defaults,
  `PROTOCOL_VERSION`, lock keys and rendered `.opencode/` output are unchanged, and existing
  configs load as `runtime.kind: "opencode"` with no migration.
- Tests use `StubRuntime` directly for scripted turns, capability overrides, `ask` and
  cancellation; the dependency-boundary test keeps adapter imports out of orchestration and TUI.
- Real opencode parity (opt-in E2E, re-recorded transcripts and the bench baseline) remains a
  manual verification step outside the unit tier.
