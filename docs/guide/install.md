# Install Loomwright

## Requirements

Loomwright runs on macOS or Linux. You need Node.js 20 or later, or Bun 1.3 or later. You also need these tools on `PATH`:

| Tool     | Version                                         | Install                                           |
| -------- | ----------------------------------------------- | ------------------------------------------------- |
| git      | 2.31 or later                                   | Xcode CLT or your package manager                 |
| opencode | 2.x, 2.1.2 or later and earlier than 3.0.0      | `npm install --global @opencode/cli@2.2.0`        |
| OpenSpec | 1.x-2.x, 1.10.0 or later and earlier than 3.0.0 | `npm install --global @fission-ai/openspec@2.2.0` |
| Graphify | 0.9.x, 0.9.93 or later                          | `uv tool install graphifyy==0.9.93`               |

On Linux, install `bubblewrap` to use the default sandbox backend (`apt install bubblewrap`, `dnf install bubblewrap`, or your package manager). If you select the `"docker"` or `"podman"` container backend, its image (`security.container.image`) must contain the repository toolchains; the factory does not build images. Run `bun run image:build` in a checkout or clone of the Loomwright source repository (not a workspace repository) to build the default `loomwright/toolchains:latest` image; the published package does not ship the script or `docker/toolchains/`. The backend never builds or pulls images and runs the image with `--pull=never`.

You also need credentials for the model providers you configure. Export them (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, …), or store them with `opencode auth login`.

## Install

1. Install the required tools and put them on `PATH`.
2. If you use Bun, run `bunx @loomwright/cli init` in the workspace root.
3. If you use npm, run `npx @loomwright/cli init` in the workspace root.
4. Edit `factory.config.jsonc` for your workspace.
5. Install the command globally: run `npm install --global @loomwright/cli`.
6. Run `loomwright doctor` to check the setup.
7. Run `loomwright completion --install` to install shell completion.

After a global install with `npm install --global @loomwright/cli`, the command is `loomwright init`.

`init` is idempotent. It detects the layout, languages and contracts, writes `factory.config.jsonc`, renders the managed files into `.opencode/`, installs the `pre-push` hooks, builds the graph, writes `factory.lock.json` and commits the result as `chore(factory): init vX.Y.Z`. On a first install, it archives replaced custom agents, commands and skills under `.factory/legacy/<timestamp>/`. Run `loomwright init --plan` to show the plan without writing.

`loomwright doctor` is a read-only check. It prints the resolved gate command for each repo. It flags missing toolchains, unreachable models, missing hooks and uninitialised submodules.

`loomwright completion` prints a completion script for bash, zsh or fish. Run `loomwright completion zsh` to print the script. Run `loomwright completion zsh --install` to add a marked block to `~/.zshrc`. Run `loomwright completion --install` to detect the shell from `$SHELL`.

For every flag, see the [CLI reference](../cli.md), the [`init` section](../cli.md#init), the [`doctor` section](../cli.md#doctor) and the [`completion` section](../cli.md#completion).

## Adopt an existing OpenSpec workspace

`init` leaves `openspec/changes/` untouched. Pending changes stay alone, and the CLI prints a note. Take over a change when you want the factory to finish it.
1. Run `loomwright adopt <id> --dry-run` to show what would happen.
2. Run `loomwright adopt <id>` to register one change, or run `loomwright adopt --all` to register every pending change.
3. If all tasks in a change are checked, run `openspec archive <id>`. The factory leaves that change alone.
4. If a change lacks per-task metadata, run `loomwright adopt <id> --normalize`.
5. If a change is partially implemented, commit the work on the base branch, then run `loomwright adopt <id> --preserve-progress`.

Adoption registers the change in `.factory/runs/` and validates it. It writes no git state and starts no model. `loomwright approve <id>` creates the `change/<id>` branch later.

`--normalize` runs one architect session to add the `repo`, `deps` and `touches` metadata. It preserves the existing intent, task ids and checked state. It spends tokens and requires a clean AI repo, committed change files, the base branch and no active change.

`--preserve-progress` trusts the checked tasks. The factory keeps them merged at approval and continues with the remaining tasks.

For the full flag list, see the [`adopt` section](../cli.md#adopt).
