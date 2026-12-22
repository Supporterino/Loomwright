## MODIFIED Requirements

### Requirement: Docs and ADR record the waiting behaviour

`docs/events.md`, `docs/cli.md` and `docs/tui.md` SHALL keep their waiting-state documentation. `docs/guide/refinement-and-quick-tasks.md` SHALL document the waiting state and `docs/guide/configuration.md` SHALL list the config key. ADR `0062-clarify-waiting-state.md` SHALL be indexed in `docs/decisions/README.md`; a changeset SHALL be added.

#### Scenario: The docs describe the waiting state

- **WHEN** `docs/events.md`, `docs/cli.md`, `docs/tui.md`, `docs/guide/refinement-and-quick-tasks.md` and `docs/guide/configuration.md` are read
- **THEN** the pages contain `pending`, `waiting for your answer`, `clarifyTimeoutMinutes` and `answer in loomwright tui (Q)`
- **AND** the `workflow` row in `docs/guide/configuration.md` contains `clarifyTimeoutMinutes` and `0`

#### Scenario: ADR-0062 is valid and indexed

- **WHEN** `docs/decisions/0062-clarify-waiting-state.md` and the decisions index are read
- **THEN** the ADR has Context, Decision and Consequences and the index has its row
