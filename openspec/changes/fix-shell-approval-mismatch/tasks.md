# Tasks — fix-shell-approval-mismatch

Every task runs `bun run format` and leaves `bun run check` green. The plugin change requires
`bun run build:plugin` to regenerate `templates/plugin/factory-plugin.txt`, which is committed.
No protocol, event, config, run-state or snapshot schema changes. `test/docs.test.ts` is outside
the unit tier; run it explicitly with `bun test test/docs.test.ts`.

## 1. loomwright

- [ ] 1.1 Re-validate the final shell command at `shell.create.before`: pair pending approvals by command and cwd/root, replace throwing refusals with a `printf …; exit 126` builtin snippet, scrub env on every spawn, log refusals, catch internal errors; update the plugin scenarios and regenerate the bundle
  - repo: loomwright
  - deps: none
  - touches: packages/core/src/plugin/entry.ts, test/plugin.test.ts, templates/plugin/factory-plugin.txt, test/timings.json
- [ ] 1.2 Document shell-command rewrites by external plugins: ADR-0070 with its index row, the architecture plugin summary and known-limit note, the ADR-0026 note, the troubleshooting row, the docs test assertions and the patch changeset
  - repo: loomwright
  - deps: 1.1
  - touches: docs/decisions/0070-shell-approval-revalidation.md, docs/decisions/README.md, docs/decisions/0026-hardening-and-sandbox.md, docs/architecture.md, docs/guide/troubleshooting.md, test/docs.test.ts, .changeset/fix-shell-approval-mismatch.md
