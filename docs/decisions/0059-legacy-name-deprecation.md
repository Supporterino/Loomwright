# 0059 — Legacy name deprecation

## Context

The rename in 0.12.0 and 1.0.0 changed the package and the binary but left older names in
place: the `AI_FACTORY_*` environment variables, the pre-push hook marker and its chained
file, the `ai-factory:start/end` managed-block markers, the `ai-factory:questions` markers, the
`ai-factory completion` rc markers and the `ai-factory` binary alias. Dropping them at once
would break installed hooks, existing `AGENTS.md` blocks and scripts that set the variables.

## Decision

1. The legacy names are deprecated in 1.6.1 and removed in 2.0.0. The constants live in
   `packages/core/src/legacy-names.ts`.
2. A reader accepts both names; a writer migrates in place. `readFactoryEnv` returns the new
   name when it is non-empty and the old one otherwise.
3. Outputs for agents (`AGENT`, `GRAPH`, `WORKSPACE`) are set under both names. Rendered
   prompts use the new names.
4. An `ai-factory` invocation prints one stderr line before the command. Stdout and the exit
   code are unchanged. `LOOMWRIGHT_NO_DEPRECATION_WARNINGS=1` hides it.
5. `AI_FACTORY_SANDBOX`, `AI_FACTORY_SCRUB` and the plugin id `ai-factory` stay as internal
   names. They are a handshake between the CLI and the bundled plugin, and a plugin or policy
   change runs under the previous bundle while the factory develops itself. They are renamed
   later, together with a plugin bundle change.
6. `docs/deprecations.md` is the single list of deprecated surfaces and kept names.

## Consequences

- Protected files in this repository stay stale until `loomwright update` runs on the base
  branch after landing.
- Hooks from 1.0.x keep blocking, because the agent git environment sets both names.
- A file that holds both an old and a new block keeps the old one.
- Windows npm shims print no warning, because detection uses the base name of `argv[1]`.
- 2.0.0 removes the readers, the legacy markers and the alias.
