# add-finding-fix-touches

## Why

Review findings name only a primary `file`, so `findingTouches` scopes each fix task to that
one path. A fix that also needs a caller, shared type, docs page or generated bundle then
exceeds the task's edit scope and stops `blocked`, pausing the change until an operator runs
`retry --add-touch`; `add-forge-integration` paused three times this way. Reviewers and testers
already know the full fix plan, so findings should carry an optional `touches` list up front.

## What Changes

- Add optional `touches: string[]` (repo-relative paths or globs) to `Finding` in
  `packages/core/src/handoff/schema.ts`; findings without it stay valid and non-string entries
  fail validation.
- Extend `findingTouches` in `packages/core/src/pipeline/prompts.ts` to return usable `file`
  plus usable `touches` entries in first-seen order, deduplicated, falling back to `["**"]`
  only when none are usable.
- Update `findingPack`, `reviewPrompt` and `testerPrompt` wording to show and request the
  additional fix files.
- Update `templates/agents/reviewer.md`, `templates/agents/tester.md` and
  `templates/agents/shared/handoff.md` so agents list every additional file the fix must edit,
  including docs and generated files required by project instructions, and document optional
  `touches` in the handoff.
- Extend the prompt, review-loop, test-gap and render tests; update ADR-0068, ADR-0019 and
  `test/docs.test.ts`; add a minor changeset.
- No scheduler, edit-scope, overlap, protected/spec path, config, event, run-state or contract
  changes.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `finding-scoped-fix-touches`: findings carry optional `touches`; `findingTouches` combines
  `file` and `touches`; prompts, templates and docs request and record the field.

## Impact

- Repo `loomwright`: `packages/core/src/handoff/schema.ts`,
  `packages/core/src/pipeline/prompts.ts`, `templates/agents/reviewer.md`,
  `templates/agents/tester.md`, `templates/agents/shared/handoff.md`,
  `packages/core/test/prompts-env.test.ts`, `packages/core/test/render.test.ts`,
  `packages/cli/test/review-loop.test.ts`, `packages/cli/test/test-gap-findings.test.ts`,
  `docs/decisions/0068-finding-scoped-fix-touches.md`, `docs/decisions/0019-pipeline.md`,
  `test/docs.test.ts` and `.changeset/finding-fix-touches.md`.
- The agent handoff schema (rendered as `.opencode/schemas/handoff.schema.json`) gains optional
  `Finding.touches`; the change is additive, so existing findings and handoffs parse unchanged.
- No configured contracts, config keys, CLI flags, events, run-state schemas or migrations
  change.
- `.opencode/**` and managed `AGENTS.md` are not edited on the change branch; after landing run
  `bun run build` and `loomwright update` on the base branch to regenerate rendered files.
