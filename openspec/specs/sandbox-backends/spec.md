# sandbox-backends Specification

## Purpose

OS sandbox backends for agent shells and gates: macOS Seatbelt, Linux bubblewrap and opt-in
Docker/Podman containers, with a shared policy, selection, network policy, doctor self-test
and denial guidance.

## Requirements

### Requirement: SandboxBackend interface and SandboxPolicy

`packages/core/src/policy/sandbox.ts` SHALL export `SandboxBackend` with `detect()`,
`wrap(command, policy)` and `describe(policy)`, and `SandboxPolicy` with `workspace`,
`writable`, `readOnly`, `writableInside`, `readDenied`, `home`, `network`, `envPassthrough`
and `denySecretReads`. `wrap` SHALL return an argv array without running it. macOS Seatbelt
MUST be one backend; existing exported helpers MUST keep their behaviour.

#### Scenario: a task worktree policy describes every boundary

- **WHEN** the checkout policy is built for a task worktree under a workspace
- **THEN** it lists the worktree in `writable`, the protected worktree paths in `readOnly`, and git's admin dir and objects plus `.factory/cache` in `writableInside`
- **AND** `readDenied` names the credential paths and workspace secret files for an agent shell
- **AND** `network` is the effective mode and `envPassthrough` contains the cache and safe session variables

#### Scenario: wrap is pure and describe names enforcement

- **WHEN** each backend's `wrap` and `describe` is called with one policy
- **THEN** `wrap` returns that backend's argv and leaves the policy and command arrays unchanged
- **AND** `describe` returns a non-empty string naming the backend and what it enforces

### Requirement: macOS Seatbelt backend preserves its guarantees

macOS `sandbox-exec` SHALL remain the `macos` backend. On darwin with `/usr/bin/sandbox-exec`,
`wrap` MUST emit the existing Seatbelt profile: workspace writes denied except `writable`,
`readOnly` denied, `writableInside` allowed, home rc/git/ssh/opencode/autostart/PATH writes
denied, `HOME_READ_DENY` paths denied, workspace secrets denied when `denySecretReads` is
true, credential-helper exec denied and port 22 denied. Existing Seatbelt output MUST NOT
weaken.

#### Scenario: the default profile keeps every rule

- **WHEN** `seatbeltProfile` renders the default agent policy with a home directory
- **THEN** the profile contains `(deny file-write*` for the workspace, the home write-deny paths and `/usr/local/bin`
- **AND** it contains `(deny process-exec (regex #"/git-credential-[^/]*$"))` and `(deny network-outbound (remote tcp "*:22"))`
- **AND** it contains the `HOME_READ_DENY` subpaths and, with `denySecretReads`, the workspace secret rules

#### Scenario: macOS wrapping still uses sandbox-exec

- **WHEN** the macOS backend wraps `["/bin/sh", "-c", "true"]`
- **THEN** the argv starts with `/usr/bin/sandbox-exec`, `-p` and the profile
- **AND** `sandboxCommand` quotes the same wrapped shell line safely

#### Scenario: macOS ignores the network setting

- **WHEN** the Seatbelt profile is built for `network: "allow"`, `"install-only"` and `"deny"`
- **THEN** all three profiles are identical and keep only the existing port-22 and helper denies

### Requirement: Backend selection and config settings

`security.sandbox` SHALL accept `"auto"` (default), `"bubblewrap"`, `"docker"`, `"podman"`,
`"macos"` and `"off"`. `selectSandboxBackend` MUST resolve `"auto"` in order: `sandbox-exec`
on darwin, `bwrap` on linux, then no backend with a reason. Each explicit value MUST select
only that backend, with no silent fallback; if unavailable the result is no backend with a
reason. `"off"` selects none. `CONFIG_SCHEMA_VERSION` MUST stay `4` with no new migration.

#### Scenario: auto follows the documented order

- **WHEN** `selectSandboxBackend("auto", platform, binaries)` runs with `sandbox-exec` and `bwrap` present
- **THEN** darwin selects the macOS backend and linux selects bubblewrap
- **AND** with neither present the result is no backend with a warning reason
- **AND** docker and podman are never chosen by `"auto"`

#### Scenario: explicit settings do not fall back

- **WHEN** `security.sandbox` is `"docker"` and docker is missing, or `"macos"` on linux, or `"bubblewrap"` on darwin
- **THEN** the selection is no backend with a reason naming the setting and prerequisite
- **AND** an available explicit `"docker"`, `"podman"` or `"bubblewrap"` selects only that backend

#### Scenario: off and unknown values

- **WHEN** `security.sandbox` is `"off"`
- **THEN** the selection is no backend with the off reason
- **AND** parsing a config with `"wsl"` fails validation

#### Scenario: existing configs load with unchanged defaults

- **WHEN** a schemaVersion 4 config with only `security.sandbox` is parsed
- **THEN** `security.network` is `"allow"` and `security.container.image` is `"loomwright/toolchains:latest"`
- **AND** `CONFIG_SCHEMA_VERSION` is `4` and the migration list still contains `1→2`, `2→3`, `3→4`

### Requirement: Network policy modes and effective phase

`security.network` SHALL accept `"allow"` (default), `"install-only"` and `"deny"`.
`effectiveNetwork(setting, phase)` SHALL return `"allow"` for every phase on `"allow"`,
`"allow"` only for `"install"` and `"deny"` for `"shell"`/`"gate"` on `"install-only"`, and
`"deny"` for every phase on `"deny"`.

#### Scenario: the effective-network table

- **WHEN** `effectiveNetwork` is called for each mode and the phases `shell`, `gate` and `install`
- **THEN** `"allow"` returns `allow` for all three
- **AND** `"install-only"` returns `deny`, `deny`, `allow`
- **AND** `"deny"` returns `deny` for all three

### Requirement: Network enforcement per backend

bubblewrap `wrap` SHALL add `--unshare-net` only when the policy's effective network is
`"deny"`. Docker and podman `wrap` SHALL pass `--network none` for `"deny"` and their default
network otherwise. The macOS backend SHALL ignore `security.network`; `doctor` and docs MUST
state that macOS keeps only its existing port-22 and credential-helper denies.

#### Scenario: bubblewrap toggles --unshare-net

- **WHEN** bubblewrap wraps a policy with effective network `"allow"` and one with `"deny"`
- **THEN** the allowed argv has no `--unshare-net`
- **AND** the denied argv contains `--unshare-net`

#### Scenario: containers pick the network flag

- **WHEN** docker and podman wrap policies with effective network `"allow"` and `"deny"`
- **THEN** `"allow"` uses the default network (no `--network none`)
- **AND** `"deny"` includes `--network none`

#### Scenario: macOS documentation is honest

- **WHEN** the macOS backend's `describe` and the configuration guide are read
- **THEN** they say macOS does not enforce `security.network` and keeps the port-22 and credential-helper denies

### Requirement: Install step network policy

`installDeps` SHALL run unsandboxed with today's environment when `security.network` is
`"allow"` or `"install-only"`. For `"deny"`, it SHALL wrap install commands with the active
backend and effective network `"deny"`, keeping worktree and cache paths writable and network
off. Gate and shell policies MUST use `effectiveNetwork` for their phase.

#### Scenario: allow and install-only leave installs as today

- **WHEN** the pipeline installs dependencies with `security.network` `"allow"` or `"install-only"`
- **THEN** the install command runs without a sandbox wrapper and with the cache environment
- **AND** a gate or shell policy with `"install-only"` still has effective network `"deny"`

#### Scenario: deny wraps installs without network

- **WHEN** the pipeline installs dependencies with `security.network` `"deny"` and an active backend
- **THEN** the install command runs through the backend with effective network `"deny"`
- **AND** the install policy lists the worktree and `.factory/cache` as writable

### Requirement: Bubblewrap backend argv and detection

`selectSandboxBackend` SHALL select `bubblewrap` only on linux when `bwrap` is found on
`PATH` or at `/usr/bin/bwrap`. Its `wrap` SHALL return argv starting with the resolved `bwrap`
path, with `--die-with-parent`, `--unshare-pid`, `--unshare-ipc`, `--unshare-uts`,
`--proc /proc`, `--dev /dev`, `--tmpfs /tmp`, mount options and `--` before the command.
`describe` MUST name bubblewrap and its confinement.

#### Scenario: linux bwrap argv snapshot

- **WHEN** the bubblewrap backend wraps `["/bin/sh", "-c", "true"]` for a task policy
- **THEN** the argv starts with the `bwrap` path and contains `--die-with-parent`, `--unshare-pid`, `--unshare-ipc`, `--unshare-uts`, `--proc /proc`, `--dev /dev`, `--tmpfs /tmp` and `--` before `/bin/sh`
- **AND** the argv matches the snapshotted order

#### Scenario: bwrap detection is linux-only

- **WHEN** `detect` runs on darwin or on linux without a `bwrap` executable
- **THEN** it returns false
- **AND** the describe text names `bubblewrap` and its mount/namespace confinement

### Requirement: Bubblewrap mounts only writable paths

Bubblewrap `wrap` SHALL read-only bind system and host toolchain directories, read-write
bind only `policy.writable`, re-apply `policy.readOnly` read-only and `policy.writableInside`
writable, and use a private `/tmp`. It MUST NOT expose `policy.readDenied` paths, host `/tmp`
or workspace paths outside `writable`; denied directories and files are masked or omitted.

#### Scenario: writes stay in the worktree and caches

- **WHEN** a sandboxed command writes inside the worktree, `.factory/cache` and the git admin/objects dirs
- **THEN** all three writes succeed
- **AND** writes to a workspace sibling, `.factory/runs`, `$HOME/.zshrc`, a host `/tmp` file and `/etc` fail

#### Scenario: protected worktree paths stay read-only

- **WHEN** a sandboxed command writes `factory.config.jsonc`, `openspec/specs/x` or `.opencode/agents/a.md`
- **THEN** the write fails
- **AND** a write to `.git/index` and `.git/objects` succeeds

#### Scenario: credentials and secrets are not mounted

- **WHEN** the policy has a fake home with `.aws/credentials`, `.ssh/id_ed25519` and `.config/gh/hosts.yml`, and the worktree has `.env` with `denySecretReads`
- **THEN** reading those credential files and `.factory/opencode/opencode.db` fails
- **AND** reading `.env` fails while `.env.example` succeeds
- **AND** the same worktree policy without `denySecretReads` can read `.env`

#### Scenario: host toolchains are readable but not writable

- **WHEN** host toolchain directories such as `~/.cargo/registry`, `~/.rustup` and `~/.bun` exist
- **THEN** sandboxed commands can read them
- **AND** sandboxed commands cannot write them

### Requirement: Bubblewrap disables credential helpers and SSH

Bubblewrap `wrap` SHALL run with `GIT_ASKPASS` and `SSH_ASKPASS` set to a non-interactive
failure, `GIT_TERMINAL_PROMPT=0`, git credential helpers cleared through `GIT_CONFIG_COUNT`/
`GIT_CONFIG_KEY_n`/`GIT_CONFIG_VALUE_n`, and `SSH_AUTH_SOCK` removed. It MUST NOT pass host
credential variables from the scrub list; `envPassthrough` names only safe variables.

#### Scenario: helper and SSH environment is neutralised

- **WHEN** a sandboxed command prints its environment and a marked `GIT_CONFIG_*` entry
- **THEN** `GIT_ASKPASS` and `SSH_ASKPASS` are set to a failure command and `GIT_TERMINAL_PROMPT` is `0`
- **AND** `SSH_AUTH_SOCK`, `GH_TOKEN` and `ANTHROPIC_API_KEY` are absent
- **AND** the git config entries clear `credential.helper`

#### Scenario: a credential helper probe does not run

- **WHEN** a sandboxed git command would invoke a planted `git-credential-probe` helper or an ssh command with a canary key
- **THEN** the helper does not execute
- **AND** ssh cannot authenticate because the key and agent socket are unavailable

### Requirement: Container backend runs commands in a configured image

`security.sandbox: "docker"` or `"podman"` SHALL select the container backend with that
binary on macOS and Linux, not on Windows. `security.container.image` (default
`"loomwright/toolchains:latest"`) MUST
be non-empty. `wrap` SHALL run `<cli> run --rm --init --pull=never --read-only` with the
image, `--workdir`, mounts from the policy, private `/tmp`, forwarded `envPassthrough` names
and effective network. It MUST NOT build or pull images.

#### Scenario: docker and podman argv snapshots

- **WHEN** docker wraps a command for a task policy and podman wraps the same command
- **THEN** the docker argv starts `docker run --rm --init --pull=never --read-only` and the podman argv starts `podman run --rm --init --pull=never --read-only`
- **AND** both name the configured image, the workdir, mounts, `-e` names, the network flag and the command

#### Scenario: container settings validate

- **WHEN** a config sets `security.container.image` to `""` or `security.sandbox` to `"podman"`
- **THEN** the empty image fails validation
- **AND** `"podman"` is accepted and an unavailable podman selects no backend with a reason

#### Scenario: a missing image is reported, never pulled

- **WHEN** the selected container image is not present and the doctor self-test runs
- **THEN** the self-test fails naming the image and the build/pull guidance
- **AND** no image build or pull is attempted by the backend

### Requirement: Container mounts and environment

Container `wrap` SHALL mount `policy.writable` and `policy.writableInside` writable,
existing `policy.readOnly` paths read-only, and forward safe `envPassthrough` names as
`-e NAME` except `PATH` and `TMPDIR` (image `PATH`, `TMPDIR=/tmp`). A missing child like
`.git/index.lock` SHALL promote its read-only parent writable with siblings kept read-only.
It MUST NOT mount `$HOME`, credential paths, `policy.readDenied` or the Docker/Podman socket.
The image MUST supply toolchains; docs MUST say so.

#### Scenario: container mounts stay minimal

- **WHEN** the container backend wraps a task policy with a home and read-denied paths
- **THEN** the argv mounts the worktree, git dirs and cache dirs writable and existing protected paths read-only
- **AND** a missing `.git/index.lock` promotes `.git` writable while its other siblings stay read-only
- **AND** the argv contains no mount of `$HOME`, `~/.ssh`, `~/.aws`, `.factory/opencode`, `/var/run/docker.sock` or `/run/podman/podman.sock`

#### Scenario: only passthrough env is forwarded

- **WHEN** the policy lists `envPassthrough` including `PATH` and `TMPDIR`, and the process environment holds extra credential variables
- **THEN** the argv has `-e NAME` for each other passthrough name and none for `PATH` or credential variables
- **AND** the argv sets `TMPDIR=/tmp` for the private tmpfs and sets credential-helper/SSH denial variables inside the container

#### Scenario: the image requirement is documented

- **WHEN** `docs/guide/configuration.md` and the container backend `describe` are read
- **THEN** they state that `security.container.image` must contain the repository toolchains and that this change does not build images

### Requirement: Callers use the selected backend and marker

Gate runner, plugin shell hook, bench runner and opencode server env SHALL use the selected
backend instead of macOS-only helpers. `AI_FACTORY_SANDBOX` SHALL carry `"off"`, `"wrapped"`,
or the backend token; server env SHALL pass network and image settings separately. A command
already marked `"wrapped"` or `"off"` MUST NOT be wrapped again.

#### Scenario: server env selects the marker and config

- **WHEN** `serverEnv` builds the opencode environment for each selected backend
- **THEN** `AI_FACTORY_SANDBOX` is `"seatbelt"`, `"bubblewrap"`, `"docker"` or `"podman"` respectively, or `"off"` when no backend is active
- **AND** the network setting and container image are passed in separate env variables

#### Scenario: the plugin wraps shells per backend and marks the child

- **WHEN** the plugin's shell hook receives a shell command while `AI_FACTORY_SANDBOX` is `"bubblewrap"` or `"docker"`
- **THEN** the wrapped command starts with that backend's argv and sets `AI_FACTORY_SANDBOX=wrapped` in the line and child env
- **AND** when the marker is `"wrapped"` or `"off"` the command is unchanged

#### Scenario: gates and bench accept scripts are wrapped by the selected backend

- **WHEN** the gate runner or bench runner builds a command with bubblewrap selected
- **THEN** the argv is wrapped by the bubblewrap backend and the child env has `AI_FACTORY_SANDBOX=wrapped`
- **AND** with the marker already `"wrapped"` no backend prefix is added

### Requirement: Doctor reports backend and runs a self-test

`loomwright doctor` SHALL select the sandbox from workspace config ignoring the process
nesting marker and report the active backend and what it enforces in the `security` section.
It MUST warn clearly when `security.sandbox` is `"off"`, no backend is available, or an
explicit backend is unavailable, naming the missing prerequisite and fix. With
`AI_FACTORY_SANDBOX=wrapped`, `doctor` MUST still report the configured backend as ok.

#### Scenario: doctor names the active backend and enforcement

- **WHEN** `loomwright doctor --json` runs on macOS with `security.sandbox: "auto"` or on Linux with bubblewrap installed
- **THEN** the `sandbox` check is `ok` and its detail names `macOS sandbox-exec` or `bubblewrap`
- **AND** the detail states the declared enforcement (writes, credential paths, network/macOS limit)

#### Scenario: doctor warns without a backend

- **WHEN** `security.sandbox` is `"off"`, or `"auto"` on Linux without `bwrap`, or an explicit backend binary is missing
- **THEN** the `sandbox` check is `warn` and names the reason and fix
- **AND** it does not claim a backend is active

#### Scenario: nested marker still reports the configured setting

- **WHEN** `loomwright doctor` runs with `AI_FACTORY_SANDBOX=wrapped` and `security.sandbox` selects an available backend
- **THEN** the `sandbox` check is `ok` for the configured backend

### Requirement: Doctor self-test checks escapes and control write

When a backend is active, `doctor` SHALL run a self-test through it in a temporary workspace:
a control write inside the worktree, a write outside it and a read of a canary credential
file. The `sandbox self-test` check SHALL be `ok` only when the control succeeds and both
escape probes fail; otherwise it is `fail` naming the probe. A `wrapped` process marker SHALL
skip the self-test with a `warn`.

#### Scenario: self-test passes for a working backend

- **WHEN** the self-test runs with macOS Seatbelt or bubblewrap available
- **THEN** the control write inside the worktree succeeds, the outside write fails and the canary credential read fails
- **AND** the `sandbox self-test` check is `ok`

#### Scenario: self-test fails when a probe escapes

- **WHEN** a test backend lets the outside write or the canary read succeed
- **THEN** the `sandbox self-test` check is `fail` and names the escaped probe

#### Scenario: nested self-test is skipped

- **WHEN** the process carries `AI_FACTORY_SANDBOX=wrapped`
- **THEN** the `sandbox self-test` check is `warn` stating that nesting prevents the probe
- **AND** no second sandbox is attempted

### Requirement: Sandbox denial guidance

`sandboxDenialHint(text, backend)` SHALL return guidance pointing at the
`Operation not permitted` row of `docs/guide/troubleshooting.md` when text matches the
backend's denial signatures: `Operation not permitted` for Seatbelt, and also `Permission
denied` or `Read-only file system` for bwrap and containers. The gate runner SHALL append it
to failed output only when the gate ran sandboxed.

#### Scenario: denial signatures map per backend

- **WHEN** `sandboxDenialHint` is called with `Operation not permitted`, `Permission denied` and `Read-only file system`
- **THEN** Seatbelt maps `Operation not permitted` only
- **AND** bubblewrap and container backends map all three
- **AND** unrelated output returns undefined

#### Scenario: failed sandboxed gates gain the hint

- **WHEN** a sandboxed gate fails with a denial output
- **THEN** its output contains the troubleshooting guidance
- **AND** the same failure on an unsandboxed gate or an unrelated failure does not gain it

#### Scenario: troubleshooting table carries Linux denials

- **WHEN** `docs/guide/troubleshooting.md` is read
- **THEN** the `Operation not permitted` row mentions `Permission denied`, `Read-only file system`, `security.sandbox` and ADR-0065

### Requirement: Backend tests, escape probes and CI provisioning

Unit suites SHALL snapshot wrapped argv for macOS, bubblewrap, docker and podman and cover
policy, selection and network modes. Escape tests SHALL attempt a write outside the worktree,
a control write inside, a canary credential read, a git credential helper and ssh, skipping
only without the backend. Ubuntu CI SHALL install `bubblewrap` so bwrap escape tests run. TS,
Go, Python and Rust fixture gates SHALL run inside an active backend when toolchains exist.

#### Scenario: argv and policy unit coverage exists

- **WHEN** the core test suites run
- **THEN** snapshots cover macOS, bubblewrap, docker and podman wrapping and the selection/network tables

#### Scenario: escape tests run when a backend is available

- **WHEN** the escape suite runs on Linux with usable `bwrap` or on macOS with `sandbox-exec`
- **THEN** the outside write, canary credential read, helper probe and ssh probes are refused
- **AND** the control write inside succeeds
- **AND** the suite skips with a stated reason when the backend or binary is unavailable

#### Scenario: Ubuntu CI installs bubblewrap

- **WHEN** `.github/workflows/ci.yml` is read
- **THEN** the Linux test job installs `bubblewrap` before `bun run test`
- **AND** the macOS job stays on `macos-latest`

#### Scenario: language fixture gates pass inside the sandbox

- **WHEN** fixture-gate tests run for TypeScript, Go, Python and Rust repositories with a backend and toolchain present
- **THEN** the gates run inside the selected backend and exit successfully
- **AND** writes land in the worktree or `.factory/cache` cache directories, not outside
- **AND** a test skips only for a missing toolchain or backend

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
