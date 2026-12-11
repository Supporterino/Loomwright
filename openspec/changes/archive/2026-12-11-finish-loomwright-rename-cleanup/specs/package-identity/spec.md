## REMOVED Requirements

### Requirement: Package URLs stay unchanged for now

**Reason**: The repository has moved to `Supporterino/Loomwright`, and npm trusted publishing requires `repository.url` to match the GitHub repository the release workflow runs in. The user decided to flip the URLs.

**Migration**: Replaced by "Package URLs point at the Loomwright repository" below. There is nothing for users to migrate; GitHub redirects the old URLs.

## ADDED Requirements

### Requirement: Package URLs point at the Loomwright repository

Both the root `package.json` and the published `packages/cli/package.json` SHALL point at `Supporterino/Loomwright`:
- `repository.url` SHALL be `git+https://github.com/Supporterino/Loomwright.git`
- `homepage` SHALL be `https://github.com/Supporterino/Loomwright#readme`
- `bugs.url` SHALL be `https://github.com/Supporterino/Loomwright/issues`

Neither manifest MAY contain `Supporterino/AI-Factory` or `supporterino/ai-factory`, in any letter case.

#### Scenario: the published manifest points at the Loomwright repository

- **WHEN** `packages/cli/package.json` is read
- **THEN** `repository.url` is `git+https://github.com/Supporterino/Loomwright.git`
- **AND** `homepage` is `https://github.com/Supporterino/Loomwright#readme`
- **AND** `bugs.url` is `https://github.com/Supporterino/Loomwright/issues`

#### Scenario: the root manifest points at the Loomwright repository

- **WHEN** the root `package.json` is read
- **THEN** `repository.url`, `homepage` and `bugs.url` equal the values above

#### Scenario: no old repository URL remains in either manifest

- **WHEN** both manifests are lower-cased and searched
- **THEN** neither contains `supporterino/ai-factory`
