import { describe, expect, test } from "bun:test";
import { parseJsonc } from "../src/config/jsonc.ts";
import { parseConfigText } from "../src/config/load.ts";
import { renderInitialConfig } from "../src/config/render.ts";
import { CONFIG_SCHEMA_VERSION, FactoryConfig } from "../src/config/schema.ts";
import type { Detection } from "../src/detect/workspace.ts";
import { ConfigError } from "../src/errors.ts";
import { MIGRATIONS, migrateConfigText } from "../src/migrations/index.ts";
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

function input(
  schemaVersion: number,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    schemaVersion,
    layout: "single",
    repos: [{ name: "app", path: ".", languages: ["typescript"] }],
    models: MODELS,
    ...extra,
  };
}

function load(extra: Record<string, unknown> = {}): FactoryConfig {
  return parseConfigText(
    JSON.stringify(input(CONFIG_SCHEMA_VERSION, extra)),
    "factory.config.jsonc",
  );
}

function issuesOf(extra: Record<string, unknown>): readonly string[] {
  try {
    load(extra);
  } catch (err: unknown) {
    if (err instanceof ConfigError) return err.details;
    throw err;
  }
  throw new Error("expected the config to be rejected");
}

const detection: Detection = {
  layout: "single",
  repos: [{ name: "app", path: ".", role: "code", languages: ["typescript"], initialized: true }],
  contracts: [],
  instructions: { workspace: [], repos: {} },
  e2e: [],
  tasks: [],
  notes: [],
};

describe("runtime config", () => {
  test("an existing config loads with the opencode default", () => {
    for (const version of [3, 4]) {
      const cfg = parseConfigText(JSON.stringify(input(version)), "factory.config.jsonc");
      expect(cfg.runtime).toEqual({ kind: "opencode", turnTimeoutMinutes: 60 });
    }
    const custom = load({ runtime: { turnTimeoutMinutes: 15 } });
    expect(custom.runtime).toEqual({ kind: "opencode", turnTimeoutMinutes: 15 });

    expect(CONFIG_SCHEMA_VERSION).toBe(5);
    expect(MIGRATIONS.map((m) => [m.from, m.to])).toEqual([
      [1, 2],
      [2, 3],
      [3, 4],
      [4, 5],
    ]);
  });

  test("scenario: A v4 config migrates to v5", () => {
    const v4 = JSON.stringify(
      input(4, { tokens: { mode: "report", contextPackMaxTokens: 4000 } }),
      null,
      2,
    );
    const migrated = migrateConfigText(v4);
    expect(migrated.from).toBe(4);
    expect(migrated.to).toBe(5);
    expect(migrated.applied).toEqual(["004-token-budgets"]);
    const raw = parseJsonc(migrated.text).value as {
      schemaVersion: number;
      tokens: { mode?: string; contextPackMaxTokens?: number; budgets?: { warnAt?: number } };
    };
    expect(raw.schemaVersion).toBe(5);
    expect(raw.tokens).toMatchObject({
      mode: "report",
      contextPackMaxTokens: 4000,
      budgets: { warnAt: 0.8 },
    });
    const config = parseConfigText(migrated.text, "factory.config.jsonc");
    expect(config.tokens.mode).toBe("report");
    expect(config.tokens.budgets).toEqual({ warnAt: 0.8 });
    expect(config.tokens.prices).toEqual({});

    // A config without a tokens block gets the budgets defaults too.
    const noTokens = migrateConfigText(JSON.stringify(input(4), null, 2));
    const parsed = parseConfigText(noTokens.text, "factory.config.jsonc");
    expect(parsed.schemaVersion).toBe(5);
    expect(parsed.tokens.mode).toBe("report");
    expect(parsed.tokens.budgets).toEqual({ warnAt: 0.8 });
  });

  test("a v4 config migration keeps custom tokens values and comments", () => {
    const v4 = `// keep this comment
{
  "schemaVersion": 4,
  "tokens": {
    "mode": "report",
    "budgets": { "change": { "maxTokens": 1000 }, "warnAt": 0.5 }
  }
}
`;
    const migrated = migrateConfigText(v4);
    expect(migrated.text).toContain("// keep this comment");
    const raw = parseJsonc(migrated.text).value as {
      schemaVersion: number;
      tokens: { budgets: { change?: { maxTokens?: number }; warnAt?: number } };
    };
    expect(raw.schemaVersion).toBe(5);
    expect(raw.tokens.budgets).toEqual({ change: { maxTokens: 1000 }, warnAt: 0.5 });
  });

  test("rendered config and schema expose the key", () => {
    const text = renderInitialConfig(detection);
    expect(text).toContain('"runtime": { "kind": "opencode", "turnTimeoutMinutes": 60 }');

    const raw =
      renderWorkspace(FactoryConfig.parse(input(4))).find(
        (f) => f.path === ".opencode/schemas/factory.config.schema.json",
      )?.content ?? "";
    const schema: unknown = JSON.parse(raw);
    expect(schema).toMatchObject({
      properties: {
        runtime: {
          properties: {
            kind: { type: "string", enum: ["opencode"], default: "opencode" },
          },
        },
      },
    });
  });

  test("an unknown kind is rejected", () => {
    const parsed = FactoryConfig.safeParse(input(4, { runtime: { kind: "unknown-runtime" } }));
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.issues).toContainEqual(
        expect.objectContaining({ path: ["runtime", "kind"] }),
      );
    }
    expect(
      issuesOf({ runtime: { kind: "unknown-runtime" } }).some((i) => i.startsWith("runtime.kind")),
    ).toBe(true);
  });
});
