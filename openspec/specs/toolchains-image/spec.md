# toolchains-image Specification

## Purpose

TBD - created by archiving change add-toolchains-image. Update Purpose after archive.

## Requirements

### Requirement: Dockerfile provides the Linux profile toolchains

`docker/toolchains/Dockerfile` SHALL install the Linux gate toolchains for the supported profiles: Node 24, npm, Bun 1.4.4, pnpm, Yarn, python3, uv, ruff, pyright, mypy, pytest, go, gofmt, golangci-lint, rustup, cargo, rustc, rustfmt, clippy, helm, helm-unittest, yamllint and kubeconform. It MUST also provide git, CA certificates, native build prerequisites and the Tauri Linux libraries named in `docs/guide/troubleshooting.md`.

#### Scenario: Dockerfile declares every required toolchain

- **WHEN** `docker/toolchains/Dockerfile` is read
- **THEN** it installs Node 24, npm, Bun 1.4.4, pnpm, Yarn, python3, uv, ruff, pyright, mypy, pytest, go, gofmt, golangci-lint, rustup, cargo, rustc, rustfmt, clippy, helm, helm-unittest, yamllint and kubeconform
- **AND** it installs git, CA certificates, native build prerequisites and the Tauri Linux libraries named in `docs/guide/troubleshooting.md`
- **AND** a build verification layer runs each required tool (`--version`, and `helm plugin list` for helm-unittest) and fails the build when one is missing

### Requirement: Pinned image and tool versions, no Swift or secrets

`docker/toolchains/Dockerfile` SHALL pin the base image by tag and digest in `FROM` and each downloaded toolchain by an exact `ARG` version, checksummed or version-pinned; apt packages come from the pinned base repositories and transitive npm/pip dependencies resolve at build time. It MUST NOT install Swift, Xcode or macOS tooling and MUST record they are macOS/Xcode-only. The image MUST NOT contain credentials, secrets, sockets, host `$HOME`, opencode, OpenSpec or Graphify.

#### Scenario: versions are pinned and downloads are not floating

- **WHEN** `docker/toolchains/Dockerfile` is read
- **THEN** its `FROM` uses a pinned tag and digest
- **AND** every downloaded tool references an exact version `ARG`, with checksums where upstream publishes them
- **AND** apt packages are installed from the pinned base image's repositories rather than pinned individually
- **AND** no download URL or installer uses an unpinned `latest` or floating branch

#### Scenario: Swift is excluded and documented

- **WHEN** `docker/toolchains/Dockerfile` is read
- **THEN** it does not install Swift, Xcode, xcodegen, xcodebuild, swiftformat or swiftlint
- **AND** it records that the Swift profile needs macOS and Xcode

#### Scenario: the image carries no credentials, sockets or host home

- **WHEN** `docker/toolchains/Dockerfile` is read
- **THEN** it copies no credentials, SSH keys, tokens, host `$HOME`, container runtime socket, opencode state, OpenSpec or Graphify
- **AND** it installs no secret value in `ENV` or `ARG`

### Requirement: World-readable installs and /tmp defaults

`docker/toolchains/Dockerfile` SHALL install tools world-readable and world-executable so any `--user uid:gid` can run them. It MUST put tool directories on `PATH` and set `HOME`, `TMPDIR` and cache defaults under an executable `/tmp`, so tools work with `--read-only --tmpfs /tmp:rw,exec` and no host home. Tools MUST NOT need a writable path outside `/tmp` or the mounted worktree.

#### Scenario: environment defaults point at tool directories and /tmp

- **WHEN** `docker/toolchains/Dockerfile` is read
- **THEN** `PATH` includes the installed tool directories
- **AND** `HOME`, `TMPDIR` and the cache variables for npm, pnpm, Bun, Yarn, uv, Go, golangci-lint, Cargo and Helm default under `/tmp`

#### Scenario: arbitrary uid can run tools on a read-only root

- **WHEN** the image runs with `--read-only --tmpfs /tmp:rw,exec --user 1000:1000` and no host home
- **THEN** every required tool starts and reports its version
- **AND** default cache and home writes go to `/tmp`
- **AND** tool installs are under world-readable directories, not `/root` or mode-700 homes
- **AND** a binary built under `/tmp` (a Go test binary under `TMPDIR` or a Cargo target) executes, which requires the tmpfs to be mounted `exec` rather than Docker's `noexec` default

### Requirement: Smoke script verifies the image in a hardened container

`docker/toolchains/smoke.sh` SHALL check every required binary by running it (`--version`, or `helm plugin list` for helm-unittest) and MUST exit non-zero naming the first missing or failing tool. The image check MUST run it in the selected runtime with `--pull=never --read-only --tmpfs /tmp:rw,exec --user 1000:1000 --network none` and no host `$HOME` mount.

#### Scenario: smoke script covers every required binary

- **WHEN** `docker/toolchains/smoke.sh` is read
- **THEN** it checks Node, npm, Bun, pnpm, Yarn, python3, uv, ruff, pyright, mypy, pytest, go, gofmt, golangci-lint, rustup, cargo, rustc, rustfmt, clippy, helm, helm-unittest, yamllint, kubeconform, git, `pkg-config` and the webkit2gtk library through `pkg-config`
- **AND** each binary check runs the tool, and helm-unittest is checked with `helm plugin list`

#### Scenario: smoke script fails on a missing tool

- **WHEN** `docker/toolchains/smoke.sh` runs in an image where a required binary is missing or exits non-zero
- **THEN** it exits non-zero and names the failing tool

#### Scenario: image check runs hardened and never pulls

- **WHEN** `scripts/toolchains-image.ts` checks the image
- **THEN** the container runs with `--pull=never`, `--read-only`, `--tmpfs /tmp:rw,exec`, `--user 1000:1000` and `--network none`
- **AND** the run mounts no host `$HOME`
- **AND** a missing image fails the command without a pull or build

### Requirement: Image script modes, runtime and tag

`scripts/toolchains-image.ts` SHALL support the `build` and `check` modes, select `docker` or `podman` from `PATH` or an override, and use the tag `loomwright/toolchains:latest` by default, matching `DEFAULT_CONTAINER_IMAGE`, with a `--tag` override. `build` SHALL build `docker/toolchains/Dockerfile` for that tag. The module MUST export pure argv builders and run its CLI only under `import.meta.main`.

#### Scenario: build argv names the Dockerfile and tag

- **WHEN** the pure build argv builder runs for docker and podman with no `--tag`
- **THEN** the argv starts with the runtime, `build`, `-t`, the default tag and `-f docker/toolchains/Dockerfile`
- **AND** the default tag equals `DEFAULT_CONTAINER_IMAGE`

#### Scenario: tags and runtimes can be overridden

- **WHEN** `--tag repo/toolchains:test` and `--runtime podman` are given
- **THEN** the argv uses `podman` and the overridden tag even when docker is also on `PATH`
- **AND** with no runtime on `PATH` the script fails with a message naming docker and podman

#### Scenario: check argv uses the hardened flags

- **WHEN** the pure check argv builder runs for the selected runtime
- **THEN** the argv runs `docker/toolchains/smoke.sh` in the image with `--pull=never`, `--read-only`, `--tmpfs /tmp:rw,exec`, `--user 1000:1000` and `--network none`
- **AND** the argv contains no build or pull command and no host `$HOME` mount

### Requirement: Package scripts and changeset

`package.json` SHALL define `image:build` as `bun scripts/toolchains-image.ts build` and `image:check` as `bun scripts/toolchains-image.ts check`, leaving existing gate scripts unchanged. A changeset under `.changeset/` SHALL cover the `package.json` change for `@loomwright/cli`.

#### Scenario: package scripts and changeset exist

- **WHEN** `package.json` and the changeset directory are read
- **THEN** `scripts["image:build"]` is `bun scripts/toolchains-image.ts build`
- **AND** `scripts["image:check"]` is `bun scripts/toolchains-image.ts check`
- **AND** a changeset names `@loomwright/cli` and the toolchains image

### Requirement: CI workflow builds and checks the image on path changes

`.github/workflows/toolchains-image.yml` SHALL build and check on `pull_request` and `push` to `main` for changes to `docker/toolchains/**`, `scripts/toolchains-image.ts`, `package.json` or itself, and on `workflow_dispatch`. It MUST set top-level `permissions: {}`, a `contents: read` job on `ubuntu-24.04` with `timeout-minutes`, `actions/checkout@v7` with `persist-credentials: false`, `oven-sh/setup-bun@v2`, `bun run image:build` and `bun run image:check`, and MUST NOT push or publish.

#### Scenario: workflow triggers cover the image paths

- **WHEN** `.github/workflows/toolchains-image.yml` is read
- **THEN** it triggers on `pull_request` and `push` to `main` for `docker/toolchains/**`, `scripts/toolchains-image.ts`, `package.json` and itself
- **AND** it includes `workflow_dispatch`

#### Scenario: workflow runs read-only and never publishes

- **WHEN** `.github/workflows/toolchains-image.yml` is read
- **THEN** top-level permissions are `{}` and the job has `contents: read`, `runs-on: ubuntu-24.04` and `timeout-minutes`
- **AND** it runs `bun run image:build` and `bun run image:check`
- **AND** it contains no registry login, push or publish step

### Requirement: Unit tests assert toolchain, profile and docs parity

`test/toolchains-image.test.ts` SHALL be a `bun:test` unit suite that runs without Docker, Podman or network. It MUST assert that the Dockerfile and smoke script cover every program in the Linux profile gate commands (Swift excluded), that the check argv mounts `/tmp` with `--tmpfs /tmp:rw,exec`, and that the docs name the build command. `test/timings.json` SHALL record the file within the unit-tier budget so `bun run test:fast` runs it.

#### Scenario: parity with profile gate commands

- **WHEN** the parity test derives the programs from `PROFILES` gate and install commands for the Linux profiles
- **THEN** each derived program (`biome`, `prettier`, `eslint`, `tsc`, `vitest`, `jest`, `bun`, `npm`, `pnpm`, `yarn`, `ruff`, `pyright`, `mypy`, `pytest`, `uv`, `go`, `gofmt`, `golangci-lint`, `cargo`, `rustfmt`, `rustc`, `clippy`, `node`, `yamllint`, `helm`, `kubeconform` and the helm-unittest plugin) appears in the Dockerfile and smoke script
- **AND** Swift-only programs are absent

#### Scenario: tests never use a container runtime or network

- **WHEN** `test/toolchains-image.test.ts` runs with no `docker` or `podman` on `PATH`
- **THEN** it passes using pure exported functions and repository file reads
- **AND** it invokes no container runtime and makes no network request

#### Scenario: docs and timings are covered

- **WHEN** `test/toolchains-image.test.ts` and `test/timings.json` are read
- **THEN** the suite asserts that the docs name `bun run image:build`
- **AND** `test/timings.json` records `test/toolchains-image.test.ts` within the unit-tier budget

### Requirement: Backend and config stay unchanged

The container backend, `security.container.image`, `DEFAULT_CONTAINER_IMAGE` and the `--pull=never` argv SHALL NOT change in this change. The backend still mounts `--tmpfs /tmp` (noexec); mounting it `rw,exec` is a follow-up outside this change, and until then Go and Rust test gates need that executable `/tmp`. The Dockerfile, smoke script, image script, package scripts and CI workflow MUST NOT build or pull images at sandbox runtime.

#### Scenario: existing container backend behaviour is preserved

- **WHEN** the container backend unit suites run
- **THEN** docker and podman argv snapshots, the default image and `--pull=never` are unchanged
- **AND** the backend never builds or pulls an image
- **AND** the backend's `--tmpfs /tmp` mount is untouched here, with making it executable recorded as a follow-up

### Requirement: Guides document building the image and keep existing phrases

`docs/guide/configuration.md` SHALL add an image build section that names `bun run image:build` and `bun run image:check`, and keep `must contain the repository toolchains`, `does not build images` and `--pull=never` in the `security.container.image` row. `docs/guide/install.md` and the missing-image row of `docs/guide/troubleshooting.md` SHALL name `bun run image:build` and state that the backend never builds or pulls images.

#### Scenario: configuration guide documents the build and check commands

- **WHEN** `docs/guide/configuration.md` is read
- **THEN** the `security.container.image` row still contains `must contain the repository toolchains`, `does not build images` and `--pull=never`
- **AND** a build section names `bun run image:build`, `bun run image:check`, `docker/toolchains/Dockerfile` and `docker/toolchains/smoke.sh`
- **AND** it says the backend still never builds or pulls images

#### Scenario: install and troubleshooting pages cover the default image

- **WHEN** `docs/guide/install.md` and `docs/guide/troubleshooting.md` are read
- **THEN** install names `bun run image:build` and says the backend does not build images
- **AND** troubleshooting has a missing-image row that names the default tag, `bun run image:build` and `--pull=never`
- **AND** both pages keep the guide rules: numbered steps, `../cli.md` link and no new guide page

### Requirement: ADR-0066 records the toolchains image decision

`docs/decisions/0066-toolchains-container-image.md` SHALL start `# 0066 — `, have `## Context`, `## Decision` and `## Consequences`, and be listed in `docs/decisions/README.md`. It MUST NOT contain `Loomwright`. It SHALL record the image contents, version pinning, the operator-supplied image trust model and the non-goals: registry publishing, Swift/macOS/Windows, runtime image build or pull, and sandbox config changes.

#### Scenario: ADR-0066 is valid and indexed

- **WHEN** `docs/decisions/0066-toolchains-container-image.md` and `docs/decisions/README.md` are read
- **THEN** the ADR starts `# 0066 — `, has Context, Decision and Consequences, and does not contain `Loomwright`
- **AND** the index has a row linking `0066-toolchains-container-image.md`

#### Scenario: ADR-0066 records contents, pinning, trust and non-goals

- **WHEN** ADR-0066 is read
- **THEN** it lists the profile toolchains, Tauri libraries and Swift exclusion
- **AND** it states that the base image and tool versions are pinned and that the image contains no credentials or host home
- **AND** it states the image is operator-supplied and trusted, never built or pulled by the backend
- **AND** it lists registry publishing, Swift/macOS/Windows, runtime build or pull and sandbox config changes as non-goals
