import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readEvents } from "@loomwright/core/events/reader";
import { ExitCode } from "@loomwright/core/exit-codes";
import { loadRun, newRun, saveRun } from "@loomwright/core/state/run";
import { recordUsage } from "@loomwright/core/usage/usage";
import { factoryScript } from "../../../test/fixtures/factory-script.ts";
import { ScriptedRuntime } from "../../../test/fixtures/scripted-runtime.ts";
import {
  createInitialisedSingleRepoFixture,
  type Fixture,
  fixtureGit,
} from "../../../test/fixtures/workspaces.ts";
import { cliWith } from "../../../test/helpers.ts";
import { ID, SINGLE_TASKS } from "./pipeline-shared.ts";

setDefaultTimeout(60_000);

const team = () =>
  new ScriptedRuntime(
    factoryScript({ changeId: ID, summary: "Math helpers", repos: ["app"], tasks: SINGLE_TASKS }),
  );

describe("budget CLI flags and exit codes", () => {
  let fx: Fixture;
  beforeEach(async () => {
    fx = await createInitialisedSingleRepoFixture(["init"]);
  });
  afterEach(() => fx.cleanup());

  /** Replaces the rendered `tokens` block and commits it so the AI repo stays clean. */
  async function setTokens(tokens: Record<string, unknown>): Promise<void> {
    const file = join(fx.root, "factory.config.jsonc");
    const text = readFileSync(file, "utf8");
    const key = text.indexOf('"tokens": {');
    if (key < 0) throw new Error("fixture config has no tokens block");
    const open = text.indexOf("{", key);
    let depth = 0;
    let end = -1;
    for (let i = open; i < text.length; i++) {
      if (text[i] === "{") depth++;
      else if (text[i] === "}") {
        depth--;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    if (end < 0) throw new Error("fixture config has an unbalanced tokens block");
    writeFileSync(
      file,
      `${text.slice(0, key)}"tokens": ${JSON.stringify(tokens, null, 2)}${text.slice(end + 1)}`,
    );
    await fixtureGit(fx.root, "commit", "-q", "-am", "chore: configure tokens");
  }

  /** Seeds a paused budget run whose ledger spend exceeds the configured change cost cap. */
  async function seedCostPause(maxCost: number): Promise<void> {
    await setTokens({ mode: "enforce", budgets: { change: { maxCost } } });
    const seeded = newRun("h1", "Budgeted", "paused");
    seeded.pausedReason = "budget";
    saveRun(fx.root, seeded);
    await recordUsage(fx.root, "h1", {
      at: "2026-11-17T10:00:00.000Z",
      sessionId: "s1",
      agent: "architect",
      role: "architect",
      model: "test/model",
      step: "design",
      kind: "step",
      usage: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, cost: 1.2 },
    });
  }

  test("scenario: Invalid budget flags exit 2; scenario: Invalid --max-cost is rejected; scenario: Invalid raise value is a usage error", async () => {
    const runtime = team();
    for (const cost of ["0", "abc"]) {
      const run = await cliWith(runtime, fx.root, "run", "x", "--max-cost", cost);
      expect(run.code).toBe(ExitCode.Usage);
      expect(run.err).toContain("--max-cost");
    }
    const quick = await cliWith(runtime, fx.root, "quick", "x", "--max-cost", "abc");
    expect(quick.code).toBe(ExitCode.Usage);
    expect(quick.err).toContain("--max-cost");
    const resume = await cliWith(runtime, fx.root, "resume", "h1", "--raise-budget", "budget");
    expect(resume.code).toBe(ExitCode.Usage);
    expect(resume.err).toContain("--raise-budget");
    expect(resume.err).toContain("tokens");
    expect(resume.err).toContain("cost");
    expect(runtime.calls).toHaveLength(0);
  });

  test("scenario: Resume refusal exits 4", async () => {
    await seedCostPause(1);
    const runtime = team();
    const res = await cliWith(runtime, fx.root, "resume", "h1");
    expect(res.code).toBe(ExitCode.Precondition);
    expect(res.err).toContain("tokens.budgets.change.maxCost");
    expect(res.err).toContain("--raise-budget");
    expect(runtime.calls).toHaveLength(0);
    const run = loadRun(fx.root, "h1");
    expect(run?.phase).toBe("paused");
    expect(run?.pausedReason).toBe("budget");
  });

  test("scenario: Raising the wrong limit still refuses", async () => {
    await seedCostPause(1);
    const runtime = team();
    const res = await cliWith(runtime, fx.root, "resume", "h1", "--raise-budget", "tokens");
    expect(res.code).toBe(ExitCode.Precondition);
    expect(res.err).toContain("tokens.budgets.change.maxCost");
    expect(res.err).toContain("--raise-budget");
    expect(runtime.calls).toHaveLength(0);
    expect(loadRun(fx.root, "h1")?.budgetOverride).toBeUndefined();
  });

  test("scenario: run --max-cost enforces a cap in a report workspace", async () => {
    await setTokens({ mode: "report" });
    const res = await cliWith(team(), fx.root, "run", "Add math helpers", "--max-cost", "0.01");
    expect(res.code).toBe(ExitCode.Paused);
    expect(res.out).toContain(`.factory/reports/${ID}-paused.md`);
    expect(res.out).toContain(`loomwright resume ${ID} --raise-budget cost`);
    const run = loadRun(fx.root, ID);
    expect(run?.budgetOverride?.maxCost).toBe(0.01);
    expect(run?.phase).toBe("paused");
    expect(run?.pausedReason).toBe("budget");
  });

  test("scenario: Raising the cost cap resumes a cost pause", async () => {
    await setTokens({ mode: "enforce", budgets: { change: { maxCost: 0.005 } } });
    const paused = await cliWith(team(), fx.root, "run", "Add math helpers");
    expect(paused.code).toBe(ExitCode.Paused);
    expect(loadRun(fx.root, ID)?.pausedReason).toBe("budget");

    const configFile = join(fx.root, "factory.config.jsonc");
    const configBefore = readFileSync(configFile, "utf8");
    const resumed = await cliWith(team(), fx.root, "resume", ID, "--raise-budget", "cost");
    expect(resumed.code).toBe(ExitCode.Ok);
    const run = loadRun(fx.root, ID);
    expect(run?.phase).toBe("awaiting-approval");
    expect(run?.budgetOverride).toMatchObject({ raiseCost: true });
    const raised = readEvents(fx.root, ID).events.filter((event) => event.type === "budget.raised");
    expect(raised).toHaveLength(1);
    expect(raised[0]?.data).toMatchObject({ limit: "cost", previousCap: 0.005 });
    expect(readFileSync(configFile, "utf8")).toBe(configBefore);
  });

  test("scenario: Budget pause exits 6 — approve", async () => {
    await setTokens({ mode: "enforce", budgets: { task: { maxTokens: 100 } } });
    const run = await cliWith(team(), fx.root, "run", "Add math helpers");
    expect(run.code).toBe(ExitCode.Ok);
    const approve = await cliWith(team(), fx.root, "approve", ID);
    expect(approve.code).toBe(ExitCode.Paused);
    const paused = loadRun(fx.root, ID);
    expect(paused?.phase).toBe("paused");
    expect(paused?.pausedReason).toBe("budget");
  });

  test("scenario: Budget pause exits 6 — resume", async () => {
    await setTokens({ mode: "enforce", budgets: { task: { maxTokens: 100 } } });
    const run = await cliWith(team(), fx.root, "run", "Add math helpers");
    expect(run.code).toBe(ExitCode.Ok);
    const approve = await cliWith(team(), fx.root, "approve", ID, "--no-continue");
    expect(approve.code).toBe(ExitCode.Ok);
    const resume = await cliWith(team(), fx.root, "resume", ID);
    expect(resume.code).toBe(ExitCode.Paused);
    const paused = loadRun(fx.root, ID);
    expect(paused?.phase).toBe("paused");
    expect(paused?.pausedReason).toBe("budget");
  });
});
