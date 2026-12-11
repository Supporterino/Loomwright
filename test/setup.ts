import { setDefaultTimeout } from "bun:test";
import { join } from "node:path";

// Tool binaries for tests: the pinned OpenSpec devDependency, and version stubs for tools
// whose behaviour the tests do not exercise yet (opencode, graphify).
const root = join(import.meta.dir, "..");
process.env.AI_FACTORY_OPENSPEC_BIN ??= join(root, "node_modules/.bin/openspec");
process.env.AI_FACTORY_OPENCODE_BIN ??= join(root, "test/fixtures/bin/opencode");
process.env.AI_FACTORY_GRAPHIFY_BIN ??= join(root, "test/fixtures/bin/graphify");
// Gates and agent shells run unsandboxed unless a suite opts in; `??=` keeps the factory's `wrapped` marker.
process.env.AI_FACTORY_SANDBOX ??= "off";

// Isolate every git call (fixtures and the CLI under test) from the developer's config:
// no global hooksPath, signing, templates or identity leak into the tests.
process.env.GIT_CONFIG_GLOBAL = join(root, "test/fixtures/gitconfig");
process.env.GIT_CONFIG_NOSYSTEM = "1";
// ...and from the factory's own push block (ADR-0003): it runs gates with the block injected
// as command-scope git config, and the fixtures push to local bare remotes. Tests that
// exercise the block set it explicitly.
delete process.env.AI_FACTORY_AGENT;
delete process.env.LOOMWRIGHT_AGENT;
// The new names win over the old ones in toolBin; a developer's export must not bypass the stubs.
delete process.env.LOOMWRIGHT_OPENSPEC_BIN;
delete process.env.LOOMWRIGHT_OPENCODE_BIN;
delete process.env.LOOMWRIGHT_GRAPHIFY_BIN;
delete process.env.LOOMWRIGHT_COMMIT_TIMEOUT_MS;
delete process.env.LOOMWRIGHT_DOCTOR_SIGN_TIMEOUT_MS;
delete process.env.GIT_CONFIG_COUNT;
for (const key of Object.keys(process.env)) {
  if (key.startsWith("GIT_CONFIG_KEY_") || key.startsWith("GIT_CONFIG_VALUE_")) {
    delete process.env[key];
  }
}

// Fixture workspaces run real git, OpenSpec and toolchains; 5s is too tight.
setDefaultTimeout(60_000);
