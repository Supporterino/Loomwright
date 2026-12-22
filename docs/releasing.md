# Releasing

Changesets owns the version and the changelog. Release tooling runs on Node 24. The published CLI still supports Node >=20.3.
1. Create `release/vX.Y.Z` from `main`.
2. Run `bun run release:version`. It applies the pending changesets and writes `packages/cli/CHANGELOG.md`; the root `CHANGELOG.md` is a symlink to it. It syncs `packages/core/src/version.ts` and regenerates the install snapshot.
3. Review the changelog and the version files. Run `bun run check`.
4. Commit and push the branch. Open a normal PR. CI runs on the PR.
5. Merge the PR. The release workflow re-runs the checks, publishes the new version to npm with provenance, and creates the `X.Y.Z` GitHub Release and tag with the tarball attached.

Merging a version PR is the release action. Publishing is disabled until the repository variable `RELEASE_ENABLED` is `true`; the first publish of `@loomwright/cli` is manual, so follow the [first publish checklist](releasing-checklist.md) once before you use the steps above. See [ADR-0029](decisions/0029-ci-and-release.md).
