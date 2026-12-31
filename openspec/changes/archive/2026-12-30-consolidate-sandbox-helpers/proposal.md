# consolidate-sandbox-helpers

## Why

The add-linux-sandbox-backends review left two follow-ups in the sandbox and doctor code. Three modules each keep their own PATH binary lookup and the container and bubblewrap backends each keep an identical host filesystem adapter, so their rules can drift. `doctor` also still recommends backends Windows cannot run when `security.sandbox` is `off`, `macos` or `bubblewrap`, unlike the `auto` fix text.

## What Changes

- Add one shared PATH binary lookup helper used by `detectSandboxAvailability`, the container `which` default and `resolveBwrapPath`; keep `env.PATH`/`env.Path`, empty-segment skipping, `win32` `.exe` handling and the bubblewrap-only `/usr/bin/bwrap` fallback.
- Add one shared host filesystem adapter used by the container and bubblewrap mount/mask code; keep the injectable `exists`/`isDirectory`/`readdir` options and error-swallowing defaults.
- Make `sandboxUnavailableFix` Windows-aware for every `security.sandbox` value so Windows never suggests `"auto"`, `"macos"`, `"bubblewrap"`, `"docker"` or `"podman"`; keep the existing "Windows has no sandbox backend" wording and leave non-Windows fix strings unchanged.
- Update the sandbox configuration guide for the Windows doctor guidance, rebuild the plugin bundle and add a patch changeset.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `sandbox-backends`: shared sandbox path/host helpers and Windows doctor fix guidance.

## Impact

- Repo `loomwright`: `packages/core/src/policy/*`, `packages/core/src/doctor/doctor.ts`, their test suites, `docs/guide/configuration.md`, `templates/plugin/factory-plugin.txt` (rebuilt) and a patch changeset under `.changeset/`.
- No config schema, contract, backend selection, argv, mount or non-Windows doctor output changes.
