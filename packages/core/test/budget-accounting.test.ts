import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Accounting, accountUsage, runBudgetStatus } from "../src/budget/accounting.ts";
import { resolveCaps } from "../src/budget/enforce.ts";
import { FactoryConfig } from "../src/config/schema.ts";
import type { Usage } from "../src/runtime/types.ts";
import { newRun, RunState, saveRun, TaskState } from "../src/state/run.ts";
import { recordUsage, type UsageEntry } from "../src/usage/usage.ts";

const usage = (parts: Partial<Usage> = {}): Usage => ({
  input: 0,
  output: 0,
  reasoning: 0,
  cacheRead: 0,
  cacheWrite: 0,
  cost: 0,
  ...parts,
});

const entry = (overrides: Partial<UsageEntry> & { usage: Usage }): UsageEntry => ({
  at: "2026-12-31T10:00:00Z",
  sessionId: "s1",
  agent: "implementer",
  model: "anthropic/claude-sonnet-5-5",
  step: "1.1",
  kind: "attempt",
  ...overrides,
});

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "loomwright-budget-accounting-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("token budget accounting", () => {
  test("scenario: Totals by task and role", async () => {
    await recordUsage(
      dir,
      "c",
      entry({
        role: "implementer",
        step: "1.1",
        usage: usage({ input: 100, output: 20, cost: 0.1 }),
      }),
    );
    await recordUsage(
      dir,
      "c",
      entry({
        role: "implementer",
        step: "1.1",
        usage: usage({ input: 200, output: 40, cost: 0.2 }),
      }),
    );
    await recordUsage(
      dir,
      "c",
      entry({
        agent: "architect",
        role: "architect",
        step: "design",
        kind: "step",
        usage: usage({ input: 500, output: 50, cost: 0.5 }),
      }),
    );

    const accounting = accountUsage(dir, "c");
    expect(accounting.change.tokens).toBe(910);
    expect(accounting.change.cost).toBeCloseTo(0.8, 12);
    expect(accounting.byTask["1.1"]?.tokens).toBe(360);
    expect(accounting.byTask["1.1"]?.cost).toBeCloseTo(0.3, 12);
    expect(accounting.byTask.design?.tokens).toBe(550);
    expect(accounting.byTask.design?.cost).toBeCloseTo(0.5, 12);
    expect(accounting.byRole.implementer?.tokens).toBe(360);
    expect(accounting.byRole.implementer?.cost).toBeCloseTo(0.3, 12);
    expect(accounting.byRole.architect?.tokens).toBe(550);
    expect(accounting.byRole.architect?.cost).toBeCloseTo(0.5, 12);
    expect(accounting.unpriced).toEqual([]);
  });

  test("scenario: A simulated crash reconstructs the same totals", async () => {
    await recordUsage(
      dir,
      "c",
      entry({
        role: "implementer",
        step: "1.1",
        usage: usage({ input: 1000, output: 200, cost: 0.4 }),
      }),
    );
    await recordUsage(
      dir,
      "c",
      entry({
        agent: "architect",
        role: "architect",
        step: "design",
        kind: "step",
        usage: usage({ input: 3000, output: 500, cost: 1.2 }),
      }),
    );

    const before: Accounting = accountUsage(dir, "c");
    // Discard the component and reconstruct from the ledger on disk.
    const after: Accounting = accountUsage(dir, "c");
    expect(after.change).toEqual(before.change);
    expect(after.byTask).toEqual(before.byTask);
    expect(after.byRole).toEqual(before.byRole);
  });

  test("scenario: Legacy entries without a role still count", async () => {
    await recordUsage(
      dir,
      "c",
      entry({
        agent: "implementer-backend",
        step: "1.1",
        usage: usage({ input: 400, output: 100, cost: 0.25 }),
      }),
    );

    const accounting = accountUsage(dir, "c");
    expect(accounting.change.tokens).toBe(500);
    expect(accounting.change.cost).toBeCloseTo(0.25, 12);
    expect(accounting.byTask["1.1"]?.tokens).toBe(500);
    expect(accounting.byRole["implementer-backend"]?.tokens).toBe(500);
    expect(accounting.byRole["implementer-backend"]?.cost).toBeCloseTo(0.25, 12);
    expect(accounting.byRole.implementer).toBeUndefined();
  });

  test("scenario: Reported cost wins", async () => {
    await recordUsage(
      dir,
      "c",
      entry({
        role: "implementer",
        model: "anthropic/claude-sonnet-5-5",
        usage: usage({ input: 1_000_000, output: 1_000_000, cost: 0.42 }),
      }),
    );

    const accounting = accountUsage(dir, "c");
    expect(accounting.change.cost).toBeCloseTo(0.42, 12);
    expect(accounting.change.cost).not.toBeCloseTo(18, 6);
    expect(accounting.unpriced).toEqual([]);
  });

  test("scenario: Priced model with cache and reasoning", async () => {
    await recordUsage(
      dir,
      "c",
      entry({
        role: "implementer",
        model: "vendor/priced-1",
        usage: usage({
          input: 1000,
          output: 100,
          reasoning: 50,
          cacheRead: 2000,
          cacheWrite: 500,
        }),
      }),
    );

    const prices = {
      "vendor/priced-1": { input: 1, output: 2, cacheRead: 0.5, cacheWrite: 0.25 },
    };
    const accounting = accountUsage(dir, "c", prices);
    expect(accounting.change.tokens).toBe(3650);
    expect(accounting.change.cost).toBeCloseTo(
      (1000 * 1 + 2000 * 0.5 + 500 * 0.25 + (100 + 50) * 2) / 1e6,
      12,
    );
    expect(accounting.unpriced).toEqual([]);
  });

  test("scenario: Unknown model is tokens-only", async () => {
    await recordUsage(
      dir,
      "c",
      entry({
        role: "implementer",
        model: "vendor/unknown-1",
        usage: usage({ input: 700, output: 300 }),
      }),
    );

    const accounting = accountUsage(dir, "c");
    expect(accounting.change.tokens).toBe(1000);
    expect(accounting.change.cost).toBe(0);
    expect(accounting.unpriced).toEqual(["vendor/unknown-1"]);
  });

  test("archived change accounting falls back to the committed usage snapshot", () => {
    const snapshot = join(dir, "factory-records", "usage", "c.json");
    mkdirSync(join(dir, "factory-records", "usage"), { recursive: true });
    writeFileSync(
      snapshot,
      JSON.stringify({
        version: 1,
        changeId: "c",
        entries: [
          entry({
            role: "implementer",
            step: "1.1",
            usage: usage({ input: 850, cost: 0.85 }),
          }),
        ],
      }),
    );

    const accounting = accountUsage(dir, "c");
    expect(accounting.change.tokens).toBe(850);
    expect(accounting.change.cost).toBeCloseTo(0.85, 12);
    expect(accounting.byTask["1.1"]?.tokens).toBe(850);

    const status = runBudgetStatus(dir, "c", {
      tokens: { budgets: { change: { maxTokens: 1000 }, warnAt: 0.8 }, prices: {} },
    });
    expect(status.change.spent.tokens).toBe(850);
    expect(status.change.warning).toBe(true);
  });

  test("scenario: A task cap affects only that task's spend figure", async () => {
    const run = newRun("c", "Budgeted", "implementing");
    run.tasks = [
      TaskState.parse({
        id: "1.1",
        title: "Task one",
        repo: "app",
        deps: [],
        touches: ["**"],
        status: "running",
      }),
    ];
    saveRun(dir, run);
    const steps = ["1.1", "intake", "design", "explore:app", "review:app", "context-packs"];
    for (const step of steps) {
      await recordUsage(dir, "c", entry({ step, usage: usage({ input: 500 }) }));
    }

    const status = runBudgetStatus(dir, "c", {
      tokens: {
        budgets: { change: { maxTokens: 4000 }, task: { maxTokens: 600 }, warnAt: 0.8 },
        prices: {},
      },
    });
    expect(Object.keys(status.tasks)).toEqual(["1.1"]);
    expect(status.tasks["1.1"]).toMatchObject({
      spent: { tokens: 500 },
      cap: { maxTokens: 600 },
      percent: { tokens: 83 },
      warning: true,
    });
    expect(status.change.spent.tokens).toBe(3000);
  });

  test("configured token prices apply when prices are omitted", async () => {
    writeFileSync(
      join(dir, "factory.config.jsonc"),
      JSON.stringify({
        schemaVersion: 5,
        layout: "single",
        repos: [{ name: "app", path: ".", languages: [] }],
        models: {
          orchestrator: "vendor/custom-1",
          architect: "vendor/custom-1",
          reviewer: "vendor/custom-1",
          implementer: "vendor/custom-1",
          tester: "vendor/custom-1",
          explorer: "vendor/custom-1",
        },
        tokens: { prices: { "vendor/custom-1": { input: 2, output: 4 } } },
      }),
    );
    await recordUsage(
      dir,
      "c",
      entry({
        role: "implementer",
        model: "vendor/custom-1",
        usage: usage({ input: 1_000_000, output: 1_000_000 }),
      }),
    );

    const accounting = accountUsage(dir, "c");
    expect(accounting.change.cost).toBeCloseTo(6, 10);
    expect(accounting.unpriced).toEqual([]);
  });

  test("scenario: Budget visibility in status, usage, JSON and TUI matches enforced change caps", async () => {
    await recordUsage(
      dir,
      "c",
      entry({ role: "implementer", usage: usage({ input: 400, cost: 0.4 }) }),
    );
    const model = "anthropic/claude-sonnet-5-5";
    const config = FactoryConfig.parse({
      schemaVersion: 5,
      layout: "single",
      repos: [{ name: "app", path: ".", languages: [] }],
      models: {
        orchestrator: model,
        architect: model,
        reviewer: model,
        implementer: model,
        tester: model,
        explorer: model,
      },
      tokens: {
        mode: "enforce",
        budgets: { change: { maxTokens: 1000, maxCost: 2 }, warnAt: 0.8 },
      },
    });
    const base = newRun("c", "Budgeted", "implementing");
    const overrides = [
      undefined,
      { maxCost: 0.5, raiseTokens: false, raiseCost: false },
      { raiseTokens: true, raiseCost: false },
      { raiseTokens: false, raiseCost: true },
      { maxCost: 0.5, raiseTokens: true, raiseCost: true },
    ];
    for (const budgetOverride of overrides) {
      const run = RunState.parse({
        ...base,
        ...(budgetOverride === undefined ? {} : { budgetOverride }),
      });
      const status = runBudgetStatus(dir, "c", config, run);
      expect(status.change.cap).toEqual(resolveCaps(config, run).change ?? {});
    }
  });
});
