# Deprecations

The rename to `loomwright` keeps a set of `ai-factory` names in place. The factory deprecates these names in `1.6.1` and removes them in `2.0.0`. Until then, every surface works under both names. If both names hold a non-empty value, the new name wins.

When you invoke the `ai-factory` binary, it prints one line on stderr before the command. The stdout and the exit code do not change:

```
ai-factory is deprecated and will be removed in 2.0.0; use loomwright instead (set LOOMWRIGHT_NO_DEPRECATION_WARNINGS=1 to hide this).
```

To hide the warning, set `LOOMWRIGHT_NO_DEPRECATION_WARNINGS=1`. Detection uses the base name of `argv[1]`. For this reason, Windows npm shims (`node dist/cli.js`) print nothing: the warning is best effort.

| Surface                                                                                        | Replacement                                           | Deprecated in | Removed in |
| ---------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ------------- | ---------- |
| the `ai-factory` binary                                                                        | `loomwright`                                          | `1.6.1`       | `2.0.0`    |
| `AI_FACTORY_AGENT`                                                                             | `LOOMWRIGHT_AGENT`                                    | `1.6.1`       | `2.0.0`    |
| `AI_FACTORY_GRAPH`                                                                             | `LOOMWRIGHT_GRAPH`                                    | `1.6.1`       | `2.0.0`    |
| `AI_FACTORY_WORKSPACE`                                                                         | `LOOMWRIGHT_WORKSPACE`                                | `1.6.1`       | `2.0.0`    |
| `AI_FACTORY_E2E`                                                                               | `LOOMWRIGHT_E2E`                                      | `1.6.1`       | `2.0.0`    |
| `AI_FACTORY_STRESS`                                                                            | `LOOMWRIGHT_STRESS`                                   | `1.6.1`       | `2.0.0`    |
| `AI_FACTORY_<TOOL>_BIN`                                                                        | `LOOMWRIGHT_<TOOL>_BIN`                               | `1.6.1`       | `2.0.0`    |
| `AI_FACTORY_COMMIT_TIMEOUT_MS`                                                                 | `LOOMWRIGHT_COMMIT_TIMEOUT_MS`                        | `1.6.1`       | `2.0.0`    |
| `AI_FACTORY_DOCTOR_SIGN_TIMEOUT_MS`                                                            | `LOOMWRIGHT_DOCTOR_SIGN_TIMEOUT_MS`                   | `1.6.1`       | `2.0.0`    |
| the pre-push hook marker `# ai-factory-hook v1` and chained file `pre-push.ai-factory-chained` | `# loomwright-hook v1`, `pre-push.loomwright-chained` | `1.6.1`       | `2.0.0`    |
| the `ai-factory:start/end` managed-block markers (`AGENTS.md`, `.gitignore`)                   | `loomwright:start/end`                                | `1.6.1`       | `2.0.0`    |
| the `ai-factory:questions` markers                                                             | `loomwright:questions`                                | `1.6.1`       | `2.0.0`    |
| the `ai-factory completion` rc markers                                                         | `loomwright completion`                               | `1.6.1`       | `2.0.0`    |

## Migration

- The CLI reads the inputs (`E2E`, `STRESS`, `<TOOL>_BIN`, `COMMIT_TIMEOUT_MS`, `DOCTOR_SIGN_TIMEOUT_MS`) under both names.
- The CLI sets the outputs for agents (`AGENT`, `GRAPH`, `WORKSPACE`) under both names. Rendered prompts use `$LOOMWRIGHT_*`.
- `init` and `update` rewrite old pre-push hooks in place. They rename `pre-push.ai-factory-chained` to `pre-push.loomwright-chained`. If both chained files exist, they skip the rename and print a message that names both files. `doctor` reports an old hook as `outdated`.
- `update` replaces unedited old `ai-factory:start/end` blocks in place. It merges edited blocks (keep-user-edit, ADR-0014 and ADR-0022). If a file holds both an old and a new block, the file keeps the old one.
- The next time the CLI writes `questions.md` and shell completion rc blocks, it replaces them in place.
- Protected files in the factory's own repository (`AGENTS.md`, `.opencode/**`, `factory.lock.json`) keep the old names until `bun run build` and `loomwright update` run on the base branch.

## Internal names kept for now

These names are not user-facing. The factory does not deprecate them.
- `AI_FACTORY_SANDBOX` and `AI_FACTORY_SCRUB` form a handshake between the CLI and the bundled plugin. A policy or plugin change runs under the previous bundle while the factory develops itself. For this reason, renaming the handshake mid-change could break sandboxing. The value of `AI_FACTORY_SANDBOX` carries the backend tokens `off`, `wrapped`, `seatbelt`, `bubblewrap`, `docker` and `podman`; `AI_FACTORY_SANDBOX_NETWORK` and `AI_FACTORY_SANDBOX_IMAGE` pass the network policy and container image. These are additive internal names, not user-facing settings.
- The plugin id `ai-factory` stays for the same reason. It is part of that handshake and changes with the plugin bundle.
- The plugin also reads `AI_FACTORY_WORKSPACE`. This is one more reason the CLI keeps it set next to `LOOMWRIGHT_WORKSPACE`.

The CLI and the plugin rename these names in a later release, together with a plugin bundle change. See [ADR-0059](decisions/0059-legacy-name-deprecation.md).

## Remaining `ai-factory` references

This section audits `ai-factory` and `AI_FACTORY` in the tree after this change. The audit searches `packages`, `templates`, `test`, `scripts`, `docs`, `.github`, `brand`, `openspec` and the root files.

### Intentional

- The deprecated `ai-factory` alias: `bin["ai-factory"]` in `packages/cli/package.json`, `packages/cli/src/deprecation.ts`, and the completion scripts in `packages/cli/src/completion/scripts.ts`. The scripts register both command names and keep the internal shell function names `_ai_factory*`. Tests that assert them: `test/config.test.ts`, `test/publish.test.ts`, `packages/cli/test/completion.test.ts`, `packages/cli/test/cli-usage.test.ts`, `packages/cli/test/deprecation.test.ts`.
- Compatibility readers and writers until 2.0.0: `packages/core/src/legacy-names.ts` (the `AI_FACTORY_` prefix), the `LEGACY_*` constants in `git/hooks.ts`, `render/workspace.ts`, `pipeline/clarify.ts` and `completion/scripts.ts`. The code also sets `AI_FACTORY_AGENT`/`AI_FACTORY_GRAPH`/`AI_FACTORY_WORKSPACE` next to the new names in `runtime/opencode.ts` and `git/hooks.ts`. The `AI_FACTORY_` prefix in the shell policy (`policy/shell.ts` and the plugin bundle) protects both prefixes.
- Internal names (see above): `AI_FACTORY_SANDBOX`, `AI_FACTORY_SCRUB`, the backend tokens `seatbelt`, `bubblewrap`, `docker` and `podman`, the additive `AI_FACTORY_SANDBOX_NETWORK` and `AI_FACTORY_SANDBOX_IMAGE` variables, and the plugin id `ai-factory` in `plugin/entry.ts`, `policy/sandbox.ts`, `policy/sandbox-select.ts`, `policy/sandbox-bubblewrap.ts`, `policy/sandbox-container.ts`, `gates/run.ts`, `runtime/opencode.ts` and `templates/plugin/factory-plugin.txt`. The tests that exercise them: `test/plugin.test.ts`, `packages/core/test/sandbox.test.ts`, `packages/core/test/sandbox-select.test.ts`, `packages/core/test/sandbox-bubblewrap.test.ts`, `packages/core/test/sandbox-container.test.ts`, `packages/cli/test/gates-run.test.ts`, `packages/cli/test/doctor.test.ts`, `test/suite-layout.test.ts`, `test/setup.ts`.
- Changelog history: `CHANGELOG.md` (a symlink to `packages/cli/CHANGELOG.md`).
- ADRs: `docs/decisions/`, including the 0056 row in its README ("behind AI_FACTORY_STRESS=1").
- Audits and research: `docs/audit/`, `docs/research/`.
- Historical fixtures and goldens: the `test/fixtures/install-*.json` snapshots written by each release, the fixture temp prefixes `ai-factory-single-`, `ai-factory-submodules-` and `ai-factory-template-` in `test/fixtures/workspaces.ts`. The normalisers that depend on them: `packages/cli/test/baseline-capture.ts`, `baseline.test.ts`, `events-golden.test.ts`.
- Recorded change folders: `openspec/changes/**` (the factory's Q&A and spec records) and `openspec/specs/**` (protected).
- Protected files: `AGENTS.md` (header, commands table, old managed markers), `.opencode/**`, `factory.lock.json`, and the header comment of `factory.config.jsonc`. These files stay stale until `bun run build` and `loomwright update` run on the base branch.
- Tests that exercise the deprecated names on purpose: `AI_FACTORY_<TOOL>_BIN` in `test/setup.ts`, `scripts/release-snapshot.ts`, `scripts/e2e-transcript.ts`, `test/fixtures/make-install-snapshot.ts` and the save/restore blocks of many suites; `AI_FACTORY_COMMIT_TIMEOUT_MS` and `AI_FACTORY_DOCTOR_SIGN_TIMEOUT_MS` in the land, cross-repo, signing and doctor suites; old hook, block, marker and completion text in `update-hooks`, `hooks`, `update`, `clarify` and `completion` tests. The negative assertions check that the new output no longer contains the old names (`render`, `prompts-env`, `ponytail`, `release-scripts`, `doctor`).
- Not renamed in this change (internal, not user-visible): leftover temp-directory prefixes in tests (`ai-factory-update-`, `-usage-`, `-gaps-`, `-sched-`, `-plugin-`, `-logs-`, `-initialised-log-` and similar), `ai-factory-openspec-` in `packages/core/src/openspec/cli.ts` (asserted by `packages/core/test/openspec-2.test.ts`), `describe` titles that say `ai-factory gate` and `ai-factory detect`, and the comment in `packages/core/src/plugin/entry.ts` about `AI_FACTORY_WORKSPACE`.
- Not renamed in this change (documentation): `README.md` still says "A push is rejected by the `ai-factory` pre-push hook … `AI_FACTORY_AGENT`" in the troubleshooting table and shows `AI_FACTORY_E2E=1` in the development commands. Both still work. Update them with the next README edit.

### Fixed

- Shell policy: the policy also protects the `LOOMWRIGHT_` prefix (`policy/shell.ts`, plugin bundle).
- Pre-push hook: marker `# loomwright-hook v1`, chained file `pre-push.loomwright-chained`, agent marker variable `LOOMWRIGHT_AGENT` and the push-blocked message (`git/hooks.ts`). Old hooks migrate in place.
- Environment variables: `toolBin` (`tools.ts`), the commit timeout (`git/signing.ts`) and the doctor signing timeout (`doctor/signing.ts`) read both names. The opencode server environment also sets `LOOMWRIGHT_GRAPH` and `LOOMWRIGHT_WORKSPACE` (`runtime/opencode.ts`). The doctor temp prefix is `loomwright-doctor-`.
- Agent prompts and templates: `templates/agents/shared/graph.md`, the Ponytail precedence addon, the `AGENTS.md` block body, the project-instructions and tester prompts now use `$LOOMWRIGHT_GRAPH` and `$LOOMWRIGHT_WORKSPACE`. The change renames the comments in `graph/graph.ts`, `bench/ponytail.ts` and `git/pointers.ts` and the bench temp prefix.
- Managed blocks: `loomwright:start/end` markers for `AGENTS.md` and `.gitignore` (`render/workspace.ts`), the temp file `.loomwright-tmp` and the merge prefix `loomwright-merge-`.
- `questions.md` markers: `loomwright:questions:start/end` (`pipeline/clarify.ts`).
- Shell completion: `# >>> loomwright completion >>>` rc markers and the `.loomwright.tmp` suffix (`completion/scripts.ts`).
- Alias warning: `ai-factory` prints one stderr line; `LOOMWRIGHT_NO_DEPRECATION_WARNINGS=1` silences it (`packages/cli/src/deprecation.ts`).
- Opt-in suites and CI: the E2E and stress gates read `LOOMWRIGHT_E2E` and `LOOMWRIGHT_STRESS` (the gates also honour the old names). `e2e.yml` sets `LOOMWRIGHT_E2E`, and CI uses `$RUNNER_TEMP/loomwright`.
- Documentation: the README badge, the `docs/cli.md` environment variable table and the `ARCHITECTURE.md` marker prose.
