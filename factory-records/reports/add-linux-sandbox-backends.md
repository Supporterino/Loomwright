# add-linux-sandbox-backends: done

The requester wants the existing macOS-only security.sandbox to become real on Linux and in containers. They want the sandbox refactored behind a SandboxBackend interface with a SandboxPolicy describing writable paths, read-denied paths, network mode and env passthrough; a bubblewrap backend on Linux mirroring macOS guarantees (writes confined to the task worktree plus required git/cache dirs, private /tmp, PID/IPC/UTS namespaces, credential paths unmounted, helpers disabled via env); a docker/podman container backend available on any OS using a configurable image with documented toolchains, included in this change per the user's answer rather than split out; explicit and auto backend selection (auto: macOS sandbox-exec -> bwrap -> none with warning; explicit bubblewrap, docker, podman, macos, off) wired through the config schema, generated editor JSON schema and migration; a security.network policy (allow default, install-only, deny) implemented for bwrap and containers with honest macOS documentation; doctor reporting the active backend, what it enforces, and a write-outside/read-canary self-test; extended denial troubleshooting guidance for Linux; unit tests with argv snapshots per backend plus conditional escape-attempt tests (write outside, read canary secret, run ssh) that run for bwrap on Ubuntu CI; and an ADR extending or superseding ADR-0026 with the threat model, non-goals and backend trade-offs. macOS behaviour and the auto default must not weaken.

## Branches (local only; nothing was pushed)

- loomwright: `change/add-linux-sandbox-backends` at c0f0d9c4001d (54 commits)
- AI repo: `change/add-linux-sandbox-backends` (archive commit c0f0d9c4001d)

## Tasks

- [x] 1.1 (loomwright, task): Refactor `packages/core/src/policy/sandbox.ts` into `SandboxBackend`/`SandboxPolicy` types with the macOS backend in `sandbox-macos.ts`; keep all existing exports and Seatbelt output unchanged and update sandbox tests for the new type fields
- [x] 1.2 (loomwright, task): Extend the security config schema, canonical render comment and completion for `security.sandbox` values, `security.network` and `security.container.image`; keep schema version 4 with no migration and update config/schema tests
- [x] 1.3 (loomwright, task): Implement the bubblewrap backend: argv flags/namespaces, private `/tmp`, read-only system/toolchain binds, writable-only mounts, read-denied masking, helper/SSH env neutralisation and network `--unshare-net`; add argv snapshot and policy unit tests
- [x] 1.4 (loomwright, task): Implement the Docker/Podman container backend: argv flags, `--pull=never`, read-only rootfs, minimal rw/ro mounts, env passthrough, default network/`--network none`, image setting validation; add argv snapshot and mount unit tests
- [x] 1.5 (loomwright, task): Add backend selection (`auto` order and explicit values with no fallback), `effectiveNetwork`, extended marker handling in `sandboxEnabled`, and policy builders carrying `readDenied`, network and `envPassthrough`; add selection and policy tests
- [x] 1.6 (loomwright, task): Wire the selected backend through the gate runner, plugin shell hook, bench runner and opencode server env, pass network/image config env, preserve the `AI_FACTORY_SANDBOX` handshake and rebuild `templates/plugin/factory-plugin.txt`; update their tests
- [x] 1.7 (loomwright, task): Apply `security.network` to dependency installs: leave `allow`/`install-only` unsandboxed and wrap `deny` installs in the active backend without network; pass security config from pipeline/quick installers and add tests
- [x] 1.8 (loomwright, task): Update doctor: report the selected backend and enforcement, warn clearly when off/unavailable, and add the `sandbox self-test` write-outside/canary-read/control probe with the nested-marker skip; add doctor tests
- [x] 1.9 (loomwright, task): Add `sandboxDenialHint` for Seatbelt and bwrap/container denial signatures and append it to failed sandboxed gate output; add hint and gate-run tests
- [x] 1.10 (loomwright, task): Add escape-attempt tests (outside write, inside control write, canary credential read, git credential helper and ssh) parameterised by backend and skipped with a reason when the backend is unavailable
- [x] 1.11 (loomwright, task): Add fixture gate tests proving TypeScript, Go, Python and Rust gates run inside the active sandbox using cache env dirs, skipping only when the toolchain or backend is missing
- [x] 1.12 (loomwright, task): Provision bubblewrap on the Ubuntu CI job (install `bubblewrap` and allow unprivileged user namespaces when the runner restricts them) before the test command
- [x] 1.13 (loomwright, task): Write ADR-0065, index it, cross-reference ADR-0026, update configuration/troubleshooting/install/architecture docs and README, add the minor changeset, update docs tests and the deprecations handshake note
- [x] 1.14 (loomwright, task): Refresh `test/timings.json` for the new and changed test files after all test tasks land
- [x] fix-loomwright-1-1 (loomwright, review-fix): Fix review finding (packages/core/src/policy/sandbox-container.ts:153): Paths under a writable mount are still exposed: an agent shell with `denySecretReads: true` can read `worktree/.env` (an
- [x] fix-loomwright-1-2 (loomwright, review-fix): Fix review finding (packages/core/src/gates/install.ts:65): Those singletons carry the default image, so a configured `security.container.image` is silently ignored for `security.n
- [x] fix-loomwright-1-3 (loomwright, review-fix): Fix review finding (packages/core/src/policy/sandbox.ts:97): For real task worktrees (`.git` file → `<repo>/.git/worktrees/<id>`), bubblewrap and containers mount only those paths, 
- [x] fix-loomwright-1-4 (loomwright, review-fix): Fix review finding (packages/core/src/plugin/entry.ts:310): Bubblewrap and containers mount only `writable`/`readOnly`/`writableInside`, so those roles' shells see no workspace fil
- [x] fix-loomwright-1-5 (loomwright, review-fix): Fix review finding (packages/core/src/gates/run.ts:132): Container `wrap` forwards only `policy.envPassthrough` names via `-e NAME`, so configured `gates.extra[].env` variables 
- [x] fix-loomwright-1-6 (loomwright, review-fix): Fix review finding (packages/core/src/config/schema.ts:338): A config with `image: "bad image"` parses successfully, then `backend.wrap` throws `ContainerImageError` uncaught in `ru
- [x] test-loomwright (loomwright, test): Ensure every scenario of loomwright has a test
- [x] fix-loomwright-2-1 (loomwright, review-fix): Fix review finding (packages/core/src/policy/sandbox-macos.ts:100): Seatbelt rules are last-match-wins: for the architect, writable = its two folders under workspace, then deny readOnly wo
- [x] fix-loomwright-2-2 (loomwright, review-fix): Fix review finding (packages/core/src/plugin/entry.ts:317): .factory/cache is only added to writableInside by callers that pass extra; the plugin's implementer/tester shell policy 
- [x] fix-loomwright-2-3 (loomwright, review-fix): Fix review finding (packages/core/src/policy/sandbox-container.ts:237): AI_FACTORY_SANDBOX=wrapped is set on the host docker CLI env, not inside the container; the wrapped child inside docker/ — 1 failed attempt
- [x] fix-loomwright-2-4 (loomwright, review-fix): Fix review finding (packages/core/src/policy/sandbox-container.ts:246): Gates with gates.extra[].cwd (or monorepo subPaths) and installDeps steps exec with cwd join(worktree, subdir), but the 
- [x] fix-loomwright-2-5 (loomwright, review-fix): Fix review finding (packages/core/src/policy/sandbox-mask.ts:57): collectMaskPaths calls it on the whole worktree on every bwrap/container wrap, so it recurses into target/, dist/, build
- [x] fix-loomwright-2-6 (loomwright, review-fix): Fix review finding (packages/core/src/policy/sandbox-bubblewrap.ts:175): For a plain checkout .git is read-only and .git/index.lock is normally absent, so it is skipped; git cannot create index
- [x] fix-loomwright-2-7 (loomwright, review-fix): Fix review finding (packages/core/src/config/schema.ts:326): Runtime accepts six values but the parsed config type excludes bubblewrap/docker/podman/macos; the shortcut comment 'unt
- [x] fix-loomwright-3-1 (loomwright, review-fix): Fix review finding (packages/core/src/bench/runner.ts:379): Bubblewrap and container policies mount only the worktree, cache and system paths (private /tmp); task.acceptScript does
- [x] fix-loomwright-3-2 (loomwright, review-fix): Fix review finding (packages/core/src/bench/runner.ts:380): Docker/Podman only forward `-e NAME` for envPassthrough names, so accept scripts see no BENCH_* variables. Tasks such as
- [x] fix-loomwright-3-3 (loomwright, review-fix): Fix review finding (packages/core/src/policy/sandbox-container.ts:240): On a macOS host (or any host whose paths differ from the image's) `-e PATH` replaces the image PATH with host paths like — 1 failed attempt
- [x] fix-loomwright-3-4 (loomwright, review-fix): Fix review finding (packages/core/src/gates/install.ts:90): Bubblewrap mounts toolchain roots (~/.cargo/bin, ~/.bun, ~/.rustup, ...) only when policy.home is set. The child PATH st
- [x] fix-loomwright-3-5 (loomwright, review-fix): Fix review finding (packages/core/src/policy/sandbox.ts:241): Each shell command walks every worktree and source tree in the workspace (sync fs) and collectMaskPaths then walks writa
- [x] fix-loomwright-4-1 (loomwright, review-fix): Fix review finding (packages/core/src/policy/sandbox-bubblewrap.ts:32): No test keeps the two lists in sync. Bubblewrap inherits the host process environment and only removes SCRUB_ENV, so a c
- [x] fix-loomwright-4-2 (loomwright, review-fix): Fix review finding (packages/core/src/plugin/entry.ts:393): The plugin hook runs per shell command, so the whole workspace is recursively read and each directory sorted on every sh
- [x] fix-loomwright-5-1 (loomwright, review-fix): Fix review finding (packages/core/src/policy/sandbox-bubblewrap.ts:138): The worktree is mounted rw, so a missing protected path (factory-records, .agents/skills, openspec/specs, .gitmodules, f
- [x] fix-loomwright-5-2 (loomwright, review-fix): Fix review finding (packages/core/src/doctor/sandbox-selftest.ts:111): Container runtime configuration variables such as DOCKER_HOST, DOCKER_CONFIG, CONTAINER_HOST and XDG_RUNTIME_DIR are dro
- [x] fix-loomwright-5-3 (loomwright, review-fix): Fix review finding (docs/architecture.md:209): After this change Linux bwrap and Docker/Podman enforce secret-read denial through mounts/masking; the heuristic wording
- [x] fix-loomwright-6-1 (loomwright, review-fix): Fix review finding (packages/core/src/policy/sandbox-mounts.ts:34): Both runtimes create a missing mount destination on the filesystem under the read-write bind. For a code-repo worktree i
- [x] fix-loomwright-6-2 (loomwright, review-fix): Fix review finding (packages/core/src/policy/sandbox-bubblewrap.ts:156): Bubblewrap aborts setup when a mount destination is a symlink ('Can't mount on symlink destination'). collectSecretPaths
- [x] fix-loomwright-7-1 (loomwright, review-fix): Fix review finding (packages/core/src/policy/sandbox-macos.ts:63): The same security list lives in two files and must be edited in lockstep; adding a credential path in one place leaves t
- [x] fix-loomwright-8-1 (loomwright, review-fix): Fix review finding (packages/core/src/plugin/entry.ts:388): Bubblewrap inherits that empty environment and container wrap forwards `-e NAME` from the docker CLI environment, which 
- [x] fix-loomwright-8-2 (loomwright, review-fix): Fix review finding (packages/core/src/policy/sandbox-bubblewrap.ts:21): It omits ~/.local/bin and ~/go/bin, where standard installs put tools on PATH (official uv installer, pipx, `go install`
- [x] fix-loomwright-8-3 (loomwright, review-fix): Fix review finding (packages/core/src/policy/sandbox-bubblewrap.ts:164): Because the worktree itself is mounted rw, an absent protected path gets no read-only bind; a sandboxed shell can create
- [x] fix-loomwright-9-1 (loomwright, review-fix): Fix review finding (packages/core/src/policy/sandbox-bubblewrap.ts:227): gates/run.ts, gates/install.ts and bench/runner.ts pass an env from agentProcessEnv(), which sets GIT_CONFIG_COUNT=1 and
- [x] fix-loomwright-9-2 (loomwright, review-fix): Fix review finding (packages/core/src/policy/sandbox-container.ts:64): LOOMWRIGHT_AGENT/AI_FACTORY_AGENT and the push-block GIT_CONFIG_KEY_* entry are never forwarded, so inside container gat
- [x] fix-loomwright-9-3 (loomwright, review-fix): Fix review finding (packages/core/src/policy/sandbox-container.ts:218): On win32, where selectSandboxBackend accepts explicit docker/podman (findBinary checks .exe), paths like C:\ws\wt are in
- [x] fix-loomwright-10-1 (loomwright, review-fix): Fix review finding (packages/core/src/policy/sandbox-container.ts:92): Inside a docker/podman container the gate PATH is only the image PATH. TypeScript gates (`eslint`, `tsc`, `vitest`, `jes
- [x] fix-loomwright-10-2 (loomwright, review-fix): Fix review finding (packages/core/src/plugin/entry.ts:331): For bubblewrap and containers, reviewer/orchestrator/architect shells export GOCACHE, BUN_INSTALL_CACHE_DIR and the othe
- [x] fix-loomwright-10-3 (loomwright, review-fix): Fix review finding (packages/core/src/policy/sandbox-select.ts:96): On win32 the win32 early return at lines 74-78 refuses docker and podman explicitly, so the auto reason and doctor fix t

## Spec

Archived as `openspec/changes/archive/2026-12-30-add-linux-sandbox-backends`.

## Review findings

- review:loomwright: [must] packages/core/src/policy/sandbox-container.ts:92 Inside a docker/podman container the gate PATH is only the image PATH. TypeScript gates (`eslint`, `tsc`, `vitest`, `jest`) and Python gates (`ruff`, `pytest`) resolve from the worktree's node_modules/.bin or .venv/bin, so they are not found or use the wrong global tool. Gate binDirs are silently lost for container backends.
- review:loomwright: [should] packages/core/src/plugin/entry.ts:331 For bubblewrap and containers, reviewer/orchestrator/architect shells export GOCACHE, BUN_INSTALL_CACHE_DIR and the other cache paths pointing at .factory/cache, but that path is not mounted writable (workspace is read-only or the cache is not in writable). The first shell on a fresh workspace also computes the mount list before cacheEnvFor creates .factory/cache, so implementer shells can miss the cache mount altogether.
- review:loomwright: [should] packages/core/src/policy/sandbox-select.ts:96 On win32 the win32 early return at lines 74-78 refuses docker and podman explicitly, so the auto reason and doctor fix tell Windows users to select backends that are always unavailable on their platform and contradict the docs' 'Windows has no backend' statement.
- review:loomwright: [should] openspec/changes/add-linux-sandbox-backends/specs/sandbox-backends/spec.md:224 The implementation, its tests and the documentation requirement ('Windows has no backend') all reject docker/podman on win32 with a reason; the 'any OS' wording contradicts the same change's documentation spec and ADR-0065.
- review:loomwright: [nice] packages/core/src/policy/sandbox-container.ts:271 Two copies of platform-dependent binary lookup and filesystem adapters must be kept in sync manually; any fix to one (paths, Windows suffix, error handling) can drift in the other.

## Risks and things not checked

- design: The earlier full change files remain as written in the previous handoff; only the two validation-failing specs were edited.
- design: Shell validation is unavailable in this session, so these edits were verified by reading the files.
- context-packs: packages/core/test/opencode-env.test.ts, config-security.test.ts, sandbox-escape.test.ts, doctor-sandbox.test.ts, sandbox-hint.test.ts, install-sandbox.test.ts, gates-sandbox.test.ts and .changeset/add-linux-sandbox-backends.md are new files not present in the current tree; packs say so explicitly.
- context-packs: Container backend nested read-only mounts inside a writable worktree bind depend on Docker/Podman version; design.md says the implementation must refuse rather than silently mount protected paths writable, noted in 1.4 and 1.8.
- context-packs: Bubblewrap helper/SSH env neutralisation must be expressed in pure argv (--setenv/--unsetenv) or an exported env helper since wrap returns argv only; pack flags this for 1.3/1.6.
- context-packs: README has no existing security/sandbox row matching the configuration guide; 1.13 pack asks for a short note without breaking docs.test.ts assertions.
- context-packs: test/config.test.ts and test/docs.test.ts contain exact comment/text assertions that must be updated in 1.2 and 1.13 respectively; packs cite their line locations.
- 1.12: Did not run the workflow on GitHub Actions; YAML was parsed with the repo's yaml dependency and all local gates passed (format:check, lint, typecheck, test:affected, full test).
- 1.12: If a runner policy forbids sudo sysctl, the bwrap escape tests will probe and skip as designed.
- 1.12: Did not add a changeset since it was outside the task's touches and the task explicitly scoped the change to the workflow.
- 1.1: Did not implement the full checkoutPolicy builder fields (readDenied/network/envPassthrough); design assigns policy builders to task 1.5.
- 1.2: shortcut: config.security.sandbox is statically typed as "auto" | "off" through a documented cast so unchanged callers in gates/run.ts, doctor.ts and opencode/env.ts still typecheck; runtime parsing validates and preserves every backend value. Remove the cast once task 1.5/1.6 widens SandboxSetting.
- 1.2: Did not run the full test suite or refresh test/timings.json (task 1.14); focused suites, architecture and docs tests pass.
- 1.2: The rendered security comment changed; task 1.13 still needs to update docs and docs tests for the new comment/keys.
- 1.13: templates/plugin/factory-plugin.txt was not regenerated here; task 1.6 owns that file and the bundle-current test remains its responsibility.
- 1.13: Biome reformatted the full Markdown tables in decisions/README.md, configuration.md and troubleshooting.md after rows widened, which increases diff size without content changes outside the added rows.
- 1.13: Default image tag loomwright/toolchains:latest is documented as an unpublished placeholder; backend behaviour and doctor/plugin tests depend on the parallel implementation tasks.
- 1.4: The doctor self-test 'missing image reported' half of its scenario belongs to task 1.8 (doctor/sandbox-selftest files are outside this task's touches); this change guarantees --pull=never, no build/pull argv, and describe guidance naming the image.
- 1.4: Nonexistent writable/writableInside sources are skipped to prevent Docker/Podman from creating root-owned host directories for paths such as .git/index.lock; policy builders should create cache dirs before wrapping.
- 1.4: Nested ro binds inside rw worktree binds rely on the runtime applying mount args in order (parent before child); documented as a shortcut comment and noted in the design risk.
- 1.4: test/timings.json was not updated for the new test file; task 1.14 owns the refresh.
- 1.3: Live bubblewrap probes skip on this darwin host, so the end-to-end mount/helper probes were not executed locally; they run on Linux when bwrap and user namespaces are usable.
- 1.3: File masks use --ro-bind /dev/null per the design, so reading a masked file yields empty output (exit 0) rather than a nonzero read error; credential files in unmounted $HOME and masked directories fail with ENOENT.
- 1.3: The scrub variable list mirrors runtime/credentials.ts locally to keep policy independent of runtime schema imports; it must be updated if PROVIDER_ENV/scrubList changes.
- 1.3: test/timings.json was not refreshed for the new test file; task 1.14 owns that.
- 1.5: Did not run the full `bun run test` suite (only focused suites, plugin test and the affected unit tier).
- 1.7: security.container.image is not forwarded by selectSandboxBackend yet, matching the design's stated selection function; container installs use the default backend image until selection accepts image config.
- 1.7: New packages/cli/test/install-sandbox.test.ts is not yet in test/timings.json, so it runs in the full suite (task 1.14 refreshes timings).
- 1.10: If loomwright/toolchains:latest is later present, the container run will exercise the spec's denySecretReads assertions; the current container backend mounts the worktree rw without masking workspace secrets, so the .env check would fail and expose that gap.
- 1.10: macOS escape tests skip when AI_FACTORY_SANDBOX=wrapped, matching the existing Seatbelt suite's nesting guard.
- 1.6: Bench GoldenRunTask has no FactoryConfig security input (only BenchConfig), so runAccept reads AI_FACTORY_SANDBOX_NETWORK/IMAGE from the process environment and falls back to allow/default image; no config-security override is threaded from runGoldenTask.
- 1.6: Bubblewrap-specific gate/bench tests skip on non-Linux or when bwrap is unavailable locally; they run on Linux CI with bubblewrap installed.
- 1.8: Live Linux bubblewrap and container self-test probes were not executed in this macOS environment; they are covered by fixture/fake-runner unit tests and the code paths follow the backend argv.
- 1.8: The full test suite passed before the final container-image configuration adjustment; gates, focused doctor tests and the unit tier were re-run afterward.
- 1.9: Did not run the full `bun run test` suite; ran the focused sandbox-hint and gates-run suites (29 pass, 1 pre-existing skip) plus format, lint and typecheck.
- 1.9: Linux bubblewrap gate-run cases were verified by skip/availability logic only, not exercised on this macOS host.
- 1.11: Not tested on Linux/bubblewrap locally; macOS Seatbelt run passed all four languages, and bwrap availability/user-namespace usability is probed with a stated skip reason.
- 1.11: When run from a factory gate with AI_FACTORY_SANDBOX=wrapped, these tests skip because seatbelt/bubblewrap nesting is not possible; CI runs them unwrapped.
- 1.11: Go may still write telemetry under the real HOME outside the fixture workspace; the test assertions check the fixture workspace/base and cache dirs, not the user HOME.
- 1.14: The diff includes refreshed timings for ~166 unrelated test files from the same run, not just the new/changed files; this is the command's output, not hand-edited.
- 1.14: Two pre-existing stale entries (packages/core/test/bench-ponytail.test.ts, packages/core/test/bench-runner.test.ts) for files absent from the repo were preserved by Bun; left untouched to keep scope minimal.
- review:loomwright: Could not run the test suite or live sandbox probes because shell execution was denied by the environment; verified by reading code and tests.
- review:loomwright: Did not verify byte-for-byte equality of templates/plugin/factory-plugin.txt with a fresh bundle; confirmed the bundle contains the new sandbox selectors and bubblewrap/container code.
- review:loomwright: Workspace .opencode/schemas/factory.config.schema.json still shows the old sandbox enum until loomwright update runs on the base branch, as documented for dogfooding.
- fix-loomwright-1-1: Did not run the real docker/podman escape suite against a live daemon/image; verified masking through deterministic argv unit tests and the full test suite
- fix-loomwright-1-1: Masking nested paths inside a writable bind relies on the container runtime applying mounts in argv order, matching the existing nested mount shortcut
- fix-loomwright-1-2: Ran the targeted install-sandbox suite, test:fast unit tier, format:check, lint and typecheck; did not run the full `bun run test` integration suite.
- fix-loomwright-1-3: Live bubblewrap/container escape tests were skipped on this macOS host; verification relies on argv unit tests plus the full suite.
- fix-loomwright-1-3: No changeset added, matching prior fix tasks in this change.
- fix-loomwright-1-4: The change spec sentence in `openspec/changes/add-linux-sandbox-backends/specs/sandbox-backends/spec.md` (and matching design.md note) still forbids workspace paths outside `writable`; editing it was blocked by the repo guard that only lets the architect write openspec files. It needs an architect/spec update to describe the allowed read-only workspace mount.
- fix-loomwright-1-4: Ran format:check, lint, typecheck, sandbox suites, plugin suite and test:fast; did not run the full `bun run test` suite.
- fix-loomwright-1-5: Only ran the touched suite, typecheck, lint and format check; full `bun run test` not run locally.
- fix-loomwright-1-5: The test temporarily mutates process.env.PATH and AI_FACTORY_SANDBOX and restores them in finally; bun runs tests within a file serially.
- fix-loomwright-1-6: Full `bun run test` was still running in the background when the handoff was requested; format:check, lint, typecheck and the targeted suites (172 tests including docs) passed.
- fix-loomwright-1-6: The plugin bundle was not rebuilt because no plugin/policy source changed.
- test-loomwright: The two new docs meta-tests read test/docs.test.ts source and compare the committed plugin bundle with bundlePlugin(); both are present in the current test suite and passed the full run.
- test-loomwright: No new test files were added, so test/timings.json did not need regeneration.
- fix-loomwright-2-1: Did not add a changeset; this is a fix task on an existing change branch.
- fix-loomwright-2-1: Ran format, lint, typecheck, and the sandbox and plugin suites; did not run the full `bun run test` suite.
- fix-loomwright-2-2: None significant; tests in the new assertion rely on the cache directory existing, which the test now creates.
- fix-loomwright-2-2: No new changeset added because the existing add-linux-sandbox-backends changeset covers this change branch.
- fix-loomwright-2-3: None known; full `bun run test` passed (2843 pass, 0 fail).
- fix-loomwright-2-5: Did not run the full `bun run test` suite; ran format:check, lint, typecheck, test:fast (1945 pass), and targeted sandbox/plugin/escape tests.
- fix-loomwright-2-6: New files created directly inside the promoted parent (for example besides .git/index.lock) are possible; existing refs/config/hooks stay read-only. Tracked by a shortcut comment in sandbox-mounts.ts.
- fix-loomwright-2-6: Live bubblewrap probes were skipped on macOS; added assertions for index.lock creation and config protection will run on Linux CI.
- fix-loomwright-2-6: Full suite was run before the final plugin rebuild; affected suites, plugin/docs tests, format, lint and typecheck passed after.
- fix-loomwright-2-7: Did not run the full `bun run test` suite locally; only config-security, sandbox-select tests and typecheck ran.
- fix-loomwright-3-1: Very large accept scripts (over Linux MAX_ARG_STRLEN, ~128 KiB) would exceed the single-argument limit; copy into the workspace instead if that ever occurs.
- fix-loomwright-3-1: Did not run the full `bun run test` suite or the Linux-only bubblewrap test on this macOS host.
- fix-loomwright-3-2: Did not run the full test suite; ran the touched bench-runner suite, format, lint and typecheck only.
- fix-loomwright-3-2: No docs update needed: docs/bench/README.md already states the BENCH_* variables are set for accept scripts.
- fix-loomwright-3-4: Note: checkoutPolicy's default parameter already resolves undefined to process.env.HOME at runtime, so this is an explicitness/parity change rather than a runtime behavior change; the regression test passes both before and after the edit.
- fix-loomwright-3-4: I did not run the full suite (bun run test), only the affected install-sandbox suite plus format/lint/typecheck.
- fix-loomwright-3-5: Architect/read-only mount-backend shells no longer have secrets inside other .factory/worktrees entries masked, following the suggested skip; secrets outside worktrees and in the current worktree remain masked.
- fix-loomwright-3-5: Did not run the full repo test suite or add a changeset; relevant sandbox/plugin suites, typecheck, lint and format passed.
- fix-loomwright-4-1: Full bun run test was run before the plugin bundle rebuild (only the 4 bundle-freshness suites failed); after rebuilding, those suites plus bubblewrap and docs suites pass, but the full suite was not rerun end-to-end
- fix-loomwright-4-2: Each shell still stats every previously visited directory to validate the cache; this avoids readdir and sorting but is still O(directories) syscalls on very large repos.
- fix-loomwright-4-2: No docs or changeset updated; this is an internal performance fix with no user-facing command or config change.
- fix-loomwright-5-1: Directory/file classification for absent paths uses a basename heuristic (dotted names are files except .git/.gitmodules); unusual custom readOnly names may get the other placeholder kind, which still blocks creation.
- fix-loomwright-5-1: Mounting a placeholder over an absent path inside the rw bind may cause the runtime (bwrap/runc) to create the mountpoint entry on the host worktree; noted as a shortcut. Live bubblewrap and container probes were not run on this macOS host (they are skipped).
- fix-loomwright-5-1: Full suite was run before the final tmpfs/file classification tweak; affected suites, docs/plugin tests, format, lint and typecheck pass after it.
- fix-loomwright-5-2: Did not run the full `bun run test` suite or cli doctor tests; only the core doctor-sandbox suite plus format/lint/typecheck were run.
- fix-loomwright-5-3: Docs-only change; ran format:check only, not lint/typecheck/test.
- fix-loomwright-6-1: An absent protected path can still be created by a sandboxed command through the writable bind; existing protected paths remain read-only. This matches the finding's skip option.
- fix-loomwright-6-1: Full test suite (2892 tests), typecheck, lint and format check passed.
- fix-loomwright-6-2: Live bubblewrap tests were skipped on this macOS host (6 skipped), so the symlink path is verified only by unit argv tests here, not against a real Linux bwrap.
- fix-loomwright-6-2: A writable-inside path that is a symlink pointing outside all mounts is skipped (writes through it fail rather than mounting an external host path rw); acceptable for confinement but could affect unusual externally symlinked git object stores.
- fix-loomwright-6-2: The full suite was run before rebuilding the plugin bundle; only plugin-bundle snapshot tests failed, and those now pass in test/plugin.test.ts.
- fix-loomwright-7-1: Did not run the full `bun run test` gate, only sandbox, sandbox-container, policy-lists and plugin suites plus format/lint/typecheck.
- fix-loomwright-7-1: Broadening the shared entry from `.docker/config.json` to `.docker` slightly widens macOS/read-denied masking; intended since container already denied the whole directory.
- fix-loomwright-8-1: Read-only roles still do not mount `.factory/cache` writable; this fix only sets the cache environment variables where the policy already allows toolchain cache writes.
- fix-loomwright-8-1: Did not run the full `bun run test`; ran the plugin, sandbox, container and install-sandbox suites plus format, lint and typecheck.
- fix-loomwright-8-2: Did not run the live Linux bubblewrap integration tests on this macOS host (they remain skipped); verified through unit/snapshot and the full bun test suite.
- fix-loomwright-8-2: The existing changeset file already covers this change branch; no new changeset added.
- fix-loomwright-8-3: Absent protected worktree paths remain creatable inside the writable worktree on bubblewrap and container backends until the path exists in the repository; Seatbelt still denies writes by path even when absent. This is now recorded as a known limit.
- fix-loomwright-9-1: Container backends still construct their own fixed GIT_CONFIG_COUNT=1 and do not forward the push-block entry; out of scope for this finding.
- fix-loomwright-9-1: Full suite was run before regenerating the plugin bundle; the four stale-bundle failures were then fixed by build:plugin and plugin/docs tests pass.
- fix-loomwright-9-2: format:check, lint, typecheck and targeted suites (sandbox-container, plugin, install-sandbox, gates-sandbox, sandbox, sandbox-bubblewrap) passed; the full bun run test background run was not awaited before handoff.
- fix-loomwright-9-3: The approved OpenSpec change files under openspec/changes/add-linux-sandbox-backends still say the container backend is selectable 'on any OS'; implementer scope and the approval hash prevent editing openspec/ (only the architect can reword it).
- fix-loomwright-9-3: The full `bun run test` command was moved to the background after the timeout; targeted sandbox/doctor/docs/plugin suites passed, and format, lint and typecheck passed.
- fix-loomwright-10-1: Only gates populate pathPrepend; installs and bench scripts inside containers do not automatically prepend worktree bin dirs (outside this finding).
- fix-loomwright-10-1: Container argv now wraps commands only when pathPrepend is non-empty, so existing no-prepend snapshots remain unchanged.
- fix-loomwright-10-2: The full test suite was still running in the background when the handoff was requested; targeted plugin and sandbox suites passed (100 pass, 6 skip), along with format, lint and typecheck.
- fix-loomwright-10-3: On win32 with security.sandbox='off', the doctor fix still lists macos/bubblewrap/docker/podman; not changed because it was outside the reported finding.

## Open questions

- fix-loomwright-9-3: Should the architect reword openspec/changes/add-linux-sandbox-backends to state explicitly that docker/podman selection is unavailable on win32?

## Shortcuts (Ponytail)

- loomwright:packages/core/src/policy/sandbox-bubblewrap.ts:166 — an absent readOnly path inside a rw worktree gets no read-only bind because
- loomwright:packages/core/src/policy/sandbox-container.ts:186 — an absent readOnly path inside a rw worktree gets no read-only mount because
- loomwright:packages/core/src/policy/sandbox-container.ts:223 — nested ro binds inside a rw worktree rely on the runtime applying mounts in
- loomwright:packages/core/src/policy/sandbox-mounts.ts:23 — new files directly in the promoted parent become creatable; upgrade to per-file

## Usage

Total: 196.95M tokens (185.73M cache read, 525.8k out) · cost n/a over 74 sessions.

| Agent | Tokens | Share | Cost |
|---|---|---|---|
| reviewer | 95.43M | 48% | cost n/a |
| implementer-loomwright | 87.32M | 44% | cost n/a |
| architect | 11.83M | 6% | cost n/a |
| tester | 2.11M | 1% | cost n/a |
| explorer | 242.6k | 0% | cost n/a |
| orchestrator | 25.7k | 0% | cost n/a |

| Task or step | Tokens | Share | Cost |
|---|---|---|---|
| review:loomwright | 95.43M | 48% | cost n/a |
| context-packs | 7.07M | 4% | cost n/a |
| 1.6 | 5.29M | 3% | cost n/a |
| 1.13 | 4.63M | 2% | cost n/a |
| design | 4.39M | 2% | cost n/a |
| fix-loomwright-8-1 | 4.07M | 2% | cost n/a |
| 1.8 | 3.97M | 2% | cost n/a |
| 1.3 | 3.93M | 2% | cost n/a |
| 1.11 | 3.91M | 2% | cost n/a |
| fix-loomwright-9-3 | 3.46M | 2% | cost n/a |
| 1.5 | 3.44M | 2% | cost n/a |
| fix-loomwright-5-1 | 3.42M | 2% | cost n/a |
| 1.1 | 3.08M | 2% | cost n/a |
| 1.2 | 2.85M | 1% | cost n/a |
| fix-loomwright-1-4 | 2.66M | 1% | cost n/a |
| fix-loomwright-9-1 | 2.43M | 1% | cost n/a |
| fix-loomwright-10-2 | 2.23M | 1% | cost n/a |
| fix-loomwright-2-6 | 2.20M | 1% | cost n/a |
| test-loomwright | 2.11M | 1% | cost n/a |
| fix-loomwright-1-1 | 2.08M | 1% | cost n/a |
| fix-loomwright-2-4 | 1.95M | 1% | cost n/a |
| 1.4 | 1.94M | 1% | cost n/a |
| fix-loomwright-2-5 | 1.93M | 1% | cost n/a |
| 1.7 | 1.87M | 1% | cost n/a |
| fix-loomwright-7-1 | 1.81M | 1% | cost n/a |
| 1.10 | 1.79M | 1% | cost n/a |
| fix-loomwright-1-3 | 1.79M | 1% | cost n/a |
| fix-loomwright-8-3 | 1.72M | 1% | cost n/a |
| fix-loomwright-10-1 | 1.63M | 1% | cost n/a |
| fix-loomwright-9-2 | 1.54M | 1% | cost n/a |
| fix-loomwright-3-5 | 1.49M | 1% | cost n/a |
| fix-loomwright-3-4 | 1.28M | 1% | cost n/a |
| 1.9 | 1.24M | 1% | cost n/a |
| fix-loomwright-6-1 | 1.23M | 1% | cost n/a |
| fix-loomwright-4-2 | 1.15M | 1% | cost n/a |
| fix-loomwright-3-2 | 1.15M | 1% | cost n/a |
| fix-loomwright-6-2 | 1.13M | 1% | cost n/a |
| fix-loomwright-1-6 | 846.9k | 0% | cost n/a |
| fix-loomwright-5-2 | 808.9k | 0% | cost n/a |
| fix-loomwright-2-2 | 723.5k | 0% | cost n/a |
| fix-loomwright-2-1 | 679.3k | 0% | cost n/a |
| fix-loomwright-1-5 | 598.3k | 0% | cost n/a |
| fix-loomwright-4-1 | 593.4k | 0% | cost n/a |
| fix-loomwright-8-2 | 501.0k | 0% | cost n/a |
| fix-loomwright-3-3 | 422.1k | 0% | cost n/a |
| fix-loomwright-1-2 | 396.6k | 0% | cost n/a |
| reword | 377.4k | 0% | cost n/a |
| fix-loomwright-10-3 | 335.8k | 0% | cost n/a |
| fix-loomwright-2-3 | 326.1k | 0% | cost n/a |
| explore:loomwright | 242.6k | 0% | cost n/a |
| 1.12 | 208.8k | 0% | cost n/a |
| fix-loomwright-3-1 | 176.1k | 0% | cost n/a |
| fix-loomwright-2-7 | 168.1k | 0% | cost n/a |
| 1.14 | 136.1k | 0% | cost n/a |
| fix-loomwright-5-3 | 81.0k | 0% | cost n/a |
| intake | 25.7k | 0% | cost n/a |

Top consumers: review:loomwright (95.43M), context-packs (7.07M), 1.6 (5.29M), 1.13 (4.63M), design (4.39M).
Retry overhead: 2.67M tokens (1%).
Wasted re-reads of unchanged files: 148.
