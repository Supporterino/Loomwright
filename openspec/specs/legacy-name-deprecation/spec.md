# legacy-name-deprecation Specification

## Purpose

TBD - created by archiving change finish-loomwright-rename-cleanup. Update Purpose after archive.

## Requirements

### Requirement: Deprecation timeline constants

`packages/core/src/legacy-names.ts` SHALL export `DEPRECATED_IN = "1.6.1"` and `REMOVED_IN = "2.0.0"`. The runtime warning, the changeset and `docs/deprecations.md` MUST use these versions.

#### Scenario: constants carry the agreed versions

- **WHEN** `DEPRECATED_IN` and `REMOVED_IN` are imported from `@loomwright/core/legacy-names`
- **THEN** they equal `"1.6.1"` and `"2.0.0"`

### Requirement: Renamed environment variables are read under both names

`readFactoryEnv(env, suffix)` SHALL return the value of `LOOMWRIGHT_<suffix>` when it is set to a non-empty string, otherwise the value of `AI_FACTORY_<suffix>`, otherwise `undefined`. Every place that reads `E2E`, `STRESS`, `<TOOL>_BIN`, `COMMIT_TIMEOUT_MS` or `DOCTOR_SIGN_TIMEOUT_MS` MUST read through this function.

#### Scenario: only the old name is set

- **WHEN** `readFactoryEnv({ AI_FACTORY_STRESS: "1" }, "STRESS")` is called
- **THEN** it returns `"1"`

#### Scenario: only the new name is set

- **WHEN** `readFactoryEnv({ LOOMWRIGHT_STRESS: "1" }, "STRESS")` is called
- **THEN** it returns `"1"`

#### Scenario: the new name wins when both are set

- **WHEN** `readFactoryEnv({ LOOMWRIGHT_E2E: "0", AI_FACTORY_E2E: "1" }, "E2E")` is called
- **THEN** it returns `"0"`

#### Scenario: an empty new name falls back to the old one

- **WHEN** `readFactoryEnv({ LOOMWRIGHT_E2E: "", AI_FACTORY_E2E: "1" }, "E2E")` is called
- **THEN** it returns `"1"`

#### Scenario: tool binary override under either name

- **WHEN** the tool binary for `graphify` is resolved with `{ LOOMWRIGHT_GRAPHIFY_BIN: "/a", AI_FACTORY_GRAPHIFY_BIN: "/b" }`
- **THEN** the result is `/a`
- **AND** with only `{ AI_FACTORY_GRAPHIFY_BIN: "/b" }` the result is `/b`

#### Scenario: commit and doctor signing timeouts under either name

- **WHEN** only `LOOMWRIGHT_COMMIT_TIMEOUT_MS=1500` is set
- **THEN** the commit timeout is 1500 ms
- **AND** with only `AI_FACTORY_DOCTOR_SIGN_TIMEOUT_MS=1000` set, the doctor signing timeout is 1000 ms

#### Scenario: opt-in test suites accept both names

- **WHEN** the stress suites and the real-opencode E2E suite decide whether to run
- **THEN** each one gates on `readFactoryEnv(process.env, "STRESS") === "1"` (or `"E2E"`)
- **AND** `.github/workflows/e2e.yml` sets `LOOMWRIGHT_E2E: "1"`

### Requirement: Factory-provided environment uses both names

Agent processes SHALL receive `LOOMWRIGHT_AGENT=1` and `AI_FACTORY_AGENT=1`. The opencode server environment SHALL contain `LOOMWRIGHT_GRAPH` and `AI_FACTORY_GRAPH` with the same value, and `LOOMWRIGHT_WORKSPACE` and `AI_FACTORY_WORKSPACE` with the same value. Agent prompts and rendered templates MUST reference `$LOOMWRIGHT_GRAPH` and `$LOOMWRIGHT_WORKSPACE`, never the old names.

#### Scenario: agent git env carries both marker names

- **WHEN** `agentGitEnv({})` is called
- **THEN** the result has `LOOMWRIGHT_AGENT: "1"` and `AI_FACTORY_AGENT: "1"`
- **AND** `GIT_CONFIG_KEY_0` is `url.loomwright-push-blocked://.pushInsteadOf`

#### Scenario: opencode server env carries both graph and workspace names

- **WHEN** the opencode runtime builds the server environment for workspace root `/ws`
- **THEN** `LOOMWRIGHT_GRAPH` and `AI_FACTORY_GRAPH` both equal `/ws/graphify-out/graph.json`
- **AND** `LOOMWRIGHT_WORKSPACE` and `AI_FACTORY_WORKSPACE` both equal `/ws`

#### Scenario: rendered prompts use the new names

- **WHEN** the workspace agents and the `AGENTS.md` block are rendered
- **THEN** the output contains `$LOOMWRIGHT_GRAPH`
- **AND** the output contains neither `$AI_FACTORY_GRAPH` nor `$AI_FACTORY_WORKSPACE`

### Requirement: Agents cannot set factory variables under either prefix

The shell policy SHALL treat names that start with `LOOMWRIGHT_` as protected and dangerous, the same way it treats names that start with `AI_FACTORY_`. The committed plugin bundle MUST be rebuilt from the changed policy.

#### Scenario: assigning LOOMWRIGHT_AGENT is blocked

- **WHEN** the shell policy checks `LOOMWRIGHT_AGENT= git push`
- **THEN** the command is rejected with the same reason as `AI_FACTORY_AGENT= git push`

#### Scenario: exporting a LOOMWRIGHT_ variable is blocked

- **WHEN** the shell policy checks `export LOOMWRIGHT_GRAPH=/tmp/x`
- **THEN** the command is rejected

#### Scenario: the bundle matches the source

- **WHEN** `bun run build:plugin` runs after the change
- **THEN** `templates/plugin/factory-plugin.txt` is unchanged

### Requirement: Pre-push hook honours both marker variables

The installed pre-push hook SHALL start with the marker `# loomwright-hook v1`. It SHALL exit 1 with `loomwright: pushes are blocked for agents while a change is active` on stderr when `LOOMWRIGHT_AGENT` or `AI_FACTORY_AGENT` is non-empty. Otherwise it SHALL run `pre-push.loomwright-chained` if that file is executable, and exit 0 if not.

#### Scenario: push blocked by the new variable

- **WHEN** the installed hook runs with `LOOMWRIGHT_AGENT=1` and without `AI_FACTORY_AGENT`
- **THEN** it exits 1 and prints the block message to stderr

#### Scenario: push blocked by the old variable

- **WHEN** the installed hook runs with `AI_FACTORY_AGENT=1` and without `LOOMWRIGHT_AGENT`
- **THEN** it exits 1 and prints the block message to stderr

#### Scenario: push allowed without either variable

- **WHEN** the installed hook runs with neither variable set and no chained hook
- **THEN** it exits 0

### Requirement: Old pre-push hooks are rewritten in place

`installPrePush` (run by `init` and `update`) SHALL treat a `pre-push` containing `# ai-factory-hook` or `# loomwright-hook` as the factory's hook. It SHALL rewrite that hook in place to the current text and report `updated`.

#### Scenario: update rewrites an old-marker hook in place

- **WHEN** a repo's `.git/hooks/pre-push` holds an older release's hook text (marker `# ai-factory-hook v1`) and `loomwright update` runs
- **THEN** `pre-push` equals the current hook text and contains `# loomwright-hook v1`
- **AND** `pre-push` no longer contains `ai-factory-hook`
- **AND** the hooks directory holds exactly one factory pre-push file

#### Scenario: a second run is idempotent

- **WHEN** `installPrePush` runs twice on a migrated repo
- **THEN** the second call returns `unchanged`

### Requirement: Old chained hooks are renamed without duplicates

When `pre-push.ai-factory-chained` exists and `pre-push.loomwright-chained` does not, `installPrePush` SHALL rename the old file to the new name and keep its mode. When both files exist, it SHALL report `skipped` and leave both files unchanged.

#### Scenario: an old chained hook is renamed, not duplicated

- **WHEN** the hooks directory contains an old-marker `pre-push` and an executable `pre-push.ai-factory-chained`, and `installPrePush` runs
- **THEN** `pre-push.loomwright-chained` exists, is executable and has the old file's content
- **AND** `pre-push.ai-factory-chained` no longer exists
- **AND** a push without the agent variables still runs the chained hook

#### Scenario: both chained files present

- **WHEN** both `pre-push.ai-factory-chained` and `pre-push.loomwright-chained` exist
- **THEN** `installPrePush` returns `skipped` with a reason containing both file names
- **AND** neither file is modified

### Requirement: Doctor reports unmigrated hooks

`prePushState` SHALL return `outdated` when `pre-push` carries the old marker or when `pre-push.ai-factory-chained` still exists.

#### Scenario: doctor flags an unmigrated hook

- **WHEN** `prePushState` runs against a repo with the old-marker hook
- **THEN** it returns `outdated`

#### Scenario: doctor flags a leftover old chained file

- **WHEN** `pre-push` is the current hook and `pre-push.ai-factory-chained` exists
- **THEN** `prePushState` returns `outdated`

### Requirement: Rendered managed blocks use loomwright markers

The rendered `AGENTS.md` block SHALL use `<!-- loomwright:start (managed by loomwright; edit outside this block) -->` and `<!-- loomwright:end -->`. The rendered `.gitignore` block SHALL use `# loomwright:start (managed)` and `# loomwright:end`.

#### Scenario: a fresh init writes new markers

- **WHEN** `loomwright init` runs on a repo with an existing `AGENTS.md`
- **THEN** the appended block starts with `<!-- loomwright:start`

### Requirement: Old managed blocks are migrated in place

The factory SHALL find a managed block by its current markers first and by the old `ai-factory` markers second. `update` SHALL replace an unedited old-marker block with the new block at the same position. A user-edited old-marker block SHALL follow the existing keep-user-edit rule: the plan reports `keep-user-edit`, and a real `update` three-way merges the edit (ADR-0022).

#### Scenario: update migrates an old AGENTS.md block

- **WHEN** a workspace initialised by an older release with the `ai-factory` markers (unedited block, matching lock entry) runs `loomwright update`
- **THEN** `AGENTS.md` contains `<!-- loomwright:start` exactly once and `<!-- loomwright:end -->` exactly once
- **AND** it contains no `<!-- ai-factory:start` or `<!-- ai-factory:end -->`
- **AND** the text before and after the block is byte-identical to before

#### Scenario: update migrates an old .gitignore block

- **WHEN** `.gitignore` holds `node_modules/` followed by an unedited `# ai-factory:start (managed)` … `# ai-factory:end` block and `loomwright update` runs
- **THEN** `.gitignore` starts with `node_modules/` and contains `# loomwright:start (managed)` exactly once
- **AND** it contains no `# ai-factory:start`

#### Scenario: a user-edited old block is kept

- **WHEN** the old-marker block in `AGENTS.md` was edited by the user (its hash differs from the lock) and `loomwright update --dry-run` runs
- **THEN** the plan action for `AGENTS.md` is `keep-user-edit`
- **AND** the file is unchanged
- **AND** a real `loomwright update` (without `--dry-run`) three-way merges the user's edit instead of overwriting it with the new block, as described in ADR-0022

### Requirement: Clarification and completion blocks use new markers

The factory SHALL write `<!-- loomwright:questions:start -->` / `<!-- loomwright:questions:end -->` to `questions.md`. The shell completion installer SHALL write `# >>> loomwright completion >>>` / `# <<< loomwright completion <<<` to rc files. When either writer finds a block with the old `ai-factory` markers, it SHALL replace that block in place with the new one.

#### Scenario: questions.md with old markers is rewritten once

- **WHEN** a `questions.md` contains an `<!-- ai-factory:questions:start -->` … `<!-- ai-factory:questions:end -->` block and a new clarification is recorded
- **THEN** the file contains exactly one `<!-- loomwright:questions:start -->` block holding the old and the new clarifications
- **AND** it contains no `ai-factory:questions`

#### Scenario: completion install replaces an old rc block

- **WHEN** an rc file contains `# >>> ai-factory completion >>>\nold\n# <<< ai-factory completion <<<\n` and the completion is installed
- **THEN** the rc file contains `# >>> loomwright completion >>>` exactly once
- **AND** it contains no `# >>> ai-factory completion >>>`
- **AND** the lines outside the block are unchanged

### Requirement: Deprecated alias warns once on stderr

When the CLI entry is invoked as `ai-factory`, it SHALL write exactly one deprecation line to stderr before running the command, and the line SHALL name `2.0.0`. The invocation name is the base name of `process.argv[1]` with any `.js`, `.mjs`, `.cjs` or `.ts` extension removed. Under any other name, no line SHALL be written.

#### Scenario: alias invocation warns exactly once

- **WHEN** the CLI entry runs as `ai-factory --version`
- **THEN** stderr contains exactly once the line `ai-factory is deprecated and will be removed in 2.0.0; use loomwright instead (set LOOMWRIGHT_NO_DEPRECATION_WARNINGS=1 to hide this).`

#### Scenario: no warning under the new name

- **WHEN** the CLI entry runs as `loomwright --version`
- **THEN** stderr does not contain `deprecated`

#### Scenario: detection helper

- **WHEN** `aliasDeprecationNotice(argv1, env)` is called with `/usr/local/bin/ai-factory`, `/x/ai-factory.js` or `/x/ai-factory.ts` and an empty env
- **THEN** it returns the deprecation line
- **AND** with `/usr/local/bin/loomwright`, `/x/cli.js` or `undefined` it returns `undefined`

### Requirement: Alias warning can be suppressed

The CLI SHALL NOT write the deprecation line when `LOOMWRIGHT_NO_DEPRECATION_WARNINGS` is `1`.

#### Scenario: warning suppressed by env

- **WHEN** the CLI entry runs as `ai-factory --version` with `LOOMWRIGHT_NO_DEPRECATION_WARNINGS=1`
- **THEN** stderr does not contain `deprecated`
- **AND** stdout and the exit code equal the unsuppressed run

#### Scenario: helper honours suppression

- **WHEN** `aliasDeprecationNotice("/usr/local/bin/ai-factory", { LOOMWRIGHT_NO_DEPRECATION_WARNINGS: "1" })` is called
- **THEN** it returns `undefined`

### Requirement: Alias invocation keeps stdout and exit code

Invoking the CLI as `ai-factory` SHALL produce the same stdout and exit code as invoking it as `loomwright`.

#### Scenario: version output unchanged

- **WHEN** the CLI entry runs as `ai-factory --version`
- **THEN** stdout is exactly `<FACTORY_VERSION>\n`
- **AND** the exit code is 0

#### Scenario: exit code preserved on failure

- **WHEN** the CLI entry runs as `ai-factory no-such-command`
- **THEN** the exit code equals that of `loomwright no-such-command`
- **AND** stdout equals that of `loomwright no-such-command`

### Requirement: Deprecated surfaces are listed with their timeline

`docs/deprecations.md` SHALL contain a table with columns `Surface`, `Replacement`, `Deprecated in` and `Removed in`. It SHALL have one row per deprecated surface, and every row SHALL name `1.6.1` and `2.0.0`.

#### Scenario: every renamed surface has a row

- **WHEN** `docs/deprecations.md` is read
- **THEN** the table has a row for each of: the `ai-factory` binary, `AI_FACTORY_AGENT`, `AI_FACTORY_GRAPH`, `AI_FACTORY_WORKSPACE`, `AI_FACTORY_E2E`, `AI_FACTORY_STRESS`, `AI_FACTORY_<TOOL>_BIN`, `AI_FACTORY_COMMIT_TIMEOUT_MS`, `AI_FACTORY_DOCTOR_SIGN_TIMEOUT_MS`, the `ai-factory` pre-push hook marker and chained file, the `ai-factory:start/end` managed-block markers, the `ai-factory:questions` markers and the `ai-factory completion` rc markers
- **AND** each row contains its replacement, `1.6.1` and `2.0.0`

#### Scenario: suppression env var is documented

- **WHEN** `docs/deprecations.md` is read
- **THEN** it mentions `LOOMWRIGHT_NO_DEPRECATION_WARNINGS=1`

### Requirement: Kept names and remaining references are documented

`docs/deprecations.md` SHALL list each internal name kept for now, with the reason for keeping it. It SHALL also have a "Remaining `ai-factory` references" section with an "Intentional" group and a "Fixed" group.

#### Scenario: internal names are listed

- **WHEN** `docs/deprecations.md` is read
- **THEN** its internal-names section lists `AI_FACTORY_SANDBOX`, `AI_FACTORY_SCRUB` and the plugin id `ai-factory`, each with a reason

#### Scenario: audit groups are present

- **WHEN** `docs/deprecations.md` is read
- **THEN** it contains the headings `Intentional` and `Fixed` under the remaining-references section
- **AND** the Intentional group covers the alias, changelog history, ADRs, audits, research and historical fixtures

### Requirement: The deprecation policy has an ADR

A new ADR SHALL record the deprecation policy, and `docs/decisions/README.md` SHALL list it.

#### Scenario: ADR is indexed and name-free

- **WHEN** the new ADR file in `docs/decisions/` is read
- **THEN** it has `## Context`, `## Decision` and `## Consequences`
- **AND** it does not contain the string `Loomwright` (the history scan in `test/docs.test.ts` forbids it)
- **AND** `docs/decisions/README.md` links it
