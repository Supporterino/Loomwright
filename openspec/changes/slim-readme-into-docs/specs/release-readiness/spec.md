## MODIFIED Requirements

### Requirement: First-publish checklist

`docs/releasing-checklist.md` SHALL list the first-publish steps as a numbered list in the order shown in the scenarios. It SHALL also link the regular release steps in `docs/releasing.md` at `releasing.md#releasing`.

#### Scenario: steps appear in order

- **WHEN** the numbered items of `docs/releasing-checklist.md` are read top to bottom
- **THEN** these steps appear in this order:
  1. manual `npm publish` of `@loomwright/cli`
  2. npm trusted-publisher configuration (`release.yml`)
  3. the `repository.url` check
  4. setting `RELEASE_ENABLED=true`
  5. branch and tag protection
  6. a required reviewer on the `npm` environment

#### Scenario: README release steps are linked

- **WHEN** `docs/releasing-checklist.md` is read
- **THEN** it links `releasing.md#releasing`

#### Scenario: trusted-publisher details are exact

- **WHEN** `docs/releasing-checklist.md` is read
- **THEN** it names workflow `release.yml` and environment `npm`
- **AND** the `repository.url` step names the expected value `git+https://github.com/Supporterino/Loomwright.git`

### Requirement: README release section links the checklist

`docs/releasing.md` SHALL link `releasing-checklist.md` and SHALL keep the numbered regular-release steps. The first-publish prose paragraph SHALL be one or two sentences and the link. It MUST name `RELEASE_ENABLED` and ADR-0029.

#### Scenario: link present and prose shortened

- **WHEN** the `# Releasing` section of `docs/releasing.md` is read
- **THEN** it contains `releasing-checklist.md`, `RELEASE_ENABLED` and `ADR-0029`
- **AND** it no longer contains `after publishing 0.2.0`
- **AND** it contains `1. Create \`release/vX.Y.Z\`` and `5. Merge the PR`
