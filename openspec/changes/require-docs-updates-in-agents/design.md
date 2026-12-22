# Design — require-docs-updates-in-agents

## Context

`renderAgentsMd` in `packages/core/src/render/workspace.ts` renders the managed
`AGENTS.md` block, including the "Rules for every agent" list. Agent role prompts are
plain Markdown imported from `templates/agents/` (`implementer.md`, `reviewer.md`,
`architect.md`) and covered by the ≤150-line template test in
`packages/core/test/render.test.ts`. The workspace's own `AGENTS.md` and `.opencode/`
are rendered, protected files and cannot be edited by this change.

## Decisions

1. **Add a new `agent-docs-rules` capability.** The rules concern factory prompt and
   workspace-instruction rendering, not the product docs content covered by
   `documentation`. A focused capability keeps the requirements, scenarios and tests
   together. Rejected: extending `documentation`, which owns `README.md` and `docs/`
   text and would mix product docs with agent instructions.
2. **Keep the workspace rule inline in `renderAgentsMd`.** Add one bullet to the
   existing "Rules for every agent" list in `workspace.ts`. No helper, config key or
   schema change is needed. Rejected: a new configurable rule list, because the request
   fixes the wording and asks for no new config keys.
3. **Extend the existing prompt templates instead of adding a shared section.** The
   implementer, reviewer and architect each get their duty in the file that already
   owns their role rules. The new text stays generic (`README.md`, `docs/` and the
   task's `touches`), with no repository-specific page paths. The existing ≤150-line
   template test guards the line limit. Rejected: a new shared template fragment,
   because each role states a different duty and a new import would widen the render
   surface.
4. **Assert in `packages/core/test/render.test.ts`.** The render test already holds the
   template line-limit test and renders the `AGENTS.md` block and agent files. Add
   assertions there for the block and the implementer, reviewer and architect prompts.
   Rejected: editing protected repo-level tests or adding a new test file.
5. **Leave `renderOpenspecConfig` and `openspec/config.yaml` unchanged.** The request
   scopes the architect task rule to the architect prompt. The rendered OpenSpec config
   rules stay as they are. Rejected: duplicating the rule in the config rules, which is
   outside the requested scope.
6. **Add a patch changeset for `@loomwright/cli`.** The change modifies shipped
   templates and render output, so it needs a changeset. Rejected: an empty changeset,
   because the behavior of released agent instructions changes.
7. **Do not edit protected or rendered outputs.** `AGENTS.md` and `.opencode/**` (and
   `packages/core/src/plugin/**` and `packages/core/src/policy/**`, which are not
   touched) stay unchanged. The change report names the human follow-up: after landing,
   run `bun run build` and `loomwright update` on the base branch to regenerate
   `.opencode/agents/*.md` and the managed `AGENTS.md` block. Task 1.2 records this
   follow-up in its handoff `risks`, which `close()` harvests into the report.

## Contract changes

None. No API schema, event, Helm values, CLI flag or config key changes.

## Risks

- **Rendered files lag until the follow-up.** Checked-in `.opencode/agents/*.md` and the
  workspace `AGENTS.md` keep the old text until `bun run build` and `loomwright update`
  run on the base branch after landing; the change report must name this follow-up.
- **Existing update tests inspect the `AGENTS.md` block around "Rules for every agent".**
  The new bullet changes the rendered block body; `packages/cli/test/update.test.ts`
  context-merge expectations use fixtures and should still pass, but the full suite
  (`bun run test`) must confirm.
- **Prompt line limits.** `implementer.md`, `reviewer.md` and `architect.md` are far
  below 150 lines; keep additions short so `packages/core/test/render.test.ts` continues
  to pass.
- **Prompt wording drift.** The rules must stay generic; repository-specific paths such
  as `docs/cli.md` must not leak into `templates/agents/` or `renderAgentsMd`.
- **Plugin bundle not affected.** No file under `packages/core/src/plugin/` or
  `packages/core/src/policy/` changes, so `templates/plugin/factory-plugin.txt` should
  stay as committed.
