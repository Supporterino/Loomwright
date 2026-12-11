# Design: finish-loomwright-rename-cleanup

## Context

The 1.0.0 rename changed the package and the binary, but some old names are still in use. Users, agents and the factory itself depend on them:
- `AI_FACTORY_*` env vars
- the `# ai-factory-hook v1` marker and the `pre-push.ai-factory-chained` file
- the `ai-factory:start/end` block markers in `AGENTS.md`/`.gitignore`
- the `ai-factory:questions` markers in `questions.md`
- the completion rc markers

Already-installed workspaces contain the old strings, so every rename needs a reader that accepts both names and a writer that migrates in place. Clarifications from the user: deprecate in the next release (1.6.1, the next patch after the current 1.6.0), remove in 2.0.0, and give the extra env vars and markers new names now, migrating them where they already exist.

## Decisions

1. **One helper module, `packages/core/src/legacy-names.ts`.** It holds `DEPRECATED_IN`/`REMOVED_IN` and `readFactoryEnv(env, suffix)`: the new name wins when it is non-empty, otherwise the old name is used.
   - Rejected: inline `??` at every call site. The precedence rule would drift between call sites, and it could not be tested in one place.
2. **Two kinds of env vars.**
   - *Inputs* (`E2E`, `STRESS`, `<TOOL>_BIN`, `COMMIT_TIMEOUT_MS`, `DOCTOR_SIGN_TIMEOUT_MS`) are read under both names.
   - *Outputs* the factory sets for agents (`AGENT`, `GRAPH`, `WORKSPACE`) are set under both names with the same value. Agents already rendered into the protected `.opencode/` still say `$AI_FACTORY_GRAPH`, so they keep working until `loomwright update` re-renders them.
   - Prompts and templates switch to `$LOOMWRIGHT_*`.
3. **Kept internal for now:** `AI_FACTORY_SANDBOX`, `AI_FACTORY_SCRUB` and the plugin id `ai-factory`. These are a handshake between the CLI and the bundled plugin. A policy or plugin change runs under the *previous* bundle while the factory dogfoods it (AGENTS.md note), so renaming the handshake mid-change could break sandboxing. They are listed in `docs/deprecations.md` as internal names with that reason, not as deprecated surfaces. This leaves part of the request ("any other ai-factory string") unfinished, and the risks list says so.
4. **The pre-push hook blocks on either variable** (`[ -n "$LOOMWRIGHT_AGENT" ] || [ -n "$AI_FACTORY_AGENT" ]`), and `agentGitEnv` sets both. Hooks installed by older releases test only the old name, so they still block agents until they are migrated.
   - Rejected: setting only the new name. Unmigrated hooks would stop blocking pushes.
5. **Hook migration in `installPrePush`.** A hook with either marker is rewritten in place. If only the old chained file exists, it is renamed to the new name (rename keeps the mode). If both chained files exist, the hook is skipped and the reason names both files; we never pick one for the user.
   - Rejected: deleting the old chained file when the contents are equal. The rename already covers the common case, and deleting user files is riskier.
6. **Block migration in `findBlock`.** It tries the current markers first, then the legacy markers (`LEGACY_BLOCK_MARKERS`). `writeBlock` replaces the range it found, so the new block lands where the old one was. The lock-hash comparison runs against the old block text, so an unedited old block is classed as `update` and an edited one as `keep-user-edit`. That is the existing ADR-0014 behaviour. `update --dry-run` only reports the plan and leaves an edited block alone. A real `update` runs with `merge: true`, so it three-way merges the edited block (ADR-0022) and the file can change or gain conflict markers.
   - Rejected: a separate migration step in `migrations/`. It would duplicate the block logic and need new lock handling.
7. **Questions and completion blocks** use the same "find new, else old, replace in place" pattern, local to `clarify.ts` and `completion/scripts.ts`.
8. **Alias detection is in `bin.ts`.** It uses the base name of `process.argv[1]`, with `.js/.mjs/.cjs/.ts` stripped. A pure `aliasDeprecationNotice(argv1, env)` in `packages/cli/src/deprecation.ts` is unit-tested. An integration test runs a wrapper file `ai-factory.ts` that imports `bin.ts`, which proves stderr gets the line once while stdout and the exit code stay the same. The line is written before `runCli` and only once per process.
   - Rejected: detection in `runCli`. Tests and embedders call `runCli` directly, and the warning belongs to the executable.
9. **Plain-string renames with no compatibility impact:**
   - temp-dir prefixes (`loomwright-*`) and the atomic-write suffix (`.loomwright-tmp`)
   - the push-blocking URL scheme (`url.loomwright-push-blocked://`; any unknown transport works)
   - the CI `$RUNNER_TEMP/loomwright` paths and code comments

   Test-fixture temp prefixes (`ai-factory-single-*` etc.) are left alone: baselines and goldens normalise on them.
10. **Docs.**
    - `docs/deprecations.md` is the single list, including the requested grep audit (intentional vs fixed). The factory opens no PR, so the audit lives in this doc and is repeated in the final task's handoff for the land report.
    - The new ADR (next free number, `0059`) must not contain the word `Loomwright`, because `test/docs.test.ts` scans `docs/decisions/` for it. It says "the factory" and uses lowercase `loomwright` for the binary.
11. **Repository URLs are flipped to `Supporterino/Loomwright`** (user answer). The root and published manifests already hold the Loomwright URLs, and `test/config.test.ts` ("the repository URLs point at the Loomwright repository") asserts them. Only the `package-identity` spec still says "unchanged". The delta removes that requirement and adds one that pins the Loomwright URLs. Task 1.11 extends the docs test to check that neither manifest contains `supporterino/ai-factory`. The checklist names the exact expected `repository.url`.
    - Rejected: a separate code task, because there is no code left to change.
12. **Version numbers:** `packages/cli/package.json` and `version.ts` are at `1.6.0`, and `CHANGELOG.md` already has an unrelated `1.0.1` entry. The patch changeset therefore makes the next release `1.6.1`, which is `DEPRECATED_IN`. Code comments and docs say "older hooks/markers" instead of naming a `1.0.x` range. The approved title of task 1.1 still says `"1.0.1"` because the task list cannot change in a reword. The spec value `"1.6.1"` is the one that counts.

## Contract changes

No configured contracts. The user-facing interface gains `LOOMWRIGHT_AGENT`, `LOOMWRIGHT_GRAPH`, `LOOMWRIGHT_WORKSPACE`, `LOOMWRIGHT_E2E`, `LOOMWRIGHT_STRESS`, `LOOMWRIGHT_<TOOL>_BIN`, `LOOMWRIGHT_COMMIT_TIMEOUT_MS`, `LOOMWRIGHT_DOCTOR_SIGN_TIMEOUT_MS` and `LOOMWRIGHT_NO_DEPRECATION_WARNINGS`. All existing names keep working.

## Risks and assumptions

- **Protected files stay stale until a manual follow-up:** `AGENTS.md` (header, Commands table with `AI_FACTORY_E2E/STRESS`, old managed markers), `.opencode/**` (agents with `$AI_FACTORY_GRAPH`, plugin copy), `factory.lock.json`. After landing, run `bun run build` and `loomwright update` on the base branch. Until then:
  - the tests that read `AGENTS.md` (`test/suite-layout.test.ts`, `test/docs.test.ts`) must accept either marker and either variable name
  - the new `.gitignore` block marker will appear only after `update`
- **Guard code runs under the previous bundle** (`policy/shell.ts`). The new rule is proven by unit tests and by `build:plugin` matching the committed bundle, not by dogfooding.
- **`test/setup.ts` is a gate file.** The only edit is to also delete `LOOMWRIGHT_AGENT` (mirroring `AI_FACTORY_AGENT`). Reviewers should check it.
- **Windows npm shims** call `node dist/cli.js`, so `argv[1]` is `cli.js` and no warning is printed. The warning is best effort there. Bun's `argv[1]` with a symlinked bin was not verified, which is why the integration test uses a wrapper file instead of a symlink.
- **A file holding both an old and a new managed block** (hand-made) keeps the old block. Not handled; it is unlikely and not created by any factory path.
- **Repository URLs:** the manifests already point at `Supporterino/Loomwright`. Assumption: the GitHub repository really is `Supporterino/Loomwright` (the badge and the user's answer say so). The npm trusted-publisher entry has to be set up against that repository by hand.
- **AGENTS.md says factory tasks never run release mechanics.** Writing a changeset file by hand (not running `bun run changeset`) is assumed to be allowed, because the acceptance criteria require it.
