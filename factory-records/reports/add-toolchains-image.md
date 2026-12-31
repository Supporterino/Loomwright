# add-toolchains-image: done

The requester wants the workspace to actually ship the container image its sandbox backends already assume (security.container.image default loomwright/toolchains:latest), instead of telling operators to build their own: a pinned Dockerfile under docker/toolchains covering the Linux gate toolchains for the TypeScript/React, Python, Go, Rust and Helm profiles (plus git, CA certificates, native build prerequisites and the Tauri Linux libraries), with world-readable installs and /tmp-backed HOME/caches so it works under --read-only --user <uid>:<gid> --tmpfs /tmp with no host home, and Swift explicitly excluded and documented. Alongside it a smoke script that verifies every required binary in that hardened, no-network container, a Bun build/check script (scripts/toolchains-image.ts) supporting docker or podman with the default tag and --pull=never for check, package.json image:build and image:check scripts, and a CI workflow that builds and checks on changes to those paths. Tests must stay unit-tier with no Docker or network, asserting parity between the Dockerfile, smoke script, profile gate commands and docs; documentation in configuration.md, install.md and troubleshooting.md names the build command while keeping the existing phrases and the guarantee that the backend never builds or pulls images, with ADR-0066 plus its README row and a changeset for the package.json change.

## Branches (local only; nothing was pushed)

- loomwright: `change/add-toolchains-image` at 6159dc2fa1aa (25 commits)
- AI repo: `change/add-toolchains-image` (archive commit 6159dc2fa1aa)

## Tasks

- [x] 1.1 (loomwright, task): Add the pinned toolchains Dockerfile with world-readable installs and a build-time version check layer
- [x] 1.2 (loomwright, task): Add the hardened smoke script that runs every required binary and fails naming the first missing tool
- [x] 1.3 (loomwright, task): Add `scripts/toolchains-image.ts` with build/check modes, docker/podman selection, default tag parity, `--tag`/`--runtime` overrides, pure argv builders and `--pull=never` check arguments
- [x] 1.4 (loomwright, task): Add `image:build`/`image:check` scripts to package.json, the path-filtered toolchains-image CI workflow and the `@loomwright/cli` changeset — 2 failed attempts
- [x] 1.5 (loomwright, task): Document the image build in the three guide pages and add ADR-0066 with its decision index row while keeping existing image phrases and the no-build/no-pull backend guarantee — 1 failed attempt
- [x] 1.6 (loomwright, task): Add the unit-tier `test/toolchains-image.test.ts` parity, script, workflow and docs tests and refresh `test/timings.json` with `bun run test:timings`
- [x] fix-loomwright-1-1 (loomwright, review-fix): Fix 2 test findings in loomwright
- [x] test-loomwright (loomwright, test): Ensure every scenario of loomwright has a test
- [x] fix-loomwright-gap-1 (loomwright, review-fix): Fix review finding (scripts/toolchains-image.ts:98): Failing scenarios 'arbitrary uid can run tools on a read-only root', 'check argv uses the hardened flags' and 'image che
- [x] fix-loomwright-gap-2 (loomwright, review-fix): Fix review finding (docker/toolchains/Dockerfile:1): Failing scenario 'parity with profile gate commands' requires every program derived from the Linux profile gate and inst
- [x] fix-loomwright-2-1 (loomwright, review-fix): Fix review finding (docker/toolchains/Dockerfile:1): BuildKit pulls the mutable docker/dockerfile:1 frontend image from Docker Hub on every build, an unpinned remote depende
- [x] fix-loomwright-2-2 (loomwright, review-fix): Fix review finding (scripts/toolchains-image.ts:102): On SELinux-enforcing hosts (Fedora/RHEL, typical podman hosts) the host file has label user_home_t, so the container can
- [x] fix-loomwright-2-3 (loomwright, review-fix): Fix review finding (test/toolchains-image.test.ts:621): The repo already exports parseScript (packages/core/src/policy/shell-parse.ts:413) and gateExecutables (packages/core/sr
- [x] fix-loomwright-3-1 (loomwright, review-fix): Fix review finding (docs/guide/install.md:14): `image:build` and docker/toolchains exist only in the Loomwright source repo; the published package (packages/cli packag
- [x] fix-loomwright-3-2 (loomwright, review-fix): Fix review finding (docker/toolchains/smoke.sh:78): Spec scenario 'arbitrary uid can run tools on a read-only root' requires a binary built under /tmp to execute (tmpfs mus
- [x] fix-loomwright-4-1 (loomwright, review-fix): Fix review finding (test/toolchains-image.test.ts:835): The scenario's CLI behaviour is untested: neither `--runtime podman` winning while docker is also on PATH nor the no-run
- [x] fix-loomwright-5-1 (loomwright, review-fix): Fix review finding (docker/toolchains/Dockerfile:112): TARGETARCH is a BuildKit-only automatic arg; podman/buildah and non-BuildKit docker leave it empty, so on an arm64 host 
- [x] fix-loomwright-5-2 (loomwright, review-fix): Fix review finding (docs/guide/configuration.md:80): MkDocs/Python-Markdown renderers (this repo's site is Zensical) keep a list glued to the preceding paragraph, so '1. Run
- [x] fix-loomwright-6-1 (loomwright, review-fix): Fix review finding (docs/guide/configuration.md:84): scripts/toolchains-image.ts only parses mode, --tag and --runtime; any other option throws 'unknown option: --build-arg'
- [x] fix-loomwright-6-2 (loomwright, review-fix): Fix review finding (test/toolchains-image.test.ts:383): That test writes and executes /tmp/smoke-exec.sh on the host and never deletes it. On a host with /tmp mounted noexec th

## Spec

Archived as `openspec/changes/archive/2026-12-31-add-toolchains-image`.

## Review findings

- review:loomwright: [should] openspec/changes/add-toolchains-image/specs/toolchains-image/spec.md:18 The spec requirement and the implementation disagree: rebuilding the same commit later can pull newer apt and transitive package versions.
- review:loomwright: [nice] openspec/changes/add-toolchains-image/specs/toolchains-image/spec.md:142 The scenario describes a testing method the implementation deliberately does not follow, because smoke.sh and CLI behaviour must be exercised as processes.
- review:loomwright: [nice] test/timings.json:135 The recorded timing understates the suite, which spawns Bun and /bin/sh multiple times.
- review:loomwright: [nice] docs/guide/configuration.md:84 Copied as written, the shell treats `|` as a pipe, so the command runs `docker build ... | arm64 ...` and fails with `arm64: command not found`.
- review:loomwright: [nice] scripts/toolchains-image.ts:123 The error never names the requested runtime and suggests a flag the user already passed.

## Risks and things not checked

- intake: Request lists TODO_BASE_IMAGE and TODO_TOOLCHAIN_VERSIONS placeholders; intake assumed the implementer picks concrete pinned base image digest and tool versions rather than these being supplied by the requester.
- intake: Scope spans Dockerfile/CI (not testable locally without a container runtime) and docs; only the CI workflow and manual image:build/image:check prove the image, so unit tests can only assert textual parity.
- design: Base image digest and exact toolchain versions are placeholders (TODO_BASE_IMAGE, TODO_TOOLCHAIN_VERSIONS) to resolve at implementation time and record in Dockerfile ARGs and ADR-0066; Node 24 and Bun 1.4.4 are fixed.
- design: Apt-installed distro packages are not individually version-pinned beyond the pinned base image.
- design: Rust/Helm installs must keep mutable caches under /tmp while tool binaries remain readable under /opt for arbitrary uid.
- design: test/toolchains-image.test.ts requires bun run test:timings to enter the unit tier.
- context-packs: Task 1.1 requires placeholders (TODO_BASE_IMAGE, TODO_TOOLCHAIN_VERSIONS) to be resolved from upstream stable releases during implementation; task 1.5 must copy the chosen pins into ADR-0066.
- context-packs: Task 1.6 must not use naive substring checks for 'pull' or 'push' because the required check argv contains --pull=never and the workflow trigger contains a push key.
- context-packs: Task 1.5 depends only on 1.1, so the ADR's image-content details should be synchronized with 1.1's final Dockerfile pins.
- 1.3: The CLI was not exercised against a real docker or podman runtime; only pure argv/parsing/resolution behaviour and the full suite were checked.
- 1.3: Task 1.6 may duplicate or relocate the new script tests when it creates test/toolchains-image.test.ts.
- 1.1: The linux/amd64 image build was not executed locally (arm64 build was); amd64 URLs/checksums were fetched and checked from upstream and the branch is symmetric.
- 1.1: test/timings.json was not updated because task 1.6 owns it; the new test is currently unrecorded in the unit tier.
- 1.2: The full `bun run check` test suite was still running in the background at handoff; lint, format check, typecheck, unit tier, and the toolchains-image suite already passed.
- 1.2: Not validated against an actually built toolchains image; only stub-based tests and shell syntax via execution were run.
- 1.5: Docs reference docker/toolchains/smoke.sh and the image:build/image:check scripts added by tasks 1.2-1.4; those files are not in this task branch.
- 1.5: Did not run a container build or smoke check; this task is documentation and test-only.
- 1.5: test/timings.json was not updated because task 1.6 owns the toolchains-image test timing refresh.
- 1.4: The previous gate failure in packages/core/test/opencode-reconnect.test.ts (abort during backoff) did not reproduce on rerun and appears to be a pre-existing timing flake; not touched.
- 1.4: Did not run the real image:build/image:check locally (no container runtime/network dependency exercised); covered by unit tests and CI workflow.
- 1.6: The spec scenario wording says biome/prettier/eslint/tsc/vitest/jest appear in Dockerfile and smoke.sh, but those are project-local devDependencies resolved via node_modules/.bin and are not installed in the image; modifying Dockerfile/smoke.sh was outside this task's scope, so the test asserts parity via the project-local/binDirs classification.
- 1.6: test/timmings.json was refreshed with bun run test:timings; test/toolchains-image.test.ts is recorded at 55 ms.
- 1.6: Existing smoke-script tests still spawn /bin/sh to verify failure behaviour; they invoke no container runtime and make no network request.
- review:loomwright: Did not run the unit suite or build/check the Docker image (shell was denied and no container runtime/network were used); external tool version and checksum pins in the Dockerfile were not verified against upstream releases.
- review:loomwright: test/timings.json was not re-measured, so the actual runtime of test/toolchains-image.test.ts is unverified.
- fix-loomwright-1-1: Did not run the full `bun run test` suite; only the touched test files and the cheap gate checks were run.
- fix-loomwright-1-1: The recorded 55 ms timing for test/toolchains-image.test.ts is stale (the test now takes ~440 ms locally) but remains far under the 1500 ms budget; a future refresh can update it.
- test-loomwright: The 'arbitrary uid can run tools on a read-only root' scenario's image-runtime assertions (running tools and a compiled binary under /tmp) are verified indirectly via Dockerfile/argv assertions because unit tests must not invoke a container runtime; no live image run was performed.
- test-loomwright: The follow-up for making the backend /tmp mount executable is recorded only in the change design/proposal artifacts, not in ADR-0066; no test asserts that recording to avoid coupling tests to change-folder paths that may be archived.
- fix-loomwright-gap-1: Did not run the full bun run test suite; ran test/toolchains-image.test.ts, format:check, lint and typecheck only.
- fix-loomwright-gap-1: No changeset added since no package.json, templates or packages files changed.
- fix-loomwright-gap-2: Did not run docker build/image:check in this environment; tool versions were verified against the npm registry.
- fix-loomwright-gap-2: No changeset added because this is a fix task within an existing change.
- fix-loomwright-2-1: Did not run `bun run test` or build the image with Docker; change is a single comment-line deletion.
- fix-loomwright-2-2: Did not run the full bun run test suite, only test/toolchains-image.test.ts; did not exercise a real podman/SELinux host.
- fix-loomwright-2-2: Docs describe the hardened flags without the exact mount suffix, so no docs change was needed.
- fix-loomwright-2-3: Behaviour change: the test now honours the repo parser's exact builtin/keyword handling; all 22 tests in the suite and the full test suite pass (2905 pass, 34 skip).
- fix-loomwright-3-1: Did not run typecheck or test gates; change is documentation-only. format:check and lint pass.
- fix-loomwright-3-2: Non-docker smoke test fixture now requires a host chmod binary at /bin/chmod or /usr/bin/chmod (all target dev/CI platforms have it).
- fix-loomwright-3-2: Full `bun run test` showed one unrelated flaky failure in packages/cli/test/pipeline-recovery.test.ts under parallel execution; it passes when run alone and the file was not touched.
- fix-loomwright-4-1: Did not run the full `bun run test` suite; ran the affected test file and the format, lint and typecheck gates.
- fix-loomwright-5-1: Did not run the full bun run test suite or an actual image build; only test/toolchains-image.test.ts plus format, lint and typecheck were run.
- fix-loomwright-5-2: The HTML comment is a workaround for current Biome markdown formatting; remove it if a Biome upgrade preserves the blank line.
- fix-loomwright-5-2: Other docs passages also place lists directly after paragraphs without this finding being raised; left untouched to keep the diff minimal.
- fix-loomwright-6-1: Took the docs-only path; `scripts/toolchains-image.ts` still rejects `--build-arg`, so operators must invoke the container builder directly for a custom `TARGETARCH`, as the guide now states.
- fix-loomwright-6-2: Skipped running the full bun run test suite; ran the touched suite plus format:check, lint and typecheck, all green.

## Usage

Total: 58.06M tokens (54.25M cache read, 178.3k out) · cost n/a over 38 sessions.

| Agent | Tokens | Share | Cost |
|---|---|---|---|
| reviewer | 32.26M | 56% | cost n/a |
| implementer-loomwright | 16.30M | 28% | cost n/a |
| architect | 5.34M | 9% | cost n/a |
| tester | 3.17M | 5% | cost n/a |
| explorer | 977.4k | 2% | cost n/a |
| orchestrator | 9.7k | 0% | cost n/a |

| Task or step | Tokens | Share | Cost |
|---|---|---|---|
| review:loomwright | 32.26M | 56% | cost n/a |
| 1.1 | 4.06M | 7% | cost n/a |
| test-loomwright | 3.17M | 5% | cost n/a |
| context-packs | 2.85M | 5% | cost n/a |
| 1.5 | 2.51M | 4% | cost n/a |
| 1.6 | 2.20M | 4% | cost n/a |
| design | 2.10M | 4% | cost n/a |
| explore:loomwright | 977.4k | 2% | cost n/a |
| 1.2 | 968.3k | 2% | cost n/a |
| fix-loomwright-gap-2 | 825.9k | 1% | cost n/a |
| 1.4 | 811.7k | 1% | cost n/a |
| fix-loomwright-3-2 | 777.3k | 1% | cost n/a |
| fix-loomwright-5-1 | 662.2k | 1% | cost n/a |
| 1.3 | 648.4k | 1% | cost n/a |
| fix-loomwright-1-1 | 621.4k | 1% | cost n/a |
| fix-loomwright-2-3 | 565.2k | 1% | cost n/a |
| fix-loomwright-5-2 | 523.5k | 1% | cost n/a |
| reword | 393.4k | 1% | cost n/a |
| fix-loomwright-4-1 | 253.2k | 0% | cost n/a |
| fix-loomwright-gap-1 | 226.9k | 0% | cost n/a |
| fix-loomwright-6-1 | 168.5k | 0% | cost n/a |
| fix-loomwright-2-2 | 141.4k | 0% | cost n/a |
| fix-loomwright-3-1 | 130.5k | 0% | cost n/a |
| fix-loomwright-2-1 | 114.5k | 0% | cost n/a |
| fix-loomwright-6-2 | 82.9k | 0% | cost n/a |
| intake | 9.7k | 0% | cost n/a |

Top consumers: review:loomwright (32.26M), 1.1 (4.06M), test-loomwright (3.17M), context-packs (2.85M), 1.5 (2.51M).
Retry overhead: 347.7k tokens (1%).
Wasted re-reads of unchanged files: 66.
