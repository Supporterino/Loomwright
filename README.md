<p align="center">
  <img src="brand/icons/mark-on-light-512.png" alt="Loomwright mark" width="128" height="128">
</p>

# Loomwright

**Spec in. Woven software out.**

Renamed from ai-factory. The package is `@loomwright/cli` and the binary is `loomwright`; the
old `ai-factory` binary still works as a deprecated alias (see [docs/deprecations.md](docs/deprecations.md)). See [brand/BRAND.md](brand/BRAND.md)
for the mark, colour and voice.

[![CI](https://github.com/Supporterino/Loomwright/actions/workflows/ci.yml/badge.svg)](https://github.com/Supporterino/Loomwright/actions/workflows/ci.yml)

Loomwright is a repo-local AI software factory. You describe a change; the factory writes an [OpenSpec](https://github.com/Fission-AI/OpenSpec) spec, waits for your approval, then has [opencode](https://opencode.ai) agents implement, test and review it across your repos, guided by one [Graphify](https://pypi.org/project/graphifyy/) knowledge graph of the workspace.
- **One human gate:** the spec approval. Everything after it runs on its own, and pauses with a report when it cannot finish.
- **Local commits only by default.** Nothing is pushed and no merge request is opened unless you opt in with `forge.enabled`. You review the `change/<id>` branches and push them yourself. When a change is done, `loomwright land <id>` merges it into the local base branches and cleans up. Opt-in forge integration pushes a finished change and opens one pull request per repo; see [docs/forge.md](docs/forge.md).
- **Two layouts:** a single repo, or an "AI repo" that holds your code repos as git submodules.
- **Language profiles** (stackable per repo): TypeScript/JavaScript, React, Python, Go, Rust, Swift, Helm, Tauri v2.
- **Opt-in Code Mode:** opencode Code Mode (the `execute` tool) is off by default; set `codeMode.enabled` to `true` in `factory.config.jsonc` (default `false`) to allow it for safe built-in roles and `web: true` custom agents. See the [configuration guide](docs/guide/configuration.md).
- **OS sandbox:** agent shells and gates run under macOS `sandbox-exec`, Linux `bubblewrap` (`bwrap`) or opt-in Docker/Podman containers. `security.sandbox`, `security.network` and `security.container.image` in `factory.config.jsonc` select the backend, network policy and image; see the [configuration guide](docs/guide/configuration.md).
- **Token and cost budgets:** `tokens.mode` (`"report"`, `"warn"` or `"enforce"`), `tokens.budgets` (`change`, `task` and `quick` caps, with `tokens.budgets.warnAt` default `0.8`), `tokens.prices` per-model USD overrides, `--max-cost <usd>` on `run`/`quick`, and `--raise-budget <tokens|cost>` on `resume`. Exceeding a cap in enforce mode pauses the change with reason `budget`, writes `.factory/reports/<id>-paused.md` and exits with exit code 6 (a budget pause). `status`, `usage` and the TUI show spend, cap, percentage, the warning marker and the pause reason, and the stream emits `budget.warning`, `budget.exceeded` and `budget.raised`. See the [configuration guide](docs/guide/configuration.md#token-and-cost-budgets) and [ADR 0067](docs/decisions/0067-token-cost-budgets.md).

Documentation site: <https://supporterino.github.io/Loomwright/>.

## Quickstart

Requirements and tool versions live in the [user guide](docs/guide/index.md).

```bash
bunx @loomwright/cli init
```

`npx @loomwright/cli init` works too. The package is `@loomwright/cli`; its command is `loomwright`, so after `npm install --global @loomwright/cli` you run `loomwright init`. The old `ai-factory` binary still works as a deprecated alias.

Check the setup:

```bash
loomwright doctor
```

Upgrade or revert the CLI:

```bash
bunx @loomwright/cli@<new> update
bunx @loomwright/cli@<new> rollback
```

## Documentation

| Resource      | Link                                         |
| ------------- | -------------------------------------------- |
| User guide    | [docs/guide/index.md](docs/guide/index.md)   |
| CLI reference | [docs/cli.md](docs/cli.md)                   |
| Forge         | [docs/forge.md](docs/forge.md)               |
| Architecture  | [docs/architecture.md](docs/architecture.md) |
| Decisions     | [docs/decisions/](docs/decisions/)           |
| Changelog     | [CHANGELOG.md](CHANGELOG.md)                 |
