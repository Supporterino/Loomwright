# Design: Linux and container sandbox backends

## Context

Today `security.sandbox` is `"auto" | "off"`, and only macOS `sandbox-exec` wraps agent
shells and gates. The policy is a macOS-shaped `SandboxPolicy` plus `seatbeltProfile`,
`sandboxArgv`, `sandboxCommand`, `checkoutPolicy`, `gitWritableDirs` and
`protectedInWorktree` in `packages/core/src/policy/sandbox.ts`. Callers are
`gates/run.ts::runOne`, `plugin/entry.ts::onShellCreate`/`sandboxPolicy`,
`bench/runner.ts::runAccept`, `runtime/adapters/opencode/env.ts::serverEnv` and
`doctor/doctor.ts::checkSandbox`.

Constraints from the request: do not weaken macOS, keep `"auto"` the default, no second
nesting marker, no image builds, no Windows, and keep the `AI_FACTORY_SANDBOX`/`SCRUB`
handshake working with the previously rendered plugin bundle. Installs stay unsandboxed by
default because registry credentials are needed.

## Decisions

### Backend and policy shape

- `SandboxBackend` (`packages/core/src/policy/sandbox.ts`):
  `{ id; detect(): boolean; wrap(command: readonly string[], policy: SandboxPolicy): string[];
  describe(policy: SandboxPolicy): string }`. `command` is argv; `wrap` is pure. The plugin
  converts the wrapped argv to a shell line with the existing quoting (`exec <quoted...>`).
  A `wrapShell` helper keeps `sandboxCommand` behaviour for macOS.
- `SandboxPolicy` gains explicit `readDenied: readonly string[]`, `network: "allow" | "deny"`
  (the effective network for this command), `envPassthrough: readonly string[]` and keeps
  `workspace`, `writable`, `readOnly`, `writableInside`, `home`, `denySecretReads`.
  `checkoutPolicy` and the plugin session policy build these from shared lists plus the
  cache env names (`npm_config_cache`, `npm_config_store_dir`, `BUN_INSTALL_CACHE_DIR`,
  `YARN_CACHE_FOLDER`, `UV_CACHE_DIR`, `GOMODCACHE`, `GOCACHE`, `GOLANGCI_LINT_CACHE`,
  `CARGO_TARGET_DIR`, `PATH`, locale, `TMPDIR`, `CI`, `NO_COLOR`, `TERM`).
- Backends live in `policy/sandbox-macos.ts`, `policy/sandbox-bubblewrap.ts` and
  `policy/sandbox-container.ts`; `sandbox.ts` re-exports the existing helpers so callers and
  the plugin bundle keep compiling. `policy/sandbox-select.ts` holds selection and
  `effectiveNetwork`.
- Rejected: a single wrapper function with `if platform` branches (cannot be snapshotted per
  backend and mixes mount policy with Seatbelt syntax); changing the marker variable name or
  adding `AI_FACTORY_SANDBOX_BACKEND` as a second nesting marker (breaks the old plugin
  bundle handshake and violates the existing spec).

### Selection and marker

`selectSandboxBackend(setting, platform, availability, env)` returns
`{ backend?, reason? }`:
- `"auto"`: darwin with `/usr/bin/sandbox-exec` → macOS; linux with `bwrap` → bubblewrap;
  otherwise none with a reason. Docker/Podman are never auto-selected.
- explicit `"macos" | "bubblewrap" | "docker" | "podman"`: only that backend; unavailable →
  none with a reason (no silent fallback).
- `"off"`: none.

`AI_FACTORY_SANDBOX` stays the only nesting marker. Server env sets `"off"` or the backend
token `"seatbelt"` (macOS, preserving the old bundle's check), `"bubblewrap"`, `"docker"`,
`"podman"`. Wrapped children get `"wrapped"` in env and in the plugin shell line. A
`"wrapped"` or `"off"` marker disables wrapping everywhere. Network and container image are
passed separately (`AI_FACTORY_SANDBOX_NETWORK`, `AI_FACTORY_SANDBOX_IMAGE`) and are
configuration, not markers. Old plugin bundles ignore unknown backend tokens (no sandbox
rather than a broken shell), which is the known migration cost until the bundle is updated on
the base branch; the handshake variable names do not change.

### macOS backend (unchanged guarantees)

`seatbeltProfile` keeps the same rules and ordering: deny workspace writes, allow writable,
deny `readOnly`, allow `writableInside`, deny `HOME_WRITE_DENY`/`SYSTEM_WRITE_DENY`, deny
`HOME_READ_DENY`, optional secret rules, deny `git-credential-*` exec and port 22 outbound.
`network` is ignored by the macOS backend; the existing port-22 and helper denies remain.
`doctor` and docs state that macOS does not enforce `security.network`. Rejected: adding
`(deny network*)` to Seatbelt in this change (unverified against Node/TLS on macOS and not
required by the request; documented as a macOS limitation instead).

### Bubblewrap backend (Linux)

- `detect`: `process.platform === "linux"` and `bwrap` found (PATH lookup or `/usr/bin/bwrap`).
- `wrap` argv: `bwrap --die-with-parent --unshare-pid --unshare-ipc --unshare-uts
  --proc /proc --dev /dev --tmpfs /tmp` + mounts + optional `--unshare-net` + `--` + command.
  `--die-with-parent` prevents orphans; private `/tmp` is a fresh tmpfs, not host `/tmp`.
- Mounts: read-only bind system roots (`/usr`, `/bin`, `/sbin`, `/lib`, `/lib64`, `/etc`,
  `/opt`) and explicit host toolchain roots (`~/.bun`, `~/.rustup`, `~/.cargo/bin`,
  `~/.cargo/registry`, `~/.cargo/git`, `~/.nvm`, `~/.local/share/mise`, `~/.pyenv`,
  `~/go/pkg/mod`), skipping nonexistent paths. Writable: `policy.writable` (`--bind`).
  Then re-apply `readOnly` as read-only binds and `writableInside` as writable binds
  (git admin dir, git objects, `.factory/cache`, architect folders). For read-only parent
  `.git` plus writable index/objects, bind the existing writable children after; missing
  destinations are skipped or created only when their parent is writable.
- Credentials/secrets: `readDenied` paths are never exposed. Because the minimal root does
  not mount `$HOME`, credential dirs are naturally absent; explicit masks (`--tmpfs` for
  dirs, `/dev/null` read-only bind for files) cover paths that would otherwise be visible
  from a bound toolchain or worktree. Workspace secrets (`.env` except example files,
  `.netrc`, `.git-credentials`, keys, kubeconfig, tfstate, `.factory/opencode`) are masked
  only when `denySecretReads` is true, so gates can still read `.env` as today.
- Environment: set `GIT_ASKPASS`/`SSH_ASKPASS` to `/bin/false`, `GIT_TERMINAL_PROMPT=0`,
  clear credential helpers through appended `GIT_CONFIG_COUNT` /
  `GIT_CONFIG_KEY_n=credential.helper` / `GIT_CONFIG_VALUE_n=""`, remove `SSH_AUTH_SOCK`.
  The wrapper receives the caller's curated env (scrubbed by `agentProcessEnv`); the backend
  additionally drops scrub-list variables and passes only safe `envPassthrough` names (not
  `PATH` or `TMPDIR`, which the image and private `/tmp` supply) for the container path.
- Toolchain caches: `cacheEnv` dirs are writable; no extra cache path is required for TS,
  Go, Python or Rust beyond `.factory/cache` and toolchain read-only roots. Any repo needing
  another cache sets it through existing cache env or the tool's own worktree output; docs
  list the cache directories.

### Container backend (explicit, macOS and Linux; not Windows)

Implements `docker` and `podman`, selected only explicitly. Default image
`loomwright/toolchains:latest` is a placeholder documented as "must contain the repo
toolchains; build or pull it yourself". `wrap` argv: `<docker|podman> run --rm --init
--pull=never --read-only --user <uid>:<gid> --workdir <cwd> --tmpfs /tmp` plus mounts, `-e NAME`
for each safe `envPassthrough` name except `PATH` and `TMPDIR` (the image supplies `PATH` and
`TMPDIR=/tmp` points at the private tmpfs), `--network none` for effective deny or the default
network, the image, and the command. `--read-only` makes the image root read-only; only mounted
writable paths can change. Mounts are the same minimal set: `policy.writable` and
`writableInside` rw, existing `readOnly` paths ro (nested mounts inside the worktree), never
`$HOME`, credential paths, `readDenied`, workspace run state or the Docker/Podman socket. A
missing writable-inside child such as `.git/index.lock` cannot be bind-mounted alone, so the
shared override promotes its read-only parent (`.git`) to rw and re-protects its other existing
siblings read-only.
`--pull=never` guarantees the backend never pulls or builds; doctor/self-test reports a
missing image with build/pull guidance. The image must contain toolchains, so no host
toolchain binds are added. Rejected: building an image in this change (out of scope and
would need network/toolchain management), auto-selecting Docker (changes default behaviour),
and mounting the whole workspace (breaks run-state/credential isolation).

### Network policy

`effectiveNetwork(setting, phase)`:
- `"allow"`: `allow` for shell, gate, install (current behaviour).
- `"install-only"`: `deny` for shell/gate, `allow` for install.
- `"deny"`: `deny` for all phases.

Bubblewrap adds `--unshare-net` for effective deny; containers use `--network none` for
deny and default otherwise. Installs stay unsandboxed for `allow`/`install-only` (registry
credentials keep working); for `deny`, `installDeps` wraps install commands in the active
backend with effective network deny. `installDeps` takes an optional security config so
pipeline and quick callers pass it; direct/test calls without it keep today's behaviour.
Cross-repo artifact `build`/`after` steps stay unsandboxed as before (documented residual).
macOS ignores the network setting (see above).

### Doctor

`checkSandbox` (ignoring the process nesting marker for selection, as today) emits:
- `sandbox`: `warn` for `off`/no backend/unavailable explicit backend with prerequisite,
  reason and fix (`install bubblewrap`, `set security.sandbox`, etc.); `ok` naming the backend
  and `describe(policy)` when active.
- `sandbox self-test` (only when a backend is active): spawn the backend in a `mkdtemp`
  workspace with a control write inside, a write outside and a read of a canary credential
  file under a fake `HOME`; `ok` only when control succeeds and both escapes fail, `fail`
  naming the escaped probe and truncated output, `warn` skipped when
  `AI_FACTORY_SANDBOX=wrapped` (macOS cannot nest). Doctor remains read-only outside its
  temp directory and cleans it up.
- Rejected: making self-test failures doctor `fail` when the backend binary is present but
  nested (would make a wrapped gate fail doctor); skip with `warn` there.

### Denial guidance

`policy/sandbox-hint.ts::sandboxDenialHint(text, backend)` matches denial signatures
(Seatbelt: `Operation not permitted`; bwrap/container: `Operation not permitted`,
`Permission denied`, `Read-only file system`) and returns a one-line hint naming the
troubleshooting `Operation not permitted` row and ADR-0065. `runOne` appends it to a failed
gate's compacted/redacted output only when the gate was wrapped; unsandboxed gates and
unrelated failures do not get it. Troubleshooting docs extend the existing row with Linux
text and `security.network`.

### Config, schema, render and docs

- `SecurityConfig` gains `network` (`allow|install-only|deny`, default `allow`) and
  `container: { image: string non-empty default "loomwright/toolchains:latest" }`; `sandbox`
  enum adds `bubblewrap`, `docker`, `podman`, `macos`. `CONFIG_SCHEMA_VERSION` stays `4` and
  no migration is added: all keys are defaulted, older configs load, `update` completion adds
  them.
- `config/render.ts` canonical `security` block renders `sandbox`, `network` and
  `container.image` with a comment naming the auto order and explicit backends.
  `configJsonSchema()` in `render/workspace.ts` picks up the new zod schema automatically.
- Docs: configuration table rows, troubleshooting Linux row, install prerequisites
  (bubblewrap, image toolchains), architecture enforcement matrix/known limits, ADR-0065
  (`# 0065 — ...`, extends ADR-0026), ADR-0026 cross-reference, decisions index, README note,
  minor changeset `.changeset/add-linux-sandbox-backends.md`, and regenerated
  `templates/plugin/factory-plugin.txt` (`bun run build:plugin`). `docs/deprecations.md` keeps
  the handshake note and names the new backend tokens as internal names.
- Tests: `core/test/sandbox.test.ts` updated for Linux auto selection; new backend snapshot
  and policy tests; `core/test/sandbox-escape.test.ts` skipped per backend; doctor tests;
  TS/Go/Python/Rust fixture gate test; `test/docs.test.ts`, `test/config.test.ts`; refresh
  `test/timings.json`. CI installs `bubblewrap` on Ubuntu (and relaxes Ubuntu 24.04's
  unprivileged-userns AppArmor restriction if present) before `bun run test`; bwrap tests
  probe usability and skip with a reason when the kernel blocks user namespaces so local
  macOS/CI never false-fail.

## Contract changes

None configured. Internal cross-process contract: the `AI_FACTORY_SANDBOX` marker values and
the `AI_FACTORY_SCRUB` variable names are preserved; new backend config env variables are
additive. Generated editor schema and rendered config comments change (tested).

## Risks

- **Ubuntu 24.04 user namespaces.** `bwrap` can fail under AppArmor's unprivileged-userns
  restriction; CI installs `bubblewrap` and may set
  `kernel.apparmor_restrict_unprivileged_userns=0`; tests probe first and skip with a reason
  when unusable. If the runner policy forbids sudo sysctl, the bwrap escape tests would skip.
- **Default image placeholder.** `loomwright/toolchains:latest` is a documented local tag,
  not a published image; users selecting docker/podman must build or choose an image.
- **Container nested mounts.** Docker/Podman handling of ro submounts inside a rw worktree
  bind varies by version; the implementation should skip nonexistent paths and verify with
  container tests where available. If nested ro is unsupported, the container backend must
  refuse rather than silently mount protected paths writable.
- **Old plugin bundle.** Until `templates/plugin/factory-plugin.txt` is updated on the base
  branch, a new CLI with a new backend marker runs under the old plugin and is not wrapped;
  the handshake names are unchanged to avoid breaking mid-change.
- **`deny` installs.** Wrapping installs without network breaks fresh installs that need
  registry access; this is the intended meaning of `deny` but users must pre-populate caches
  or use `install-only`.
- **Cross-repo sync.** Artifact build/`after` steps stay unsandboxed as before; `deny` does
  not apply to them in this change (documented residual).
- **Network exfiltration with `allow`.** The default preserves today's ability for agent code
  to reach the network; ADR-0065 states this is not a security boundary against a
  root-equivalent or network-exfiltrating model.
- **macOS network policy.** `security.network` is not enforced on macOS beyond the existing
  port-22/helper denies; docs and doctor say so.
- **Container image trust and Docker socket.** The backend never mounts the Docker/Podman
  socket, but the operator's image is trusted code and has whatever toolchains it carries.
