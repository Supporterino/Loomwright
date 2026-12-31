# sandbox-enforcement Specification

## Purpose
TBD - created by archiving change fix-correctness-and-guard-gaps. Update Purpose after archive.

## Requirements

### Requirement: A wrapped command is never wrapped a second time

`AI_FACTORY_SANDBOX` SHALL remain the single nesting marker: `"off"` when no backend is
active, `"wrapped"` in every wrapped child and wrapped shell line, and the selected backend
token (`"seatbelt"`, `"bubblewrap"`, `"docker"`, `"podman"`) in the server environment.
`sandboxEnabled` and the plugin MUST NOT wrap when the value is `"wrapped"` or `"off"` under
any backend. Backend configuration variables MUST NOT act as markers; no second marker
variable is added.

#### Scenario: the marker turns wrapping off

- **WHEN** `sandboxEnabled("auto", "darwin", () => true, {})` is called
- **THEN** it returns true
- **AND** the same call with `{ AI_FACTORY_SANDBOX: "wrapped" }` returns false
- **AND** the same call with `{ AI_FACTORY_SANDBOX: "off" }` returns false
- **AND** the same call with `{ AI_FACTORY_SANDBOX: "seatbelt" }` returns true

#### Scenario: auto selects bubblewrap on Linux only when available

- **WHEN** `sandboxEnabled("auto", "linux", exists, env)` is called with a usable `bwrap`
- **THEN** it returns true without a marker
- **AND** it returns false when `bwrap` is absent, when the setting is `"off"`, or when the marker is `"wrapped"` or `"off"`

#### Scenario: a gate that is already inside a profile is not wrapped again

- **WHEN** the gate runner builds a gate command while the process environment carries
  `AI_FACTORY_SANDBOX=wrapped`
- **THEN** the command runs without a backend prefix for macOS, bubblewrap or container
- **AND** a gate command built with `AI_FACTORY_SANDBOX=seatbelt` or `bubblewrap` carries that backend prefix and the wrapped child sees `AI_FACTORY_SANDBOX=wrapped`

#### Scenario: the plugin marks the shell it wraps

- **WHEN** the plugin's shell hook wraps a command while `AI_FACTORY_SANDBOX=seatbelt` or `bubblewrap`
- **THEN** the generated command contains that backend's executable and sets `AI_FACTORY_SANDBOX=wrapped` for the child shell
- **AND** the hook leaves the command unchanged when `AI_FACTORY_SANDBOX=wrapped` or `off`

#### Scenario: the Seatbelt suite passes while itself under a profile

- **WHEN** the suite runs on macOS with `AI_FACTORY_SANDBOX=wrapped`
- **THEN** `sandboxEnabled("auto")` is false, the suite does not spawn `sandbox-exec` itself and the run passes
- **AND** without the marker the suite still exercises the profile and its probes

#### Scenario: doctor reports the configured setting, not the nesting state

- **WHEN** `loomwright doctor` runs with `AI_FACTORY_SANDBOX=wrapped` and `security.sandbox` selects an available backend
- **THEN** it reports the sandbox as enabled for the workspace
- **AND** it does not report the process as permanently unsandboxed

### Requirement: ADR-0041 records that the nesting guard supersedes it

`docs/decisions/0041-unsandboxed-workspace.md` SHALL state that the nesting guard landed in this
change and that flipping `factory.config.jsonc` to `security.sandbox: "auto"` is a manual,
post-landing step on a protected file. This change MUST leave `factory.config.jsonc` at
`"off"`.

#### Scenario: the ADR says superseded and the setting stays off

- **WHEN** ADR-0041 and `factory.config.jsonc` are read after the change
- **THEN** the ADR says the guard superseded the exception and names the manual flip
- **AND** `security.sandbox` is still `"off"`
- **AND** the ADR contains no capitalised product name

### Requirement: The residual sandbox risk is recorded for hosts without Seatbelt

`docs/decisions/0026-hardening-and-sandbox.md` SHALL keep its record that glob-expanded and
other-language secret reads stay heuristic outside Seatbelt. ADR-0065 SHALL supersede the
no-sandbox-outside-macOS consequence: Linux runs bubblewrap, macOS and Linux (not Windows)
can select docker or podman, and hosts with no active backend fall back to the shell parser
and edit-scope checks.

#### Scenario: ADR-0026 names the off-macOS residual

- **WHEN** `docs/decisions/0026-hardening-and-sandbox.md` is read
- **THEN** it states that glob-expanded and other-language secret reads are heuristic off macOS
- **AND** it says the parser and the edit-scope check are the remaining backstop there
- **AND** it contains no capitalised product name

#### Scenario: ADR-0065 supersedes the platform consequence

- **WHEN** `docs/decisions/0065-linux-and-container-sandbox-backends.md` is read
- **THEN** it names Linux bubblewrap, Docker/Podman and the no-backend fallback to the parser and edit-scope check
- **AND** it links or names ADR-0026 as extended or superseded
- **AND** it contains no capitalised product name
