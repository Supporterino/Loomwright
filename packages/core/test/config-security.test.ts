import { describe, expect, test } from "bun:test";
import { parseConfigText } from "../src/config/load.ts";
import { CONFIG_SCHEMA_VERSION, FactoryConfig } from "../src/config/schema.ts";
import { ConfigError } from "../src/errors.ts";
import { MIGRATIONS } from "../src/migrations/index.ts";

const M = "anthropic/claude-sonnet-5-5";

const MODELS = {
  orchestrator: M,
  architect: M,
  reviewer: M,
  implementer: M,
  tester: M,
  explorer: M,
};

function input(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 4,
    layout: "single",
    repos: [{ name: "app", path: ".", languages: ["typescript"] }],
    models: MODELS,
    ...extra,
  };
}

function parse(extra: Record<string, unknown> = {}) {
  return parseConfigText(JSON.stringify(input(extra)), "factory.config.jsonc");
}

function issuesOf(extra: Record<string, unknown>): readonly string[] {
  try {
    parse(extra);
  } catch (err: unknown) {
    if (err instanceof ConfigError) return err.details;
    throw err;
  }
  throw new Error("expected the config to be rejected");
}

describe("security config", () => {
  test("scenario: existing configs load with unchanged defaults", () => {
    const forgeDefaults: FactoryConfig["forge"] = {
      enabled: false,
      provider: "github",
      auth: "gh-cli",
      remote: "origin",
      draft: true,
      labels: [],
      reviewers: [],
      repos: {},
    };
    const legacy = parse({ security: { sandbox: "off" } });
    expect(legacy.security).toEqual({
      sandbox: "off",
      network: "allow",
      container: { image: "loomwright/toolchains:latest" },
    });
    expect(legacy.forge).toEqual(forgeDefaults);
    const defaults = parse();
    expect(defaults.security).toEqual({
      sandbox: "auto",
      network: "allow",
      container: { image: "loomwright/toolchains:latest" },
    });
    expect(defaults.forge).toEqual(forgeDefaults);
    expect(CONFIG_SCHEMA_VERSION).toBe(5);
    expect(MIGRATIONS.map((m) => [m.from, m.to])).toEqual([
      [1, 2],
      [2, 3],
      [3, 4],
      [4, 5],
    ]);
  });

  test("scenario: off and unknown values", () => {
    expect(parse({ security: { sandbox: "off" } }).security.sandbox).toBe("off");
    for (const sandbox of ["auto", "bubblewrap", "docker", "podman", "macos", "off"]) {
      const parsed = FactoryConfig.safeParse(input({ security: { sandbox } }));
      expect(parsed.success).toBe(true);
      if (parsed.success) expect(String(parsed.data.security.sandbox)).toBe(sandbox);
    }
    const bad = FactoryConfig.safeParse(input({ security: { sandbox: "wsl" } }));
    expect(bad.success).toBe(false);
    if (!bad.success) {
      expect(bad.error.issues).toContainEqual(
        expect.objectContaining({ path: ["security", "sandbox"] }),
      );
    }
    expect(
      issuesOf({ security: { sandbox: "wsl" } }).some((i) => i.startsWith("security.sandbox")),
    ).toBe(true);
  });

  test("scenario: container settings validate", () => {
    expect(String(parse({ security: { sandbox: "podman" } }).security.sandbox)).toBe("podman");
    expect(
      parse({
        security: { sandbox: "docker", container: { image: "registry.example/tools:1" } },
      }).security.container.image,
    ).toBe("registry.example/tools:1");

    for (const image of ["", "   ", "bad image", "\t", "-option"]) {
      const invalid = FactoryConfig.safeParse(input({ security: { container: { image } } }));
      expect(invalid.success).toBe(false);
      if (!invalid.success) {
        expect(invalid.error.issues).toContainEqual(
          expect.objectContaining({ path: ["security", "container", "image"] }),
        );
      }
      expect(
        issuesOf({ security: { container: { image } } }).some((i) =>
          i.startsWith("security.container.image"),
        ),
      ).toBe(true);
    }
  });

  test("accepts every network mode and rejects unknown modes", () => {
    for (const network of ["allow", "install-only", "deny"]) {
      const parsed = FactoryConfig.safeParse(input({ security: { network } }));
      expect(parsed.success).toBe(true);
      if (parsed.success) expect(String(parsed.data.security.network)).toBe(network);
    }
    expect(
      issuesOf({ security: { network: "sometimes" } }).some((i) =>
        i.startsWith("security.network"),
      ),
    ).toBe(true);
  });

  test("rejects unknown security and container keys", () => {
    expect(issuesOf({ security: { extra: true } }).some((i) => i.startsWith("security"))).toBe(
      true,
    );
    expect(
      issuesOf({ security: { container: { extra: true } } }).some((i) =>
        i.startsWith("security.container"),
      ),
    ).toBe(true);
  });
});
