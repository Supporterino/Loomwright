# Design — slim-readme-into-docs

## Context

`README.md` is about 320 lines and repeats sections that `docs/guide/install.md`,
`docs/guide/workspaces.md`, `docs/guide/change-flow.md`,
`docs/guide/refinement-and-quick-tasks.md`, `docs/guide/configuration.md`,
`docs/guide/update.md`, `docs/cli.md` and `docs/tui.md` already cover. Four sections have no
other home: the Troubleshooting table, the Development section, "Adding a language profile" and
the Releasing steps. `docs/releasing-checklist.md` links the README Releasing section, and
`test/docs.test.ts` plus `test/rename-cleanup-docs.test.ts` pin many README strings.

The build copies `README.md` to `packages/cli/README.md`, so the published package README also
becomes the short landing page. `docs/guide/configuration.md` already carries the six keys whose
README omission it notes; only the stale note is wrong.

## Decisions

1. **Add a `readme-slimming` capability and modify the specs that pin README content.** The new
   capability owns the landing page, the moved pages, the nav and cross-link changes, the
   repointed tests and the scope limit. The modified specs (`docs-site`, `user-guide`,
   `documentation`, `release-readiness`, `gate-diagnostics`, `clarify-waiting-state`,
   `factory-tui`, `typed-event-stream`, `monorepo-layout`, `agent-runtime-port` and
   `architecture-page`) keep their requirement names and update the paths and pages.
   `architecture-page` also allows README assertions that moved to the new docs pages to be
   repointed and named in the guard's retired list, while every other existing assertion stays.
   Rejected: leaving those specs pointing at README sections that no longer exist.
2. **Keep the version placeholder `<new>` literal.** The quickstart keeps
   `bunx @loomwright/cli@<new> update` and `bunx @loomwright/cli@<new> rollback` exactly as the
   guide's `docs/guide/update.md` and the request show it. The README is static Markdown and the
   existing tests assert that exact placeholder; resolving it from `package.json` would add a
   build-time substitution outside this docs-only change. Rejected: a rendered version from
   `package.json`, because it changes behaviour and adds tooling.
3. **Move unique content to root `docs/` pages; put only troubleshooting in `docs/guide/`.**
   `docs/guide/troubleshooting.md` is a user procedure and joins the guide. Development, adding a
   language profile and releasing are contributor-maintainer pages, so they sit at `docs/` next to
   `writing-style.md` and `releasing-checklist.md` under the Development nav section. Rejected:
   putting every new page under `docs/guide/`, because the guide is for new users and the
   existing guide test expects a numbered procedure and `../cli.md` link on every guide page.
4. **Preserve every fact, command, default and link target from the moved text.** The prose is
   rewritten to ASD-STE100 per `docs/writing-style.md`: active voice, present tense, short
   sentences, imperative numbered steps, condition before action and stable terms. Code, paths,
   defaults and table facts stay as they are. `docs/development.md` keeps the
   `AI_FACTORY_E2E=1` command because the request preserves commands from the moved text and
   `docs/deprecations.md` is outside the edit scope. Rejected: renaming that variable in this
   change, which is a docs scope change outside the move.
5. **`docs/releasing.md` uses `# Releasing`.** The file is a standalone page, so the release
   steps become a top-level heading. The `test/rename-cleanup-docs.test.ts` assertion reads
   `# Releasing` from `docs/releasing.md`. The prose stays in the README's three-sentence intro
   plus steps 1–5 with a `releasing-checklist.md` link, keeping `RELEASE_ENABLED` and ADR-0029.
   Rejected: keeping `### Releasing`, which would make a standalone page start at heading level 3.
6. **Nav order puts troubleshooting last in Guide and the new Development pages after
   `writing-style.md`.** Guide order stays reading order: index, install, workspaces,
   change-flow, refinement-and-quick-tasks, configuration, update, troubleshooting. Development
   order is writing-style, development, adding-a-language-profile, releasing, releasing-checklist,
   bench/README. The landing page and guide index follow the same order. Rejected: adding the
   contributor pages to Guide, which would mix audiences.
7. **`docs/guide/configuration.md` keeps its table and drops the stale note.** The six keys
   (`workflow.rewords`, `commits.sign`, `crossRepoArtifacts[]`, `openspec.nonBlockingWarnings`,
   `gates.extra[].cwd`, `gates.extra[].repos`) already appear in the main table. The change
   removes the note and bullet list that claim the README table omits them, and checks that each
   key remains in a table row with its default. Rejected: adding duplicate rows.
8. **Repoint `test/docs.test.ts` assertions to the new owners.** Header, brand, badge, commands,
   docs-site link, landing links and guide expectations stay on their files. Moved content is
   asserted on the new page: config rows, override precedence, waiting-state workflow row,
   runtime row and omitted keys on `docs/guide/configuration.md`; the doctor override row on
   `docs/guide/troubleshooting.md`; waiting-state terms on
   `docs/guide/refinement-and-quick-tasks.md`; the event mention on `docs/guide/change-flow.md`;
   package paths on `docs/development.md`, `docs/adding-a-language-profile.md` and
   `docs/releasing.md`; the TUI assertions on `docs/tui.md` with a check that the README has no
   TUI section; the 2.x opencode range and `mcp.roles` floor on `docs/guide/install.md` and
   `docs/cli.md`. The guide-page count becomes 8 and the style check covers
   `docs/guide/troubleshooting.md`, which therefore gets a numbered step and a `../cli.md` link.
   Rejected: deleting the moved assertions, which would weaken the docs test.
9. **No changeset and no ADR.** Only docs, site config and tests change; no package manifest or
   template changes, and ADRs are not rewritten.

## Contract changes

None. No API schema, event, Helm values or config key changes.

## Risks

- **Stale note in `docs/deprecations.md`.** Line 64 says the README still carries the
  `ai-factory` troubleshooting row and `AI_FACTORY_E2E=1` development command. The move keeps both
  facts on the new pages, but `docs/deprecations.md` is outside the edit scope, so the sentence
  becomes stale. Report it as a follow-up instead of editing the file.
- **Facts stay, wording changes.** The rewrite to STE may change sentence order in the
  troubleshooting table and steps; every symptom, fix, command, path, default and link target must
  stay. The reviewer compares the new pages against the pre-change README.
- **Test anchors are broad.** `test/docs.test.ts` pins many exact strings. Run
  `bun test test/docs.test.ts test/rename-cleanup-docs.test.ts` after the move; the tasks list
  each assertion family that moves.
- **Architecture guard retired list.** The `move-architecture-page` guard in `test/docs.test.ts`
  names README assertions that moved to the new docs pages. The `architecture-page` delta allows
  this only for moved README assertions; every other previously existing assertion stays present
  in the test.
- **Literal `<new>` placeholder.** The quickstart shows the literal placeholder, matching the
  guide and tests; readers substitute their target version. A future tooling change could render
  the version, but that is out of scope here.
- **Guide test constraints.** `docs/guide/troubleshooting.md` needs a numbered step (`1. `) and a
  `../cli.md` link, and must not start a line with an `ai-factory` command. The table row that
  names the `ai-factory` pre-push hook stays inside a table line, so the style check still passes.
- **Site build check.** Run `zensical build --clean`; if Zensical is unavailable locally, the CI
  docs workflow provides the build check.
- **Historical docs untouched.** ADRs such as 0023, 0025 and 0062 mention README sections; they
  stay as historical text, and the existing historical scans are not changed.
