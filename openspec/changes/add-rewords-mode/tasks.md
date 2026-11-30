# Tasks

## 1. loomwright

- [ ] 1.1 Add the `reword` command literal to the protocol union
  - repo: loomwright
  - deps: none
  - touches: packages/protocol/src/command.ts, packages/protocol/src/index.ts, packages/protocol/test/command.test.ts

- [ ] 1.2 Add the `workflow.rewords` setting and its rendered default
  - repo: loomwright
  - deps: none
  - touches: packages/core/src/config/schema.ts, packages/core/src/config/render.ts, packages/core/test/context-v3.test.ts, test/fixtures/workspaces.ts

- [ ] 1.3 Add `RunState.rewords`, seed it from the setting, and add `Factory.setRewords`
  - repo: loomwright
  - deps: 1.2
  - touches: packages/core/src/state/run.ts, packages/core/src/factory.ts, packages/core/test/factory.test.ts, test/fixtures/workspaces.ts

- [ ] 1.4 Queue a reword when the mode is on and the run's own driver is alive
  - repo: loomwright
  - deps: 1.1, 1.3
  - touches: packages/core/src/pipeline/reword.ts, packages/cli/test/reword.test.ts

- [ ] 1.5 Apply queued reword commands from the driver at a safe point
  - repo: loomwright
  - deps: 1.1, 1.4
  - touches: packages/core/src/pipeline/drive.ts, packages/core/test/factory-commands.test.ts, packages/core/test/pipeline-events.test.ts

- [ ] 1.6 Add `--rewords` to `run` and `resume` with help, completion, and queued output
  - repo: loomwright
  - deps: 1.3, 1.4
  - touches: packages/cli/src/commands/pipeline-commands.ts, packages/cli/src/commands/reword.ts, packages/cli/test/cli-usage.test.ts, packages/cli/test/completion.test.ts, packages/cli/test/pipeline.test.ts

- [ ] 1.7 Make the TUI reword availability honour the run's rewords mode
  - repo: loomwright
  - deps: 1.3
  - touches: packages/tui/src/model/view-model.ts, packages/tui/test/view-model.test.ts, packages/tui/test/reword.test.ts

- [ ] 1.8 Add the run-view `M` toggle, footer hint, help line and replay refusal
  - repo: loomwright
  - deps: 1.3, 1.7
  - touches: packages/tui/src/model/keys.ts, packages/tui/src/model/view-model.ts, packages/tui/src/entry.tsx, packages/tui/src/model/controls.ts, packages/tui/src/help.ts, packages/tui/src/strings.ts, packages/tui/test/keys.test.ts, packages/tui/test/controls.test.ts, packages/tui/test/help.test.ts, packages/tui/test/replay.test.ts, packages/tui/test/frames.test.ts, packages/tui/test/frame-states.ts, packages/tui/test/fixtures/frames/**

- [ ] 1.9 Document the mode and record the ADR and changeset
  - repo: loomwright
  - deps: 1.6, 1.8
  - touches: docs/cli.md, docs/tui.md, ARCHITECTURE.md, docs/decisions/0054-rewords-mode.md, docs/decisions/README.md, .changeset/add-rewords-mode.md
