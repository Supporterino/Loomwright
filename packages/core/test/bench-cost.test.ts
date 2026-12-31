import { describe, expect, test } from "bun:test";
import { BenchConfig } from "../src/bench/config.ts";
import { actualCost, estimateCost, formatEstimate, priceUsage } from "../src/bench/cost.ts";
import type { Usage } from "../src/runtime/types.ts";

function config(over: Record<string, unknown> = {}): BenchConfig {
  return BenchConfig.parse({
    schemaVersion: 1,
    models: {
      orchestrator: "p/a",
      architect: "p/a",
      reviewer: "p/r",
      implementer: "p/i",
      tester: "p/t",
      explorer: "p/e",
    },
    prices: { "p/i": { input: 3, output: 15 } },
    estimate: {
      baseTokens: 100000,
      tokensPerTask: 50000,
      roleShare: { implementer: 1 },
      outputRatio: 0.1,
    },
    suites: { smoke: ["one"] },
    ...over,
  });
}

const usage = (over: Partial<Usage>): Usage => ({
  input: 0,
  output: 0,
  reasoning: 0,
  cacheRead: 0,
  cacheWrite: 0,
  cost: 0,
  ...over,
});

describe("estimateCost", () => {
  test("a known estimate", () => {
    const e = estimateCost(config(), [{ expectedTasks: 2 }], 2);
    expect(e.runs).toBe(2);
    expect(e.tokens).toBe(400000);
    // The approved spec says 1.62 USD, but its own formula (360000 × 3 + 40000 × 15) / 1e6 is 1.68.
    expect(e.usd).toBeCloseTo((360000 * 3 + 40000 * 15) / 1e6, 10);
    expect(e.usd).toBeCloseTo(1.68, 10);
    expect(e.unpriced).toEqual([]);
  });

  test("roleShare splits tokens across roles in ROLES order", () => {
    const cfg = config({
      prices: { "p/i": { input: 3, output: 15 }, "p/r": { input: 1, output: 5 } },
      estimate: {
        baseTokens: 100000,
        tokensPerTask: 50000,
        roleShare: { reviewer: 0.25, implementer: 0.75 },
        outputRatio: 0,
      },
    });
    const e = estimateCost(cfg, [{ expectedTasks: 2 }], 1);
    expect(e.byRole.map((r) => r.role)).toEqual(["reviewer", "implementer"]);
    const reviewer = e.byRole.find((r) => r.role === "reviewer");
    const implementer = e.byRole.find((r) => r.role === "implementer");
    expect(reviewer?.tokens).toBe(50000);
    expect(reviewer?.usd).toBeCloseTo(0.05, 10);
    expect(implementer?.tokens).toBe(150000);
    expect(implementer?.usd).toBeCloseTo(0.45, 10);
    expect(e.usd).toBeCloseTo(0.5, 10);
  });

  test("estimateCost uses built-in prices for default models", () => {
    const cfg = config({
      models: {
        orchestrator: "anthropic/claude-sonnet-5-5",
        architect: "anthropic/claude-sonnet-5-5",
        reviewer: "anthropic/claude-sonnet-5-5",
        implementer: "anthropic/claude-sonnet-5-5",
        tester: "anthropic/claude-sonnet-5-5",
        explorer: "anthropic/claude-sonnet-5-5",
      },
      prices: {},
      estimate: {
        baseTokens: 100000,
        tokensPerTask: 50000,
        roleShare: { implementer: 1 },
        outputRatio: 0.1,
      },
    });
    const e = estimateCost(cfg, [{ expectedTasks: 2 }], 1);
    // scenario: Default models are priced
    expect(e.unpriced).toEqual([]);
    expect(e.unpricedPinned).toEqual([]);
    expect(e.usd).toBeCloseTo((180000 * 3 + 20000 * 15) / 1e6, 10);
  });

  test("an unpriced model is named", () => {
    const cfg = config({
      estimate: {
        baseTokens: 100000,
        tokensPerTask: 50000,
        roleShare: { implementer: 0.5, reviewer: 0.5 },
        outputRatio: 0.1,
      },
    });
    const e = estimateCost(cfg, [{ expectedTasks: 2 }], 1);
    expect(e.unpriced).toEqual(["p/r"]);
    expect(e.byRole.find((r) => r.role === "reviewer")?.usd).toBeNull();
    const implementer = e.byRole.find((r) => r.role === "implementer");
    expect(implementer?.usd).not.toBeNull();
    expect(e.usd).toBeCloseTo(implementer?.usd ?? Number.NaN, 10);
    const text = formatEstimate(e).join("\n");
    expect(text).toContain("p/r");
    expect(text).toContain("unpriced");
  });

  test("unpricedPinned covers roles without a share, contractReviewer and per-repo models", () => {
    const cfg = config({
      models: {
        orchestrator: "p/i",
        architect: "p/i",
        reviewer: "p/i",
        contractReviewer: "p/c",
        implementer: "p/i",
        tester: "p/i",
        explorer: "p/i",
        repos: { app: { implementer: "p/repo" } },
      },
    });
    const e = estimateCost(cfg, [{ expectedTasks: 1 }], 1);
    expect(e.unpriced).toEqual([]);
    expect(e.unpricedPinned).toEqual(["p/c", "p/repo"]);
    // scenario: an unpriced model is named
    expect(formatEstimate(e).join("\n")).toContain(
      "unpriced models (not in the total): p/c, p/repo",
    );
  });

  test("unpricedPinned is empty when every pinned model is priced", () => {
    const cfg = config({
      models: {
        orchestrator: "p/i",
        architect: "p/i",
        reviewer: "p/i",
        implementer: "p/i",
        tester: "p/i",
        explorer: "p/i",
      },
    });
    expect(estimateCost(cfg, [{ expectedTasks: 1 }], 1).unpricedPinned).toEqual([]);
  });

  test("totals sum over tasks and repeats", () => {
    const e = estimateCost(config(), [{ expectedTasks: 1 }, { expectedTasks: 3 }], 3);
    // (100000 + 50000) + (100000 + 150000) = 400000 per repeat
    expect(e.runs).toBe(6);
    expect(e.tokens).toBe(1_200_000);
    expect(e.byRole[0]?.tokens).toBe(1_200_000);
  });
});

describe("actualCost", () => {
  test("reported cost wins", () => {
    const byModel = { "p/i": usage({ input: 1_000_000, cost: 0.42 }) };
    expect(actualCost(byModel, { "p/i": { input: 3, output: 15 } })).toEqual({
      costUsd: 0.42,
      costSource: "reported",
    });
  });

  test("priced fallback uses built-in prices for default models", () => {
    const byModel = { "anthropic/claude-haiku-5-5": usage({ input: 1_000_000 }) };
    const r = actualCost(byModel, {});
    // scenario: Default models are priced
    expect(r.costUsd).toBeCloseTo(1, 10);
    expect(r.costSource).toBe("priced");
  });

  test("configured override wins over the built-in price", () => {
    const byModel = { "anthropic/claude-sonnet-5-5": usage({ input: 1_000_000 }) };
    const r = actualCost(byModel, { "anthropic/claude-sonnet-5-5": { input: 1, output: 2 } });
    // scenario: A config override wins
    expect(r.costUsd).toBeCloseTo(1, 10);
    expect(r.costSource).toBe("priced");
  });

  test("priced fallback", () => {
    const byModel = { "p/i": usage({ input: 1_000_000, output: 100_000 }) };
    const r = actualCost(byModel, { "p/i": { input: 3, output: 15 } });
    expect(r.costUsd).toBeCloseTo(4.5, 10);
    expect(r.costSource).toBe("priced");
  });

  test("an unpriced model marks the source and the priced part is summed", () => {
    const byModel = {
      "p/i": usage({ input: 1_000_000 }),
      "p/x": usage({ input: 500 }),
    };
    const r = actualCost(byModel, { "p/i": { input: 3, output: 15 } });
    expect(r.costUsd).toBeCloseTo(3, 10);
    expect(r.costSource).toBe("unpriced");
  });

  test("an empty map is priced at zero", () => {
    expect(actualCost({}, {})).toEqual({ costUsd: 0, costSource: "priced" });
  });

  test("cache tokens bill as input and reasoning as output", () => {
    const u = usage({
      input: 1,
      cacheRead: 1_000_000,
      cacheWrite: 1_000_000,
      reasoning: 1_000_000,
    });
    expect(priceUsage(u, { input: 3, output: 15 })).toBeCloseTo(6 + 15 + 3 / 1e6, 10);
  });

  test("cache rates apply when set and model variants use the base price", () => {
    const u = usage({
      input: 1000,
      output: 100,
      reasoning: 50,
      cacheRead: 2000,
      cacheWrite: 500,
    });
    expect(priceUsage(u, { input: 1, output: 2, cacheRead: 0.5, cacheWrite: 0.25 })).toBeCloseTo(
      (1000 * 1 + 2000 * 0.5 + 500 * 0.25 + 150 * 2) / 1e6,
      12,
    );
    const r = actualCost(
      { "p/i#fast": usage({ input: 1_000_000 }) },
      { "p/i": { input: 3, output: 15 } },
    );
    expect(r.costSource).toBe("priced");
    expect(r.costUsd).toBeCloseTo(3, 10);
  });
});
