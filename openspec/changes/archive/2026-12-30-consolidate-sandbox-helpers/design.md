# Design: consolidate-sandbox-helpers

## Context

`sandbox-select.ts::findBinary`, `sandbox-container.ts::findOnPath` and
`sandbox-bubblewrap.ts::resolveBwrapPath` each implement a PATH search. Container and
bubblewrap also carry identical `hostOf` adapters over `existsSync`, `statSync` and
`readdirSync`. `doctor.ts::sandboxUnavailableFix` special-cases Windows only for `auto`,
`docker` and `podman`.

## Decisions

- Add `packages/core/src/policy/sandbox-lookup.ts` exporting
  `findOnPath(binary, env, exists, platform = process.platform): string | undefined`. It reads
  `env.PATH ?? env.Path ?? ""`, skips empty segments, tries `binary` plus `${binary}.exe` on
  `win32`, and returns the first existing joined candidate. `detectSandboxAvailability` uses
  `findOnPath(...) !== undefined`; the container `which` default returns the resolved path.
  `resolveBwrapPath` delegates to the same loop with Linux/platform behaviour (PATH only, no
  `.exe`) and keeps the `BWRAP_FALLBACK` (`/usr/bin/bwrap`) fallback itself, so backend
  selection and detection results do not change. Rejected: keeping two helpers with a shared
  constant (still duplicates the loop) or moving the fallback into the helper (would give
  docker/podman a `/usr/bin/bwrap` fallback).
- Add `maskHostFrom(options: { exists?, isDirectory?, readdir? }): MaskHost` to
  `packages/core/src/policy/sandbox-mask.ts`. Defaults are `existsSync`, `statSync` (errors →
  `false`) and `readdirSync` (errors → `[]`), exactly as the two `hostOf` functions today.
  `sandbox-container.ts` and `sandbox-bubblewrap.ts` call it with their existing option
  objects; `ContainerBackendOptions`, `BubblewrapArgvOptions` and exported `MaskHost` types
  stay. `sandbox.ts::scanHost` is not injectable and stays as is (out of scope).
- Rewrite `sandboxUnavailableFix` with an early `platform === "win32"` branch:
  - `off`, `auto`, `macos`, `bubblewrap` → the existing "Windows has no sandbox backend;
    agent shells fall back to the parser and edit-scope check" wording;
  - `docker`, `podman` → the existing "run on macOS or Linux; the container backends need
    POSIX host paths" wording;
  - non-Windows path keeps the current switch strings untouched.
- Update `docs/guide/configuration.md` to mention that Windows has no sandbox backend and
  `doctor` does not recommend one there, and rebuild `templates/plugin/factory-plugin.txt`
  with `bun run build:plugin` because the plugin imports both mount backends. Add a patch
  changeset for `@loomwright/cli`.

## Contract changes

None. The policy interfaces, option seams, exported `resolveBwrapPath`/`BWRAP_FALLBACK`/
`detectBwrap` and other public exports are unchanged.

## Risks

- Any consumer relying on `resolveBwrapPath` finding `bwrap` under `Path` or `.exe` would be
  a change; none exists because bubblewrap is Linux-only and the existing tests cover its
  PATH-only behaviour. The helper exposes the full shared lookup and `resolveBwrapPath`
  preserves its prior semantics.
- `templates/plugin/factory-plugin.txt` is generated: the plugin build task must run
  `bun run build:plugin` and commit the result, or `test/plugin.test.ts` fails.
- Existing suites (`sandbox-select`, `sandbox-container`, `sandbox-bubblewrap`,
  `sandbox-escape`, `doctor-sandbox`) are the regression guard; new cases are added to those
  files rather than a new fast-tier test file, so `test/timings.json` needs no refresh.
