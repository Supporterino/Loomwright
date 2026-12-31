## ADDED Requirements

### Requirement: Budget flags and exit codes
`run`, `quick` and `bench run` SHALL accept `--max-cost <usd>`, and `resume` SHALL accept
`--raise-budget <tokens|cost>`. Invalid values SHALL exit 2; a resume refused because a cap is
still exceeded SHALL exit 4; a budget pause SHALL exit 6; bench run stopping at its cap SHALL
exit 1. Command help and `docs/cli.md` SHALL list these flags and the exit-code meanings.

#### Scenario: Invalid budget flags exit 2
- **WHEN** `loomwright resume h1 --raise-budget budget`, `loomwright run "x" --max-cost 0` or `loomwright quick "x" --max-cost abc` runs
- **THEN** each command exits `2` and names the offending flag

#### Scenario: Resume refusal exits 4
- **WHEN** `loomwright resume h1` is refused because the configured change cap is still exceeded
- **THEN** the command exits `4` with a message naming the cap and `--raise-budget`

#### Scenario: Budget pause exits 6
- **WHEN** a change pauses because a task or change budget cap was exceeded
- **THEN** `run`, `approve` or `resume` driving it exits `6`
