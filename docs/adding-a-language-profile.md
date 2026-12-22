# Adding a language profile

A profile is the language's prose standard plus a machine-readable part: test globs, markers, gate commands and install steps.
1. Add the id to `LANGUAGES` in `packages/core/src/config/schema.ts`. Enum additions need no config migration. The editor JSON schema is generated from the enum.
2. Add detection in `packages/core/src/detect/languages.ts`. List the manifest or marker files that imply the language.
3. Write `templates/standards/<id>.md` from the language's primary docs:
   - Put a `<!-- Sources: [key] Title — URL -->` block under the title.
   - Write a `## Summary` of standalone bullets. They go into `AGENTS.md`.
   - Under each section, add a `<!-- [key] … -->` comment that names what grounds it. Add `<!-- factory -->` after rules that come from the factory rather than a source.

   A test enforces the citations. The comments are stripped from agent prompts.
4. Add the profile to `PROFILES` in `packages/core/src/profiles/index.ts`:
   - `testGlobs`: what the tester may edit;
   - `markers` and `targets`: where gates run;
   - `extensions` and `binDirs`;
   - `gates`: per gate type, candidates in preference order, with optional `when` requirements and `scoped` per-task variants;
   - `install`: lockfile → command;
   - `supersedes` (optional): profiles whose target in the same directory this one replaces. The Tauri profile replaces Rust in `src-tauri/`, for example.
5. If its package manager has a cache, add it to `cacheEnv` in `packages/core/src/gates/install.ts`.
6. Add tests for detection (`packages/core/test/detect-units.test.ts`) and gate resolution (`packages/core/test/gates-resolve.test.ts`).
7. Add a changeset with `bun run changeset`. A user-facing change needs a release note. Workspaces pick up the new standard and their regenerated implementers with `loomwright update`, then `loomwright detect --apply` adds the language to the repos that use it.
