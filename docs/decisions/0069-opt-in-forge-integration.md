# 0069 — Opt-in forge integration

## Context

Every factory action stays local today: `land` merges the `change/<id>` branches into the local
base branches, and in the submodules layout the operator merges the submodule merge requests
upstream, then runs `repoint` to replace the provisional pointer bump. Push blocking has three
layers: the agent environment marker, the `pre-push` hook and the shell guard plus sandbox and
environment scrubbing.

Operators still want a finished change to reach a forge without weakening that guarantee. The
integration must stay off by default, must not store credentials in the workspace and must keep
the existing blocking layers unchanged.

## Decision

1. **`forge.enabled` is the off switch.** `factory.config.jsonc` accepts an optional strict
   `forge` block: `enabled` (default `false`), `provider` (`"github"` only),
   `auth` (`"gh-cli"` or `"env"`, default `"gh-cli"`), `remote` (default `"origin"`),
   `draft` (default `true`), `labels`, `reviewers` and `repos.<name>` overrides (`remote`,
   `draft`, `labels`, `reviewers`, `baseBranch`). Strict objects reject unknown keys, including
   a token field. The block is prefaulted, so existing configs load unchanged and
   `CONFIG_SCHEMA_VERSION` stays `5`. `enabled` is the switch instead of a provider value: it
   reads clearer and leaves `provider` free for a future `"gitlab"` value.
2. **The GitHub client uses REST through an injectable transport.** The base URL defaults to
   `https://api.github.com`, and tests inject a fake transport so no request leaves the machine.
   Owner and repo come from `git remote get-url <remote>` for the HTTPS and SSH forms of a
   github.com URL; GitHub Enterprise hosts are out of scope. With `auth: "gh-cli"` the token
   comes from `gh auth token` once per process; with `auth: "env"` it comes from `GITHUB_TOKEN`.
   A missing token is a precondition error naming the auth mode and the fix. Nothing stores or
   logs the token. Rejected: driving every call through `gh api` (it adds a second contract and
   still needs a token for `env`) and adding an API client dependency.
3. **Pushing is a plain `git push`.** `publish` runs
   `git push <remote> refs/heads/change/<id>:refs/heads/change/<id>`. It passes no `--no-verify`,
   no force flag and no token in the URL. The installed `pre-push` hook stays in place: it
   allows the human push because no agent marker is set, and it still blocks the same push from
   an agent. Rejected: pushing through the Git Data API, which re-implements git and bypasses
   the hook.
4. **`ForgeProvider` is the extension point.** `@loomwright/core/forge` exports
   `ForgeProvider` with `pushBranch`, `openChange`, `getChangeState`, `updateDescription` and
   `listMergedSince`. Only the GitHub module knows the GitHub API; `publish`, `forge sync` and
   `status` use the interface or the state store. A GitLab implementation is a new provider
   module plus a new `forge.provider` value, with no command changed. Only the GitHub provider
   ships in this release.
5. **Forge state lives in `.factory/forge/<id>.json`.** It is a strict version-1 file with the
   change, provider and per-repo remote, branch, base, number, URL, state and draft flag. It
   holds no token and stays out of `factory-records/`. `status`, `forge sync` and `land` read it
   without loading a run, and `land` keeps it in its kept list. Events are additive protocol-v1
   events: `forge.published`, `forge.pr.opened` and `forge.pr.merged`.
6. **The guard layers do not change.** The shell guard keeps blocking `git push`, `gh` and
   `glab`; the sandbox keeps denying the gh config directory; agent, gate and benchmark
   environments keep dropping the forge token variables; and `publish` refuses an agent context
   itself. `templates/plugin/factory-plugin.txt` stays byte-identical.

## Consequences

- The factory stays local by default. A finished change reaches a forge only after
  `forge.enabled` is set and the operator runs `publish` from the human shell.
- `publish` refuses unless the change is `done`, the report exists, the forge is enabled and no
  agent marker is set. Re-runs update the existing pull request instead of duplicating it, and
  draft is creation-time only because GitHub REST cannot un-draft a pull request.
- `forge sync` is the only observer of merge state. `land` refuses while stored pull requests
  are open, and `land --local` bypasses the refusal.
- The provider interface and state file keep commands independent of GitHub, so a GitLab
  provider needs a new module and a config value rather than command changes.
- Enabling the forge changes no rendered agents, plugin bundle or guard behaviour.
