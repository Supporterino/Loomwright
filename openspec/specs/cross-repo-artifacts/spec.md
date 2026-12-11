# cross-repo-artifacts Specification

## Purpose
TBD - created by archiving change fix-multi-repo-operator-quirks. Update Purpose after archive.

## Requirements

### Requirement: Declared cross-repo artifacts
The config SHALL accept an optional `crossRepoArtifacts` list. Each entry has a unique `name`, a `provider` repo, a `build` command, an `output` glob relative to the provider, `consumers` (each with a `repo`, a `to` directory and an optional `after` command) and an optional `when.changed` glob list (default `["**"]`). Validation MUST reject unknown repos, a consumer equal to its provider, and duplicate names.

#### Scenario: Valid artifact entry loads
- **WHEN** the config declares `crossRepoArtifacts: [{ name: "engine-tgz", provider: "engine", build: "bun pm pack", output: "*.tgz", consumers: [{ repo: "server", to: "vendor/", after: "bun install" }] }]` and repos `engine` and `server` exist
- **THEN** `loadConfig` succeeds and the entry has `when.changed` equal to `["**"]`

#### Scenario: Consumer equal to provider is rejected
- **WHEN** an entry has `provider: "engine"` and a consumer with `repo: "engine"`
- **THEN** loading the config fails with exit code 3 and an issue naming `crossRepoArtifacts[0].consumers[0].repo`

#### Scenario: Config without the section is unchanged
- **WHEN** a config has no `crossRepoArtifacts` and no `contracts[].pin`
- **THEN** no artifact step runs and the run's events contain no `artifact.*` event

### Requirement: Contract pins
A contract SHALL accept an optional `pin` map from consumer repo to `{ to, reads? }`. `to` is a path in the consumer, and `reads` is a list of consumer globs whose code reads the pinned copy or is generated from it. Each pin key MUST be one of the contract's `consumers`. A pin behaves as an artifact with no build step, whose output is the contract `path`.

#### Scenario: Pin key outside consumers is rejected
- **WHEN** a contract with `consumers: ["client"]` declares `pin: { server: { to: "contracts/openapi.yaml" } }`
- **THEN** loading the config fails with exit code 3 and an issue naming `pin.server`

### Requirement: Orchestrator syncs artifacts after provider merges
After a provider task merges and the merge touched a path matching the entry's `when.changed` (or the contract `path` for a pin), the orchestrator SHALL do the following before that task is reported merged: build in a clean checkout of the provider's change-branch head, copy the outputs into each consumer's `to`, run `after` there, and commit the result onto the consumer's `change/<id>` branch. It MUST run outside the agent sandbox policy.

#### Scenario: Consumer task sees the vendored tarball
- **WHEN** in a fixture workspace provider task `1.1` (repo `engine`) merges, and consumer task `2.1` (repo `server`) depends on `1.1`
- **THEN** before `2.1` starts, `change/<id>` in `server` has a commit with trailers `Change-Id: <id>` and `Artifact: engine-tgz` that adds `vendor/<pack>.tgz`, and the `2.1` worktree contains that file

#### Scenario: Pinned contract is copied
- **WHEN** a provider task that touches `openapi.yaml` merges, and the contract pins `client: { to: "contracts/openapi.yaml" }`
- **THEN** `client`'s change branch has a commit whose `contracts/openapi.yaml` is byte-identical to the provider's change-branch head

#### Scenario: Unchanged output makes no commit
- **WHEN** the step runs again and the copied files and the `after` result are identical to the consumer branch
- **THEN** no commit is made, and `artifact.synced` reports `changed: false`

#### Scenario: Failing build pauses the run
- **WHEN** the `build` command exits non-zero
- **THEN** the run pauses (exit code 6) with a reason naming the artifact and the command's exit code, an `artifact.failed` event is emitted, no consumer branch moves, and no task's retry budget changes

#### Scenario: Resume retries the failed step
- **WHEN** the operator fixes the build and runs `loomwright resume <id>`
- **THEN** the step runs again before any dependent consumer task starts

### Requirement: Artifact re-sync when the provider branch moves
Whenever a later merge moves the provider's change branch (task, review-fix, suite-fix or contract-fix), the orchestrator SHALL run the artifact step again. When the step commits new content to a consumer, that consumer's tasks that passed gates but are not yet merged MUST lose `gatesPassed`. The consumer's full-suite result MUST be cleared.

#### Scenario: Review fix in the provider refreshes the consumer
- **WHEN** after the first sync, review-fix task `fix-engine-1-1` merges in `engine` and changes the packed output
- **THEN** a new artifact commit lands on `server`'s change branch, and `artifact.synced` names the new provider head

#### Scenario: Stale consumer gate result is cleared
- **WHEN** consumer task `2.2` has `gatesPassed: true` and is not merged when a re-sync commits to its repo
- **THEN** `2.2` has `gatesPassed: false` and runs its gates again before it merges

### Requirement: Artifact drift check before the full suite
Before the full suite, the factory SHALL run every declared artifact and pin step against the current provider heads. If a step changes a consumer, it MUST emit `artifact.drift` naming the artifact, the consumer repo and the changed paths, print a warning, and run that consumer's full suite on the synced content.

#### Scenario: Drift found before the full suite
- **WHEN** a consumer's vendored file was edited on its change branch so that it differs from what the provider head produces
- **THEN** the console shows `⚠ artifact engine-tgz drifted in server`, an `artifact.drift` event lists the path, and the full suite runs after the re-sync commit

#### Scenario: No drift
- **WHEN** every consumer already matches what the provider heads produce
- **THEN** no `artifact.drift` event is emitted and no commit is made

### Requirement: Contract order honours pins
When a contract declares `pin` for a consumer repo, the contract-order rule SHALL require a dependency on the provider's contract-changing tasks only for that repo's tasks whose touches overlap the pin's `to` or `reads`. Consumer repos without a pin MUST keep the current rule.

#### Scenario: Unrelated consumer task needs no dependency
- **WHEN** server task `1.1` touches `openapi.yaml`, the contract pins `client: { to: "contracts/openapi.yaml", reads: ["src/api/**"] }`, and client task `2.3` touches only `src/ui/**` with no deps
- **THEN** `checkDesign` reports no contract-order issue for `2.3`

#### Scenario: Reading consumer task still needs it
- **WHEN** client task `2.1` touches `src/api/client.ts` and does not depend on `1.1`
- **THEN** `checkDesign` reports `task 2.1: consumes server:openapi.yaml, so it must depend on 1.1`

#### Scenario: Unpinned consumer keeps the strict rule
- **WHEN** the contract has no `pin`, and a consumer task touching only `src/ui/**` does not depend on `1.1`
- **THEN** `checkDesign` reports the contract-order issue for that task
