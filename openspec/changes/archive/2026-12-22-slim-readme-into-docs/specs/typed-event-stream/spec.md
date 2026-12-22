## MODIFIED Requirements

### Requirement: Documentation records the format and the decision

`docs/events.md` SHALL document the event format, reader semantics, command inbox and additive evolution checklist. ADR-0046 and ADR-0050 SHALL record the decisions described in the scenarios and be listed in `docs/decisions/README.md`. `docs/architecture.md` and `docs/guide/change-flow.md` SHALL carry the references described in the scenarios. The ADRs and `docs/decisions/` MUST NOT contain the capitalised product name.

#### Scenario: the event docs cover the contract

- **WHEN** `docs/events.md` is read
- **THEN** it states the envelope, `seq`, the sequence rule, the families, the 8 KiB cap with truncation references, the redaction rule, the single writer, the reader semantics (`fromSeq`, partial line, gaps), the `events` command, the command inbox (`answer`, `pause`) and the additive evolution checklist
- **AND** it shows `events <runId> --json` and `status --watch` as the two consumers
- **AND** it states that an `answer` is persisted immediately when no live driver owns the run and otherwise waits in the inbox
- **AND** it names the missing-run case, where the writer keeps the inbox file
- **AND** it states that `pause` stays an inbox request consumed at a safe point

#### Scenario: the ADR is valid and indexed

- **WHEN** `docs/decisions/0046-typed-event-stream.md`, `docs/decisions/0050-answer-without-driver.md` and the decisions index are read
- **THEN** each ADR starts `# 00NN — `, has `## Context`, `## Decision` and `## Consequences`, and is listed in `docs/decisions/README.md`
- **AND** each ADR is name-free, so the historical scan stays valid
- **AND** ADR-0046 records the JSONL log, the sequence numbers, the versioning, the single writer and the minimal pause request
- **AND** ADR-0050 records the immediate answer path as an extension of ADR-0046 and names ADR-0046 as the decision it extends
- **AND** ADR-0046's text is unchanged
- **AND** the index has a row for each

#### Scenario: the architecture and README mention the stream

- **WHEN** `docs/architecture.md` and `docs/guide/change-flow.md` are read
- **THEN** the file table lists `.factory/events/<id>.jsonl` and the module table lists the event module
- **AND** the `.factory/commands/<id>/` row names the live-driver answer path
- **AND** `docs/guide/change-flow.md` mentions `loomwright events`
