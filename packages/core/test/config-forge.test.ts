import { describe, expect, test } from "bun:test";
import { parseConfigText } from "../src/config/load.ts";
import { renderInitialConfig } from "../src/config/render.ts";
import { CONFIG_SCHEMA_VERSION, FactoryConfig, forgeSettings } from "../src/config/schema.ts";
import type { Detection } from "../src/detect/workspace.ts";
import { ConfigError } from "../src/errors.ts";
import { ExitCode } from "../src/exit-codes.ts";
import { MIGRATIONS } from "../src/migrations/index.ts";
import { renderWorkspace } from "../src/render/workspace.ts";

const M = "anthropic/claude-sonnet-5-5";

const MODELS = {
  orchestrator: M,
  architect: M,
  reviewer: M,
  implementer: M,
  tester: M,
  explorer: M,
};

const FORGE_DEFAULTS: FactoryConfig["forge"] = {
  enabled: false,
  provider: "github",
  auth: "gh-cli",
  remote: "origin",
  draft: true,
  labels: [],
  reviewers: [],
  repos: {},
};

function input(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: CONFIG_SCHEMA_VERSION,
    layout: "single",
    repos: [{ name: "app", path: ".", languages: ["typescript"] }],
    models: MODELS,
    ...extra,
  };
}

function parse(extra: Record<string, unknown> = {}) {
  return parseConfigText(JSON.stringify(input(extra)), "factory.config.jsonc");
}

function rejected(extra: Record<string, unknown>): ConfigError {
  try {
    parse(extra);
  } catch (err: unknown) {
    if (err instanceof ConfigError) return err;
    throw err;
  }
  throw new Error("expected the config to be rejected");
}

describe("forge config", () => {
  // scenario: the default keeps the forge off
  test("scenario: the default keeps the forge off", () => {
    const config = parse();
    expect(config.forge).toEqual(FORGE_DEFAULTS);
    expect(CONFIG_SCHEMA_VERSION).toBe(5);
    expect(MIGRATIONS.map((m) => [m.from, m.to])).toEqual([
      [1, 2],
      [2, 3],
      [3, 4],
      [4, 5],
    ]);
  });

  // scenario: per-repo overrides inherit the top level
  test("scenario: per-repo overrides inherit the top level", () => {
    const config = parse({
      layout: "submodules",
      repos: [
        { name: "ai", path: ".", role: "orchestration", languages: [] },
        { name: "server", path: "repos/server", languages: ["typescript"] },
        { name: "web", path: "repos/web", languages: ["typescript"] },
      ],
      forge: {
        enabled: true,
        labels: ["top"],
        reviewers: ["bob"],
        repos: {
          server: {
            remote: "upstream",
            baseBranch: "develop",
            draft: false,
            labels: ["api"],
            reviewers: ["alice"],
          },
          web: {},
        },
      },
    });

    expect(forgeSettings(config, "server")).toEqual({
      enabled: true,
      provider: "github",
      auth: "gh-cli",
      remote: "upstream",
      draft: false,
      labels: ["api"],
      reviewers: ["alice"],
      baseBranch: "develop",
    });
    expect(forgeSettings(config, "web")).toEqual({
      enabled: true,
      provider: "github",
      auth: "gh-cli",
      remote: "origin",
      draft: true,
      labels: ["top"],
      reviewers: ["bob"],
    });
  });

  // scenario: an unimplemented provider is rejected
  test("scenario: an unimplemented provider is rejected", () => {
    const err = rejected({ forge: { provider: "gitlab" } });
    expect(err.exitCode).toBe(ExitCode.ConfigInvalid);
    expect(err.exitCode).toBe(3);
    expect(err.details.some((i) => i.startsWith("forge.provider:"))).toBe(true);
    expect(err.details.some((i) => i.includes("provider"))).toBe(true);

    const parsed = FactoryConfig.safeParse(input({ forge: { provider: "gitlab" } }));
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.issues).toContainEqual(
        expect.objectContaining({ path: ["forge", "provider"] }),
      );
    }
  });

  // scenario: a token field is rejected
  test("scenario: a token field is rejected", () => {
    const err = rejected({ forge: { token: "ghp_x" } });
    expect(err.details.some((i) => i.startsWith("forge:"))).toBe(true);
    expect(err.details.some((i) => i.includes("token"))).toBe(true);
  });

  test("an unknown repo in forge.repos is rejected", () => {
    const err = rejected({ forge: { enabled: true, repos: { servr: { remote: "upstream" } } } });
    expect(err.exitCode).toBe(ExitCode.ConfigInvalid);
    expect(err.details.some((i) => i.startsWith("forge.repos.servr:"))).toBe(true);
    expect(err.details.some((i) => i.includes('unknown repo "servr"'))).toBe(true);
  });

  test("forge.repos accepts the orchestration repo name", () => {
    const config = parse({
      layout: "submodules",
      repos: [
        { name: "ai", path: ".", role: "orchestration", languages: [] },
        { name: "server", path: "repos/server", languages: ["typescript"] },
      ],
      forge: { enabled: true, repos: { ai: { remote: "upstream" }, server: {} } },
    });
    expect(forgeSettings(config, "ai").remote).toBe("upstream");
  });

  // scenario: the rendered config shows the new block
  test("scenario: the rendered config shows the new block", () => {
    const detection: Detection = {
      layout: "single",
      repos: [
        {
          name: "app",
          path: ".",
          role: "code",
          languages: ["typescript"],
          initialized: true,
        },
      ],
      contracts: [],
      instructions: { workspace: [], repos: {} },
      e2e: [],
      tasks: [],
      notes: [],
    };

    const text = renderInitialConfig(detection);
    const lines = text.split("\n");
    const index = lines.findIndex((line) => line.trimStart().startsWith('"forge":'));
    expect(index).toBeGreaterThan(0);
    expect(lines[index - 1]?.trimStart().startsWith("//")).toBe(true);
    expect(lines[index]).toContain('"enabled": false');
    expect(parseConfigText(text, "factory.config.jsonc").forge).toEqual(FORGE_DEFAULTS);

    const cfg = FactoryConfig.parse(input());
    const raw =
      renderWorkspace(cfg).find((f) => f.path === ".opencode/schemas/factory.config.schema.json")
        ?.content ?? "";
    const schema: unknown = JSON.parse(raw);
    expect(schema).toMatchObject({
      properties: {
        forge: {
          properties: {
            enabled: { type: "boolean", default: false },
            provider: { enum: ["github"], default: "github" },
            auth: { enum: ["gh-cli", "env"], default: "gh-cli" },
            remote: { type: "string", default: "origin" },
            draft: { type: "boolean", default: true },
          },
        },
      },
    });
  });
});
