# Change: Linux and container sandbox backends

## Why

The OS sandbox only exists on macOS (`sandbox-exec`). On Linux agent shells and gates run
unsandboxed, and `doctor` only warns; the container path is missing too. Unattended runs and
the planned coding-node/VM setup need the same kernel-level guarantees on Linux and an opt-in
container option on macOS and Linux (not Windows). The macOS profile and the default remain unchanged, but the
backend becomes selectable and policy-driven.

## What Changes

- Refactor the sandbox behind a `SandboxBackend` interface (`detect`, `wrap(command, policy)`,
  `describe`) and extend `SandboxPolicy` with read-denied paths, network mode and env
  passthrough. macOS Seatbelt becomes the `macos` backend without weakening its profile.
- Add a Linux `bubblewrap` (`bwrap`) backend: read-only system/toolchain binds, read-write only
  the session worktree, submodule git dirs and factory caches, private `/tmp`, PID/IPC/UTS
  namespaces, credential paths unmounted, git/ssh credential helpers disabled via environment.
- Add a `docker`/`podman` container backend selected explicitly (`"docker"`, `"podman"`), using
  `security.container.image` (default `loomwright/toolchains:latest`), mounting only the
  session's writable paths and read-only protected paths; the image must contain toolchains and
  is never built or pulled by this change.
- Extend `security.sandbox` to `"auto"` (default), `"bubblewrap"`, `"docker"`, `"podman"`,
  `"macos"` and `"off"`. `"auto"` resolves macOS `sandbox-exec` → Linux `bwrap` → none with a
  reason. Keep `CONFIG_SCHEMA_VERSION` at `4` and add no migration; render and completion add
  the new defaulted keys and the generated editor schema exposes them.
- Add `security.network`: `"allow"` (default), `"install-only"` and `"deny"`. Enforce it for
  bubblewrap and containers; installs stay unsandboxed for `allow`/`install-only` and are
  wrapped without network for `deny`. macOS keeps its existing denies and does not enforce the
  network setting; `doctor` and docs say so honestly.
- Extend `AI_FACTORY_SANDBOX` marker values to carry backend tokens while keeping the
  no-second-marker nesting guard; wire gates, plugin shell hook, bench runner and opencode
  server env to the selected backend.
- Make `doctor` report the active backend, what it enforces and a write-outside/canary-read
  self-test; warn clearly when no backend is active.
- Map sandbox denials to the existing `Operation not permitted` troubleshooting guidance and
  extend the troubleshooting table with Linux denial text.
- Unit-test policy generation and argv snapshots per backend, add conditional escape-attempt
  tests (bubblewrap on Ubuntu CI), fixture gates for TS, Go, Python and Rust, ADR-0065
  (extends ADR-0026) and a minor changeset.

## Capabilities

### New Capabilities

- `sandbox-backends`: backend abstraction, bubblewrap and container backends, backend selection,
  network policy, doctor reporting/self-test, denial guidance and backend test/CI coverage.

### Modified Capabilities

- `sandbox-enforcement`: nesting marker values and backend tokens, and the off-macOS residual
  risk record.
- `config-completion`: security block rendering, completion of new keys, and generated editor
  schema without a schema-version bump or migration.
- `user-guide`: configuration and troubleshooting docs for the new sandbox settings.
- `documentation`: ADR-0065, architecture enforcement/limits, changeset and docs assertions.

## Impact

- **Repo:** `loomwright` only.
- **APIs/config:** `security.sandbox` enum gains `bubblewrap`, `docker`, `podman`, `macos`;
  new `security.network` and `security.container.image` with defaults; generated
  `.opencode/schemas/factory.config.schema.json` and config completion pick them up.
- **Runtime:** gate runner, plugin shell hook, bench runner, opencode server env, dependency
  installs (`deny` only), `doctor`, policy helpers and the bundled plugin
  `templates/plugin/factory-plugin.txt`.
- **Docs:** configuration, troubleshooting, install guide, architecture page, ADR-0065 plus
  ADR-0026 cross-reference, decisions index, changeset.
- **Data:** none; no run-state, contract or config schema migration. Defaults for existing
  configs remain `sandbox: "auto"`, `network: "allow"`.
- **CI:** Ubuntu runner installs `bubblewrap` so the bubblewrap escape tests run.
