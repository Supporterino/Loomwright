# Development

## Commands

Run these commands from the repository root:

```bash
bun install
bun run check          # biome + tsc + bun test
bun run build          # packages/cli/dist/cli.js and the bundled plugin
bun run changeset      # record a release note for this PR
AI_FACTORY_E2E=1 bun test packages/cli/test/opencode-runtime.e2e.test.ts   # real opencode, stub model server
bun scripts/e2e-transcript.ts single        # re-record docs/e2e/single.md (also: submodules)
```

## Package layout

The root is a private workspace manifest. The packages are `packages/protocol`, `packages/core` and `packages/cli`.

## Test suite

The test suite builds fixture workspaces in temp directories: a single TS repo, and an AI repo with Go, React and Helm submodules. The test suite stubs the LLM with scripted handoffs.

The manual end-to-end runs in [docs/e2e/](e2e/) drive the real opencode server, git, OpenSpec, Graphify and gate toolchains. They use a scripted role-aware model, so they cost nothing and can be reproduced. See [ADR-0023](decisions/0023-doctor-and-e2e.md) for what they cover and what they do not cover.

## CI

CI runs the full suite on Ubuntu and macOS. Then it smoke-tests the npm tarball and the built bundle on Node 20.3, 22 and 24. The manual `E2E` workflow runs the real-opencode runtime test against the opencode versions verified end to end (2.1.2 and 2.2.0).
