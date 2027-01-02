# fix-shell-approval-mismatch: done

The factory plugin approves a shell command by exact string match between its tool.execute.before hook and its shell.create.before hook. When another plugin loaded alongside it (such as the externally installed graphify plugin, in root-directory sessions) rewrites the command after the factory hook has already approved the original string, the shell tool's create hook refuses the call, and on OpenCode 2.7.0 that refusal aborts the whole assistant step — so reword and root-directory review sessions fail immediately on their first shell call. The requester wants the factory's shell approval to not depend on seeing the final, unmutated command string (so a rewritten command is validated rather than rejected as unapproved), wants hook failures in that path to reach the model as recoverable tool errors instead of aborting the session, and wants the coexistence expectation documented. The graphify plugin itself is out of scope: it is a normal external install that Loomwright must tolerate.

## Branches (local only; nothing was pushed)

- loomwright: `change/fix-shell-approval-mismatch` at 92f08097dff7 (8 commits)
- AI repo: `change/fix-shell-approval-mismatch` (archive commit 92f08097dff7)

## Tasks

- [x] 1.1 (loomwright, task): Re-validate the final shell command at `shell.create.before`: pair pending approvals by command and cwd/root, replace throwing refusals with a `printf …; exit 126` builtin snippet, scrub env on every spawn, log refusals, catch internal errors; update the plugin scenarios and regenerate the bundle
- [x] 1.2 (loomwright, task): Document shell-command rewrites by external plugins: ADR-0070 with its index row, the architecture plugin summary and known-limit note, the ADR-0026 note, the troubleshooting row, the docs test assertions and the patch changeset
- [x] fix-loomwright-1-1 (loomwright, review-fix): Fix review finding (packages/core/src/plugin/entry.ts:322): The spec says a spawn whose cwd lies outside every pending root MUST be refused, but with only a worktree approval for `
- [x] fix-loomwright-1-2 (loomwright, review-fix): Fix review finding (test/docs.test.ts:3291): That scenario requires the change's diff to contain no file under `.opencode/` and no edit to `factory.lock.json`. The r
- [x] test-loomwright (loomwright, test): Ensure every scenario of loomwright has a test

## Spec

Archived as `openspec/changes/archive/2027-01-02-fix-shell-approval-mismatch`.

## Review findings

- review:loomwright: [nice] test/plugin.test.ts:220 Every run builds the bundle twice and the two tests must be kept in sync.
- review:loomwright: [nice] test/plugin.test.ts:771 It checks the working-tree directory, not the change diff the scenario names; any local or future second plugin file in that directory fails the test though the change is fine.
- review:loomwright: [nice] docs/decisions/0070-shell-approval-revalidation.md:39 The documented message is missing the tool-name prefix that the error message and troubleshooting row show.
- review:loomwright: [nice] docs/architecture.md:178 Redundant prose in a dense summary bullet; the friction is doubled by the formula twice in one sentence.

## Risks and things not checked

- intake: The report is framed around the rendered `.opencode/plugins/factory.js`; the fix lives in `packages/core/src/plugin/` and the bundled template, which must be regenerated with `bun run build:plugin` (test/plugin.test.ts enforces this) and is never hand-edited.
- intake: Guard-code changes (`packages/core/src/policy/`, `packages/core/src/plugin/`) run under the previously installed bundle, so proof needs the unit suites plus a fixture run, not dogfooding alone.
- intake: Scope confirmed to include the approval-keying fix, the general hook-exception hardening and the coexistence documentation; graphify itself is treated as an external plugin Loomwright must tolerate, so no graphify behaviour is changed.
- intake: The OpenCode 2.7.0 abort semantics are external to this repo; the change can only guarantee that the factory hook returns a recoverable tool error rather than throwing from `shell.create.before`.
- design: Assumption: the graphify reminder prefix is shell-safe so checkShell accepts the rewritten command; if a plugin's prefix makes the script unparseable the guard refuses with `cannot parse the command` as a recoverable tool error. The external graphify plugin source was not inspected.
- design: A rewritten spawn on an opencode build that omits event.cwd pairs only on exact command text and is otherwise refused (recoverable, no abort).
- design: Same-root concurrent sessions (reviewer and architect at the workspace root) consume the oldest matching approval; checkShell agrees for the same root, and the consumed record's sandbox policy applies (fail-closed).
- design: Orphaned approvals from spawns that never reach shell.create are bounded by a 256-entry cap; no TTL.
- design: test/plugin.test.ts grows and may leave the unit tier; test/timings.json is in task 1.1 touches for a refresh.
- design: Rendered workspace files (.opencode/plugins/factory.js, factory.lock.json) in this repo stay on the old bundle until a human runs `bun run build` and `loomwright update` after landing.
- design: An empty placeholder openspec/changes/fix-shell-approval-mismatch/specs/.keep was created by mistake (no delete tool available); it can be removed harmlessly.
- context-packs: Assumed opencode supplies an absolute ShellCreateEvent.cwd for root containment, matching the design's documented risk; relative cwd resolution is left to the implementer following existing line 396 behavior.
- context-packs: docs/architecture.md wording must avoid new backticked tokens/links/table rows or the exact preservation assertions in test/docs.test.ts will fail; the pack explains this constraint rather than pre-editing the doc.
- 1.1: cwd pairing compares event.cwd as given against stored absolute cwds; untested opencode builds that send a relative cwd would only pair by command text or fail root containment (validation resolves the cwd against the session directory).
- 1.1: docs/ADR-0070 and changeset updates are outside this task's touches (task 1.2).
- 1.2: Did not run the full repository test suite; ran the docs, architecture, toolchains, release-notes, rename-docs and plugin suites plus lint, format-check and typecheck.
- 1.2: The rendered .opencode/plugins/factory.js and factory.lock.json intentionally remain untouched and need loomwright update after landing.
- review:loomwright: Could not run bun test or bun run build:plugin (shell tool was permission-denied during review), so bundle equality and suite pass were checked by reading the bundle, not by execution.
- review:loomwright: Design notes the external graphify plugin source was not inspected; verified only that the factory tolerates a comment-prefixed rewrite that passes checkShell.
- review:loomwright: Assumed opencode supplies an absolute, normalized ShellCreateBefore.cwd, as the design states.
- fix-loomwright-1-2: Full `bun run test` suite was not run; only test/docs.test.ts plus format, lint and typecheck were verified.
- fix-loomwright-1-1: No changeset added because changeset files are outside this task's touches.
- test-loomwright: The 'graphify plugin stays external' test asserts working-tree contents (only factory.js in .opencode/plugins and only factory-plugin.txt in templates/plugin), while the diff-based guarantee for .opencode/ files and factory.lock.json is covered by 'the rendered workspace files are untouched' in test/docs.test.ts.

## Usage

Total: 16.41M tokens (15.19M cache read, 69.7k out) · cost n/a over 14 sessions.

| Agent | Tokens | Share | Cost |
|---|---|---|---|
| implementer-loomwright | 6.27M | 38% | cost n/a |
| reviewer | 4.82M | 29% | cost n/a |
| architect | 3.48M | 21% | cost n/a |
| explorer | 1.11M | 7% | cost n/a |
| tester | 699.2k | 4% | cost n/a |
| orchestrator | 25.3k | 0% | cost n/a |

| Task or step | Tokens | Share | Cost |
|---|---|---|---|
| review:loomwright | 4.82M | 29% | cost n/a |
| fix-loomwright-1-1 | 2.31M | 14% | cost n/a |
| 1.1 | 2.12M | 13% | cost n/a |
| design | 1.76M | 11% | cost n/a |
| context-packs | 1.72M | 11% | cost n/a |
| 1.2 | 1.63M | 10% | cost n/a |
| explore:loomwright | 1.11M | 7% | cost n/a |
| test-loomwright | 699.2k | 4% | cost n/a |
| fix-loomwright-1-2 | 213.6k | 1% | cost n/a |
| intake | 25.3k | 0% | cost n/a |

Top consumers: review:loomwright (4.82M), fix-loomwright-1-1 (2.31M), 1.1 (2.12M), design (1.76M), context-packs (1.72M).
Retry overhead: 641.5k tokens (4%).
Wasted re-reads of unchanged files: 55.
