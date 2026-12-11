# contract-compatibility Specification

## Purpose
TBD - created by archiving change fix-multi-repo-operator-quirks. Update Purpose after archive.

## Requirements

### Requirement: Direction-aware JSON Schema contracts
A `json-schema` contract SHALL accept `direction: "input" | "output"`. The default is `"input"`, which keeps the current behaviour. With `"output"` (data the provider produces for consumers), the compatibility check MUST apply the response rules: a new required property is compatible, and a property that is removed or is no longer required breaks consumers.

#### Scenario: New required property in an output schema
- **WHEN** a contract has `direction: "output"`, and the provider adds `"score"` to `required` with a matching property
- **THEN** the contract gate reports no breaking change

#### Scenario: Removed property in an output schema
- **WHEN** a contract has `direction: "output"`, and the provider removes required property `"id"`
- **THEN** the contract gate reports a breaking change at `id`

#### Scenario: Default direction unchanged
- **WHEN** a contract has no `direction`, and the provider adds a new required property
- **THEN** the contract gate reports a breaking change, as before

### Requirement: Breaking-change messages explain the rule
Each breaking-change issue from a JSON Schema contract SHALL name the direction it was judged in, and suggest `direction: "output"` when the direction is input. The contract's failure summary MUST mention `allowBreaking`.

#### Scenario: Message for an input-direction break
- **WHEN** an input-direction contract gains a required property `score`
- **THEN** the issue text contains `input`, `direction: "output"` and `allowBreaking`
