# Tasks — require-docs-updates-in-agents

## 1. loomwright
- [ ] 1.1 Add the documentation-upkeep rules: in `packages/core/src/render/workspace.ts` `renderAgentsMd`, add a bullet under "Rules for every agent" that a user-visible change updates the matching `README.md` or `docs/` page in the same change; in `templates/agents/implementer.md`, require updating matching docs files inside the task's `touches` for changes to commands, flags, config keys, setup or behaviour, and stopping with `status: "blocked"` naming the files when docs lie outside `touches`; in `templates/agents/reviewer.md`, add a check that a user-visible change leaves the matching README or docs page updated and that stale docs are a finding with the file path; in `templates/agents/architect.md`, require changes affecting user-visible behaviour to include matching docs files in the relevant task's `touches`; keep wording generic and each template at or below 150 lines; add assertions in `packages/core/test/render.test.ts` named after the spec scenarios for the rendered `AGENTS.md` block and implementer, reviewer and architect prompts; run `bun test packages/core/test/render.test.ts`, `bun run typecheck`, `bun run lint` and `bun run format:check`
  - repo: loomwright
  - deps: none
  - touches: packages/core/src/render/workspace.ts, templates/agents/implementer.md, templates/agents/reviewer.md, templates/agents/architect.md, packages/core/test/render.test.ts
- [ ] 1.2 Add a patch changeset for `@loomwright/cli` under `.changeset/` summarizing the documentation-upkeep agent rules, with `"@loomwright/cli": patch` in its frontmatter, add its changeset scenario test in `test/docs.test.ts`, and record in its handoff `risks` that after landing a human runs `bun run build` and `loomwright update` on the base branch to regenerate `.opencode/agents/*.md` and the managed `AGENTS.md` block
  - repo: loomwright
  - deps: none
  - touches: .changeset/require-docs-updates-in-agents.md, test/docs.test.ts
- [ ] 1.3 Update the change-report scenario test in `test/docs.test.ts` to assert that task 1.2 in `tasks.md` instructs its handoff `risks` to name the post-landing follow-up (`bun run build` and `loomwright update` on the base branch to regenerate `.opencode/agents/*.md` and the `AGENTS.md` block), instead of only checking `design.md` wording; keep the scenario test name
  - repo: loomwright
  - deps: none
  - touches: test/docs.test.ts
