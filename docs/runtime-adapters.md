# Runtime adapters

The pipeline talks to an agent runtime only through the neutral port in
`packages/core/src/runtime/types.ts`. The opencode adapter in
`packages/core/src/runtime/adapters/opencode/` is the first implementation. This guide
describes what a second adapter must provide. ADR
[0063](decisions/0063-agent-runtime-port.md) records the decision.

## Port surface

`AgentRuntime` (`runtime/types.ts`) is the whole contract:

| Member                             | Purpose                                                                                                                   |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `kind`                             | Adapter kind, matching the `runtime.kind` config value (e.g. `"opencode"`).                                               |
| `capabilities`                     | Neutral feature flags; see [Capabilities](#capabilities).                                                                 |
| `start()`                          | Lifecycle: starts the runtime (for opencode a private server); idempotent.                                                |
| `stop()`                           | Lifecycle: stops the runtime and releases its resources; idempotent.                                                      |
| `close()`                          | Alias of `stop()` kept for existing callers.                                                                              |
| `checkAvailability()`              | Availability hook: reports whether the runtime can run, without starting its server.                                      |
| `open(spec)`                       | Opens one session from a `SessionSpec`; returns an `AgentSession`.                                                        |
| `listModels()`                     | Model listing: available model ids or a `problem` string.                                                                 |
| `listCredentials()`                | Credential listing: `{ provider, label, active }` summaries or a `problem` string. Never keys, tokens or secret metadata. |
| `ask(question, initial?, signal?)` | Clarification transport; see [`ask`](#ask).                                                                               |

`AgentSession` has `id`, `provider`, `prompt(text, signal?)` and `cancel()`. `provider` is the
adapter-parsed provider id for the session's model. Orchestration groups rate limits by
`provider`. `prompt()` sends one turn. It resolves when the turn finishes. The optional `signal`
aborts the turn. `cancel()` interrupts a running turn. When the session is idle, `cancel()` does
nothing. The adapter uses one interrupt path for signal aborts and `cancel()` calls. Both
produce a `Turn` with `outcome: "interrupted"`.

### Turns

Orchestration creates sessions with `open(spec)` and runs turns with `prompt()`. `SessionSpec`
carries everything a turn needs, in neutral form: `agent` (agent id), `model` (the unparsed config
string), `context` (including the working directory), `title`, `onActivity` progress callback,
and the optional `role`, `workingDir`, `permissions`, `skills`, `mcpGrants` and `timeoutMs`.
Orchestration populates these fields. It passes the original model string through untouched. The
adapter parses the model string (see [Model-id parsing](#model-id-parsing)).

`Turn` carries `text`, `outcome` (`"succeeded" | "failed" | "interrupted"`), `usage`, optional
`error`, optional `failureKind` and optional structured `handoff`. `failureKind` is one of
`rate-limit`, `timeout`, `provider`, `interrupted`, `protocol` or `unknown`. When the runtime
produces no structured class, call `classifyFailure()` in `runtime/types.ts`. The human-readable
`error` string stays because retry and rate-limit logic reads it.

### Cancellation

Cancellation uses the same abort path as a timeout. A turn timeout reports the existing
`turn timed out` error and `failureKind: "timeout"`. `outcome` stays `"interrupted"` or `"failed"`
as the runtime reports. The opencode adapter sends `/interrupt` once per active turn. It then
reads the session messages for the final state.

## Capabilities

`Capabilities` has five booleans:

| Flag                | Needed by                                                                 |
| ------------------- | ------------------------------------------------------------------------- |
| `mcp`               | Non-empty `mcp.roles` patterns or an agent's `mcp` list.                  |
| `skills`            | Configured `skills.roles`/`skills.repos` ids or an agent's `skills` list. |
| `webSearch`         | `websearch` not set to `false`.                                           |
| `variants`          | Any reachable model id containing `#`.                                    |
| `structuredHandoff` | Informational only, never a hard requirement.                             |

`runtime/capabilities.ts` checks configured needs before a pipeline starts. It throws a
`PreconditionError` that names the runtime kind, capability and config key. For example:
`runtime "stub" does not support capability "mcp" required by mcp.roles.implementer`. On refusal,
no session opens. The opencode adapter reports the first four `true` and
`structuredHandoff: false`.

`structuredHandoff: false` keeps the existing flow in `runtime/handoff.ts`: the handoff
instruction, JSON extraction and one repair prompt. A runtime that reports
`structuredHandoff: true` may return a validated `Handoff` on `Turn.handoff` directly.

## Normalised events

Adapters map runtime-specific streams to `SessionActivity` before orchestration or the TUI sees
them. The five kinds are `step-started`, `tool`, `tool-done`, `step-done` (with `usage`) and
`retry` (with an optional `reason`). The opencode adapter maps its SSE events in
`adapters/opencode/events.ts` (`mapOpencodeEvent`). It ignores unknown and foreign events. Deliver
progress through `SessionSpec.onActivity`. Progress is display-only, and a listener error must not
break the turn.

Orchestration maps those activities to the existing `agent.activity` / `agent.retry` run events.
There is no protocol change and `PROTOCOL_VERSION` stays `1`. Orchestration and the TUI must not
parse runtime events or import adapter modules. `test/architecture.test.ts` enforces that
boundary for `pipeline`, `scheduler`, `gates`, `state`, `usage`, `events` and `packages/tui/src`.

## Model-id parsing

Config model ids use `provider/model` with an optional `#variant` suffix, for example
`anthropic/claude-sonnet-5-5#fast`. The adapter owns parsing (`splitModel` in
`adapters/opencode/model.ts`), because another runtime may use a different format. The pipeline
passes the original model string through the port and never splits it. It groups rate limits by
`AgentSession.provider`, which the adapter sets from its own parse. A runtime without variant
support reports `variants: false`. The capability check then refuses a `#variant` model.

## Permission, MCP and skill mapping

The neutral request carries allow/deny `PermissionGrant` rules, the role, `skills` ids and
`mcpGrants` patterns. The adapter maps them onto its own session/agent configuration:
- Permission prompts must never block a headless turn. The opencode adapter rejects every
  `permission.asked` event through `/reply`. It logs `permission-rejected`. If the reply fails, it
  interrupts the session (`rejectOpencodePermission`).
- Skills and MCP grants map to the runtime's agent or tool configuration. The opencode adapter
  relies on the rendered `.opencode/agents` definitions and plugin rules for the actual mapping.
- If a runtime cannot express a configured feature, it reports the matching capability `false`.
  Orchestration refuses before a session opens (see [Capabilities](#capabilities)).

## Model and credential listings (doctor and availability hooks)

`listModels()` and `listCredentials()` feed `doctor` and the availability checks. They return
value types, not thrown errors. A listing has `ok: true` with its data or `ok: false` with a
`problem` string.
- `checkAvailability()` must never start the private server or mutate user state. The opencode
  adapter checks the installed version, the base range (`2.1.2`–`< 3.0.0`, tested `2.2.0`) and
  the feature floors (`mcp.roles` → `2.2.0`, npm `@opencode/cli@2.2.0`). It keeps the existing
  problem and fix strings.
- `listCredentials()` reads the user's store with `opencode auth export` in a curated environment.
  It returns only `{ provider, label, active }` summaries. Secret values never cross the port.
- `listModels()` imports the scoped stored credentials with `opencode auth import --standalone`.
  It then lists models with `opencode models --standalone` in a throwaway database. The adapter
  always removes the temporary database. It never writes the user's database.

Feature floors live in the adapter descriptor (`adapters/opencode/features.ts`
`OPENCODE_FEATURES`, `opencodeRequirement`). `workspace/sync.ts`, CLI `init`/`update` and `doctor`
ask the active adapter through the registry. The lock key `tools.opencode` and the existing
messages stay unchanged.

## `ask`

`Ask` is `(question, initial?, signal?) => Promise<string | undefined>`. `undefined` means that
there is no TTY to answer the prompt or that the user stopped. The port exposes
`AgentRuntime.ask`. Orchestration prefers its injected `deps.ask`. Otherwise it calls
`runtime.ask`. The opencode adapter delegates to the injected prompt. `StubRuntime` answers
through its `ask` hook. Pending records, timeouts, the waiting heartbeat, events, Ctrl-C guidance
and `questions.md` stay in orchestration (`pipeline/clarify.ts`, `pipeline/design.ts`). The
adapter never owns that state.

## Registry registration

`packages/core/src/runtime/registry.ts` is the neutral selection seam. An adapter exports a
`RuntimeAdapterDescriptor`:

```ts
export interface RuntimeAdapterDescriptor {
  readonly kind: string;
  readonly create: (options: RuntimeOptions) => AgentRuntime;
  readonly checkAvailability: (options: AvailabilityOptions) => Promise<Availability>;
  readonly requirement: (config: FactoryConfig) => ToolRequirement | undefined;
}
```

For registry registration, add the descriptor to the registry's adapter map. Key the entry by its
`kind`. `createRuntime`, `checkRuntimeAvailability` and `runtimeRequirement` look up the
descriptor by `config.runtime.kind`. Both composition roots (`packages/core/src/factory.ts` and
`packages/cli/src/commands/pipeline-commands.ts`), workspace sync and `doctor` use the registry
instead of importing an adapter. Only the adapter tree and the registry/composition seam may
import adapter modules. The dependency-boundary test in `test/architecture.test.ts` enforces this
rule.

`runtime.kind` is the config key that selects the adapter. Its schema is `z.enum(["opencode"])`
with default `"opencode"`. A future adapter adds its kind to the enum and the registry without a
schema-version bump.

## Stub testing (`StubRuntime`)

Use `StubRuntime` from `test/fixtures/scripted-runtime.ts` in tests. `ScriptedRuntime` remains an
alias so existing imports keep working. For stub testing, you need no opencode and no model. The
stub implements the full port:
- a script callback returns edits, a partial handoff, raw text, outcome/error, a delay and
  optional `SessionActivity` values;
- `USAGE_PER_TURN` is the per-turn usage; `calls`, `running` and `maxByAgent` expose concurrency;
- cancellation of a delayed turn resolves `interrupted`, and aborting the signal does the same;
- constructor options: `ask` hook, `capabilities` partial override (defaults: `mcp`, `skills`,
  `webSearch`, `variants` `true`; `structuredHandoff` `false`) and `models`/`credentials` for the
  listing methods;
- `start`/`stop` are idempotent, `checkAvailability()` returns `{ ok: true }`, and `kind` is
  `"stub"`.

## OpenCode-specific behaviour for now

Rendering and the plugin remain opencode-specific. A second adapter does not need to render
`.opencode/`. These items stay unchanged until a later change generalises them:
- `.opencode/agents`, `.opencode/opencode.jsonc`, `.opencode/skills` and `.opencode/schemas`
  rendering, and the standards templates;
- the guard plugin bundle (`templates/plugin/factory-plugin.txt`, rendered to
  `.opencode/plugins/factory.js`) and opencode policy paths/sandbox exceptions;
- the rendered MCP/skills configuration and opencode session context files.

The opencode adapter owns everything runtime-specific under
`packages/core/src/runtime/adapters/opencode/`. This includes lifecycle and private DB, credential
export and sync, permission rejection, model-id parsing, SSE mapping, availability and listing
hooks, and feature floors.

## Second-adapter checklist

A second adapter must provide the following. When you add a second adapter, use this second-adapter checklist:
1. **Lifecycle:** Implement `start()` to start the runtime server or process as needed.
2. **Lifecycle:** Implement `stop()` to stop the runtime.
3. **Lifecycle:** Release the runtime's resources in `stop()`.
4. **Lifecycle:** Implement `close()` as an alias of `stop()`.
5. **Lifecycle:** Make `start()`, `stop()` and `close()` idempotent.
6. **Availability:** Implement `checkAvailability()` without starting anything.
7. **Turns:** Implement `open(spec)` to create a session.
8. **Turns:** Implement `prompt(text, signal?)` to run one turn.
9. **Turns:** Return a `Turn` with text, outcome, per-turn usage and `failureKind`.
10. **Cancellation:** When the prompt signal aborts or the caller calls `cancel()`, interrupt the in-flight turn.
11. **Cancellation:** When the session is idle, make `cancel()` a no-op.
12. **Cancellation:** Classify a timeout as `timeout`.
13. **Events:** Map the runtime's stream/SSE to `SessionActivity` (`step-started`, `tool`, `tool-done`, `step-done`, `retry`).
14. **Events:** Pass mapped activity through `onActivity`.
15. **Events:** Do not change the protocol.
16. **Permission/MCP/skill mapping:** Apply allow/deny permission rules without blocking headless turns.
17. **Permission/MCP/skill mapping:** Map skills and MCP grants, or report the capability `false`.
18. **Model-id parsing:** Parse `provider/model#variant` (or the runtime's own format) inside the adapter.
19. **Model-id parsing:** Expose the parsed provider as `AgentSession.provider`.
20. **Model-id parsing:** When you report `variants: false`, refuse variants.
21. **Listings/doctor hooks:** Implement `listModels()` to return model summaries.
22. **Listings/doctor hooks:** Implement `listCredentials()` to return credential summaries with no secrets.
23. **Listings/doctor hooks:** Implement `checkAvailability()` with problem/fix messages.
24. **`ask` transport:** Expose `ask` or delegate to the injected prompt.
25. **`ask` transport:** Leave waiting state in orchestration.
26. **Capability flags:** Report `mcp`, `skills`, `webSearch`, `variants`, `structuredHandoff`.
27. **Registry registration:** Export a `RuntimeAdapterDescriptor`.
28. **Registry registration:** Add the descriptor to the registry map.
29. **Registry registration:** Add the kind to the `runtime.kind` enum in `packages/core/src/config/schema.ts`.
30. **Version/floor metadata:** Return any extra `ToolRequirement` from `requirement(config)`.
31. **Version/floor metadata:** Keep any lock key behaviour explicit.
32. **Tests:** Add unit tests with `StubRuntime` (scripted edits/handoffs, capability overrides, `ask`, cancellation).
33. **Tests:** Keep the dependency-boundary test green.
