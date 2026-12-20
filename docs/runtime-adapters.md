# Runtime adapters

The pipeline talks to an agent runtime only through the neutral port in
`packages/core/src/runtime/types.ts`. The opencode adapter in
`packages/core/src/runtime/adapters/opencode/` is the first implementation; this guide is what a
second adapter has to provide. ADR [0063](decisions/0063-agent-runtime-port.md) records the
decision.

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
adapter-parsed provider id for the session's model, which orchestration uses to group rate limits.
`prompt()` sends one turn and resolves when the turn finishes; the optional `signal` aborts it.
`cancel()` interrupts a running turn and is a no-op when the session is idle. Aborting the signal
and calling `cancel()` share the adapter's interrupt path so both produce a `Turn` with
`outcome: "interrupted"`.

### Turns

`SessionSpec` carries everything a turn needs, in neutral form: `agent` (agent id), `model` (the
unparsed config string), `context` (including the working directory), `title`, `onActivity`
progress callback, and the optional `role`, `workingDir`, `permissions`, `skills`, `mcpGrants`
and `timeoutMs`. Orchestration populates these fields and passes the original model string
through untouched; the adapter parses it (see [Model-id parsing](#model-id-parsing)).

`Turn` carries `text`, `outcome` (`"succeeded" | "failed" | "interrupted"`), `usage`, optional
`error`, optional `failureKind` and optional structured `handoff`. `failureKind` is one of
`rate-limit`, `timeout`, `provider`, `interrupted`, `protocol` or `unknown`; use
`classifyFailure()` in `runtime/types.ts` when the runtime produces no structured class. The
human-readable `error` string stays because retry and rate-limit logic reads it.

### Cancellation

Cancellation goes through the same abort path as a timeout. A turn timeout is reported with the
existing `turn timed out` error and `failureKind: "timeout"`; `outcome` stays `"interrupted"` or
`"failed"` as the runtime reports. The opencode adapter sends `/interrupt` once per active turn
and then reads the session messages for the final state.

## Capabilities

`Capabilities` has five booleans:

| Flag                | Needed by                                                                 |
| ------------------- | ------------------------------------------------------------------------- |
| `mcp`               | Non-empty `mcp.roles` patterns or an agent's `mcp` list.                  |
| `skills`            | Configured `skills.roles`/`skills.repos` ids or an agent's `skills` list. |
| `webSearch`         | `websearch` not set to `false`.                                           |
| `variants`          | Any reachable model id containing `#`.                                    |
| `structuredHandoff` | Informational only, never a hard requirement.                             |

`runtime/capabilities.ts` checks configured needs before a pipeline starts and throws a
`PreconditionError` naming the runtime kind, capability and config key, for example
`runtime "stub" does not support capability "mcp" required by mcp.roles.implementer`. No session
opens on refusal. The opencode adapter reports the first four `true` and
`structuredHandoff: false`.

`structuredHandoff: false` keeps the existing flow in `runtime/handoff.ts`: the handoff
instruction, JSON extraction and one repair prompt. A runtime that reports
`structuredHandoff: true` may return a validated `Handoff` on `Turn.handoff` directly.

## Normalised events

Adapters map runtime-specific streams to `SessionActivity` before orchestration or the TUI sees
them. The five kinds are `step-started`, `tool`, `tool-done`, `step-done` (with `usage`) and
`retry` (with an optional `reason`). The opencode adapter maps its SSE events in
`adapters/opencode/events.ts` (`mapOpencodeEvent`); unknown and foreign events are ignored.
Deliver progress through `SessionSpec.onActivity`; progress is display-only and a listener error
must not break the turn.

Orchestration maps those activities to the existing `agent.activity` / `agent.retry` run events.
There is no protocol change and `PROTOCOL_VERSION` stays `1`. Orchestration and TUI must not
parse runtime events or import adapter modules; `test/architecture.test.ts` enforces that
boundary for `pipeline`, `scheduler`, `gates`, `state`, `usage`, `events` and `packages/tui/src`.

## Model-id parsing

Config model ids use `provider/model` with an optional `#variant` suffix, for example
`anthropic/claude-sonnet-5-5#fast`. The adapter owns parsing (`splitModel` in
`adapters/opencode/model.ts`), because another runtime may use a different format. The pipeline
passes the original model string through the port and never splits it; it groups rate limits by
`AgentSession.provider`, which the adapter sets from its own parse. A runtime without variant
support reports `variants: false` and the capability check refuses a `#variant` model.

## Permission, MCP and skill mapping

The neutral request carries allow/deny `PermissionGrant` rules, the role, `skills` ids and
`mcpGrants` patterns. The adapter maps them onto its own session/agent configuration:
- Permission prompts must never block a headless turn. The opencode adapter rejects every
  `permission.asked` event through `/reply`, logs `permission-rejected`, and interrupts the
  session if the reply fails (`rejectOpencodePermission`).
- Skills and MCP grants map to the runtime's agent or tool configuration; the opencode adapter
  relies on the rendered `.opencode/agents` definitions and plugin rules for the actual mapping.
- A runtime that cannot express a configured feature reports the matching capability `false`;
  orchestration refuses before a session opens (see [Capabilities](#capabilities)).

## Model and credential listings (doctor and availability hooks)

`listModels()` and `listCredentials()` feed `doctor` and the availability checks. Return value
types, not thrown errors: a listing either has `ok: true` with its data or `ok: false` with a
`problem` string.
- `checkAvailability()` must never start the private server or mutate user state. The opencode
  adapter checks the installed version, the base range (`2.1.2`–`< 3.0.0`, tested `2.2.0`) and
  the feature floors (`mcp.roles` → `2.2.0`, npm `@opencode/cli@2.2.0`), keeping the existing
  problem and fix strings.
- `listCredentials()` reads the user's store with `opencode auth export` in a curated environment
  and returns only `{ provider, label, active }` summaries. Secret values never cross the port.
- `listModels()` lists models with `opencode models --standalone` in a throwaway database, after
  importing the scoped stored credentials with `opencode auth import --standalone`. The temporary
  database is always removed and the user's database is never written.

Feature floors live in the adapter descriptor (`adapters/opencode/features.ts`
`OPENCODE_FEATURES`, `opencodeRequirement`). `workspace/sync.ts`, CLI `init`/`update` and
`doctor` ask the active adapter through the registry; the lock key `tools.opencode` and the
existing messages stay unchanged.

## `ask`

`Ask` is `(question, initial?, signal?) => Promise<string | undefined>`; `undefined` means the
prompt could not be answered (no TTY) or the user stopped. The port exposes `AgentRuntime.ask`.
Orchestration prefers its injected `deps.ask` and otherwise calls `runtime.ask`; the opencode
adapter delegates to the injected prompt, and `StubRuntime` answers through its `ask` hook.
Pending records, timeouts, the waiting heartbeat, events, Ctrl-C guidance and `questions.md`
stay in orchestration (`pipeline/clarify.ts`, `pipeline/design.ts`); the adapter never owns that
state.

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

For registry registration, add the descriptor to the registry's adapter map, keyed by its
`kind`. `createRuntime`, `checkRuntimeAvailability` and `runtimeRequirement` look it up by
`config.runtime.kind`. Both composition roots (`packages/core/src/factory.ts` and
`packages/cli/src/commands/pipeline-commands.ts`), workspace sync and `doctor` use the registry
rather than importing an adapter. Only the adapter tree and the registry/composition seam may
import adapter modules; the dependency-boundary test in `test/architecture.test.ts` enforces it.

`runtime.kind` is the config key selecting the adapter. Its schema is `z.enum(["opencode"])` with
default `"opencode"`; a future adapter adds its kind to the enum and the registry, without a
schema-version bump.

## Stub testing (`StubRuntime`)

Use `StubRuntime` from `test/fixtures/scripted-runtime.ts` in tests (`ScriptedRuntime` remains an
alias so existing imports keep working). For stub testing, no opencode and no model are needed;
the stub implements the full port:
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
`.opencode/` and these stay unchanged until a later change generalises them:
- `.opencode/agents`, `.opencode/opencode.jsonc`, `.opencode/skills` and `.opencode/schemas`
  rendering, and the standards templates;
- the guard plugin bundle (`templates/plugin/factory-plugin.txt`, rendered to
  `.opencode/plugins/factory.js`) and opencode policy paths/sandbox exceptions;
- the rendered MCP/skills configuration and opencode session context files.

The opencode adapter owns everything runtime-specific under
`packages/core/src/runtime/adapters/opencode/`: lifecycle and private DB, credential export and
sync, permission rejection, model-id parsing, SSE mapping, availability and listing hooks, and
feature floors.

## Second-adapter checklist

A second adapter must provide the following; use this second-adapter checklist when adding one:
1. **Lifecycle:** `start()` (start its server/process as needed), `stop()`/`close()` and
   idempotency; `checkAvailability()` without starting anything.
2. **Turns:** `open(spec)` creating a session and `prompt(text, signal?)` running a turn and
   returning a `Turn` with text, outcome, per-turn usage and `failureKind`.
3. **Cancellation/interrupt:** aborting the prompt signal or calling `cancel()` interrupts the
   in-flight turn; cancelling an idle session is a no-op; timeouts classify as `timeout`.
4. **Events:** map the runtime's stream/SSE to `SessionActivity` (`step-started`, `tool`,
   `tool-done`, `step-done`, `retry`) and pass it through `onActivity`; do not touch the
   protocol.
5. **Permission/MCP/skill mapping:** apply allow/deny permission rules without blocking headless
   turns, map skills and MCP grants or report the capability `false`.
6. **Model-id parsing:** parse `provider/model#variant` (or its own format) inside the adapter,
   expose the parsed provider as `AgentSession.provider`, and refuse variants with
   `variants: false`.
7. **Listings/doctor hooks:** implement `listModels()` and `listCredentials()` returning summaries
   with no secrets, and `checkAvailability()` with problem/fix messages.
8. **`ask` transport:** expose `ask` or delegate to the injected prompt; leave waiting state in
   orchestration.
9. **Capability flags:** report `mcp`, `skills`, `webSearch`, `variants`, `structuredHandoff`.
10. **Registry registration:** export a `RuntimeAdapterDescriptor`, add it to the registry map and
    add the kind to the `runtime.kind` enum in `packages/core/src/config/schema.ts`.
11. **Version/floor metadata:** return any extra `ToolRequirement` from `requirement(config)` and
    keep any lock key behaviour explicit.
12. **Tests:** add unit tests with `StubRuntime` (scripted edits/handoffs, capability overrides,
    `ask`, cancellation) and keep the dependency-boundary test green.
