# forge-integration Specification

## Purpose

TBD - created by archiving change add-forge-integration. Update Purpose after archive.

## Requirements

### Requirement: Forge configuration is opt-in and strict

`factory.config.jsonc` SHALL accept an optional `forge` block: `enabled` (default `false`), `provider` (`"github"` only), `auth` (`"gh-cli"` or `"env"`, default `"gh-cli"`), `remote` (default `"origin"`), `draft` (default `true`), `labels`, `reviewers`, and `repos.<name>` overrides with `remote`, `draft`, `labels`, `reviewers` and `baseBranch`. Unknown keys, including a token field, MUST fail validation. A config without the block MUST keep loading; `CONFIG_SCHEMA_VERSION` stays `5`.

#### Scenario: The default keeps the forge off
- **WHEN** a config has no `forge` block and `loadConfig` runs
- **THEN** `config.forge` has `enabled: false`, `provider: "github"`, `auth: "gh-cli"`, `remote: "origin"`, `draft: true` and empty `labels` and `reviewers`

#### Scenario: Per-repo overrides inherit the top level
- **WHEN** `forge.enabled` is true and `forge.repos.server` sets `remote: "upstream"`, `baseBranch: "develop"`, `draft: false`, `labels: ["api"]` and `reviewers: ["alice"]` while `forge.repos.web` sets nothing
- **THEN** `server` resolves all five overrides and `web` inherits remote `origin`, draft `true` and the top-level labels and reviewers

#### Scenario: An unimplemented provider is rejected
- **WHEN** the config sets `forge.provider` to `"gitlab"`
- **THEN** loading fails with exit code 3 and names `provider`

#### Scenario: A token field is rejected
- **WHEN** the `forge` block contains `"token": "ghp_x"`
- **THEN** loading fails and names the unknown key

#### Scenario: The rendered config shows the new block
- **WHEN** a workspace is initialised or updated
- **THEN** the rendered `factory.config.jsonc` contains a commented `forge` block with `"enabled": false`, and the rendered `.opencode/schemas/factory.config.schema.json` includes `forge`

### Requirement: A provider interface separates forging from commands

`@loomwright/core/forge` SHALL export a `ForgeProvider` interface with `pushBranch`, `openChange`, `getChangeState`, `updateDescription` and `listMergedSince`. Only the GitHub module SHALL know the GitHub API; `publish`, `forge sync` and `status` MUST use the interface or the state store. A new provider MUST be one new module plus a new `forge.provider` value, with no command changed.

#### Scenario: The GitHub provider satisfies the interface
- **WHEN** the shared provider conformance checks run against the GitHub provider with a fake transport
- **THEN** `pushBranch`, `openChange`, `getChangeState`, `updateDescription` and `listMergedSince` are present and behave as specified

#### Scenario: Commands do not import the client
- **WHEN** every file in `packages/cli/src` and `packages/tui/src`, plus every forge module other than `github.ts` and the `index.ts` wiring seam, is scanned for imports
- **THEN** none imports the GitHub client or an `api.github.com` URL

#### Scenario: The extension point is documented
- **WHEN** `docs/forge.md` is read
- **THEN** it names the `ForgeProvider` methods and says a GitLab implementation is a new provider module plus a new `forge.provider` value

#### Scenario: Only the GitHub provider ships
- **WHEN** the forge modules are listed
- **THEN** the GitHub client is the only provider implementation and no GitLab module exists

### Requirement: GitHub auth never stores or leaks tokens

The GitHub client SHALL call the REST API through an injectable transport whose base URL defaults to `https://api.github.com`. With `auth: "gh-cli"` it MUST read the token from `gh auth token` once per process; with `auth: "env"` from `GITHUB_TOKEN`. A missing `gh` binary, a failing `gh auth token` or an unset token SHALL be a precondition error naming the auth mode and the fix. The token MUST NOT appear in stdout, stderr, the state file, events or errors.

#### Scenario: gh-cli resolves the token from gh
- **WHEN** `auth` is `gh-cli` and the test stub `gh auth token` prints `gho_test`
- **THEN** each request to the fake GitHub server carries `Authorization: Bearer gho_test`

#### Scenario: env mode without a token
- **WHEN** `auth` is `env` and `GITHUB_TOKEN` is unset
- **THEN** `publish` exits 4, names `GITHUB_TOKEN` and the `forge.auth` setting, and makes no request

#### Scenario: A 401 does not leak the token
- **WHEN** the fake server rejects a request with 401
- **THEN** stderr, `.factory/forge/<id>.json` and the event log contain no token string

#### Scenario: Tests never reach the real API
- **WHEN** the forge tests run
- **THEN** every client is built with a fake-server or recorded-fixture transport and no request leaves `127.0.0.1`

### Requirement: Publish refuses unsafe contexts

`loomwright publish <id> [--dry-run] [--no-draft] [--json]` SHALL be registered in the command table, help and completion. It MUST refuse with exit 4 unless `forge.enabled` is true, the change is `done`, and neither `LOOMWRIGHT_AGENT` nor `AI_FACTORY_AGENT` is set. `--dry-run` SHALL print every branch push and every PR it would create or update without pushing, calling the API or writing state.

#### Scenario: An agent context is refused
- **WHEN** `LOOMWRIGHT_AGENT=1` and `loomwright publish h1` runs
- **THEN** the command exits 4, the message says publish runs from the human shell, and no push or API call is made

#### Scenario: The deprecated marker is refused too
- **WHEN** `AI_FACTORY_AGENT=1` and `loomwright publish h1` runs
- **THEN** the command exits 4 and nothing is pushed or opened

#### Scenario: A change that is not done
- **WHEN** `h1` is in phase `implementing` and `loomwright publish h1` runs
- **THEN** the command exits 4 and names the phase

#### Scenario: The forge is disabled
- **WHEN** `forge.enabled` is false and `loomwright publish h1` runs
- **THEN** the command exits 4 and names `forge.enabled`

#### Scenario: The missing report is refused before any push
- **WHEN** `.factory/reports/h1.md` does not exist and `loomwright publish h1` runs
- **THEN** the command exits 4, names the report path, and nothing is pushed or opened

#### Scenario: Dry run prints the plan
- **WHEN** `loomwright publish h1 --dry-run` runs on a done, unpublished change
- **THEN** stdout lists each repo, its remote, `change/h1` and `create PR` or `update PR`, the exit code is 0, no local or remote ref changes and no `forge.*` event is written

#### Scenario: Help and completion list publish
- **WHEN** `loomwright --help`, `loomwright publish --help` and shell completion run
- **THEN** `publish` is listed and completed, and the help documents `--dry-run`, `--no-draft` and `--json`

### Requirement: Publish pushes branches and opens one PR per repo

For each touched repo, `publish` SHALL push with `git push <remote> refs/heads/change/<id>:refs/heads/change/<id>` using the repo's configured remote, then open one PR against the repo's `baseBranch` override or `defaultBranch`. `draft` defaults to `true`; `--no-draft` creates a ready PR. Configured labels and reviewers SHALL be requested. The first failed push MUST stop the command with exit 4 naming the repo, with no PR opened.

#### Scenario: A single-repo publish
- **WHEN** a done change in the single layout is published with `forge.labels: ["factory"]` and `forge.reviewers: ["alice"]`
- **THEN** `origin` receives `change/h1`, and one draft PR is opened against `main` with label `factory` and reviewer `alice`

#### Scenario: `--no-draft` creates a ready PR
- **WHEN** `loomwright publish h1 --no-draft` runs
- **THEN** `openChange` is called with `draft: false`

#### Scenario: A per-repo remote and base are used
- **WHEN** `forge.repos.server` sets `remote: "upstream"` and `baseBranch: "develop"`
- **THEN** the push targets `upstream` and the PR base is `develop`

#### Scenario: A failed push opens nothing
- **WHEN** the remote rejects the push for `server`
- **THEN** the command exits 4 naming `server` and opens no PR for any repo

### Requirement: Pull requests open in dependency order and cross-link

PRs SHALL be opened after the contract graph from `contracts` in the config: each provider repo before each of its consumer repos, submodules before the AI repo, config repo order as the tie-break. On a contract cycle it MUST fall back to config order with the AI repo last. After every PR exists, a second pass SHALL update descriptions so each footer lists all sibling PRs.

#### Scenario: Go, React and Helm open in order
- **WHEN** a submodules fixture has contract `openapi` with provider `api` (Go) and consumer `web` (React), contract `values` with provider `web` and consumer `chart` (Helm), and publish runs
- **THEN** `openChange` is called in the order `api`, `web`, `chart`, then the AI repo, and each footer lists the other three PR URLs

#### Scenario: A contract cycle falls back to config order
- **WHEN** contracts declare `api` -> `web` and `web` -> `api`
- **THEN** PRs open in config repo order with the AI repo last and publish completes

#### Scenario: Submodules precede the AI repo
- **WHEN** a submodules change touches `server` and the AI repo
- **THEN** the AI repo's PR is opened after `server`'s PR

### Requirement: The PR body is the report plus a link footer

Each PR body SHALL start with the change's final report content (`.factory/reports/<id>.md`: summary, tasks, gate results, usage) followed by one HTML comment footer `<!-- loomwright-forge: {...} -->` whose JSON has `change` (change id), `repo` (repo name) and `siblings` (repo name to PR URL, excluding itself). The title SHALL be the report's first H1 without `# `, or the change id when there is none. `reportPath` SHALL identify the report when the run state stores it.

#### Scenario: Body and footer round-trip
- **WHEN** the PR for `web` is opened from a report titled `# Add health check`
- **THEN** the body starts with the report text verbatim, the title is `Add health check`, and the trailing footer parses to `{"change":"h1","repo":"web","siblings":{"api":"https://…/pull/1",".":"https://…/pull/3"}}`

#### Scenario: A report without a heading
- **WHEN** the report has no H1 line
- **THEN** the PR title is the change id

### Requirement: Re-publishing updates instead of duplicating

Before creating a PR, `publish` SHALL find an existing one by head branch `change/<id>` (any state except merged). When found it MUST call `updateDescription` only if the title or body differs and MUST NOT open a second PR. The draft flag SHALL apply only at creation; a re-run with a different draft setting SHALL report that the PR keeps its state. When any stored PR is already merged, `publish` SHALL refuse with exit 4 naming that PR.

#### Scenario: A second publish updates the one PR
- **WHEN** the report changes and `loomwright publish h1` runs again
- **THEN** the existing PR's description is updated, no second PR is created, and the run reports one updated PR

#### Scenario: An unchanged re-publish writes nothing
- **WHEN** `loomwright publish h1` runs again with the report and sibling links unchanged
- **THEN** the exit code is 0, `updateDescription` is not called and the output says the PRs are up to date

#### Scenario: A draft PR stays draft
- **WHEN** a draft PR exists and `publish h1 --no-draft` runs
- **THEN** no PR is duplicated and the output notes the existing PR stays draft

#### Scenario: A merged PR blocks publishing
- **WHEN** the stored PR for `server` is `merged` and `loomwright publish h1` runs
- **THEN** the command exits 4 naming that PR and pushes and opens nothing

### Requirement: Publish stores forge state

`publish` SHALL write `.factory/forge/<id>.json` with `version: 1`, the change id, the provider and one entry per repo: remote, branch, base, PR number, URL, state (`open`, `merged` or `closed`) and `draft`. `land` SHALL keep that file in its kept list. A file whose `version` is unknown SHALL be reported as an error, never silently overwritten.

#### Scenario: State is written for every repo
- **WHEN** publish succeeds for `api` and `web`
- **THEN** `.factory/forge/h1.json` lists both repos with their remote, branch, base, number, URL, state `open` and draft flag

#### Scenario: Land keeps the forge state
- **WHEN** a published change lands with `--local`
- **THEN** `.factory/forge/h1.json` still exists and appears in the outcome's `kept` list

### Requirement: Forge state is never a token carrier

`.factory/forge/<id>.json` SHALL contain only the fields above, the gitignored `.factory/` is its only location, and no file under `factory-records/` SHALL include PR URLs or tokens. Redaction of the event log SHALL apply unchanged to forge payloads.

#### Scenario: State has no secret fields
- **WHEN** the written state file is parsed
- **THEN** no value contains a token string and the strict state schema rejects any extra key

### Requirement: Forge sync reads pull request states

`loomwright forge sync <id> [--no-repoint] [--json]` SHALL call `getChangeState` for each stored PR, update `.factory/forge/<id>.json`, emit one `forge.pr.merged` per PR newly seen merged and print each repo's number, link and state. It MUST refuse with exit 4 when no forge state exists, naming `loomwright publish <id>`, and SHALL exit 0 only when every stored PR is merged, else 4. `--json` SHALL print one JSON object.

#### Scenario: Sync reports mixed states
- **WHEN** `api` is merged and `web` is open, and `loomwright forge sync h1` runs
- **THEN** the state file records `api` merged and `web` open, `forge.pr.merged` is appended for `api`, repoint does not run, and the exit code is 4

#### Scenario: Sync before publish
- **WHEN** `.factory/forge/h1.json` is absent and `loomwright forge sync h1` runs
- **THEN** the command exits 4 and names `loomwright publish h1`

#### Scenario: --json is machine readable
- **WHEN** `loomwright forge sync h1 --json` runs
- **THEN** stdout parses as one JSON object with the repos, their states and any repoint outcome, and nothing else

### Requirement: Sync repoints once every submodule PR is merged

In the submodules layout, when every submodule PR is merged and a provisional pointer bump exists, `forge sync` SHALL run `repoint` using the forge remote unless `--no-repoint` is given. With `--no-repoint` it MUST only report the state and SHALL NOT commit pointers.

#### Scenario: All submodule PRs merged runs repoint
- **WHEN** `api`, `web` and `chart` PRs are merged while the AI repo PR is open, and `loomwright forge sync h1` runs
- **THEN** `repoint` fetches the configured remote, commits `chore(submodules): repoint h1`, and the output reports the new pointer commit

#### Scenario: --no-repoint only reports
- **WHEN** all submodule PRs are merged and `loomwright forge sync h1 --no-repoint` runs
- **THEN** no repoint commit is made and the output names the skipped repoint

### Requirement: Status text lists every published change's pull requests

`loomwright status` SHALL print one line per stored PR (repo, number, state and link) for every `.factory/forge/<id>.json`, with no network call. A forge file whose run record is gone, because the change landed or was cleaned up, MUST get its own published entry listing its PRs, and `loomwright status <id>` MUST print that entry instead of reporting no change. An unreadable or unknown-version forge file SHALL be reported as corrupt state, not fatal.

#### Scenario: Status text lists the PRs
- **WHEN** `h1` is published and `loomwright status h1` runs
- **THEN** the output contains `#12`, `open` and the PR URL for each published repo

#### Scenario: Status text lists a landed change's PRs
- **WHEN** `h1` was published and then landed with `--local`, so `.factory/forge/h1.json` exists and `.factory/runs/h1.json` does not, and `loomwright status` and `loomwright status h1` run
- **THEN** both print a published `h1` entry containing `#12`, `open` and the PR URL for each published repo, and neither fails

#### Scenario: Status works offline
- **WHEN** no network is available
- **THEN** `status` still prints the stored PR state, including for a landed change, and makes no API call

### Requirement: Status JSON adds forge state without changing existing keys

`status --json` SHALL add an optional `forge` field (`provider`, `repos` with `repo`, `number`, `state`, `url`) to each run entry that has stored forge state, and an optional top-level `published` list of `{ id, provider, repos }` for forge state whose run record is gone. Existing top-level keys (`active`, `driverAlive`, `queue`, `workspaceUsage`, `runs`, `corrupt`) MUST stay unchanged, and both additions are omitted when empty.

#### Scenario: Status JSON stays compatible
- **WHEN** `loomwright status --json` runs on a workspace with a published change that still has run state
- **THEN** the top-level keys are `active`, `driverAlive`, `queue`, `workspaceUsage`, `runs` and `corrupt`, and the run entry's `forge` lists the repos with URL and state

#### Scenario: Status JSON lists forge state without a run record
- **WHEN** `loomwright status --json` runs after a published change has landed and its run record is gone
- **THEN** `runs` has no entry for it, `published` has one entry with its `id`, `provider` and repos carrying number, state and URL, and the other top-level keys are unchanged

### Requirement: Publish keeps the hook and pushes with human credentials

`publish` SHALL push with plain `git push` from the human environment, MUST NOT pass `--no-verify`, `--force` or `--force-with-lease`, MUST NOT modify or bypass the installed pre-push hook and MUST NOT require any agent marker. With the factory hook installed and no marker set the push SHALL succeed; with `LOOMWRIGHT_AGENT` or `AI_FACTORY_AGENT` set it SHALL still fail.

#### Scenario: The hook allows the human push
- **WHEN** the factory pre-push hook is installed, both agent markers are unset and publish pushes `change/h1`
- **THEN** git exits 0 and the remote branch exists

#### Scenario: The hook still blocks an agent push
- **WHEN** the same repo is pushed with `LOOMWRIGHT_AGENT=1`, or with `AI_FACTORY_AGENT=1`
- **THEN** git fails with `pushes are blocked for agents`

#### Scenario: No bypass flag in the push argv
- **WHEN** the push argv is captured
- **THEN** it is `["push", <remote>, "refs/heads/change/h1:refs/heads/change/h1"]` and contains no `--no-verify` or force flag

### Requirement: Agents never gain push or pull request capability

With `forge.enabled` true the agent shell guard MUST keep blocking `git push`, `gh` and `glab`; the sandbox MUST keep denying the gh config directory; and the agent, gate and benchmark environments MUST keep dropping `GH_TOKEN`, `GITHUB_TOKEN`, `GITLAB_TOKEN`, `GL_TOKEN` and `BITBUCKET_TOKEN`. `templates/plugin/factory-plugin.txt` SHALL stay byte-identical to a fresh build.

#### Scenario: The shell guard is unchanged
- **WHEN** the guard checks `git push`, `gh pr create --fill` and `glab mr create` with a forge-enabled config
- **THEN** each verdict is blocked

#### Scenario: Sandbox and env scrub are unchanged
- **WHEN** the sandbox profile and `agentProcessEnv` are built with forge enabled
- **THEN** `~/.config/gh` stays denied and the five forge token names are absent

#### Scenario: Publish refuses without relying on the guard
- **WHEN** `publish h1` runs with `LOOMWRIGHT_AGENT=1` outside the sandbox
- **THEN** it exits 4 and pushes nothing

#### Scenario: The plugin bundle is untouched
- **WHEN** `templates/plugin/factory-plugin.txt` is compared with a fresh plugin build
- **THEN** the two are identical

### Requirement: Forge events describe publish and sync progress

`publish` SHALL append one `forge.published` (provider, repos with repo, remote, branch and optional number and url) and one `forge.pr.opened` (repo, number, url, draft, optional base) per PR it created to the change's event log; a re-publish that only updates SHALL append `forge.published` and no new `forge.pr.opened`. `forge sync` SHALL append one `forge.pr.merged` per PR newly seen merged. A dry run SHALL append nothing. Payloads MUST be redacted and MUST carry no token.

#### Scenario: First publish emits the events
- **WHEN** publish creates PRs for `api` and `web`
- **THEN** the log gains one `forge.published` with two repos and one `forge.pr.opened` for each repo, number, URL and draft flag

#### Scenario: A re-publish emits no new opened event
- **WHEN** publish runs again and only updates a description
- **THEN** the log gains `forge.published` and no new `forge.pr.opened`

#### Scenario: Sync emits merged once
- **WHEN** `forge sync` sees `api` merged on two consecutive runs
- **THEN** exactly one `forge.pr.merged` for `api` is appended

### Requirement: Forge integration is documented and released

The change SHALL add `docs/forge.md` covering enabling, remotes, auth modes, publish, sync, repoint, land interaction, the agent guarantee and the provider extension point; link it from `docs/index.md` and the README; document `publish`, `forge sync` and `land --local` in `docs/cli.md`; the `forge` block in `docs/guide/configuration.md`; PR state and `p` in `docs/tui.md`; the forge family in `docs/events.md`; ADR-0069 with its index row; and a minor changeset.

#### Scenario: docs/forge.md names the operational facts
- **WHEN** `docs/forge.md` is read
- **THEN** it names `forge.enabled`, `gh-cli`, `GITHUB_TOKEN`, `loomwright publish`, `loomwright forge sync`, `loomwright land --local`, `repoint`, the agent push block and the GitLab extension point

#### Scenario: Docs guards cover the new page
- **WHEN** `test/docs.test.ts` runs
- **THEN** it asserts `docs/index.md` links `forge.md`, `docs/cli.md` names `publish`, `forge sync` and `--local`, and `docs/events.md` has a `forge` section

#### Scenario: The ADR is indexed
- **WHEN** `docs/decisions/` is listed and its README read
- **THEN** `0069-opt-in-forge-integration.md` exists with Context, Decision and Consequences and has a row in the README table
