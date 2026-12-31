# 0066 — Toolchains container image

## Context

ADR-0065 added the `docker` and `podman` sandbox backends. They run the configured
`security.container.image` with `--read-only --tmpfs /tmp --user <uid>:<gid> --pull=never`
and no host home mount, and the default image tag is `loomwright/toolchains:latest`
(`DEFAULT_CONTAINER_IMAGE`). The backend never builds or pulls images, so the image must
supply every toolchain the Linux language profiles need: TypeScript/React, Python, Go,
Rust/Tauri and Helm gates otherwise fail inside the container.

The repository had no Dockerfile or build path for that default tag. Operators could
prepare their own image, but the repository profiles defined the required tools and
nothing verified that an image carried them.

## Decision

- **Image location.** The image is built from `docker/toolchains/Dockerfile`. The
  operator build path is `bun run image:build` and the verification path is
  `bun run image:check`, both backed by `scripts/toolchains-image.ts`. `image:check` runs
  `docker/toolchains/smoke.sh` inside the image with `--pull=never --read-only --tmpfs
  /tmp:rw,exec --user 1000:1000 --network none` and no host home mount.
- **Image contents.** The Linux image installs Node 24.24.0 with npm, Bun 1.4.4, pnpm
  12.31.0, Yarn 4.19.0, TypeScript/React gate tools (Biome 2.6.12, Prettier 3.10.3,
  ESLint 10.17.0, TypeScript 7.1.2 with `tsc`, Vitest 5.1.2 and Jest 30.5.2), python3 with
  uv 0.14.0, ruff 0.17.8, pyright 1.1.414, mypy 2.5.0, pytest 9.2.0 and yamllint 1.38.0,
  Go 1.27.5 with gofmt, golangci-lint 2.16.0, rustup
  1.29.4 with cargo, rustc, Rust 1.101.0, rustfmt and clippy, helm 4.3.3 with the
  helm-unittest 1.3.0 plugin, and kubeconform 0.8.0. It also installs git, CA certificates,
  native build prerequisites (`build-essential`, `pkg-config` and the required development
  headers) and the Tauri Linux libraries (`libwebkit2gtk-4.1-dev`, `pkg-config`,
  `libgtk-3-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev` and `libxdo-dev`).
  Swift, Xcode, xcodegen, xcodebuild, swiftformat and swiftlint are excluded because the
  Swift profile needs macOS and Xcode. The image installs no opencode, OpenSpec or
  Graphify.
- **Pinning.** The base image is pinned by tag and digest:
  `ubuntu:24.04@sha256:541f4bc68ba6724c7bbf055e3f8e9fd1be134f690a5521a22e7904249ed82f09`.
  Every direct tool download uses an exact version `ARG` and a SHA-256 checksum for amd64
  and arm64; npm and Python packages are installed at exact versions, and apt packages
  come from the pinned base repositories with `--no-install-recommends`. No download uses
  a floating `latest` tag or branch. A build-time verification layer runs every required
  tool's version command and the `helm plugin list` check, so a missing tool fails the
  build.
- **Read-only and arbitrary-uid layout.** Tools install world-readable under `/opt` and
  on `PATH`, `HOME`, `TMPDIR` and package-manager caches default under `/tmp`, and no
  fixed `USER` or image home is set, so the backend can run the image with any
  `--user uid:gid` and a read-only root filesystem.
- **No secrets or host state.** The image contains no credentials, secrets, SSH keys,
  container runtime sockets or host home, and no secret is stored in `ENV` or `ARG`.
- **Trust model.** The image is operator-supplied and trusted, never built or pulled by the backend.
  The backend runs it with `--pull=never`, never mounts the container runtime socket and
  never mounts the host home. `security.container.image` keeps the default
  `loomwright/toolchains:latest` and the operator chooses the tag they trust; the backend,
  its argv, mounts, environment and `DEFAULT_CONTAINER_IMAGE` stay unchanged.
- **Non-goals.** Registry publishing, Swift/macOS/Windows support, runtime image build or pull,
  and sandbox config changes are out of scope. The build scripts and CI workflow do not log
  in to a registry, push or publish an image. The Swift, macOS and Windows
  profiles keep their existing host requirements. The backend never auto-builds or pulls
  an image, and `security.sandbox`, `security.network`, `security.container.image` and
  their defaults do not change.

## Consequences

- Operators and CI build the default image with `bun run image:build` and verify it with
  `bun run image:check`. The build needs network access on the host or CI; the check runs
  offline with `--pull=never --network none` and fails without pulling or building a
  missing image.
- The pinned base digest and tool versions make the image reproducible, and updates are
  explicit changes to the Dockerfile pins and this record. The image stays a single
  toolchain image for every Linux profile because the backend selects one configured tag.
- Container gates and installs have the profile toolchains and Tauri Linux prerequisites
  without host toolchain mounts. A Swift profile still runs on a macOS host with Xcode, not
  in this Linux image.
- The backend guarantee is unchanged: it never builds or pulls images, never mounts the
  runtime socket, and keeps `--pull=never` in its argv and description.
