import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BENCH_CONFIG_FILE,
  DEFAULT_THRESHOLDS,
  defaultBenchDir,
  loadBenchConfig,
  modelForRole,
  parseBenchConfigText,
  pinnedModels,
  resolveBenchDir,
} from "../src/bench/config.ts";
import { ConfigError, PreconditionError } from "../src/errors.ts";

let tmp: string;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "bench-config-"));
});
afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
});

function raw(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 1,
    models: {
      orchestrator: "p/a",
      architect: "p/a",
      reviewer: "p/r",
      implementer: "p/i",
      tester: "p/t",
      explorer: "p/e",
    },
    prices: { "p/a": { input: 3, output: 15 } },
    estimate: {
      baseTokens: 1000,
      tokensPerTask: 500,
      roleShare: { implementer: 0.6, reviewer: 0.4 },
      outputRatio: 0.2,
    },
    suites: { smoke: ["one"] },
    ...over,
  };
}
const text = (over?: Record<string, unknown>) => JSON.stringify(raw(over));

function failure(fn: () => unknown): ConfigError {
  try {
    fn();
  } catch (e) {
    if (e instanceof ConfigError) return e;
    throw e;
  }
  throw new Error("expected ConfigError");
}

describe("parseBenchConfigText", () => {
  test("a valid config parses and fills the threshold defaults", () => {
    const config = parseBenchConfigText(text(), BENCH_CONFIG_FILE);
    expect(config.thresholds).toEqual(DEFAULT_THRESHOLDS);
    expect(config.suites.smoke).toEqual(["one"]);
  });

  test("explicit thresholds override single defaults", () => {
    const config = parseBenchConfigText(text({ thresholds: { tokens: 0.5 } }), BENCH_CONFIG_FILE);
    expect(config.thresholds.tokens).toBe(0.5);
    expect(config.thresholds.costUsd).toBe(0.25);
  });

  test("prices accept shared cacheRead and cacheWrite rates", () => {
    const config = parseBenchConfigText(
      text({
        prices: {
          "p/a": { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
          "p/r": { input: 1, output: 5 },
        },
      }),
      BENCH_CONFIG_FILE,
    );
    expect(config.prices["p/a"]).toEqual({
      input: 3,
      output: 15,
      cacheRead: 0.3,
      cacheWrite: 3.75,
    });
    expect(config.prices["p/r"]).toEqual({ input: 1, output: 5 });
  });

  test("scenario: An invalid model id is rejected", () => {
    const bad = raw();
    bad.models = { ...(bad.models as object), implementer: "nope" };
    const err = failure(() => parseBenchConfigText(JSON.stringify(bad), BENCH_CONFIG_FILE));
    expect(err.exitCode).toBe(3);
    expect(err.message).toContain(BENCH_CONFIG_FILE);
    expect(err.details.some((d) => d.startsWith("models.implementer"))).toBe(true);
  });

  test("a schemaVersion other than 1 is rejected naming the file and 1", () => {
    const err = failure(() => parseBenchConfigText(text({ schemaVersion: 2 }), BENCH_CONFIG_FILE));
    expect(err.message).toContain(BENCH_CONFIG_FILE);
    expect(err.message).toContain("1");
  });

  test("roleShare not summing to 1 is rejected", () => {
    const err = failure(() =>
      parseBenchConfigText(
        text({ estimate: { ...(raw().estimate as object), roleShare: { implementer: 0.5 } } }),
        BENCH_CONFIG_FILE,
      ),
    );
    expect(err.details.join("\n")).toContain("estimate.roleShare");
  });

  test("a ponytail suite is rejected", () => {
    const err = failure(() =>
      parseBenchConfigText(text({ suites: { ponytail: ["x"] } }), BENCH_CONFIG_FILE),
    );
    expect(err.details.join("\n")).toContain("bench ponytail");
  });

  test("unknown top-level keys are rejected", () => {
    failure(() => parseBenchConfigText(text({ extra: 1 }), BENCH_CONFIG_FILE));
  });

  test("invalid JSONC is a ConfigError", () => {
    failure(() => parseBenchConfigText("{ nope", BENCH_CONFIG_FILE));
  });
});

describe("resolveBenchDir", () => {
  test("scenario: No bench directory", () => {
    try {
      resolveBenchDir("missing", tmp);
      throw new Error("expected PreconditionError");
    } catch (e) {
      if (!(e instanceof PreconditionError)) throw e;
      expect(e.exitCode).toBe(4);
      const all = [e.message, ...e.details].join("\n");
      expect(all).toContain("--dir");
      expect(all).toContain("Loomwright checkout");
    }
  });

  test("--dir resolves relative to cwd", () => {
    mkdirSync(join(tmp, "b"));
    expect(resolveBenchDir("b", tmp)).toBe(join(tmp, "b"));
  });

  test("the default points at packages/core/test/bench", () => {
    expect(defaultBenchDir()?.endsWith(join("packages", "core", "test", "bench"))).toBe(true);
  });
});

describe("loadBenchConfig", () => {
  test("hash is sha256 hex and changes with the text", () => {
    writeFileSync(join(tmp, BENCH_CONFIG_FILE), text());
    const a = loadBenchConfig(tmp);
    expect(a.hash).toMatch(/^[0-9a-f]{64}$/);
    writeFileSync(join(tmp, BENCH_CONFIG_FILE), `${text()}\n`);
    expect(loadBenchConfig(tmp).hash).not.toBe(a.hash);
  });

  test("a missing file is a ConfigError", () => {
    failure(() => loadBenchConfig(tmp));
  });
});

describe("models", () => {
  test("modelForRole prefers roles, then the flat field, contractReviewer falls back to reviewer", () => {
    const config = parseBenchConfigText(
      text({
        models: { ...(raw().models as object), roles: { tester: "p/override" } },
      }),
      BENCH_CONFIG_FILE,
    );
    expect(modelForRole(config, "tester")).toBe("p/override");
    expect(modelForRole(config, "implementer")).toBe("p/i");
    expect(modelForRole(config, "contractReviewer")).toBe("p/r");
    expect(Object.keys(pinnedModels(config))).toHaveLength(7);
  });
});
