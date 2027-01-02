# Design: fix-shell-approval-mismatch

## Context

The factory plugin (`packages/core/src/plugin/entry.ts`, bundled to
`templates/plugin/factory-plugin.txt` and rendered as `.opencode/plugins/factory.js`) guards a
shell call in two hooks:

- `tool.execute.before` checks the model's command with `checkShell` and queues the command text
  in `approvedShells` (`Map<string, SessionContext[]>`).
- `shell.create.before` (`onShellCreate`) shifts the queue by `event.command`, scrubs credentials
  and wraps the command in the OS sandbox.

Another plugin loaded alongside it (in the reported workspace the externally installed graphify
plugin, root-directory sessions only) rewrites `event.input.command` in its own
`tool.execute.before` hook after the factory hook has run. The spawn then carries a command the
queue has never seen, `onShellCreate` throws `Refused("shell commands run only through a factory
agent's shell tool")`, and on opencode 2.7.0 a throw from the shell hook aborts the assistant step
(`Step interrupted`) instead of surfacing a tool error as 2.4.3 did.

opencode's `ShellCreateBefore` event is `{ command, cwd, timeout, shell, env }`: it has no session
or call id (opencode source and upstream issue #71783) and no non-throw failure channel (hook
docs and issue #64141: only `execute.before` can throw to block a tool call). The graphify plugin
is treated as an external, normal install and is not changed.

## Decisions

### D1 — Pair the spawn with a pending approval and re-validate the final command

`onShellCreate` no longer requires `event.command` to equal the approved text. It pairs the spawn
with a pending approval, then runs the same pure `checkShell(finalCommand, ShellContext)` the
`execute.before` guard uses, under the paired session context. A rewritten command that passes is
allowed, wrapped and scrubbed; one that fails is refused with the guard's reason. Rejected:
keying approval by tool-call id or `event.metadata.sessionID` (the shell hook event carries
neither in opencode 2.x); prefix/suffix matching of the approved command (overfits graphify and
lets other rewrites through); deferring approval to another hook (none runs after all
`tool.execute.before` hooks and before the spawn); trusting the rewritten command (would let any
plugin widen the guard).

### D2 — Pending approvals carry their context and cwd

`approveShell` stores a record `{ command, ctx, cwd }` in one FIFO list. Pairing in
`onShellCreate`:

1. Prefer a pending record with the same `command` text (and the same cwd when the event carries
   one; a match on both wins over a text-only match).
2. Else, when `event.cwd` is a string, consider records whose session root contains `event.cwd`
   (root = `ctx.workspace` for the architect, else `ctx.directory`, the same root the
   `execute.before` guard enforces), keep the records with the longest matching root, and take the
   oldest.
3. No record → refuse as unapproved (this keeps opencode's REST `/api/shell` refused, since it
   never ran the factory's `execute.before`).
4. Validate the final command with `checkShell` against the paired context with `cwd = event.cwd`
   (or the record's cwd when absent) before consenting.

Each record is consumed at most once, so a repeated spawn still needs a fresh approval. The list
is capped (drop the oldest beyond 256) so approvals orphaned by a spawn that never fires cannot
grow without bound. Rejected: matching only by command text (the bug); matching by cwd alone
(same-cwd sessions would trade contexts); using a session id that does not exist in the event.

### D3 — A refusal is a failing command, not an exception

`onShellCreate` replaces `event.command` with a snippet made of shell builtins only:
`printf '%s\n' 'Loomwright blocked this call: <reason>' >&2; exit 126` (the message single-quote
escaped). It is never sandbox-wrapped, the refused text never runs, and the model receives a
normal non-zero-exit tool result it can recover from. The reason for no pending approval keeps the
existing wording `shell commands run only through a factory agent's shell tool`. Rejected:
throwing `Refused` (aborts the assistant step on 2.7.0; there is no non-throw failure channel in
`ShellCreateBefore`); swallowing the refusal and spawning (unsafe); moving the refusal to
`execute.before` (cannot see later plugin rewrites); calling an external binary such as `false`
(an extra dependency; `printf` is a shell builtin).

### D4 — The hook is total

The whole `onShellCreate` body is wrapped in `try/catch`. Credential scrubbing
(`OPENCODE_PASSWORD`, `OPENCODE_SERVER_PASSWORD`, `AI_FACTORY_SCRUB` names) runs first, on every
spawn including a refusal. Any refusal and any unexpected error is logged as a `blocked` entry
(change id from the paired context or `unknown`) and turned into the D3 snippet; nothing is
allowed to escape the hook into opencode's abort path. Malformed events (non-string `command`)
take the same path.

### D5 — Coexistence and documentation

External plugins may rewrite shell commands in any load order; the factory no longer cares which
ran first. That gets its own ADR (`docs/decisions/0070-shell-approval-revalidation.md`, next free
number after 0069), a row in `docs/decisions/README.md`, an updated plugin line in
`docs/architecture.md` (plus a known-limit note that rewrites are re-validated, not trusted), a
note on the "every shell spawn is guarded" bullet of ADR-0026, and a row in
`docs/guide/troubleshooting.md` naming `shell commands run only through a factory agent's shell
tool`, `Step interrupted` and `loomwright update`. The ADR stays name-free (no `Loomwright`
string), matching the historical-ADR test convention. ADRs 0006, 0018 and 0045 are not edited:
the graphify integration decision, the layer list and the feature floors do not change. Graphify
itself is out of scope.

### D6 — Bundle, tests and changeset

`templates/plugin/factory-plugin.txt` is regenerated with `bun run build:plugin` (commit it);
`.opencode/plugins/factory.js` and `factory.lock.json` stay untouched and are refreshed by
`loomwright update` after landing (ADR-0014/ADR-0023). `test/plugin.test.ts` drives the committed
bundle's hooks directly: replace the two expectations that `shell.create.before` throws with the
snippet assertion, and add scenarios for rewritten allowed/blocked commands, worktree-vs-root
pairing, cwd outside every root, repeated spawn, no-cwd exact pairing, refusal env scrubbing and
logged refusal, and non-string command. `test/docs.test.ts` asserts ADR-0070 and the doc wording.
The plugin suite is in the unit tier (`test/timings.json`); refresh timings if it crosses 1.5 s.
A patch changeset is added for `@loomwright/cli`.

## Contract changes

- Plugin hook contract (internal, `packages/core/src/plugin/entry.ts`): `tool.execute.before` is
  unchanged (still throws `Refused` for the model's call). `shell.create.before` no longer throws;
  on refusal it mutates `event.command` to the failing snippet and still scrubs `event.env`.
- No config key, `CONFIG_SCHEMA_VERSION`, protocol/event type, CLI flag, run-state or on-disk
  format change.
- Generated artifact: `templates/plugin/factory-plugin.txt`.

## Risks

- Assumption: the graphify reminder prefix is a shell-safe comment or command, so `checkShell`
  accepts the rewritten line. If an external plugin prepends text that makes the script
  unparseable, the guard refuses with `cannot parse the command` as a recoverable tool result —
  no abort, no data loss, but that plugin's rewrite is not honoured. The external graphify plugin
  source was not inspected in this change.
- Assumption: opencode 2.x always supplies `ShellCreateBefore.cwd` (documented as `string`). An
  opencode build that omits it pairs only exact commands; a rewritten spawn there is refused as a
  normal tool error rather than aborting.
- The refusal path runs `printf`/`exit` through the session shell without the sandbox wrapper;
  only builtins run and the refused command text is never sent to the shell as code.
- Ambiguous same-root sessions (for example reviewer and architect both at the workspace root)
  consume the oldest matching record; both share the same guard root, so `checkShell` agrees, and
  the sandbox policy of the consumed record applies (fail-closed if the narrower one is used).
- Orphaned approvals from spawns that never fire are bounded by a 256-entry cap; no expiry timer
  is introduced.
- `test/plugin.test.ts` grows by several scenarios and could leave the unit tier; refresh
  `test/timings.json` in the plugin task if needed.
- `.opencode/plugins/factory.js` and `factory.lock.json` in this repository remain on the old
  bundle until a human runs `bun run build` and `loomwright update` on the base branch after
  landing.
