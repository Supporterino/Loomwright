## MODIFIED Requirements

### Requirement: Explicit navigation structure

`zensical.toml` SHALL define an explicit `nav` that lists `index.md` first, then a `Guide`
section listing the seven guide pages, followed by the Reference (`architecture.md`,
`cli.md`, `tui.md`, `events.md`, `deprecations.md`, `runtime-adapters.md`), Development
(`writing-style.md`, `releasing-checklist.md`, `bench/README.md`) and Decisions
(`decisions/README.md`) sections.

#### Scenario: navigation sections list the docs pages

- **WHEN** `zensical.toml` is read
- **THEN** `nav` starts with `index.md` and then lists the `Guide`, `Reference`, `Development` and `Decisions` sections
- **AND** Guide contains `guide/index.md`, `guide/install.md`, `guide/workspaces.md`, `guide/change-flow.md`, `guide/refinement-and-quick-tasks.md`, `guide/configuration.md` and `guide/update.md`
- **AND** Reference contains `architecture.md`, `cli.md`, `tui.md`, `events.md`, `deprecations.md` and `runtime-adapters.md`
- **AND** Development contains `writing-style.md`, `releasing-checklist.md` and `bench/README.md`
- **AND** Decisions contains `decisions/README.md`

### Requirement: Landing page

`docs/index.md` SHALL exist and SHALL be a short landing page in ASD-STE100 style. It SHALL
link to the user guide at `guide/index.md`, the architecture page, the CLI reference, TUI,
event stream, deprecations, runtime adapters, writing style, releasing checklist, bench,
decision records and the repository at `https://github.com/Supporterino/Loomwright`.

#### Scenario: landing page links the documentation sections and repository

- **WHEN** `docs/index.md` is read
- **THEN** it links to `guide/index.md`, `architecture.md`, `cli.md`, `tui.md`, `events.md`, `deprecations.md`, `runtime-adapters.md`, `writing-style.md`, `releasing-checklist.md`, `bench/README.md` and `decisions/README.md`
- **AND** it links to `https://github.com/Supporterino/Loomwright`
