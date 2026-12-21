# Design — rewrite-reference-pages-ste100

## Context

The user guide already follows `docs/writing-style.md`, the adapted ASD-STE100 rules. The six
reference pages (`docs/cli.md`, `docs/tui.md`, `docs/events.md`, `docs/deprecations.md`,
`docs/runtime-adapters.md`, `docs/bench/README.md`) still use dense paragraphs and long
sentences. `test/docs.test.ts` and `test/rename-cleanup-docs.test.ts` pin many exact phrases,
headings, line starts, table rows, one exact newline and code blocks. Code fences and link
targets must stay unchanged, and the scope is the six docs pages plus the docs test.

## Decisions

1. **New `reference-pages` capability.** The change adds style and preservation requirements for
   the six pages. Existing `documentation`, `docs-site` and `user-guide` requirements stay as
   they are. Rejected: modifying `documentation` or `user-guide`, because no existing requirement
   changes and the new capability keeps the rewrite scope explicit.
2. **Rewrite prose only; keep every fact, code block and anchor.** Each page task reads
   `docs/writing-style.md`, `test/docs.test.ts` and `test/rename-cleanup-docs.test.ts` first and
   treats every asserted heading, phrase, line start and code block as frozen text. Edits change
   wording, paragraph splits, sentence order and list structure only. Rejected: rewriting tables,
   code fences or headings; they are pinned by tests or carry behaviour.
3. **One task per page, with `docs/cli.md` split into two sequential tasks.** The six pages are
   independent files, so their tasks can run in parallel. `docs/cli.md` is large and heavily
   pinned, so two tasks on the same file run one after the other. Rejected: one task for all
   pages (too large) and parallel tasks on `docs/cli.md` (overlapping globs).
4. **Add relative-link assertions and scenario tests to `test/docs.test.ts`.** The existing docs
   tests cover the pinned anchors but do not check every relative link in the six reference pages
   and do not name the new scenarios. One test task adds that check and the scenario tests or
   tags, and leaves every existing assertion unchanged. The user approved this test edit as part
   of the scope. Rejected: a new test file, because `test/docs.test.ts` already owns docs
   assertions and has a recorded timing entry.
5. **STE style example and terms.** Follow `docs/guide/change-flow.md` and
   `docs/guide/install.md`: numbered steps `1. **Step.** ...`, short active present-tense
   sentences, condition before action, and stable terms such as the command, the workspace, the
   change and the run. Rejected: a second style guide; `docs/writing-style.md` is the source.
6. **No changeset and no ADR.** The change touches docs and one test file only, so AGENTS.md does
   not ask for a changeset. No architectural decision is recorded; ADRs are not rewritten.
   Rejected: a new ADR, because the request scope excludes decision records.

## Contract changes

None configured. No API schema, event, Helm values or config key changes.

## Risks

- **Pinned text.** The two docs tests pin exact phrases, headings, line starts, table row
  prefixes, code fences and the exact newline in `answer, diff\nand land are disabled`. Reflowing
  a table or code block can break them; run both tests after each page.
- **STE compliance is manual.** Tests do not lint active voice, sentence length or present
  tense. Review checks the six pages against `docs/writing-style.md`; a paragraph that keeps the
  old long passive style is a review finding.
- **Test-file scope is confirmed.** The user allowed task 1.8 to add relative-link assertions
  and the scenario tests or tags for the reference-page requirements to `test/docs.test.ts`. Keep
  the edit to those additions only; do not change existing assertions, product source, package
  manifests or changesets.
- **Link and build validation.** Link targets must stay unchanged; `zensical build --clean`
  catches broken paths. If Zensical is not installed locally, the docs workflow provides the
  build check.
- **`docs/cli.md` size.** Splitting it into two sequential tasks keeps each session focused. The
  second task starts from the first task's committed file and must not undo its anchors.
- **Out-of-scope docs.** `README.md`, `ARCHITECTURE.md`, `docs/plan.md`, `docs/guide/`,
  `docs/decisions/`, `docs/research/`, `docs/audit/` and `docs/e2e/` are not edited; historical
  ADR text stays untouched so the strict name scan stays green.
