import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setJsonc } from "@loomwright/core/config/jsonc";
import { ExitCode } from "@loomwright/core/exit-codes";
import type { Usage } from "@loomwright/core/runtime/types";
import { newRun, saveRun } from "@loomwright/core/state/run";
import { recordUsage, type UsageEntry } from "@loomwright/core/usage/usage";
import {
  createInitialisedSingleRepoFixture,
  type Fixture,
} from "../../../test/fixtures/workspaces.ts";
import { cli } from "../../../test/helpers.ts";

setDefaultTimeout(60_000);

const ISO = "2026-12-31T10:00:00.000Z";
const MODEL = "test/model";

const usage = (parts: Partial<Usage> = {}): Usage => ({
  input: 0,
  output: 0,
  reasoning: 0,
  cacheRead: 0,
  cacheWrite: 0,
  cost: 0,
  ...parts,
});

const ledgerEntry = (overrides: Partial<UsageEntry> & { usage: Usage }): UsageEntry => ({
  at: ISO,
  sessionId: "s1",
  agent: "architect",
  role: "architect",
  model: MODEL,
  step: "design",
  kind: "step",
  ...overrides,
});

function setTokens(root: string, tokens: Record<string, unknown>): void {
  const file = join(root, "factory.config.jsonc");
  writeFileSync(file, setJsonc(readFileSync(file, "utf8"), ["tokens"], tokens));
}

interface BudgetJson {
  spent: { tokens: number; cost: number };
  cap: { maxTokens?: number; maxCost?: number };
  percent: { tokens?: number; cost?: number };
  warning: boolean;
  pausedReason: string | null;
}

describe("budget visibility in status and usage", () => {
  let fx: Fixture;
  afterEach(() => fx.cleanup());

  test("scenario: status shows spend against cap", async () => {
    fx = await createInitialisedSingleRepoFixture(["init", "--no-graph"]);
    setTokens(fx.root, { budgets: { change: { maxTokens: 1000 }, warnAt: 0.8 } });
    saveRun(fx.root, newRun("h1", "Budgeted", "design"));
    await recordUsage(fx.root, "h1", ledgerEntry({ step: "1.1", usage: usage({ input: 400 }) }));

    const text = await cli(fx.root, "status", "h1");
    expect(text.code).toBe(ExitCode.Ok);
    expect(text.out).toContain("400/1000 tokens (40%)");
    expect(text.out).not.toContain("⚠");
    expect(text.out).not.toContain("paused: budget");

    const json = await cli(fx.root, "status", "h1", "--json");
    const doc = JSON.parse(json.out) as {
      runs: { id: string; budget?: { change: BudgetJson } }[];
    };
    const budget = doc.runs.find((run) => run.id === "h1")?.budget?.change;
    expect(budget?.spent.tokens).toBe(400);
    expect(budget?.cap.maxTokens).toBe(1000);
    expect(budget?.percent.tokens).toBe(40);
    expect(budget?.warning).toBe(false);
    expect(budget?.pausedReason).toBeNull();
  });

  test("scenario: A warned or paused budget is marked", async () => {
    fx = await createInitialisedSingleRepoFixture(["init", "--no-graph"]);
    setTokens(fx.root, { mode: "enforce", budgets: { change: { maxTokens: 1000 }, warnAt: 0.8 } });
    const run = newRun("h1", "Budgeted", "paused");
    run.pausedReason = "budget";
    saveRun(fx.root, run);
    await recordUsage(fx.root, "h1", ledgerEntry({ step: "1.1", usage: usage({ input: 850 }) }));

    const text = await cli(fx.root, "status", "h1");
    expect(text.code).toBe(ExitCode.Ok);
    expect(text.out).toContain("850/1000 tokens (85%)");
    expect(text.out).toContain("⚠");
    expect(text.out).toContain("paused: budget");

    const json = await cli(fx.root, "status", "h1", "--json");
    const doc = JSON.parse(json.out) as {
      runs: { id: string; budget?: { change: BudgetJson } }[];
    };
    const budget = doc.runs.find((r) => r.id === "h1")?.budget?.change;
    expect(budget?.warning).toBe(true);
    expect(budget?.pausedReason).toBe("budget");
  });

  test("scenario: usage JSON carries per-change budgets", async () => {
    fx = await createInitialisedSingleRepoFixture(["init", "--no-graph"]);
    setTokens(fx.root, {
      mode: "enforce",
      budgets: { change: { maxTokens: 1000 }, quick: { maxTokens: 500 }, warnAt: 0.8 },
    });
    const run = newRun("h1", "Budgeted", "paused");
    run.pausedReason = "budget";
    saveRun(fx.root, run);
    await recordUsage(fx.root, "h1", ledgerEntry({ step: "1.1", usage: usage({ input: 850 }) }));
    await recordUsage(
      fx.root,
      "quick-fix",
      ledgerEntry({ step: "quick", kind: "attempt", attempt: 1, usage: usage({ input: 450 }) }),
    );

    const json = await cli(fx.root, "usage", "--json");
    expect(json.code).toBe(ExitCode.Ok);
    const doc = JSON.parse(json.out) as { budgets: Record<string, BudgetJson> };
    expect(doc.budgets.h1).toEqual({
      spent: { tokens: 850, cost: 0 },
      cap: { maxTokens: 1000 },
      percent: { tokens: 85 },
      warning: true,
      pausedReason: "budget",
    });
    expect(doc.budgets["quick-fix"]).toEqual({
      spent: { tokens: 450, cost: 0 },
      cap: { maxTokens: 500 },
      percent: { tokens: 90 },
      warning: true,
      pausedReason: null,
    });

    const text = await cli(fx.root, "usage");
    expect(text.code).toBe(ExitCode.Ok);
    expect(text.out).toContain("budget h1: 850/1000 tokens (85%)");
    expect(text.out).toContain("budget quick-fix: 450/500 tokens (90%)");
    expect(text.out).toContain("⚠");
    expect(text.out).toContain("paused: budget");
  });

  test("scenario: usage keeps a change whose id starts with quick- on the change budget", async () => {
    fx = await createInitialisedSingleRepoFixture(["init", "--no-graph"]);
    setTokens(fx.root, {
      mode: "enforce",
      budgets: { change: { maxTokens: 1000 }, quick: { maxTokens: 500 }, warnAt: 0.8 },
    });
    const id = "quick-add-health-check";
    const run = newRun(id, "Quick health check", "paused");
    run.pausedReason = "budget";
    saveRun(fx.root, run);
    await recordUsage(fx.root, id, ledgerEntry({ step: "1.1", usage: usage({ input: 850 }) }));
    await recordUsage(
      fx.root,
      "quick-fix",
      ledgerEntry({ step: "quick", kind: "attempt", attempt: 1, usage: usage({ input: 450 }) }),
    );

    const json = await cli(fx.root, "usage", "--json");
    expect(json.code).toBe(ExitCode.Ok);
    const doc = JSON.parse(json.out) as { budgets: Record<string, BudgetJson> };
    expect(doc.budgets[id]).toEqual({
      spent: { tokens: 850, cost: 0 },
      cap: { maxTokens: 1000 },
      percent: { tokens: 85 },
      warning: true,
      pausedReason: "budget",
    });
    expect(doc.budgets["quick-fix"]?.cap).toEqual({ maxTokens: 500 });

    const text = await cli(fx.root, "usage");
    expect(text.code).toBe(ExitCode.Ok);
    expect(text.out).toContain("budget quick-add-health-check: 850/1000 tokens (85%)");
    expect(text.out).toContain("paused: budget");
    expect(text.out).toContain("budget quick-fix: 450/500 tokens (90%)");
  });
});
