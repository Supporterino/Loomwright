# 0065 — Linux and container sandbox backends

## Context

ADR-0026 added an OS sandbox only on macOS: agent shells and gates run under Seatbelt via
`sandbox-exec`, and `security.sandbox` accepts `"auto"` or `"off"`. On Linux, agent shells and
gates run without kernel confinement, and `doctor` only warns. The container path is also
missing, so unattended runs and coding-node hosts have no equivalent guarantee outside macOS.

The policy inside the Seatbelt profile is macOS-shaped: a workspace, writable directories,
protected read-only paths, writable paths inside the workspace, read-denied credential paths
and the secret-read switch for agent shells. Linux and container backends need the same
policy with their own mechanism: namespaces and mounts for `bwrap`, and a read-only container
root filesystem with minimal mounts for `docker` and `podman`. Network policy and a
configurable container image are also needed without changing the default behaviour on macOS.

## Decision

- **Backend interface.** The sandbox is a `SandboxBackend` with `detect()`,
  `wrap(command, policy)` and `describe(policy)`. `wrap` returns an argv array without running
  it, and `describe` names the backend and what it enforces. `SandboxPolicy` carries
  `workspace`, `writable`, `readOnly`, `writableInside`, `readDenied`, `home`, `network`,
  `envPassthrough` and `denySecretReads`. The existing macOS helpers keep their behaviour.
- **Backends.** macOS keeps `sandbox-exec` as the `macos` backend with the same Seatbelt
  profile. Linux adds `bwrap` (bubblewrap) as the `bubblewrap` backend. macOS and Linux can
  select the `docker` or `podman` container backend explicitly; Windows resolves to no backend
  with a reason because container bind mounts need POSIX host paths.
- **Selection.** `security.sandbox` accepts `"auto"` (default), `"bubblewrap"`, `"docker"`,
  `"podman"`, `"macos"` and `"off"`. `"auto"` selects macOS `sandbox-exec` on macOS, Linux
  `bwrap` on Linux, then no backend with a reason. It never auto-selects `docker` or `podman`.
  An explicit value selects only that backend with no silent fallback; an unavailable backend
  resolves to no backend with a reason. `"off"` selects none. `CONFIG_SCHEMA_VERSION` stays
  `4` with no new migration.
- **Bubblewrap confinement.** `bwrap` runs with `--die-with-parent`, PID, IPC and UTS
  namespaces, a private `/tmp`, read-only system and host toolchain binds, and read-write
  binds only for the policy's writable paths. It re-applies protected read-only paths and
  writable paths inside the workspace (git admin and object dirs, `.factory/cache`). A
  read-only workspace parent listed in `readOnly` (for read-only roles and the architect) is
  bound before writable children so those children win. It never exposes read-denied paths,
  host `/tmp` or writable workspace paths outside `writable`. It disables git credential
  helpers and SSH with environment settings and clears `SSH_AUTH_SOCK`. It adds
  `--unshare-net` only when the effective network is denied.
- **Container confinement.** `docker` and `podman` run
  `<cli> run --rm --init --pull=never --read-only` with the configured image, the workdir,
  minimal read-write and read-only mounts, a private `/tmp`, forwarded `envPassthrough` names
  and the effective network. It sets `LOOMWRIGHT_AGENT=1`, `AI_FACTORY_AGENT=1`, the push-block
  `GIT_CONFIG_*` entries, `GIT_TERMINAL_PROMPT=0` and disabled credential helpers and SSH, so
  container gates and installs cannot push. `security.container.image` defaults to
  `loomwright/toolchains:latest`. The image must contain the repository toolchains; the
  backend never builds or pulls images. The placeholder tag is not published, so the operator
  builds or pulls an image and sets the key. It masks read-denied paths and workspace secrets
  that fall inside writable mounts (`--tmpfs` for directories, a `/dev/null` bind for files),
  and never mounts `$HOME`, credential paths outside those mounts or the Docker/Podman socket.
- **Network policy.** `security.network` accepts `"allow"` (default), `"install-only"` and
  `"deny"`. `"allow"` allows network for shells, gates and installs. `"install-only"` allows
  network only for dependency installs and denies it for shells and gates. `"deny"` denies
  network everywhere. Installs stay unsandboxed for `"allow"` and `"install-only"`, because
  registry credentials must keep working. For `"deny"`, installs run wrapped in the active
  backend without network, so they need pre-populated caches or `"install-only"`. Cross-repo
  artifact `build` and `after` steps stay unsandboxed.
- **Nesting marker.** `AI_FACTORY_SANDBOX` stays the single nesting marker: `"off"`,
  `"wrapped"` or the backend token `"seatbelt"`, `"bubblewrap"`, `"docker"` or `"podman"`.
  Network and image settings travel in separate configuration variables and do not act as
  markers. A `"wrapped"` or `"off"` marker stops wrapping.
- **Doctor.** `doctor` reports the configured backend and what it enforces, warns when the
  setting is off, no backend is available or an explicit backend is unavailable, and runs a
  self-test with a control write inside the worktree, a write outside it and a canary
  credential read. A nested `"wrapped"` process skips the self-test with a warning.

## Consequences

- **Threat model.** This is not a boundary against a malicious model with root-equivalent access
  on the host. It limits what agent shells, gates and installs can read
  and write, so an ordinary mistake or prompt-injected command does not edit the workspace
  outside its session, read credential files or run git and SSH helpers. It does not defend
  the host, the kernel or a user account that can already run arbitrary code.
- **Protected behaviour.**
  - Writes outside the session's directories fail. Read-only roles and the architect can read
    the workspace read-only in Linux and container sandboxes (the architect's two folders stay
    writable).
  - Factory files and `.git` stay read-only inside the worktree when present, while git admin
    and objects plus `.factory/cache` stay writable. A linked worktree's common git dir (HEAD,
    refs, config) is mounted read-only so git can resolve refs inside Linux and container
    sandboxes.
  - Credential files under `$HOME` and read-denied paths stay unreadable; agent shells cannot
    read workspace secrets when `denySecretReads` is true.
  - Git credential helpers and SSH are disabled.
  - Shells and gates have no network when the effective network is denied.
- **Unprotected behaviour.**
  - `security.network: "allow"` permits network exfiltration of anything a command can read.
    Use `"install-only"` or `"deny"` to restrict shells and gates.
  - Writes elsewhere under `$HOME` and in temp directories remain reachable on hosts without
    an active backend and in Seatbelt's write model; the Linux and container backends limit
    mounts and use a private `/tmp`, but reachable host paths stay a residual risk.
  - Windows has no backend. `"auto"` and explicit `"docker"`/`"podman"` resolve to no backend
    with a reason, and the shell parser and edit-scope check remain the backstop.
  - Protected worktree paths that do not exist when the sandbox starts (for example
    `openspec/specs` in a repository without one) get no read-only bind in bubblewrap and
    container backends, because mounting an absent destination would create a placeholder in
    the worktree; a sandboxed command can create such a path inside the writable worktree.
    Seatbelt denies writes by path even when the path is absent. Add the path to the
    repository when a mount backend must keep it read-only.
  - macOS does not enforce `security.network` beyond the existing port-22 and credential-helper
    denies. All three network modes produce the same Seatbelt profile.
  - Hosts with no active backend fall back to the shell parser and edit-scope check; the
    heuristic secret-read checks stay heuristic there. ADR-0026 records that residual.
- **Backend trade-offs.**
  - Seatbelt is the mature default on macOS and its profile does not change. It is
    macOS-only and its network control stays limited to port 22 and helper denies.
  - Bubblewrap gives Linux kernel-level confinement with namespace isolation, but the host
    needs `bubblewrap` and usable unprivileged user namespaces. Host toolchain roots are bound
    read-only, and a missing toolchain or blocked namespace leaves the host without a backend.
  - Docker and Podman work on macOS and Linux and package their own toolchains, but they are
    opt-in, slower and depend on a trusted operator image. The image must contain the
    repository toolchains and is never built or pulled here; the backend never mounts the
    container runtime socket.
- **Config keys.** `security.sandbox` gains `"bubblewrap"`, `"docker"`, `"podman"` and
  `"macos"`; `security.network` and `security.container.image` are new defaulted keys. Old
  configs load unchanged.
- **Relation to ADR-0026.** This ADR extends and supersedes the ADR-0026 consequence that
  there is no sandbox outside macOS. Linux runs bubblewrap, and macOS and Linux can select
  Docker or Podman; hosts with no active backend fall back to the shell parser and edit-scope
  check.
