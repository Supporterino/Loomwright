## Why

The user guide follows simplified technical English, but the reference pages still use dense
paragraphs and long sentences. Readers get inconsistent style across the documentation site.
This change rewrites the reference pages in the same style without changing any command, default
or behaviour.

## What Changes

- Rewrite the prose of `docs/cli.md`, `docs/tui.md`, `docs/events.md`, `docs/deprecations.md`,
  `docs/runtime-adapters.md` and `docs/bench/README.md` to follow `docs/writing-style.md`:
  split long paragraphs, use short sentences, active voice and present tense, write procedures
  as numbered imperative steps with one action each, put conditions before actions and keep one
  term for each concept.
- Keep every command synopsis, flag, config key, default, exit code, path, table meaning,
  fenced example and link target unchanged. Do not add or remove documented behaviour.
- Preserve every exact phrase, heading, table row prefix and section that `test/docs.test.ts`
  and `test/rename-cleanup-docs.test.ts` assert.
- Keep the relative links between the six reference pages and the guide pages working.
- Add relative-link assertions for the six reference pages and the scenario tests or tags for
  the reference-page requirements to `test/docs.test.ts` without weakening existing assertions.
- Do not edit `README.md`, `ARCHITECTURE.md`, `docs/plan.md`, `docs/guide/`,
  `docs/decisions/`, `docs/research/`, `docs/audit/`, `docs/e2e/`, product source files or
  package manifests, and add no changeset.

## Capabilities

### New Capabilities

- `reference-pages`: STE style for the six reference pages, preservation of commands, flags,
  defaults, tables, code fences, links and test anchors, and the scope limit.

### Modified Capabilities

- None.

## Impact

- Repo: `loomwright` only.
- Docs: `docs/cli.md`, `docs/tui.md`, `docs/events.md`, `docs/deprecations.md`,
  `docs/runtime-adapters.md` and `docs/bench/README.md`.
- Tests: `test/docs.test.ts` gains relative-link assertions and scenario tests or tags for the
  six pages; every existing
  assertion in `test/docs.test.ts` and `test/rename-cleanup-docs.test.ts` stays unchanged and
  green.
- APIs/contracts: none; no config schema, CLI, event or Helm change.
- Data: none. Docs-only change; no package manifest, lockfile or changeset.
- Links: `docs/index.md`, the guide pages, `README.md` and `CHANGELOG.md` links to the reference
  pages keep resolving.
