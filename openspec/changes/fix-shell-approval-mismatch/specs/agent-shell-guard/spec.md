# agent-shell-guard Specification

## ADDED Requirements

### Requirement: Shell approval re-validates the final command at spawn

`shell.create.before` SHALL pair each spawn with a pending approval recorded by `tool.execute.before` and MUST validate the actual final `event.command` with `checkShell` under that approval's session context, instead of requiring exact equality with the approved text. A command rewritten after the factory's `execute.before` hook MUST be allowed when it passes `checkShell` and refused with the guard's reason when it does not.

#### Scenario: a rewritten command that passes the guard spawns

- **WHEN** session `impl` approved `echo hello` and `shell.create.before` receives `# use graphify query\necho hello` with that session's cwd
- **THEN** the spawn is accepted and not replaced by a refusal
- **AND** with a sandbox backend active the wrapped line wraps that rewritten command

#### Scenario: a rewritten command that fails the guard is refused

- **WHEN** session `impl` approved `echo hello` and `shell.create.before` receives `# reminder\ngit push` with that session's cwd
- **THEN** the event command is the refusal snippet and its message names `git push`
- **AND** the push text is never executed

#### Scenario: an unchanged command still spawns

- **WHEN** the spawn command equals the approved text and the cwd matches
- **THEN** the spawn is accepted as before

### Requirement: Approval pairing uses the spawn cwd and consumes each approval once

A pending approval SHALL record the approved command, its session context and its cwd, and MUST be consumed at most once. Pairing SHALL prefer the same command text, else pending approvals whose session root contains the spawn's `cwd`, keeping the longest root and consuming the oldest. A spawn with no pending approval, or whose cwd lies outside every pending root, MUST be refused. A spawn without `cwd` pairs only on an exact command.

#### Scenario: a worktree spawn pairs with the worktree session, not the architect

- **WHEN** an architect approval (root: workspace) and an implementer approval (root: the worktree) are pending and `shell.create.before` receives `# reminder\necho impl` with `cwd` inside the worktree
- **THEN** the implementer approval is consumed
- **AND** the sandbox wraps the command with the implementer policy (worktree writable)

#### Scenario: a spawn outside every pending root is refused

- **WHEN** the only pending approval is for a worktree and `shell.create.before` receives a command with `cwd` at the workspace root
- **THEN** the event command is the refusal naming `only through a factory agent`

#### Scenario: the same command needs its own approval each time

- **WHEN** `echo hi` is spawned once from an approved call and then spawned again with no new approval
- **THEN** the second spawn is refused

#### Scenario: a spawn without cwd still pairs on the approved text

- **WHEN** an approval for `echo marked` is pending and `shell.create.before` receives `{ command: "echo marked" }` with no `cwd`
- **THEN** the spawn is accepted

### Requirement: A refused shell spawn becomes a failing tool result, not a thrown error

The `shell.create.before` hook SHALL NOT throw. On refusal it MUST replace `event.command` with a shell-builtin snippet that writes `Loomwright blocked this call: <reason>` to stderr and exits 126, single-quote escaped, so the refused command never runs and the model sees a failed tool result; sandbox wrapping is skipped. Credentials SHALL still be scrubbed from `event.env`, the refusal MUST be logged as `blocked`, and an unexpected internal error MUST become the same refusal.

#### Scenario: no pending approval refuses without throwing

- **WHEN** `shell.create.before` receives `{ command: "id", env: { OPENCODE_PASSWORD: "pw" } }` with no pending approval
- **THEN** the hook does not throw
- **AND** running the resulting `event.command` with `/bin/sh` exits 126 and its stderr says `Loomwright blocked this call: shell commands run only through a factory agent's shell tool`
- **AND** `event.env.OPENCODE_PASSWORD` is deleted and a `blocked` log entry is written

#### Scenario: the refused text never executes

- **WHEN** a rewritten spawn `# reminder\necho x > ../escape.txt` fails `checkShell` for leaving the session root
- **THEN** running the resulting `event.command` exits 126
- **AND** `../escape.txt` does not exist

#### Scenario: an internal error becomes the same refusal

- **WHEN** `shell.create.before` receives an event whose `command` is not a string
- **THEN** the hook does not throw and replaces `event.command` with the refusal snippet

### Requirement: External plugins may rewrite shell commands

The factory plugin SHALL tolerate other opencode plugins that rewrite a shell command in their own `tool.execute.before` hook, in any plugin load order. Such plugins, for example the externally installed graphify plugin, MUST NOT need disabling, reordering or a special case in factory sessions; the rewritten command is validated at spawn instead of matched against the approved text.

#### Scenario: a plugin loaded after the factory hook can rewrite the command

- **WHEN** a second `tool.execute.before` hook prepends `# graphify reminder\n` to the shell input after the factory hook allowed `echo hi`
- **THEN** `shell.create.before` receives the prefixed command and the spawn is accepted

#### Scenario: a root-directory session with the graphify rewrite spawns

- **WHEN** the architect session (directory: workspace) approved `ls -R openspec` and the spawn arrives as `# use graphify query\nls -R openspec` with `cwd` at the workspace
- **THEN** the spawn is accepted instead of refused

#### Scenario: the graphify plugin stays external

- **WHEN** the change's diff is inspected
- **THEN** it does not add or edit `.opencode/plugins/graphify.js` or any plugin other than the factory bundle

### Requirement: The decision is recorded and shipped

ADR-0070 SHALL record the at-spawn re-validation and non-throwing refusal, and MUST be listed in the decisions index. `docs/architecture.md` SHALL say external plugins may rewrite shell commands and the final command is validated; `docs/guide/troubleshooting.md` SHALL have a row naming the blocked message, `Step interrupted` and `loomwright update`. The committed plugin bundle MUST be regenerated with the new behaviour.

#### Scenario: the ADR exists and is indexed

- **WHEN** `docs/decisions/0070-shell-approval-revalidation.md` and `docs/decisions/README.md` are read
- **THEN** the ADR starts `# 0070 — `, has `## Context`, `## Decision` and `## Consequences`, names `shell.create.before`, `checkShell`, graphify and `exit 126`, and does not contain `Loomwright`
- **AND** the index lists `| [0070](0070-shell-approval-revalidation.md)`

#### Scenario: the architecture and troubleshooting docs state the coexistence

- **WHEN** `docs/architecture.md` and `docs/guide/troubleshooting.md` are read
- **THEN** the architecture says another plugin may rewrite a shell command and the final command is validated
- **AND** troubleshooting has a row containing `shell commands run only through a factory agent's shell tool`, `Step interrupted` and `loomwright update`

### Requirement: The shell-approval fix ships in the bundled plugin and keeps every deny rule

The plugin sources SHALL be rebundled into `templates/plugin/factory-plugin.txt` with `bun run build:plugin`, and the committed bundle MUST equal a fresh build and carry the re-validation and the `exit 126` refusal. No existing deny rule may be relaxed. `.opencode/plugins/factory.js` and `factory.lock.json` MUST NOT be edited by this change; `loomwright update` regenerates them after landing.

#### Scenario: the committed bundle is current

- **WHEN** `templates/plugin/factory-plugin.txt` is compared with a fresh `bundlePlugin()`
- **THEN** they are equal
- **AND** the file contains `exit 126` and the `shell commands run only through a factory agent's shell tool` message

#### Scenario: the rendered workspace files are untouched

- **WHEN** the change's diff is inspected
- **THEN** it contains no file under `.opencode/` and no edit to `factory.lock.json`

#### Scenario: the guard probes stay blocked

- **WHEN** the existing plugin, shell-policy and hardening suites run
- **THEN** every command blocked today is still blocked
