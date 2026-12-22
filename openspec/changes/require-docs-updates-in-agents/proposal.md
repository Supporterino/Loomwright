## Why

The documentation site and guide stay accurate only when changes that alter user-visible behaviour also edit the matching `README.md` or `docs/` page. Today neither the rendered workspace rules nor the implementer, reviewer and architect prompts require that edit, so a change can land with stale documentation. This change adds the documentation-upkeep duty to those agent instruction surfaces.

## What Changes

- Add a rule under "Rules for every agent" in `renderAgentsMd` (`packages/core/src/render/workspace.ts`): a user-visible change updates the matching `README.md` or `docs/` page in the same change.
- Add an implementer rule: when a task changes commands, flags, config keys, setup or behaviour, update the matching docs files inside the task's `touches`; if the needed docs lie outside `touches`, stop with `status: "blocked"` and name them.
- Add a reviewer check: a user-visible change leaves the matching README or docs page updated; report stale documentation as a finding naming its file path.
- Add an architect rule: for a change affecting user-visible behaviour, include the matching docs files in the relevant task's `touches`.
- Add assertions in `packages/core/test/render.test.ts` for the rendered `AGENTS.md` block and the rendered implementer, reviewer and architect prompts, keeping the existing template line limits.
- Add a patch changeset for `@loomwright/cli` under `.changeset/`.
- Leave `AGENTS.md` and `.opencode/**` untouched and name the post-landing regeneration follow-up in the change report.

## Capabilities

### New Capabilities

- `agent-docs-rules`: the documentation-upkeep wording in rendered workspace rules and agent prompts, its test assertions, the template size limit, the changeset and the protected-file and follow-up rules.

### Modified Capabilities

None.

## Impact

- Repo: `loomwright` only.
- Source and templates: `packages/core/src/render/workspace.ts`, `templates/agents/implementer.md`, `templates/agents/reviewer.md`, `templates/agents/architect.md`.
- Tests: `packages/core/test/render.test.ts`.
- Release: new patch changeset under `.changeset/` for `@loomwright/cli`.
- APIs, contracts, config keys, CLI flags and data: none.
- Protected/rendered files: `AGENTS.md` and `.opencode/**` stay untouched; after landing, a human runs `bun run build` and `loomwright update` on the base branch to regenerate `.opencode/agents/*.md` and the managed `AGENTS.md` block.
