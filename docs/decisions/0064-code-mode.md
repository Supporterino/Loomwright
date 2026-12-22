# 0064 — Opt-in opencode Code Mode

## Context

opencode implements Code Mode through the `execute` tool: an agent writes one JavaScript
program that calls tools instead of issuing each tool call separately. Every factory agent
starts from a deny-all baseline over the permission actions, and `execute` is one of them,
so no agent can use Code Mode. Granting `execute` unconditionally would also give the
orchestrator and custom agents without web access the `fetch` capability that opencode
exposes through `execute`. The switch must stay opt-in and preserve the current rendered
agents, pipeline sessions, plugin guard and opencode version floor.

## Decision

1. **`codeMode.enabled` is the switch.** `factory.config.jsonc` accepts an optional strict
   `codeMode` object with a boolean `enabled` field whose default is `false`. Existing
   configs load with `codeMode.enabled` `false`, `schemaVersion` stays `4`, and no migration
   is added.
2. **Built-in roles except the orchestrator.** When enabled, `agentRules` appends
   `{ action: "execute", resource: "*", effect: "allow" }` after the role and tool allows and
   before `alwaysDeny` for the architect, explorer, reviewer, contract-reviewer, tester and
   implementer. The orchestrator never receives it. With the default `false`, every built-in
   rule list is unchanged and denies `execute`.
3. **Custom agents need web access.** `customAgentRules` adds the same allow only when
   `codeMode` is true, `web` is true and the custom agent's phase is not `orchestrator`.
   Custom agents with `web: false`, a disabled switch or the orchestrator phase deny
   `execute`.
4. **Rendered agents and sessions share the flag.** `roleAccess` and `customAgentAccess` pass
   `config.codeMode.enabled` to the rule builders, so rendered agent frontmatter and pipeline
   `SessionSpec.permissions` allow `execute` together and deny it together. Rendered output
   with the default `false` is unchanged.
5. **No floor change.** The base opencode range stays `>= 2.1.2 < 3.0.0` and no
   `OPENCODE_FEATURES` entry is added. The plugin's `tool.execute.before` guard, protected
   path denies and secret denies stay in place.

## Consequences

- Operators can opt in to opencode Code Mode with `codeMode.enabled: true` for safe built-in
  roles and `web: true` custom agents, while the default `false` keeps existing permission
  lists and rendered agents identical.
- The orchestrator and custom agents without web access never receive `execute`, which also
  keeps `fetch` away from them.
- Enabling the switch changes rendered `.opencode/agents/*.md` frontmatter and pipeline
  session permissions. A workspace with the default `false` needs no update.
- A future opencode release that changes `execute` semantics may need a floor entry in
  `OPENCODE_FEATURES` and a new decision record.
