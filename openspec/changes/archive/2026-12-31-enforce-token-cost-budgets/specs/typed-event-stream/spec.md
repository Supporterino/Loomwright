## ADDED Requirements

### Requirement: Budget events are additive protocol v1 events
`packages/protocol` SHALL add `budget.warning`, `budget.exceeded` and `budget.raised` to
`EVENT_TYPES` and the `RunEvent` union without bumping `PROTOCOL_VERSION`. `usage.delta` SHALL
accept an optional `role`. `budget.warning` and `budget.exceeded` SHALL carry `scope`
(`change`, `task`, `quick`), `limit` (`tokens`, `cost`), `spent`, `cap` and optional `step` and
`task`; `budget.raised` SHALL carry `limit` and `previousCap`. `reduce` SHALL treat budget
events as non-projection display events.

#### Scenario: A budget warning event parses
- **WHEN** `RunEvent.parse` receives `{ v: 1, runId: "add-health", seq: 4, ts: "2026-12-31T10:00:00.000Z", type: "budget.warning", data: { scope: "change", limit: "tokens", spent: 800, cap: 1000, warnAt: 0.8 } }`
- **THEN** it validates with protocol version `1` and keeps the payload fields

#### Scenario: Budget events do not project into the snapshot
- **WHEN** `reduce` replays `budget.warning`, `budget.exceeded` and `budget.raised` between task events
- **THEN** the snapshot phase, tasks, paused reason and usage equal the snapshot without those budget events

#### Scenario: usage.delta accepts an optional role
- **WHEN** `RunEvent.parse` receives `usage.delta` with `role: "implementer"` and one without `role`
- **THEN** both validate and the second has an undefined role

#### Scenario: Terminal and TUI events stay in parity
- **WHEN** every event type in `EVENT_TYPES` is checked against the terminal sink and TUI facts switch
- **THEN** `budget.warning`, `budget.exceeded` and `budget.raised` are handled without an unhandled-event error
