# consolidate-sandbox-helpers: done

The requester wants to clean up two follow-ups from the add-linux-sandbox-backends review: the PATH binary lookup duplicated across sandbox selection, the container backend and bubblewrap resolution should become one shared helper that preserves the current behaviour (PATH/Path handling, empty segments, win32 .exe suffix and the bubblewrap-only /usr/bin/bwrap fallback), and the duplicated real-filesystem host adapter used by container and bubblewrap mounts should become one shared helper with the same injectable options and error swallowing. In addition, the doctor's sandbox fix text must become platform-aware on Windows for every sandbox setting so it never recommends macos, bubblewrap, docker, podman or auto there, keeping the existing "Windows has no sandbox backend" wording and leaving non-Windows strings unchanged. Nothing else about backend selection, argv, mounts or doctor output should change, and a patch changeset is expected.

## Branches (local only; nothing was pushed)

- loomwright: `change/consolidate-sandbox-helpers` at 69a40f036adc (6 commits)
- AI repo: `change/consolidate-sandbox-helpers` (archive commit 69a40f036adc)

## Tasks

- [x] 1.1 (loomwright, task): Add shared PATH binary lookup and use it in selection and both mount backends
- [x] 1.2 (loomwright, task): Add shared host filesystem adapter and use it in container and bubblewrap
- [x] 1.3 (loomwright, task): Make doctor sandbox fixes Windows-aware and document the Windows guidance
- [x] 1.4 (loomwright, task): Rebuild the plugin bundle with `bun run build:plugin`
- [x] 1.5 (loomwright, task): Add a patch changeset
- [x] test-loomwright (loomwright, test): Ensure every scenario of loomwright has a test

## Spec

Archived as `openspec/changes/archive/2026-12-30-consolidate-sandbox-helpers`.

## Review findings

- review:loomwright: [nice] packages/core/src/policy/sandbox.ts:195 This is the same duplicated host adapter the change removes from the container and bubblewrap backends; changing default error handling in `maskHostFrom()` later would leave this copy diverged. Design marks it out of scope, but it now matches the shared helper exactly.

## Risks and things not checked

- design: Interpreted 'do not suggest macos' as not suggesting the security.sandbox setting value; existing docker/podman Windows fixes legitimately mention running on macOS or Linux and their existing tests require that wording.
- design: The implementation must preserve resolveBwrapPath's PATH-only/no-.exe behavior on Linux despite sharing the lookup helper; the spec and design state this explicitly.
- context-packs: Shell tool was unavailable in this session, so file sizes and test counts were not checked via shell; each pack is short (roughly 700-1200 words) and well under the cap.
- context-packs: Line ranges are current hints and may shift after implementation.
- 1.5: Did not run `bun run test`; changeset-only change cannot affect runtime or test behaviour, and format/lint/typecheck passed.
- 1.3: Only the doctor sandbox suite and the fast unit tier plus typecheck/lint/format were run; the full integration suite was not run.
- 1.1: Full `bun run test` (non-fast tier) was not rerun after the rebuild; fast tier, the three sandbox suites, plugin.test.ts, typecheck, lint and format all pass.
- 1.2: Did not run the full `bun run test` suite; ran the two sandbox suites, docs/plugin freshness tests, typecheck, lint, format:check and test:fast — all green.
- 1.2: No changeset was added; release mechanics stay human per repo conventions.
- 1.4: Full `bun run check` was started in the background and had not completed before handoff; format check and plugin tests passed independently.
- 1.4: No changeset was added because the task only permits `templates/plugin/factory-plugin.txt` and test files and no bundle diff resulted.
- review:loomwright: Could not run bun test, typecheck or test/plugin.test.ts because shell execution of bun was denied in this session; verification was by reading the diff and surrounding code.
- review:loomwright: Design.md marks sandbox.ts::scanHost out of scope, though it still duplicates the new MaskHost defaults (reported as a nice cleanup).

## Usage

Total: 6.82M tokens (5.93M cache read, 46.7k out) · cost n/a over 19 sessions.

| Agent | Tokens | Share | Cost |
|---|---|---|---|
| implementer-loomwright | 3.60M | 53% | cost n/a |
| reviewer | 1.40M | 21% | cost n/a |
| architect | 1.15M | 17% | cost n/a |
| explorer | 399.4k | 6% | cost n/a |
| tester | 263.8k | 4% | cost n/a |
| orchestrator | 8.9k | 0% | cost n/a |

| Task or step | Tokens | Share | Cost |
|---|---|---|---|
| 1.2 | 1.81M | 27% | cost n/a |
| review:loomwright | 1.40M | 21% | cost n/a |
| 1.1 | 1.15M | 17% | cost n/a |
| design | 646.1k | 9% | cost n/a |
| context-packs | 503.3k | 7% | cost n/a |
| explore:loomwright | 399.4k | 6% | cost n/a |
| 1.3 | 288.3k | 4% | cost n/a |
| test-loomwright | 263.8k | 4% | cost n/a |
| 1.4 | 254.5k | 4% | cost n/a |
| 1.5 | 93.4k | 1% | cost n/a |
| intake | 8.9k | 0% | cost n/a |

Top consumers: 1.2 (1.81M), review:loomwright (1.40M), 1.1 (1.15M), design (646.1k), context-packs (503.3k).
Retry overhead: 871.1k tokens (13%).
Wasted re-reads of unchanged files: 16.
