# sandbox-backends Specification

## ADDED Requirements

### Requirement: Shared PATH binary lookup helper

`detectSandboxAvailability`, the container `which` default and `resolveBwrapPath` SHALL share one PATH binary lookup helper. It MUST read `env.PATH` then `env.Path`, skip empty segments, match `binary` and on `win32` also `binary.exe`, and return the first path where `exists` is true. Only `resolveBwrapPath` MAY fall back to `/usr/bin/bwrap`. Backend selection, availability and container detection MUST keep their current results.

#### Scenario: lookup handles PATH, Path, empty segments and win32 suffix

- **WHEN** the shared lookup is called with `PATH` and `Path` variants, an empty PATH segment and platforms `linux` and `win32`
- **THEN** it skips the empty segment and returns the first existing joined path in order
- **AND** on `win32` it matches `docker.exe` while on `linux` it matches only `docker`

#### Scenario: bubblewrap keeps the fallback while other binaries do not

- **WHEN** `resolveBwrapPath` runs with no `bwrap` on PATH and `exists` true only for `/usr/bin/bwrap`
- **THEN** it returns `/usr/bin/bwrap`, and with `exists` false it returns `undefined`
- **AND** a docker/podman lookup with `/usr/bin/bwrap` present but no PATH match returns `undefined`

#### Scenario: selection and container detection use the shared lookup

- **WHEN** `detectSandboxAvailability` and `containerBackend(...).detect()` run with injected `exists`, platform and, for the container backend, `which`
- **THEN** availability, selection and detection results match the existing tests
- **AND** no module keeps a private `PATH`/`.exe` search loop

### Requirement: Shared host filesystem adapter

Container and bubblewrap backends SHALL build their `MaskHost` with one shared adapter from the injectable `exists`, `isDirectory` and `readdir` options. Defaults MUST use `existsSync` and `statSync`/`readdirSync`, return `false` for non-directories and `[]` for unreadable directories, and swallow filesystem errors. Both backends MUST keep their option seams and produce identical mounts, masks and argv.

#### Scenario: injected host options override defaults

- **WHEN** `containerBackend` and `bubblewrapArgv` run with injected `exists`, `isDirectory` and `readdir`
- **THEN** they use those functions for mounts, masks and directory checks
- **AND** the existing container and bubblewrap argv snapshots pass unchanged

#### Scenario: default adapter swallows filesystem errors

- **WHEN** the shared adapter's default `isDirectory` and `readdir` inspect a missing or unreadable path
- **THEN** `isDirectory` returns `false` and `readdir` returns `[]`
- **AND** the container and bubblewrap backends both receive the same defaults for `exists`, `isDirectory` and `readdir`

### Requirement: Windows doctor sandbox fix guidance

`sandboxUnavailableFix` SHALL be platform-aware on `win32` for every `security.sandbox` value. On Windows it MUST NOT suggest `"auto"`, `"macos"`, `"bubblewrap"`, `"docker"` or `"podman"` as settings; the `off`, `auto`, `macos` and `bubblewrap` fixes MUST use the `Windows has no sandbox backend` wording. The `docker` and `podman` Windows fixes MUST keep `run on macOS or Linux; the container backends need POSIX host paths`. Non-Windows fix strings MUST stay unchanged.

#### Scenario: doctor on win32 with off names no unavailable backend

- **WHEN** `checkSandbox` runs on `win32` with `security.sandbox: "off"`
- **THEN** the `sandbox` check is `warn` and its detail names `off` and `unsandboxed`
- **AND** its fix contains `Windows has no sandbox backend` and none of `"auto"`, `"macos"`, `"bubblewrap"`, `"docker"` or `"podman"`

#### Scenario: doctor on win32 keeps safe fixes for explicit settings

- **WHEN** `checkSandbox` runs on `win32` with `security.sandbox` set to `auto`, `macos`, `bubblewrap`, `docker` or `podman`
- **THEN** the `sandbox` check is `warn`
- **AND** the `auto`, `macos` and `bubblewrap` fixes contain `Windows has no sandbox backend` and no unavailable backend setting suggestion
- **AND** the `docker` and `podman` fixes keep `run on macOS or Linux; the container backends need POSIX host paths`

#### Scenario: non-windows fix strings are unchanged

- **WHEN** `checkSandbox` runs on `darwin` or `linux` with an unavailable setting
- **THEN** each fix string equals the previous platform-specific text, such as Linux `off` naming `"auto"` and the other backends, macOS `auto` restoring `/usr/bin/sandbox-exec`, and Linux `auto` installing bubblewrap
