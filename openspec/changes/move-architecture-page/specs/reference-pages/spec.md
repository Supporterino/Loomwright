## MODIFIED Requirements

### Requirement: Scope is limited to the reference pages and their link test

The change SHALL edit only the six reference pages and add relative-link assertions plus the
scenario tests or tags for the other requirements to `test/docs.test.ts`; this test edit is in
scope. It SHALL NOT weaken existing assertions or edit
`README.md`, `docs/architecture.md`, `docs/plan.md`, `docs/guide/`, `docs/decisions/`,
`docs/research/`, `docs/audit/`, `docs/e2e/`, product source files, package manifests or
changesets.

#### Scenario: only the six reference pages and the docs test change

- **WHEN** the change diff is read
- **THEN** only `docs/cli.md`, `docs/tui.md`, `docs/events.md`, `docs/deprecations.md`, `docs/runtime-adapters.md`, `docs/bench/README.md` and `test/docs.test.ts` are modified
- **AND** no product source, package manifest or changeset file changes
- **AND** every existing assertion in `test/docs.test.ts` and `test/rename-cleanup-docs.test.ts` is unchanged
