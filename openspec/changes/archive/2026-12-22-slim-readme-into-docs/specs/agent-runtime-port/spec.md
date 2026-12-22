## MODIFIED Requirements

### Requirement: Config key documentation is updated

`docs/guide/configuration.md` and `docs/cli.md` SHALL document `runtime.kind` with its default `"opencode"`; `docs/cli.md` SHALL mention it without documenting a CLI surface change.

#### Scenario: config key docs are updated

- **WHEN** `docs/guide/configuration.md` and `docs/cli.md` are read
- **THEN** the `runtime` config row in `docs/guide/configuration.md` documents `runtime.kind` with default `"opencode"`
- **AND** `docs/cli.md` mentions `runtime.kind` without documenting a CLI surface change
