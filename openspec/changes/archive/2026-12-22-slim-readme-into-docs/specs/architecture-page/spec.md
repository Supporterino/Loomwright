## MODIFIED Requirements

### Requirement: Architecture change test coverage

`test/docs.test.ts` SHALL read `docs/architecture.md` for the architecture assertions and keep every existing assertion. README assertions that moved to a new docs page with the slim README SHALL be repointed to that page and named in the guard's retired list. The test SHALL check root `ARCHITECTURE.md` links `docs/architecture.md`, `architecture.md` in the Reference nav tokens and landing links, and the `docs/plan.md` `bun scripts/build-plugin.ts` assertion.

#### Scenario: docs tests cover the moved page and site nav

- **WHEN** `test/docs.test.ts` is read
- **THEN** its architecture content assertions read `docs/architecture.md`
- **AND** it asserts that root `ARCHITECTURE.md` links to `docs/architecture.md`
- **AND** the Reference nav token sequence and the landing page link list include `architecture.md`
- **AND** every previously existing assertion, including the `docs/plan.md` `bun scripts/build-plugin.ts` assertion, is present or, when its README target moved, repointed to the new docs page and named in the guard's retired list
