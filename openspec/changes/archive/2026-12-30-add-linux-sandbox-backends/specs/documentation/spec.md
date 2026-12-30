# documentation Specification

## Purpose

Decision record, architecture page and release note for the sandbox backends.

## ADDED Requirements

### Requirement: ADR-0065 records the backend threat model and trade-offs

`docs/decisions/0065-linux-and-container-sandbox-backends.md` SHALL start `# 0065 — ` and
have `## Context`, `## Decision` and `## Consequences`, be listed in
`docs/decisions/README.md`, and MUST NOT contain `Loomwright`. It SHALL extend or supersede
ADR-0026 and cover the threat model (not a root-equivalent boundary), protected and
unprotected behaviour (network exfiltration under `"allow"`, reachable `$HOME`/temp, no
Windows), backend trade-offs and macOS network support.

#### Scenario: the ADR exists, is valid and indexed

- **WHEN** `docs/decisions/0065-linux-and-container-sandbox-backends.md` and `docs/decisions/README.md` are read
- **THEN** the ADR starts `# 0065 — `, has Context, Decision and Consequences, and names `sandbox-exec`, `bwrap`, `docker`, `podman` and ADR-0026
- **AND** the index contains a row linking `0065-linux-and-container-sandbox-backends.md`
- **AND** the ADR does not contain `Loomwright`

#### Scenario: the ADR states the limits honestly

- **WHEN** the ADR is read
- **THEN** it says the sandbox is not a boundary against a malicious model with root-equivalent access
- **AND** it says `security.network: "allow"` permits network exfiltration and that Windows has no backend
- **AND** it states that macOS does not enforce `security.network` beyond the existing port-22 and helper denies

### Requirement: Architecture, changeset and docs tests record the new backends

`docs/architecture.md` SHALL describe the OS sandbox as macOS `sandbox-exec`, Linux `bwrap`
and opt-in Docker/Podman containers, and update the known limits.
`.changeset/add-linux-sandbox-backends.md` SHALL mark `@loomwright/cli` minor,
`templates/plugin/factory-plugin.txt` SHALL be regenerated, and `test/docs.test.ts` SHALL
assert the new config keys, ADR-0065 and changeset without weakening existing assertions.

#### Scenario: architecture page names every backend family

- **WHEN** `docs/architecture.md` is read
- **THEN** the enforcement matrix or OS sandbox bullet names `sandbox-exec`, `bwrap` and Docker/Podman
- **AND** the known limits no longer say there is no sandbox outside macOS

#### Scenario: the changeset is minor

- **WHEN** `.changeset/add-linux-sandbox-backends.md` is read
- **THEN** its frontmatter contains `"@loomwright/cli": minor`
- **AND** its body mentions bubblewrap, containers and `security.network`

#### Scenario: the plugin bundle is current and docs tests assert the change

- **WHEN** the test suite checks `templates/plugin/factory-plugin.txt` and `test/docs.test.ts`
- **THEN** the committed bundle matches a fresh `bun run build:plugin`
- **AND** the docs tests assert `security.network`, `security.container.image`, ADR-0065 and the changeset
