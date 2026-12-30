# user-guide Specification

## Purpose

Guide pages describe the sandbox settings, backends, network policy and Linux troubleshooting.

## ADDED Requirements

### Requirement: Configuration guide lists sandbox settings

`docs/guide/configuration.md` SHALL list `security.sandbox` values `"auto"`, `"bubblewrap"`,
`"docker"`, `"podman"`, `"macos"`, `"off"`, `security.network` values `"allow"`,
`"install-only"`, `"deny"` (default `"allow"`, not enforced on macOS), and
`security.container.image` default `loomwright/toolchains:latest` plus the writable
`.factory/cache` paths.

#### Scenario: configuration guide lists the new keys and defaults

- **WHEN** the `security.sandbox`, `security.network` and `security.container.image` rows of `docs/guide/configuration.md` are read
- **THEN** the sandbox row contains every accepted value and `"auto"`
- **AND** the network row contains `"allow"`, `"install-only"`, `"deny"` and says macOS does not enforce it
- **AND** the container row contains `loomwright/toolchains:latest` and says the image must contain the toolchains
- **AND** the guide names the writable `.factory/cache` directories

### Requirement: Troubleshooting guide covers Linux sandbox denials

`docs/guide/troubleshooting.md` SHALL extend the `Operation not permitted` row with the Linux
denial texts `Permission denied` and `Read-only file system`, name `security.sandbox` and
ADR-0065, and keep the macOS guidance.

#### Scenario: troubleshooting covers Linux denial text

- **WHEN** `docs/guide/troubleshooting.md` is read
- **THEN** the `Operation not permitted` row mentions `Permission denied`, `Read-only file system`, `security.sandbox` and ADR-0065
- **AND** it still covers the macOS `Operation not permitted` guidance

### Requirement: Install guide names sandbox prerequisites

`docs/guide/install.md` SHALL mention `bubblewrap` as the Linux sandbox prerequisite and say
that a container backend image must contain the repository toolchains.

#### Scenario: install page mentions the Linux and container prerequisites

- **WHEN** `docs/guide/install.md` is read
- **THEN** it mentions `bubblewrap` as the Linux sandbox prerequisite
- **AND** it mentions that a container backend image must contain the toolchains

### Requirement: Docs tests cover the new sandbox keys

`test/docs.test.ts` SHALL include `security.network`, `security.container.image` and the new
`security.sandbox` values in its configuration key assertions without weakening existing
documentation checks.

#### Scenario: docs tests include the new keys

- **WHEN** `test/docs.test.ts` is read
- **THEN** its configuration key list contains `security.network`, `security.container.image` and the new sandbox values
- **AND** existing documentation assertions remain without weakening
