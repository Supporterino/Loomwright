# operator-cli Specification

## ADDED Requirements

### Requirement: Land refuses while forge pull requests are open

When `forge.enabled` is true and `.factory/forge/<id>.json` has any PR whose state is not `merged`, `loomwright land <id>` SHALL refuse with exit 4, name the unpublished PRs and suggest `loomwright forge sync <id>` or `--local`. `--local` SHALL bypass that check. A change with no forge state, or whose PRs are all merged, SHALL land as before. The check MUST use stored state only, with no network call and no git fetch.

#### Scenario: An open pull request refuses land
- **WHEN** `h1` was published with `forge` PR #12 open and `loomwright land h1` runs
- **THEN** the command exits 4, names `#12` and `server`, suggests `forge sync` and `--local`, and nothing is merged or deleted

#### Scenario: --local merges anyway
- **WHEN** `loomwright land h1 --local` runs while PR #12 is open
- **THEN** the change is merged and cleaned up exactly as in the local-only flow

#### Scenario: Merged pull requests do not block
- **WHEN** every stored PR for `h1` is `merged` and `loomwright land h1` runs
- **THEN** the change lands without `--local`

#### Scenario: Forge enabled but never published
- **WHEN** `forge.enabled` is true and `.factory/forge/h1.json` does not exist and `loomwright land h1` runs
- **THEN** the change lands as before

#### Scenario: A dry run reports the refusal too
- **WHEN** `loomwright land h1 --dry-run` runs with an open PR
- **THEN** the command exits 4 and names `--local` without printing a plan

#### Scenario: Land help documents the flag
- **WHEN** `loomwright land --help` and `docs/cli.md` are read
- **THEN** both document `--local` and the open-PR refusal
