# typed-event-stream Specification

## ADDED Requirements

### Requirement: Forge events extend the union additively

`EVENT_TYPES` and the `RunEvent` union SHALL add `forge.published` (`provider`, `repos[]` of `repo`, `remote`, `branch` and optional `number` and `url`), `forge.pr.opened` (`repo`, `number`, `url`, `draft`, optional `base`) and `forge.pr.merged` (`repo`, `number`, `url`, optional `commit`). `PROTOCOL_VERSION` SHALL stay `1`. `KNOWN_TYPES` in `snapshot.ts`, the TUI event fold and the `forge` section of `docs/events.md` SHALL cover all three, and the additive-evolution checklist SHALL list them.

#### Scenario: Each forge event parses
- **WHEN** `RunEvent.parse` receives a `forge.published`, a `forge.pr.opened` and a `forge.pr.merged` envelope with valid envelopes and payloads
- **THEN** each returns the event unchanged

#### Scenario: Malformed forge payloads are rejected
- **WHEN** `forge.pr.opened` lacks `url`, or `forge.pr.merged` has `number: 0`
- **THEN** `RunEvent.parse` rejects the event

#### Scenario: The protocol version stays 1
- **WHEN** all event fixtures recorded before this change are parsed
- **THEN** they parse unchanged and `PROTOCOL_VERSION` is `1`

#### Scenario: Snapshots know the types
- **WHEN** `KNOWN_TYPES` and the snapshot reducer read a stream containing the three forge events
- **THEN** all three names are in `KNOWN_TYPES` and `reduce` handles each without an unknown-type fallback

#### Scenario: The event docs list the family
- **WHEN** `docs/events.md` is read
- **THEN** it has a `forge` family section naming the three events, their fields and that PR URLs are redacted like any other payload
