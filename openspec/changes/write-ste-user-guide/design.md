# Design — write-ste-user-guide

## Context

`README.md` is the only end-to-end explanation of install, layouts, the change flow,
configuration and updates. The Zensical site has `docs/index.md` and reference pages but no
guide, and `docs/writing-style.md` asks for the adapted ASD-STE100 style. `zensical.toml`
builds every file under `docs/`, but `nav` is explicit and `test/docs.test.ts` asserts the
nav token order (`index.md`, then Reference, Development, Decisions), that every nav path
exists, and that `docs/index.md` keeps its existing links. `openspec/specs/docs-site/spec.md`
owns those nav and landing-page requirements.

## Decisions

1. **Add a `user-guide` capability and modify `docs-site`.** The new capability owns the
   seven guide pages and their STE/link rules; `docs-site` owns the `Guide` nav section
   before `Reference` and the `guide/index.md` link on the landing page. Existing nav order
   tokens stay intact, so the existing nav test keeps passing.
2. **One page per topic, named exactly as requested.** `docs/guide/` gets `index.md`,
   `install.md`, `workspaces.md`, `change-flow.md`, `refinement-and-quick-tasks.md`,
   `configuration.md` and `update.md`. Pages are task-oriented summaries in STE style and
   link `../cli.md` (`../cli.md#<command>`), `../tui.md`, `../events.md`, `../writing-style.md`
   and `../bench/README.md` instead of copying flag tables.
3. **Source of truth: `schema.ts` and code over prose.** The config table takes keys and
   defaults from `packages/core/src/config/schema.ts` and `docs/cli.md`, and records these
   README mismatches: the README Configuration reference omits `workflow.rewords` (`false`),
   `commits.sign` (`"inherit"`), `crossRepoArtifacts[]` (`[]`),
   `openspec.nonBlockingWarnings` (`[]`), `gates.extra[].cwd` (`"."`) and
   `gates.extra[].repos`. The guide includes them and notes the omission. All other defaults
   in the README table match the schema.
4. **The nav task runs after the page tasks.** `test/docs.test.ts` "every nav path exists"
   fails if `zensical.toml` lists guide files that do not exist yet, so the nav and landing
   page task depends on every page task.
5. **Approved scope is docs and `zensical.toml` only.** The request and the task list
   change no tests, source, packages or lockfiles, and `test/docs.test.ts` is not extended
   by any approved task. Existing assertions still cover every nav path and the landing
   links, and a reviewer checks the guide content against the scenarios and runs
   `zensical build --clean`. No changeset: no package, template or lockfile changes.

## Contract changes

None configured. No workspace contracts, APIs, events or config schema change.

## Risks

- **No new test for guide presence in the nav.** The approved tasks edit no test files.
  `bun run test` checks that every nav path exists and that existing landing links remain;
  it does not assert that every `docs/guide/*.md` file is in `nav` or that guide content
  matches the spec. A reviewer verifies the guide files and runs `zensical build --clean`.
- **Test edits found in the implementation diff.** The review reports that the branch also
  changes `test/docs.test.ts` and `packages/core/test/opencode-reconnect.test.ts`. Both
  files are outside the approved task `touches`, and the approved task list has no test
  task. Recording them as scope, or adding a test task, needs re-approval: a reword cannot
  change `tasks.md` or the task DAG. The reconnect test change is unrelated to the guide
  and needs separate review.
- **README/config mismatch.** Keys missing from the README table are documented from the
  schema and `docs/cli.md` and noted in the configuration page; if the README changes later,
  the guide may drift until a docs update.
- **Copy drift.** The guide summarises README and reference pages; flag tables stay in
  `docs/cli.md` and the guide links them. A later flag change must update the matching
  reference page and guide statement per `docs/writing-style.md`.
- **Link validation.** Relative links from `docs/guide/` need `../` for root docs pages and
  same-directory names for other guide pages; `zensical build --clean` and a link check
  catch broken paths. No `docs/plan.md`, `docs/research/`, `docs/audit/` or `docs/e2e/`
  links.
- **STE compliance is manual.** Existing tests only check that `docs/writing-style.md`
  documents the rules; they do not lint prose. Review checks active voice, numbered
  single-action steps, short sentences, present tense, condition-before-action and stable
  terms.
