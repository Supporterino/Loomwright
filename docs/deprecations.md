# Deprecations

The rename to `loomwright` left a set of `ai-factory` names in place. They are deprecated in `1.0.1` and removed in `2.0.0`. Until then every surface works under both names, and the new name wins when both are set and non-empty.

Invoking the `ai-factory` binary prints one line on stderr before the command; stdout and the exit code are unchanged:

```
ai-factory is deprecated and will be removed in 2.0.0; use loomwright instead (set LOOMWRIGHT_NO_DEPRECATION_WARNINGS=1 to hide this).
```

Set `LOOMWRIGHT_NO_DEPRECATION_WARNINGS=1` to hide it. Detection uses the base name of `argv[1]`, so Windows npm shims (`node dist/cli.js`) print nothing: the warning is best effort.

| Surface                                                                                        | Replacement                                           | Deprecated in | Removed in |
| ---------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ------------- | ---------- |
| the `ai-factory` binary                                                                        | `loomwright`                                          | `1.0.1`       | `2.0.0`    |
| `AI_FACTORY_AGENT`                                                                             | `LOOMWRIGHT_AGENT`                                    | `1.0.1`       | `2.0.0`    |
| `AI_FACTORY_GRAPH`                                                                             | `LOOMWRIGHT_GRAPH`                                    | `1.0.1`       | `2.0.0`    |
| `AI_FACTORY_WORKSPACE`                                                                         | `LOOMWRIGHT_WORKSPACE`                                | `1.0.1`       | `2.0.0`    |
| `AI_FACTORY_E2E`                                                                               | `LOOMWRIGHT_E2E`                                      | `1.0.1`       | `2.0.0`    |
| `AI_FACTORY_STRESS`                                                                            | `LOOMWRIGHT_STRESS`                                   | `1.0.1`       | `2.0.0`    |
| `AI_FACTORY_<TOOL>_BIN`                                                                        | `LOOMWRIGHT_<TOOL>_BIN`                               | `1.0.1`       | `2.0.0`    |
| `AI_FACTORY_COMMIT_TIMEOUT_MS`                                                                 | `LOOMWRIGHT_COMMIT_TIMEOUT_MS`                        | `1.0.1`       | `2.0.0`    |
| `AI_FACTORY_DOCTOR_SIGN_TIMEOUT_MS`                                                            | `LOOMWRIGHT_DOCTOR_SIGN_TIMEOUT_MS`                   | `1.0.1`       | `2.0.0`    |
| the pre-push hook marker `# ai-factory-hook v1` and chained file `pre-push.ai-factory-chained` | `# loomwright-hook v1`, `pre-push.loomwright-chained` | `1.0.1`       | `2.0.0`    |
| the `ai-factory:start/end` managed-block markers (`AGENTS.md`, `.gitignore`)                   | `loomwright:start/end`                                | `1.0.1`       | `2.0.0`    |
| the `ai-factory:questions` markers                                                             | `loomwright:questions`                                | `1.0.1`       | `2.0.0`    |
| the `ai-factory completion` rc markers                                                         | `loomwright completion`                               | `1.0.1`       | `2.0.0`    |

## Migration

- Inputs (`E2E`, `STRESS`, `<TOOL>_BIN`, `COMMIT_TIMEOUT_MS`, `DOCTOR_SIGN_TIMEOUT_MS`) are read under both names.
- Outputs for agents (`AGENT`, `GRAPH`, `WORKSPACE`) are set under both names. Rendered prompts use `$LOOMWRIGHT_*`.
- `init` and `update` rewrite old pre-push hooks in place and rename `pre-push.ai-factory-chained` to `pre-push.loomwright-chained`. When both chained files exist they skip it with a message naming both. `doctor` reports an old hook as `outdated`.
- `update` replaces unedited old `ai-factory:start/end` blocks in place and merges edited ones (keep-user-edit, ADR-0014 and ADR-0022). A file holding both an old and a new block keeps the old one.
- `questions.md` and shell completion rc blocks are replaced in place the next time they are written.
- Protected files in the factory's own repository (`AGENTS.md`, `.opencode/**`, `factory.lock.json`) keep the old names until `bun run build` and `loomwright update` run on the base branch.

## Internal names kept for now

These are not user-facing and not deprecated.
- `AI_FACTORY_SANDBOX` and `AI_FACTORY_SCRUB` are a handshake between the CLI and the bundled plugin. A policy or plugin change runs under the previous bundle while the factory develops itself, so renaming the handshake mid-change could break sandboxing.
- The plugin id `ai-factory` stays for the same reason: it is part of that handshake and changes with the plugin bundle.
- `AI_FACTORY_WORKSPACE` is also read by the plugin, which is one more reason it stays set next to `LOOMWRIGHT_WORKSPACE`.

They will be renamed in a later release together with a plugin bundle change. See [ADR-0059](decisions/0059-legacy-name-deprecation.md).
