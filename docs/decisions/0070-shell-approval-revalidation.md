# 0070 — Shell approval re-validation at spawn

## Context

The factory plugin guards shell calls in two hooks. `tool.execute.before` checks the model's
command with `checkShell` and queues the approved text. `shell.create.before` previously required
the spawn command to equal that text, then scrubbed credentials and wrapped the command in the
sandbox.

Another opencode plugin loaded alongside the factory can rewrite a shell command in its own
`tool.execute.before` hook after the factory hook has run. In the reported workspace this is the
externally installed graphify plugin, in root-directory sessions. The spawn then carries a command
the approval queue never saw, the shell hook throws `Refused`, and on opencode 2.7.0 a throw from
the shell hook aborts the assistant step (`Step interrupted`).

opencode's `shell.create.before` event carries `{ command, cwd, timeout, shell, env }` with no
session or tool-call id, and the hook has no non-throwing failure channel other than mutating the
event. Graphify stays an external, normal install.

## Decision

1. **Re-validate the final command at spawn.** `shell.create.before` no longer requires exact
   equality with the approved text. It pairs the spawn with a pending approval, then validates the
   final `event.command` with `checkShell` under the paired approval's session context. A rewritten
   command that passes `checkShell` spawns; one that fails is refused with the guard's reason. A
   spawn with no pending approval keeps the existing message `shell commands run only through a
   factory agent's shell tool`. Rejected: exact command text matching (breaks on any rewrite);
   keying approval by a tool-call or
   session id (absent from the shell event in opencode 2.x); trusting or prefix-matching a rewritten
   command (lets any plugin widen the guard); deferring the decision to another hook (none runs
   after all `tool.execute.before` hooks and before the spawn).
2. **Pair by command, then by session root.** Each pending approval records the approved command,
   its session context and its cwd. Pairing prefers an exact command match, else records whose
   session root contains the spawn cwd, keeping the longest matching root and consuming the oldest
   record. Each record is consumed once and the pending list is bounded. A spawn with no pending
   approval, or outside every pending root, is refused.
3. **A refusal is a failing tool result, not a throw.** `shell.create.before` replaces
   `event.command` with a shell-builtin snippet
   `printf '%s\n' 'blocked this call: <reason>' >&2; exit 126`, skipping the sandbox wrapper. The
   refused command never runs. Credential scrubbing still runs on every spawn, a refusal is logged
   as `blocked`, and an
   unexpected internal error becomes the same refusal. The model gets a recoverable failed tool
   result instead of `Step interrupted`. Rejected: throwing `Refused` (aborts the assistant step on
   opencode 2.7.0); swallowing the refusal and spawning; moving the refusal to `execute.before`
   (cannot see later plugin rewrites); calling an external binary such as `false` (an extra
   dependency; `printf` is a shell builtin).
4. **External plugins are tolerated in any load order.** The factory does not special-case or
   reorder other plugins, and graphify stays an external normal install. The final command is
   validated at spawn, so a rewrite cannot bypass the guard.
5. **No deny rule is relaxed.** The parser blocklist, edit scopes, approval hash and sandbox rules
   stay unchanged. The plugin bundle is regenerated with `bun run build:plugin`;
   `.opencode/plugins/factory.js` and `factory.lock.json` refresh with `loomwright update` after
   landing (ADR-0014, ADR-0023).

## Consequences

- A shell command rewritten by another plugin after the factory hook spawns when it passes
  `checkShell`, and fails as a normal non-zero tool result when it does not.
- Approval pairing uses the spawn cwd, so worktree sessions keep their sandbox and a spawn outside
  every pending root is still refused.
- The shell hook never throws; internal errors still become a logged refusal.
- The bundled plugin changes, so existing workspaces need `loomwright update` after landing to
  install it. No existing deny rule is relaxed.
