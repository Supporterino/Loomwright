## MODIFIED Requirements

### Requirement: Documentation and the ADR record the UI

`docs/tui.md` SHALL document the TUI layout, keys, intake toggle, answer semantics, findings and reword flow, activity tail, log pane, gate banner, land confirmation, flags, accessibility, styling and replay mode. `README.md`, `docs/cli.md`, `docs/architecture.md`, `docs/events.md` and ADRs 0047 and 0048 SHALL keep the UI documentation and decisions described in the scenarios.

#### Scenario: the docs cover the UI

- **WHEN** `docs/tui.md`, `README.md`, `docs/cli.md`, `docs/architecture.md` and `docs/events.md` are read
- **THEN** `docs/tui.md` documents the layout, the keys including `n`, `a`, `A`, `w`, `R`, `r`, `x`, `t`, `l`, `Q`, `L`, `Tab`, `PgUp`/`PgDn`, `g`/`G`, `f`, `Ctrl-J`, `Esc`, `?` and `q`, the intake mode toggle, the answer semantics, the findings and reword flow, the activity tail and its log references, the scoped log pane, the collapsed gate banner, the land confirmation and what land removes locally, the flags, the accessibility rules, the styling rules and the replay mode
- **AND** they describe the views, the all-event tail, the scoped log, the findings and reword flow, the keys including `L` and `w`, the flags and the honest answer semantics
- **AND** `README.md` keeps its section on watching, starting, approving and landing from the TUI
- **AND** `docs/cli.md` keeps its `tui` entry and mentions `docs/tui.md`
- **AND** `docs/architecture.md` keeps the `packages/tui` row
- **AND** `docs/events.md` keeps documenting `approval.pending` in the approval family

#### Scenario: the ADR is valid and indexed

- **WHEN** `docs/decisions/0047-*.md`, `docs/decisions/0048-*.md` and the decisions index are read
- **THEN** each ADR starts `# 00NN — `, has `## Context`, `## Decision` and `## Consequences`, and is listed in `docs/decisions/README.md`
- **AND** each ADR names the pinned framework versions where it describes the framework
- **AND** ADR-0047 records Ink with its pinned versions, the lazy second bundle, detached children, the phase-driven overlay, the additive `approval.pending` event, replay and the local land action
- **AND** ADR-0048 records the scroll model, the scoped activity log and the collapsed overlay
- **AND** neither file contains the capitalised product name
