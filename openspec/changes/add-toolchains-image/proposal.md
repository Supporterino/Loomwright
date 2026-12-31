# add-toolchains-image

## Why

The `docker` and `podman` sandbox backends default to `security.container.image` `loomwright/toolchains:latest`, but the repository ships no image and documents a placeholder tag that operators must build themselves. That leaves the default container sandbox unusable until an operator guesses the profile toolchains, permissions and read-only requirements. A pinned Dockerfile, smoke check, build/check script and CI job make the default image reproducible and verifiable without changing the backend rule that it never builds or pulls images at runtime.

## What Changes

- Add `docker/toolchains/Dockerfile` with a pinned base image and pinned ARG versions, world-readable installs for arbitrary `--user uid:gid`, `/tmp`-backed `HOME` and cache defaults, and the Linux gate toolchains for the TypeScript/React, Python, Go, Rust and Helm profiles, plus git, CA certificates, native build prerequisites and the Tauri Linux libraries from the troubleshooting guide. Exclude Swift/Xcode and document why.
- Add `docker/toolchains/smoke.sh` to verify every required binary by running it (`--version`, plus `helm plugin list` for helm-unittest) inside a read-only, arbitrary-uid, no-network container whose `/tmp` is mounted executable (`--tmpfs /tmp:rw,exec`).
- Add `scripts/toolchains-image.ts` with `build` and `check` modes: auto-detected or overridden `docker`/`podman` runtime, default tag `loomwright/toolchains:latest` matching `DEFAULT_CONTAINER_IMAGE`, `--tag` override, and a `check` mode that runs the smoke script with `--pull=never --read-only --tmpfs /tmp:rw,exec --user 1000:1000 --network none` so compiled Go and Rust test binaries under `/tmp` can execute.
- Add `image:build` and `image:check` scripts to `package.json` and a path-filtered `.github/workflows/toolchains-image.yml` CI workflow that builds and checks the image.
- Add `test/toolchains-image.test.ts` (unit tier, no Docker/Podman/network) asserting profile-gate tool parity in the Dockerfile and smoke script, script argv behaviour and docs build-command coverage; refresh `test/timings.json`.
- Update `docs/guide/configuration.md`, `docs/guide/install.md` and `docs/guide/troubleshooting.md` while keeping the existing image phrases and the guarantee that the backend never builds or pulls images; add ADR-0066, its decision index row and a changeset for the `package.json` change.

## Capabilities

### New Capabilities

- `toolchains-image`: the buildable default container image, smoke check, build/check script, CI job, unit parity tests and documentation of the image workflow.

### Modified Capabilities

- none

## Impact

- Repo `loomwright`: new `docker/toolchains/` files, `scripts/toolchains-image.ts`, `.github/workflows/toolchains-image.yml`, `test/toolchains-image.test.ts`, `package.json`, `test/timings.json`, `.changeset/add-toolchains-image.md`, `docs/guide/{configuration,install,troubleshooting}.md` and `docs/decisions/0066-toolchains-container-image.md` plus its README row.
- No backend, sandbox argv, mount, env, network, doctor, config schema or `DEFAULT_CONTAINER_IMAGE` change; existing tests keeping `--pull=never`, `never pulls`, `does not build images` and `must contain the repository toolchains` stay green. The backend's `--tmpfs /tmp` mount stays unchanged here; mounting it `rw,exec` is a follow-up needed before Go and Rust test gates run in the backend sandbox.
- No CI change to existing workflows; the new workflow only builds and checks the image and never pushes or publishes. The committed plugin bundle stays unchanged because no plugin or policy source changes.
