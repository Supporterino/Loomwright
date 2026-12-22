# Design — add-opt-in-code-mode

## Context

opencode enables Code Mode when the `execute` tool is allowed. Loomwright starts every agent rule list with a deny-all baseline over `ACTIONS` (which includes `execute`) and ends with `alwaysDeny`, so no factory agent can use Code Mode today. The new switch must be opt-in, default off, and must keep the existing deny-all baseline, protected paths, secret denies and the plugin `tool.execute.before` guard intact. In opencode, `execute` also exposes `fetch`, so the orchestrator and custom agents without web access must never receive it.

## Decisions

- **Config shape.** Add a top-level strict `codeMode: { enabled: boolean }` object via `CodeModeConfig.prefault({})`, matching `security` and `runtime` defaults. Keep `CONFIG_SCHEMA_VERSION` at `4` and add no migration: existing configs load with `enabled: false` and no validator changes. `renderInitialConfig` emits `"codeMode": { "enabled": false }` with a short comment; the editor schema is generated from zod and needs no hand edit. Rejected: a per-agent flag or a flat top-level boolean (more surface for one switch); bumping `schemaVersion` (unnecessary for an additive default).
- **Permission placement.** Add optional `codeMode` to `AgentRuleOptions` and the custom-agent options. `agentRules` adds `{ action: "execute", resource: "*", effect: "allow" }` after the role allows and optional tool allows and before `alwaysDeny`, and only when `role !== "orchestrator"`. `customAgentRules` adds it before `alwaysDeny` only when `codeMode === true && web === true && phase !== "orchestrator"`. Disabled or omitted leaves the rule arrays byte-for-byte identical. Rejected: putting the allow in `alwaysDeny` (it must not re-open denied paths) or granting it unconditionally for custom agents (would leak `fetch`).
- **Custom orchestrator phase.** The request says custom agents get `execute` only when `web: true` and never grants the orchestrator. We treat a custom agent whose `phase` is `orchestrator` as an orchestrator and deny `execute` even with `web: true`; other `web: true` custom agents receive it. Recorded as an assumption under Risks.
- **Access seam.** `roleAccess(config, …)` already receives the config and passes `config.codeMode.enabled` to `agentRules`. `customAgentAccess` gains a `codeMode` argument (default `false`) and both `renderCustomAgent` and pipeline `requestFields` pass `config.codeMode.enabled`. Rendered `.opencode/agents/*.md` frontmatter and `SessionSpec.permissions` therefore stay aligned. Rejected: duplicating the config lookup inside the pipeline.
- **opencode floor.** `execute` is already in `ACTIONS` and the base range stays `>= 2.1.2 < 3.0.0`. No newer minor is known to be required, so `OPENCODE_FEATURES` and `opencodeRequirement` stay unchanged; if real testing later shows a floor, ADR-0045's registry is the place to add it.
- **Docs and release.** Document `codeMode.enabled` (default `false`) in `docs/guide/configuration.md`, `packages/cli/README.md` and `README.md`; add ADR `docs/decisions/0064-code-mode.md` and its `docs/decisions/README.md` row; add a minor changeset for `@loomwright/cli`. Extend `test/docs.test.ts`'s config key list and add ADR/changeset assertions. No contract changes.

## Risks

- A custom agent with `phase: "orchestrator"` and `web: true` is denied `execute` by this design; if the product wants Code Mode for custom orchestrators, the spec must change deliberately.
- Real opencode E2E is opt-in and not part of this change; the base floor stays `2.1.2` on the assumption that `execute` exists there.
- `.opencode/` and `factory.config.jsonc` are factory-managed. After landing, a human must run `bun run build` plus `loomwright update` on the base branch to regenerate the workspace's `.opencode/agents/*.md`; do not hand-edit them here.
- Existing docs tests and snapshot fixtures must not be weakened; default `codeMode.enabled: false` keeps existing rendered agent content unchanged. Tests are added to existing unit suites so no `test/timings.json` refresh is needed.
