## MODIFIED Requirements

### Requirement: Gate documentation states the same precedence

The `gates.scripts` row in `docs/guide/configuration.md`, the doctor troubleshooting row in `docs/guide/troubleshooting.md`, and the doctor and gate sections of `docs/cli.md` SHALL state that a `gates.overrides.<repo>.<type>` entry replaces the script lookup, so the write-mode script warning is not evaluated for that pair. The warning's fix hint and those docs SHALL use the same wording for that behaviour.

#### Scenario: the README rows describe the override precedence

- **WHEN** `docs/guide/configuration.md` and `docs/guide/troubleshooting.md` are read
- **THEN** the `gates.scripts` row says an override replaces the script lookup
- **AND** the doctor troubleshooting row says the same

#### Scenario: the CLI reference describes the override precedence

- **WHEN** `docs/cli.md` is read
- **THEN** the Gates bullet in the doctor section says the write-mode script warning is skipped when the repository/gate pair has an override
- **AND** the gate resolution description says an override replaces the script lookup
