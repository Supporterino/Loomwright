# config-completion Specification

## Purpose

Rendering and completion of the new sandbox settings without a schema-version bump.

## ADDED Requirements

### Requirement: Security keys render and complete without migration

`renderInitialConfig` SHALL render `security.sandbox: "auto"`, `security.network: "allow"`
and `security.container.image: "loomwright/toolchains:latest"` with a comment naming the auto
order and explicit backends. `completeConfigText` SHALL add missing security keys to an
existing schemaVersion 4 config while keeping values and comments. `CONFIG_SCHEMA_VERSION`
MUST stay `4`, `MIGRATIONS` MUST stay unchanged, and the generated editor schema MUST carry
the enums and defaults.

#### Scenario: fresh render shows the security defaults and comment

- **WHEN** `renderInitialConfig` renders a detection
- **THEN** the parsed config has `security.sandbox` `"auto"`, `security.network` `"allow"` and `security.container.image` `"loomwright/toolchains:latest"`
- **AND** the `security` block has a `//` comment naming the auto order and explicit backends

#### Scenario: completion adds security keys to an older config

- **WHEN** `completeConfigText` receives a schemaVersion 4 config with `security: { sandbox: "off" }` and a comment
- **THEN** the result adds `network: "allow"` and `container: { image: "loomwright/toolchains:latest" }`
- **AND** the existing `sandbox: "off"` value and comments stay unchanged
- **AND** completing the result again changes nothing

#### Scenario: schema version, migrations and editor schema

- **WHEN** `CONFIG_SCHEMA_VERSION`, `MIGRATIONS` and the generated `.opencode/schemas/factory.config.schema.json` are inspected
- **THEN** the version is `4` and migrations remain `1→2`, `2→3` and `3→4`
- **AND** the schema carries the sandbox enum including `bubblewrap`, `docker`, `podman` and `macos`, the network enum and the container image default
