# factory-tui Specification

## ADDED Requirements

### Requirement: The run view shows pull request state per repo

For a published run, the run view SHALL show one line per repo with the PR number, its state (`open`, `merged` or `closed`) and its URL, taken only from the optional `forge` field of the status document's run entry. It MUST NOT read `.factory/forge/<id>.json` itself. A run without forge state SHALL show no PR line. Replay SHALL render the same lines from the replayed status.

#### Scenario: Rendered lines for a published run
- **WHEN** the status document's run for `h1` has `forge` repos `api` (#1 open) and `web` (#2 merged)
- **THEN** the run view prints `#1`, `open` and the `api` URL on one line and `#2`, `merged` and the `web` URL on another

#### Scenario: No forge state, no section
- **WHEN** the run entry has no `forge` field
- **THEN** no PR section is rendered and the frame matches the pre-forge layout tests

#### Scenario: The TUI reads no forge file
- **WHEN** every file under `packages/tui/src` is scanned
- **THEN** none reads `.factory/forge` or imports a forge module at value level

### Requirement: `p` launches publish as a detached child

On the run view, `p` SHALL be offered only for a `done` run, SHALL confirm like `land`, and SHALL then launch a detached child through the launcher with action `{ kind: "publish", id }`, which produces `["publish", "<id>"]` (prefixed by the launcher with `-C <workspace>`). The TUI MUST NOT call publish in process. `strings.ts`, the help overlay and `docs/tui.md` SHALL list `p`.

#### Scenario: p launches publish
- **WHEN** the user presses `p` on a `done` run and confirms
- **THEN** the launcher receives `{ kind: "publish", id: "h1" }` and `actionArgs` returns `["publish", "h1"]`

#### Scenario: p is inert for other phases
- **WHEN** the run is `implementing` and the user presses `p`
- **THEN** no child is spawned and the status line says publish needs a done change

#### Scenario: The help names the key
- **WHEN** the help overlay and `loomwright tui --help` are read
- **THEN** both list `p` with its publish meaning
