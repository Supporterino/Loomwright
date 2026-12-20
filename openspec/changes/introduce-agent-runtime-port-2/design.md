# Design: introduce-agent-runtime-port-2

## Context

Loomwright currently couples opencode into orchestration and diagnostics:

- `packages/core/src/runtime/types.ts` holds a two-method `AgentRuntime` (`open`, `close`) with `SessionSpec`, `Turn` and the normalised `SessionActivity` union.
- `runtime/opencode.ts` starts a private `opencode serve`, owns `.factory/opencode/opencode.db`, parses `provider/model#variant`, maps opencode SSE events to `SessionActivity`, rejects every `permission.asked` and creates/waits/interrupts sessions. `runtime/auth.ts` exports and copies stored credentials into the private database. `opencode-features.ts` holds the opencode feature floor (`mcp.roles` → 2.2.0).
- Both composition roots construct `OpencodeRuntime` directly (`packages/core/src/factory.ts` and `packages/cli/src/commands/pipeline-commands.ts`). `doctor` calls opencode auth/models commands directly and reads `serverEnv` from `runtime/opencode.ts`.
- `test/fixtures/scripted-runtime.ts` is the scripted double imported by ~46 test files. `pipeline/clarify.ts` and `pipeline/design.ts` own clarification waiting, pending records, timeouts, events and `questions.md`; `Io.ask`/`FactoryOptions.ask` inject the TTY prompt.
- Rendering of `.opencode/agents/*.md`, `.opencode/opencode.jsonc`, standards and the guard plugin is opencode-specific and stays unchanged in this change.

The bench suite from request 02 provides a pre-change baseline (`bench run --repeat 3`, `bench compare`). This change is a refactor: every externally observable behaviour must remain identical.

## Decisions

1. **Keep the port in `packages/core/src/runtime/types.ts`.**
   It already owns `AgentRuntime`, `Usage`, `SessionActivity` and the usage helpers, and `@loomwright/core/*` resolves straight to `src/*.ts` with no barrel. Rejected: a new `packages/runtime` workspace package, which would add build/export/changeset churn for no isolation benefit. The port stays runtime-neutral; opencode types and module names do not appear in it. `SessionSpec` keeps its existing fields and gains optional request context (`role`, `workingDir`, `permissions`, `skills`, `mcpGrants`, `timeoutMs`) so existing adapter tests keep compiling; the pipeline populates them.

2. **Port surface.**
   - `AgentRuntime`: `kind`, `capabilities`, `start()`, `stop()`, `close()` (alias of `stop` to keep current callers/tests working), `checkAvailability()`, `open(spec)`, `listModels()`, `listCredentials()`, `ask(question, initial?, signal?)`.
   - `AgentSession`: `id`, `prompt(text, signal?)`, `cancel()`. Aborting the signal and calling `cancel()` share the interrupt path.
   - `Turn` adds an optional failure classification (`rate-limit`, `timeout`, `provider`, `interrupted`, `protocol`, `unknown`) and optional structured `handoff`; existing `text`, `outcome`, `usage` and `error` stay. The existing error strings remain because `RateLimiter`/retry logic reads them. `structuredHandoff` capability tells orchestration whether the runtime can return a handoff directly; when false (opencode, current stub) the existing JSON extraction and one-repair flow in `runtime/handoff.ts` is used.
   - Model listings return model ids or a problem string. Credential listings return `{ provider, label, active }` summaries or a problem string; keys, OAuth tokens and metadata values never cross the port.
   - `checkAvailability()` never starts the private server; it wraps the existing version/range check for `doctor`/`init`.

3. **Adapter layout and registry.**
   - Move opencode code to `packages/core/src/runtime/adapters/opencode/` (`index.ts`/runtime, `auth.ts`, `features.ts`, model/credential probe helpers, SSE mapping). Shared neutral modules stay where they are: `runtime/handoff.ts`, `runtime/rate-limit.ts`, `runtime/credentials.ts` (env scrubbing must keep `AI_FACTORY_SCRUB` and provider env names).
   - Add `packages/core/src/runtime/registry.ts`: an adapter descriptor keyed by `runtime.kind` with `create(options)`, `checkAvailability(...)`, `requirement(config)` and tool-pin metadata, plus `createRuntime(options)`. It is the only non-adapter module allowed to import `runtime/adapters/opencode/**`, so both composition roots and `doctor` stay runtime-agnostic. Rejected: letting `factory.ts` and the CLI keep separate `new OpencodeRuntime` constructions (the duplication that exists today).
   - `runtime.kind` schema: `z.enum(["opencode"]).default("opencode")` inside `RuntimeConfig`. This is an additive optional key, so `CONFIG_SCHEMA_VERSION` stays `4`, no migration is added, and existing workspaces load as `opencode`. Rendered initial config and generated JSON schema include `"kind": "opencode"`. A future adapter adds its kind here. Rejected: bumping the schema to v5 and writing a no-op migration; unnecessary state churn for existing workspaces.

4. **Version bounds, feature floors and doctor hooks.**
   - `versions.ts`, `tools.ts` and `lock.ts` keep their generic external-tool metadata/pin shape, because the existing `opencode-compatibility` specification and public lock format depend on `checkTool("opencode", ...)`, `OPENCODE` and lock key `tools.opencode`. The opencode adapter owns the runtime-specific layer on top: `OPENCODE_FEATURES`, `enabledOpencodeFeatures`, `opencodeRequirement` and `checkAvailability`. Those functions keep the same semantics/messages (`mcp.roles` → 2.2.0, `@opencode/cli@2.2.0`); only their home and callers move behind the registry. `workspace/sync.ts`, CLI `init`/`update` and `doctor` read the requirement from the active adapter descriptor. Rejected: renaming the lock key or moving base tool constants, which would be a visible compatibility change outside this refactor.
   - `doctor`'s model/credential checks construct the active runtime through the registry and call `listCredentials()` and `listModels()`. The opencode adapter keeps its existing `opencode auth export`, throwaway-DB import, `opencode models --standalone` and curated environment, returning the same problem strings so doctor's statuses/messages stay byte-identical. `listModels` is self-contained (it may import stored credentials into a temporary DB internally so a caller can call it independently); the temporary DB is always removed.

5. **Normalised events.**
   `SessionActivity` is already the neutral event type consumed by `Pipeline` and the terminal/TUI path. The opencode adapter keeps the existing `#activityOf` mapping into those five kinds; orchestration still maps them to `agent.activity` / `agent.retry`. No protocol or event type changes; `PROTOCOL_VERSION` stays `1`. The boundary test plus TUI source scan enforce that nothing outside the adapter parses opencode events or imports adapter modules.

6. **Capability model and clean refusal.**
   `capabilities` has five booleans: `mcp`, `skills`, `webSearch`, `variants`, `structuredHandoff`. A neutral checker (`runtime/capabilities.ts`) runs before a pipeline starts (called from both composition roots) and refuses configured needs the active runtime does not support:
   - `mcp`: any non-empty `mcp.roles` pattern or custom-agent `mcp` list;
   - `skills`: configured skill ids in `skills.roles`/`skills.repos` or custom-agent `skills`;
   - `webSearch`: `websearch !== false` (config disabled → no need);
   - `variants`: any reachable model id containing `#`;
   - `structuredHandoff` is never a hard requirement; false uses the existing text handoff/repair path.
   The refusal is a precondition-style error naming runtime kind, capability and config key, thrown before any session opens. Opencode reports the first four true and `structuredHandoff: false`, so existing configs are unchanged.

7. **Clarification through the port without moving orchestration state.**
   `AgentRuntime.ask` is the port's question transport. `Ask` is a neutral function type (moved to/also exported from `runtime/types.ts`, re-exported by `pipeline/clarify.ts`). `createRuntime` accepts the injected `ask` (from CLI `Io.ask`/`FactoryOptions.ask`); the opencode adapter delegates to it, and the stub can answer via its constructor. Orchestration keeps `deps.ask` precedence for existing injection/tests (`asker(p)` uses `p.deps.ask ?? p.deps.runtime.ask`), and all pending-record, timeout, waiting-heartbeat, Ctrl-C, event and `questions.md` code stays in `pipeline/clarify.ts`/`design.ts`. Rejected: moving clarification state into the adapter, which would duplicate orchestration and risk changing the waiting-state behaviour from ADR-0062.

8. **StubRuntime.**
   `test/fixtures/scripted-runtime.ts` exports `StubRuntime` with the full port: scripted edits/handoff/delay/activity unchanged, cancellation of delayed turns, configurable ask hook, overridable capabilities defaulting to opencode's feature flags, `start`/`stop`/availability/list methods. `export { StubRuntime as ScriptedRuntime }` keeps ~46 existing test imports and assertions unchanged while every fixture test runs through `StubRuntime`. Rejected: renaming imports in every test file for a cosmetic type name; the change must not churn unrelated tests. Two literal `AgentRuntime` objects in `pipeline-events.test.ts` and `factory-commands-answers.test.ts` get the new required methods.

9. **Dependency boundary as a test, not a lint rule.**
   The repo already guards package direction in `test/architecture.test.ts` with a pure import scanner and has no ESLint/Biome plugin point for per-module boundaries. Extend that architecture test (or add a sibling scanner in the same test) with a rule: `packages/core/src/{pipeline,scheduler,gates,state,usage,events}/**` and `packages/tui/src/**` may not import `runtime/adapters/**`, `runtime/opencode*`, `runtime/auth*` or `opencode-features*`; the adapter tree, `runtime/registry.ts` and test files are allowlisted. Synthetic violation/allow tests prove the rule; the real-tree test proves the codebase. Biome is untouched.

10. **Rendering remains opencode-specific.**
    `.opencode/agents`, `.opencode/opencode.jsonc`, `.opencode/skills`, `.opencode/schemas`, standards, plugin bundle (`templates/plugin/factory-plugin.txt`, `.opencode/plugins/factory.js`), opencode policy paths/sandbox exceptions and rendered MCP/skills config stay as they are. The ADR and `docs/runtime-adapters.md` label them opencode-specific, to be generalised later. A second adapter must provide: server/process lifecycle (start/stop/availability), session turn + cancel/interrupt, SSE/stream mapping to `SessionActivity`, permission application/refusal, MCP/skills/websearch grant handling or capability refusal, model-id parsing (if its format differs), `listModels`/`listCredentials` summaries, an `ask` transport, capability flags and registry registration; it need not render `.opencode/`.

## Contract changes

None configured. No public CLI surface, exit code, prompt, model default, event protocol, lockfile shape or `.opencode/` rendered output changes. `runtime.kind` is an additive optional config key with default `"opencode"`; no config schema version bump or migration.

## Risks and assumptions

- **Manual verification is not automatable in the factory unit tier.** After landing, a human must run the opt-in real-opencode E2E (`AI_FACTORY_E2E=1`/`LOOMWRIGHT_E2E=1 bun test packages/cli/test/opencode-runtime.e2e.test.ts`) on 2.1.2 and 2.2.0, re-record `docs/e2e/*.md` with no semantic diff, and run `loomwright bench run --repeat 3` + `bench compare` against the pre-change baseline. Any regression blocks the next request. The spec scenarios cover the automated portions.
- **Expected modified tests** will be listed in the final report with reasons: adapter test imports after the module move; `context-v3.test.ts` expected `runtime` object gains `kind: "opencode"`; the two literal `AgentRuntime` test doubles gain new methods; any rendered-config assertion adds the new key. No assertion may be removed or weakened; architecture/suite baselines stay at least as high.
- The `opencode-compatibility` spec (not edited here) still requires `versions.ts`/`tools.ts` `checkTool("opencode", ...)` and base `OPENCODE` bounds. Those stay as generic external-tool metadata; the adapter owns feature floors and availability on top. Moving those constants would require a spec change and is out of scope.
- Lockfile schema still names `tools.opencode`, and bench environment records `opencode`; changing those would break the no-behaviour-change promise and is left for a future additive schema change when a second adapter exists.
- `runtime.kind` currently accepts only `"opencode"`; a second adapter adds its kind to the enum and registry, not via an arbitrary string.
- `policy/permissions.ts`, `policy/paths.ts`, `policy/sandbox.ts` and `render/workspace.ts` contain opencode-specific rule/path rendering; they remain because rendering/policy behaviour must not change. The adapter boundary test targets orchestration imports of the adapter, not the neutral rule model.
- `deps.ask` precedence is preserved; the production CLI can pass its TTY ask into `createRuntime` as well without changing the clarify wait path.
- The `docs/e2e` re-record and bench baseline are environment-dependent (installed opencode 2.1.2/2.2.0, model credentials); tests never call a real model.
