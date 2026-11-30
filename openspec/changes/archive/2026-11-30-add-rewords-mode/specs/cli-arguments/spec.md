# cli-arguments Specification

## ADDED Requirements

### Requirement: The pipeline commands advertise the rewords flag

`run` and `resume` SHALL accept a boolean `--rewords` option with default `false`. Their help
text SHALL list the flag and say that it permits rewords while the change is running. Shell
completion SHALL offer `--rewords` wherever the command's own options are completed, because
completion derives from the command metadata. An unknown or misspelled flag MUST keep failing
as a usage error.

#### Scenario: run help lists the flag

- **WHEN** `loomwright run --help` runs
- **THEN** the usage line contains `--rewords`
- **AND** the option block explains that rewords are accepted while the run is driven

#### Scenario: resume help lists the flag

- **WHEN** `loomwright resume --help` runs
- **THEN** the usage line contains `--rewords`

#### Scenario: completion offers the flag

- **WHEN** completion is asked for `loomwright run --`
- **THEN** the candidates include `--rewords`
- **AND** the candidates still include the pre-existing run flags

#### Scenario: a misspelled flag is still a usage error

- **WHEN** `loomwright run "add health" --rewrods` runs
- **THEN** the command fails with a usage error naming the unknown option
- **AND** no change is started
