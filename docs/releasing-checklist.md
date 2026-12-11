# First publish checklist

Do this once, before the first automated release. Regular releases follow [the README release steps](../README.md#releasing). See ADR-0029 for the reasoning.
1. Publish `@loomwright/cli` manually once (`npm publish --access public` from a clean build). npm trusted publishing needs an existing package.
2. On npmjs.com, configure the trusted publisher: repository `Supporterino/Loomwright`, workflow `release.yml`, environment `npm`, and allow direct `npm publish` (not stage-only).
3. Check `repository.url`: both `package.json` and `packages/cli/package.json` must say exactly `git+https://github.com/Supporterino/Loomwright.git`.
4. Set the repository variable `RELEASE_ENABLED=true`. Publishing stays disabled until then.
5. Turn on branch protection for `main` and tag protection for release tags.
6. Require a reviewer on the `npm` environment.
