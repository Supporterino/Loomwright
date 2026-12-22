## MODIFIED Requirements

### Requirement: Commit subject settings are documented

`docs/guide/configuration.md` SHALL document `commits.subjectMaxLength` with its default in the `commits` row, and `docs/cli.md` SHALL describe the subject formatting rules: stripped Conventional Commit and area prefixes, the 72-character default cap with the full title in the body, and review-fix subjects `fix(<path>): <first clause>` with the full finding in the body. ADR-0061 SHALL record these rules and be listed in `docs/decisions/README.md`.

#### Scenario: README lists the config key

- **WHEN** `docs/guide/configuration.md` is read
- **THEN** its `commits` configuration row contains `subjectMaxLength` and the default `72`

#### Scenario: CLI reference explains the subject rules

- **WHEN** `docs/cli.md` is read
- **THEN** it contains `commits.subjectMaxLength`, the default `72`, the full title in the body rule, and `fix(<path>):` for review-fix subjects

#### Scenario: ADR-0061 is indexed

- **WHEN** `docs/decisions/README.md` is read
- **THEN** it has a row linking `0061-task-commit-subjects.md`
