---
"@loomwright/cli": patch
---

The old names are deprecated and will be removed in 2.0.0. See `docs/deprecations.md`.

- Running the `ai-factory` alias prints one warning line on stderr (stdout and exit code unchanged). Set `LOOMWRIGHT_NO_DEPRECATION_WARNINGS=1` to hide it.
- New environment variables: `LOOMWRIGHT_AGENT`, `LOOMWRIGHT_GRAPH`, `LOOMWRIGHT_WORKSPACE`, `LOOMWRIGHT_E2E`, `LOOMWRIGHT_STRESS`, `LOOMWRIGHT_<TOOL>_BIN`, `LOOMWRIGHT_COMMIT_TIMEOUT_MS` and `LOOMWRIGHT_DOCTOR_SIGN_TIMEOUT_MS`. The `AI_FACTORY_*` names keep working; the new name wins when both are set.
- `loomwright init`/`update` migrate the pre-push hook (`# loomwright-hook v1`, `pre-push.loomwright-chained`), the `AGENTS.md`/`.gitignore` managed blocks (`loomwright:start/end`), `questions.md` markers and shell completion blocks in place.
