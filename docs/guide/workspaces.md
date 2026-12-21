# Workspaces

Loomwright runs in a workspace. A workspace contains one AI repo and one or more code
repos. The `layout` key in `factory.config.jsonc` selects the layout. For command flags,
see the [CLI reference](../cli.md).

## Layouts

### Single layout

Use the `single` layout when the factory lives in the repo itself. The code repo is the
repo at `"."`:

```jsonc
"layout": "single",
"repos": [{ "path": "." }]
```

### Submodules layout

Use the `submodules` layout when the AI repo holds your code repos as git submodules. The
AI repo is the one `orchestration` repo at `"."`. The code repos are submodules under
`repos/`:

```
ai-repo/
├── factory.config.jsonc
├── factory.lock.json
├── AGENTS.md
├── .opencode/            agents, plugin and standards
├── openspec/             specs and changes
└── repos/
    ├── backend/          submodule
    ├── frontend/         submodule
    └── deploy/           submodule
```

In the `repos` array, the AI repo has role `"orchestration"`. Each submodule has role
`"code"`.

## Factory-owned paths

Loomwright owns these paths in the AI repo:
- `.opencode/` holds the rendered agents, plugin, standards and skills.
- `.factory/` holds run state, events, commands and reports.
- `factory-records/` holds tracked reports, approvals and the usage ledger.
- `openspec/specs/` holds the approved specs.
- `factory.config.jsonc` holds the workspace configuration.
- `factory.lock.json` holds the managed-file hashes and install record.
- `AGENTS.md` holds the workspace rules.

Agents may not edit these paths. In the `single` layout these paths sit in the same tree
as your code. The rule still applies.

## Branches

Loomwright creates the `change/<id>` branch in the AI repo and in each touched submodule.
Task worktrees start from each submodule's own git directory.

On close, Loomwright commits a provisional pointer bump in the AI repo with the subject
`chore(submodules): bump for <id> [provisional]`. Nothing is pushed.

After the submodule MRs merge upstream, run `repoint` to replace the provisional bumps with
the real pointers:
1. Wait for the submodule MRs to merge upstream.
2. Run `loomwright repoint <id>` in the AI repo.
3. If the command exits with `4`, wait for the remaining MRs and run it again later.

`repoint` commits the real pointers as `chore(submodules): repoint <id>`. For full
details, see [`repoint`](../cli.md#repoint).

## Cross-repo contracts

Repos can share contracts. Loomwright checks these contract kinds:
- `OpenAPI` documents.
- `JSON Schema` files.
- Helm `values.schema.json` files.
- `proto` files.

Loomwright checks each contract with a deterministic gate and one cross-repo review. For
the contract configuration keys, see the [CLI reference](../cli.md).
