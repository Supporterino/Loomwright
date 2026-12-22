## MODIFIED Requirements

### Requirement: Explicit navigation structure

`zensical.toml` SHALL define an explicit `nav` that lists `index.md` first, then a `Guide` section with the eight guide pages, the Reference section with `architecture.md`, `cli.md`, `tui.md`, `events.md`, `deprecations.md` and `runtime-adapters.md`, the Development section with `writing-style.md`, `development.md`, `adding-a-language-profile.md`, `releasing.md`, `releasing-checklist.md` and `bench/README.md`, and the Decisions section with `decisions/README.md`.

#### Scenario: navigation sections list the docs pages

- **WHEN** `zensical.toml` is read
- **THEN** `nav` starts with `index.md` and then lists the `Guide`, `Reference`, `Development` and `Decisions` sections
- **AND** Guide contains `guide/index.md`, `guide/install.md`, `guide/workspaces.md`, `guide/change-flow.md`, `guide/refinement-and-quick-tasks.md`, `guide/configuration.md`, `guide/update.md` and `guide/troubleshooting.md`
- **AND** Reference contains `architecture.md`, `cli.md`, `tui.md`, `events.md`, `deprecations.md` and `runtime-adapters.md`
- **AND** Development contains `writing-style.md`, `development.md`, `adding-a-language-profile.md`, `releasing.md`, `releasing-checklist.md` and `bench/README.md`
- **AND** Decisions contains `decisions/README.md`

### Requirement: Landing page

`docs/index.md` SHALL exist and SHALL be a short landing page in ASD-STE100 style. It SHALL link to the user guide, architecture page, CLI reference, TUI, event stream, deprecations, runtime adapters, writing style, development, adding a language profile, releasing, releasing checklist, bench, decision records and the repository at `https://github.com/Supporterino/Loomwright`.

#### Scenario: landing page links the documentation sections and repository

- **WHEN** `docs/index.md` is read
- **THEN** it links to `guide/index.md`, `architecture.md`, `cli.md`, `tui.md`, `events.md`, `deprecations.md`, `runtime-adapters.md`, `writing-style.md`, `development.md`, `adding-a-language-profile.md`, `releasing.md`, `releasing-checklist.md`, `bench/README.md` and `decisions/README.md`
- **AND** it links to `https://github.com/Supporterino/Loomwright`
