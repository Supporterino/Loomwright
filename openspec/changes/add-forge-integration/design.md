# Design: add-forge-integration

## Context

Today every factory action is local. `land` merges the `change/<id>` branches into the local base branches and deletes them; in the submodules layout `close` commits provisional pointer bumps and `repoint` replaces them after the human merges the MRs upstream. Push blocking has three layers (ADR-0003): the agent environment (`agentGitEnv` + `LOOMWRIGHT_AGENT`), the `pre-push` hook (`packages/core/src/git/hooks.ts::PRE_PUSH_HOOK`, which rejects only when an agent marker is set), and the shell guard (`packages/core/src/policy/shell.ts` blocks `git push`, `gh`, `glab`) plus the sandbox denying the gh config directory and `FORGE_TOKENS` scrubbed from agent environments. This change adds an opt-in path for a finished change to leave the machine without touching any of those layers.

## Decisions

### D1 — Config block: `forge.enabled` + strict defaults (ADR-0069)

`forge` is a `z.strictObject` `prefault({})` on `FactoryConfigBase`, so existing configs load unchanged with `enabled: false` and `CONFIG_SCHEMA_VERSION` stays `5`. Fields: `enabled`, `provider` (`z.enum(["github"])`), `auth` (`"gh-cli" | "env"`, default `gh-cli`), `remote` (default `origin`), `draft` (default `true`), `labels`, `reviewers`, and `repos.<name>` overrides (`remote`, `draft`, `labels`, `reviewers`, `baseBranch`). Strict objects reject a `token` key. Rejected: `provider: "none"` as the off switch (a separate `enabled` reads clearer and leaves `provider` free for `"gitlab"` later); bumping the config schema version (no rewrite is needed for a prefaulted block). The rendered template/schema comes from `packages/core/src/config/render.ts`; `.opencode/` and `factory.config.jsonc` in this repo are regenerated with `loomwright update` outside the change tasks.

### D2 — API through REST `fetch`, not `gh api`

The GitHub client calls `https://api.github.com` via an injectable transport (default `globalThis.fetch`), so tests use a local fake HTTP server or fixtures and never the real API. `gh` is only consulted for `auth: "gh-cli"` (`gh auth token`, cached in memory for the process); `auth: "env"` reads `GITHUB_TOKEN`. Rejected: driving everything through `gh api` (env auth would still need `gh` or a token anyway; parsing gh's JSON output and exit codes adds a second contract, and `gh` need not be installed); adding an Octokit-style dependency (a few endpoints need no dependency and the repo keeps its dependency surface small). Owner/repo come from the repo's remote URL (`git remote get-url <remote>`, HTTPS and SSH forms). GitHub Enterprise / custom API hosts are out of scope; the base URL is a client option, not a config key.

### D3 — Pushing is a plain `git push`, never the API

`pushBranch` runs `git push <remote> refs/heads/change/<id>:refs/heads/change/<id>` from the human environment. No `--no-verify`, no force, no token in the URL. This is what satisfies requirement 6: the installed pre-push hook allows the push because neither `LOOMWRIGHT_AGENT` nor `AI_FACTORY_AGENT` is set in the human shell, and it still blocks the same push from an agent. Rejected: pushing through the Git Data API (re-implements git, bypasses the hook and proves nothing about it); `GIT_ASKPASS` with the token (the token could reach process args, logs or the remote config).

### D4 — State lives in `.factory/forge/<id>.json`

Publish writes a versioned state file per change (provider, per repo: remote, branch, base, number, url, state, draft). `status`, `forge sync` and `land` read it without loading a run, and it survives `land` cleanup because the record outlives the local branches — so `land` lists it under `kept`. Because `land` deletes `.factory/runs/<id>.json`, `status` enumerates the forge files themselves rather than only the run entries: each `.factory/forge/<id>.json` becomes either the `forge` field of its run entry or, when the run record is gone, a published entry of its own. Text output prints that entry (one line per PR), `status <id>` prints it instead of "no change", and `status --json` carries it in an additive optional top-level `published` list beside the per-run `forge` field, leaving the existing top-level keys untouched; an unreadable or unknown-version forge file is reported as corrupt state, not fatal. Rejected: a field on `RunState` (land deletes run state, and status must show PRs for landed or cleaned changes; it would also couple an optional feature to the run schema); showing PRs only while run state exists (the kept record would be invisible after land, defeating the reason to keep it).

### D5 — PR identity, body and idempotency

A PR is identified by head branch `change/<id>` on its repo (`GET /repos/{o}/{r}/pulls?head={o}:{branch}&state=all`); if one exists, `updateDescription` is called only when the title or body changed, and no second PR is created. The body is the final report verbatim plus one HTML-comment footer `<!-- loomwright-forge: {"change","repo","siblings"} -->` (invisible when rendered, parseable by the next run and by a future web UI). Cross-links are a second pass after all PRs exist. Draft is a creation-time property: GitHub's REST edit cannot turn a draft ready (that needs GraphQL), so a re-run with `--no-draft` reports that the existing PR stays draft rather than duplicating it. A stored merged PR makes `publish` refuse — the change has landed remotely; `forge sync`/`repoint` are the right tools.

### D6 — Order: contracts graph, AI repo last

`reposFor` already returns touched repos with the AI repo last. `publish` topologically sorts the touched repos by `config.contracts` (provider before each consumer), tie-breaking on config order, and always places the AI repo last; a contract cycle falls back to config order with the AI repo last. Rejected: task-DAG order from run state (tasks interleave across repos; the contract graph is the durable statement of who depends on whom). The Go (provider) → React (consumer, itself provider) → Helm (consumer) fixture in the tests covers the multi-hop chain.

### D7 — `forge sync` is the only observer of merge state

There are no webhooks, so `forge sync <id>` is the one place that learns a PR merged: it calls `getChangeState` per stored PR, rewrites the state file, emits `forge.pr.merged` once per newly merged PR, and when every submodule PR is merged (submodules layout, provisional bump present) runs the existing `repoint`. `repoint` currently hardcodes `origin` (fetch and upstream ref); it gains an optional remote argument defaulting to `origin`, passed by sync from the forge config. Exit code 0 only when every stored PR is merged, else 4 (mirrors `repoint`'s exit 4 for pending pointers). `--no-repoint` reports only. Rejected: re-implementing pointer discovery in the forge module.

### D8 — `land` checks stored state, not the network

With `forge.enabled`, `landChange` refuses (exit 4) when the stored state has a PR that is not `merged`, suggesting `loomwright forge sync <id>` or `--local`. It never fetches or calls the API, so land stays offline and deterministic; the operator refreshes state with `forge sync` first. `--local` is a `land` flag threaded through `LandOptions`; the check runs before the dry-run branch, so `--dry-run` reports the same refusal.

### D9 — Events are additive protocol-v1 events, emitted standalone

New types: `forge.published`, `forge.pr.opened`, `forge.pr.merged` (payloads in the `typed-event-stream` delta). `PROTOCOL_VERSION` stays `1`; `KNOWN_TYPES` in `packages/protocol/src/snapshot.ts`, the TUI fold and `docs/events.md` are updated together. `publish` and `forge sync` run without a driver, so they emit through `packages/core/src/events/standalone.ts::openStandaloneEvents` (JSONL only, no terminal sink) exactly as other control writes do; redaction stays central in the emitter. Dry-run emits nothing; a re-publish that only updates emits no new `forge.pr.opened`.

### D10 — TUI reads the status document only

`StatusDocument.runs[]` gains an optional `forge` field (`provider`, repos with number, state, url) filled from `.factory/forge/<id>.json` in `Factory.status`, and `StatusDocument` gains an additive optional top-level `published` list (`id`, `provider`, repos) for forge state whose run record is gone; the run view renders one PR line per repo from the run entry only and ignores `published`. `p` is a new `Intent` (`publish`), a new `LaunchAction` (`{ kind: "publish", id }` → `["publish", id]`) and follows the existing confirm + detached-child pattern of `land`. The TUI still never reads `.factory/forge/` or value-imports a forge module.

### D11 — Guard proof, no policy change

No file under `packages/core/src/policy/` or `packages/core/src/plugin/` changes, so `templates/plugin/factory-plugin.txt` must stay byte-identical (`test/plugin.test.ts` enforces it). A new `packages/core/test/forge-guard.test.ts` proves the hook allows the human push and blocks agent pushes, and that the guard, sandbox deny-list and `agentProcessEnv`/`scrubList` are unchanged with `forge.enabled: true`. `publish` also refuses agent contexts itself, so the guarantee does not depend on the guard being reachable.

### D12 — Docs, ADR and changeset

ADR `docs/decisions/0069-opt-in-forge-integration.md` plus a row in `docs/decisions/README.md` records D1–D3 and the extension point. New `docs/forge.md` (linked from `docs/index.md`), updates to `README.md` (local-only stays the default; opt-in forge), `docs/cli.md` (`publish`, `forge sync`, `land --local`), `docs/guide/configuration.md` (`forge` block table row), `docs/tui.md` (`p` key, PR lines), `docs/events.md` (forge family + additive checklist), and a minor changeset `.changeset/add-forge-integration.md`.

## Contract changes

- `factory.config.jsonc`: new optional `forge` block (rendered template and `.opencode/schemas/factory.config.schema.json` regenerated by render/`loomwright update`; no schema version bump).
- Run events: three additive types in `packages/protocol` (no `PROTOCOL_VERSION` bump).
- `StatusDocument`: additive optional `forge` field on run entries and additive optional top-level `published` list for forge state whose run record is gone; existing top-level keys unchanged.
- `LandOutcome`/`LandOptions`: `--local` option; forge state listed in `kept`.
- CLI: `publish <id> [--dry-run] [--no-draft] [--json]`, `forge sync <id> [--no-repoint] [--json]`, `land --local`.
- New internal state file `.factory/forge/<id>.json` (version 1, strict schema).

## Risks

- Assumption: the off switch is `forge.enabled: false` (not a `provider: "none"` value). If the operator prefers provider-as-switch, only the schema default changes.
- Assumption: `auth` defaults to `gh-cli`; `env` is the explicit alternative.
- Assumption: draft is creation-time only (GitHub REST cannot un-draft); documented in `docs/forge.md`.
- Assumption: `forge sync` exits 4 until every stored PR, including the AI repo PR, is merged.
- `status --json` gains one additive optional top-level `published` list for forge state whose run record is gone; consumers that assert the exact key set must allow that optional key, and it is omitted when no such state exists.
- Owner/repo parsing supports the standard GitHub HTTPS and SSH remote URLs; GitHub Enterprise hosts are out of scope and fail with a clear precondition error.
- `repoint`'s remote parameter defaults to `origin`, so existing `loomwright repoint` behaviour is unchanged; the hardcoded `origin` in `pointers.ts` was the only blocker.
- The repository's own `.opencode/schemas/factory.config.schema.json` and `factory.config.jsonc` are rendered files: after merge, a human runs `bun run build` and `loomwright update` on the base branch (dogfooding rule); no task edits them.
- GitLab is an interface and a documented extension point only; the `forge.provider` enum rejects `"gitlab"` until an implementation exists.
