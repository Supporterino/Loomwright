# Forge integration

Loomwright stays local by default. Forge integration adds an opt-in path for a finished change
to leave the machine: it pushes each touched repo's `change/<id>` branch and opens one pull
request per repo. Turning it on changes nothing for agents: the agent push block stays in
place.

## Enable the forge

1. Open `factory.config.jsonc`.
2. Set `"forge": { "enabled": true }`.
3. Set `forge.provider` to `"github"` (the only provider in this release) and `forge.auth` to
   `"gh-cli"` or `"env"`.
4. Run `loomwright doctor` to check the config.

`forge.enabled` defaults to `false`, so an existing config keeps the local-only behaviour.
The block is strict: unknown keys, including a token field, fail validation. The config
format does not change, and `CONFIG_SCHEMA_VERSION` stays `5`. Never put a token in
`factory.config.jsonc`.

| Key                  | Default    | Meaning                                                                                                            |
| -------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------ |
| `forge.enabled`      | `false`    | Opt-in switch. Off keeps the factory local.                                                                        |
| `forge.provider`     | `"github"` | Forge provider. `"github"` is the only value in this release.                                                      |
| `forge.auth`         | `"gh-cli"` | Token source: `"gh-cli"` or `"env"`.                                                                               |
| `forge.remote`       | `"origin"` | Git remote to push to and to read the GitHub URL from.                                                             |
| `forge.draft`        | `true`     | Open pull requests as drafts.                                                                                      |
| `forge.labels`       | `[]`       | Labels to add when a pull request is created.                                                                      |
| `forge.reviewers`    | `[]`       | Reviewers to request when a pull request is created.                                                               |
| `forge.repos.<name>` | `{}`       | Per-repo overrides: `remote`, `draft`, `labels`, `reviewers` and `baseBranch`. Unset fields inherit the top level. |

## Remotes

The forge parses `owner/repo` from the repo's remote URL with `git remote get-url <remote>`.
It accepts the HTTPS form `https://github.com/<owner>/<repo>.git` and the SSH forms
`git@github.com:<owner>/<repo>.git` and `ssh://git@github.com/<owner>/<repo>.git`.

A remote on another host, such as GitHub Enterprise, is out of scope. It fails with a
precondition error that names the host.

## Authentication

`forge.auth` selects how Loomwright gets the GitHub token:
- `gh-cli` (default): Loomwright runs `gh auth token` once per process and caches the token in
  memory.
- `env`: Loomwright reads `GITHUB_TOKEN`.

The token stays in memory for the process. Loomwright stores it nowhere and logs it nowhere;
it never appears in stdout, stderr, the state file, events or errors. A missing `gh`, a
failing `gh auth token` or an unset `GITHUB_TOKEN` is a precondition error that names the
auth mode and the fix.

The GitHub client calls the REST API at `https://api.github.com` through an injectable
transport, so tests never leave the machine.

## Publish a change

```
loomwright publish <change-id> [--dry-run] [--no-draft] [--json]
```

`publish` refuses with exit 4 unless `forge.enabled` is `true`, the change is `done`, the
final report exists, no stored pull request is already merged, and neither `LOOMWRIGHT_AGENT`
nor `AI_FACTORY_AGENT` is set. A refused publish pushes and opens nothing.

A successful publish does this:
1. Push each touched repo's `change/<id>` to the repo's forge remote with a plain `git push`.
   The push passes no bypass flag, so the installed pre-push hook stays in charge.
2. Open one pull request per repo in dependency order: the `contracts` graph orders provider
   repos before their consumers, and the AI repo opens last. A contract cycle falls back to
   config repo order with the AI repo last.
3. Use the final report as the body, followed by one invisible link footer
   `<!-- loomwright-forge: ... -->`. A second pass cross-links the sibling pull requests in
   every footer.
4. Write `.factory/forge/<id>.json` with each repo's remote, branch, base, number, URL, state
   and draft flag.

The PR title is the report's first H1 without `# `, or the change id when the report has
none. `forge.draft` defaults to `true`; `--no-draft` opens a ready pull request. Draft is a
creation-time property: GitHub REST cannot turn a draft ready, so a re-run with a different
draft setting reports that the existing pull request keeps its state.

Re-running `publish` updates the existing pull request instead of opening a second one. When
the title, body and sibling links are unchanged, it reports the pull requests as up to date
and calls nothing. A stored pull request that is already merged makes `publish` refuse;
run `loomwright forge sync <id>` or `repoint` instead.

`--dry-run` prints every branch push and every pull request it would create or update. It
pushes nothing, calls the API, writes no state and emits no `forge.*` event. `--json` prints
the outcome as one JSON object.

## Sync pull request state

```
loomwright forge sync <change-id> [--no-repoint] [--json]
```

`forge sync` refreshes every stored pull request's state from the provider and rewrites
`.factory/forge/<id>.json`. It prints each repo's number, state and link, and appends one
`forge.pr.merged` event for each pull request newly seen merged.

In the submodules layout, when every submodule pull request is merged and a provisional
pointer bump exists, it runs `repoint`, fetching each repo from its own forge remote
(stored on its pull request, with `forge.repos.<name>.remote` as the fallback).
`--no-repoint` reports the state only and commits nothing. The command exits 0 only when every stored pull request is
merged; otherwise it exits 4. With no forge state it exits 4 and names
`loomwright publish <id>`.

## Land and the forge

When `forge.enabled` is true and `.factory/forge/<id>.json` records a pull request that is not
merged, `loomwright land <id>` refuses with exit 4 and names `loomwright forge sync <id>`.
`land` reads the stored state only and makes no network call. `loomwright land --local`
bypasses the refusal and lands locally anyway. `land` keeps `.factory/forge/<id>.json` in its
kept list.

`repoint` replaces the provisional submodule pointer bump after the submodule pull requests
merge upstream. `loomwright forge sync <id>` runs `repoint`, fetching each repo from its own
forge remote, once every submodule pull request is merged; a direct
`loomwright repoint <id>` uses `origin`.

## The agent push block stays

Agents still cannot push or open pull requests, with or without `forge.enabled`. The agent
push block has these layers:
- the shell guard blocks `git push`, `gh` and `glab`;
- the sandbox denies `~/.config/gh`;
- agent, gate and benchmark environments drop `GH_TOKEN`, `GITHUB_TOKEN`, `GITLAB_TOKEN`,
  `GL_TOKEN` and `BITBUCKET_TOKEN`;
- the pre-push hook blocks pushes while an agent marker is set;
- `publish` refuses an agent context itself, outside the sandbox.

The guard rules do not change; the plugin bundle is rebuilt only to carry the new config schema
and matches a fresh build.

## Add another forge provider

`@loomwright/core/forge` exports the `ForgeProvider` interface. Only the GitHub module knows
the GitHub API; `publish`, `forge sync` and `status` use the interface or the state file.

A provider implements these methods:
- `pushBranch` — push `branch` to `remote` with a plain `git push`;
- `openChange` — create one pull request for `branch`, or return the existing one;
- `getChangeState` — read a stored pull request's state (`open`, `merged` or `closed`);
- `updateDescription` — update an existing pull request's title and body;
- `listMergedSince` — list pull requests merged at or after a timestamp.

A GitLab implementation is a new provider module plus a new `forge.provider` value; no
command changes. The `forge.provider` enum rejects `"gitlab"` until that module exists.

## Files and events

`publish` writes `.factory/forge/<id>.json`. The file is version 1, uses a strict schema and
holds only the change, provider and per-repo pull request fields. It holds no token, and
`land` keeps it.

`publish` and `forge sync` append the additive `forge.published`, `forge.pr.opened` and
`forge.pr.merged` events to the change's event log. See [events](events.md).
