import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ResultDocument } from "@loomwright/core/bench/result";
import { ExitCode } from "@loomwright/core/exit-codes";
import { readFactoryEnv } from "@loomwright/core/legacy-names";
import type { AgentRuntime } from "@loomwright/core/runtime/types";
import { factoryScript, type ScriptedTask } from "../../../test/fixtures/factory-script.ts";
import {
  type Script,
  ScriptedRuntime,
  USAGE_PER_TURN,
} from "../../../test/fixtures/scripted-runtime.ts";
import {
  createInitialisedSingleRepoFixture,
  createSingleRepoFixture,
  type Fixture,
  writeFiles,
} from "../../../test/fixtures/workspaces.ts";
import { gitOut } from "../../../test/helpers.ts";
import { runCli } from "../src/main.ts";

// Throwaway workspaces run real git and OpenSpec; the full pipeline takes several seconds.
setDefaultTimeout(60_000);

const NO_STRESS = readFactoryEnv(process.env, "STRESS") !== "1";
const TASK = "ts-paginate-fix";
const CHANGE = "add-x";

let fx: Fixture;
let tmp: string;
let savedTmpdir: string | undefined;
beforeEach(async () => {
  fx = await createSingleRepoFixture();
  tmp = mkdtempSync(join(tmpdir(), "bench-run-test-"));
  savedTmpdir = process.env.TMPDIR;
});
afterEach(() => {
  if (savedTmpdir === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = savedTmpdir;
  fx.cleanup();
  rmSync(tmp, { recursive: true, force: true });
});

interface BenchOptions {
  readonly implementer?: string;
  readonly prices?: Record<string, { input: number; output: number }>;
  readonly estimate?: { baseTokens: number; tokensPerTask: number };
  readonly requires?: string[];
  readonly timeoutSeconds?: number;
}

/** A bench dir with one tiny `ts-paginate-fix` task; the shipped catalogue is not used. */
function makeBench(opts: BenchOptions = {}): string {
  const dir = join(tmp, "bench");
  const model = "x/bench-model";
  const price = { input: 1, output: 1 };
  const estimate = opts.estimate ?? { baseTokens: 1000, tokensPerTask: 1000 };
  writeFiles(dir, {
    "bench.config.jsonc": JSON.stringify({
      schemaVersion: 1,
      models: {
        orchestrator: model,
        architect: model,
        reviewer: model,
        implementer: opts.implementer ?? model,
        tester: model,
        explorer: model,
      },
      prices: opts.prices ?? { [model]: price },
      estimate: { ...estimate, roleShare: { implementer: 1 }, outputRatio: 0.5 },
      suites: { golden: [TASK] },
    }),
    [`tasks/${TASK}/task.json`]: JSON.stringify({
      schemaVersion: 1,
      id: TASK,
      fixture: "single-ts",
      request: "Add src/x.ts",
      difficulty: "easy",
      repos: ["app"],
      expectedTasks: 1,
      timeoutSeconds: opts.timeoutSeconds ?? 600,
      acceptTimeoutSeconds: 30,
      requires: opts.requires ?? [],
    }),
    [`tasks/${TASK}/accept/run.sh`]: "test -f src/x.ts\n",
    [`tasks/${TASK}/accept/files/bench-payload.md.txt`]: "payload\n",
  });
  return dir;
}

const tasks: ScriptedTask[] = [
  {
    id: "1.1",
    title: "Add x",
    repo: "app",
    deps: [],
    touches: ["src/**"],
    file: "src/x.ts",
    content: "export const x = 1;\n",
  },
];
const team = (over: Partial<Parameters<typeof factoryScript>[0]> = {}): Script =>
  factoryScript({ changeId: CHANGE, summary: "Add x", repos: ["app"], tasks, ...over });

/** Intake succeeds, then the run fails at once: a cheap throwaway workspace per run. */
const failFast: Script = (call) => {
  if (call.agent === "orchestrator") return team()(call);
  throw new Error("boom");
};

/** Delegates to `inner`, reporting `orchestratorCost` for the intake turn and 0 elsewhere. */
function costing(inner: AgentRuntime, orchestratorCost: number): AgentRuntime {
  return {
    kind: inner.kind,
    capabilities: inner.capabilities,
    start: () => inner.start(),
    stop: () => inner.stop(),
    close: () => inner.close(),
    checkAvailability: () => inner.checkAvailability(),
    listModels: () => inner.listModels(),
    listCredentials: () => inner.listCredentials(),
    ask: (question, initial, signal) => inner.ask(question, initial, signal),
    async open(spec) {
      const session = await inner.open(spec);
      return {
        id: session.id,
        provider: session.provider,
        cancel: () => session.cancel(),
        async prompt(text, signal) {
          const turn = await session.prompt(text, signal);
          const cost = spec.agent === "orchestrator" ? orchestratorCost : 0;
          return { ...turn, usage: { ...turn.usage, cost } };
        },
      };
    },
  };
}

interface Result {
  readonly code: number;
  readonly out: string[];
  readonly err: string[];
}

/** `loomwright bench run …` in the fixture workspace; TMPDIR points at a per-test dir. */
async function benchRun(
  runtime: AgentRuntime,
  argv: readonly string[],
  confirm?: () => Promise<boolean>,
): Promise<Result> {
  const out: string[] = [];
  const err: string[] = [];
  mkdirSync(join(tmp, "tmpdir"), { recursive: true });
  process.env.TMPDIR = join(tmp, "tmpdir");
  try {
    const code = await runCli(["bench", "run", ...argv], {
      cwd: fx.root,
      out: (t) => out.push(t),
      err: (t) => err.push(t),
      runtime: () => runtime,
      ...(confirm === undefined ? {} : { confirm }),
    });
    return { code, out, err };
  } finally {
    if (savedTmpdir === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = savedTmpdir;
  }
}

const idle = (): ScriptedRuntime => new ScriptedRuntime(() => ({}));
const tempWorkspaces = (): string[] =>
  existsSync(join(tmp, "tmpdir"))
    ? readdirSync(join(tmp, "tmpdir")).filter((e) => e.startsWith("loomwright-bench-"))
    : [];
const resultFiles = (): string[] => {
  const dir = join(fx.root, "docs", "bench");
  return existsSync(dir) ? readdirSync(dir) : [];
};
function readDoc(): ResultDocument {
  const file = resultFiles().find((f) => f.endsWith(".json"));
  if (file === undefined) throw new Error("no result file");
  return ResultDocument.parse(
    JSON.parse(readFileSync(join(fx.root, "docs", "bench", file), "utf8")),
  );
}

describe("bench run: selection and options", () => {
  test("an unknown task is rejected before any workspace or result file", async () => {
    const res = await benchRun(idle(), ["--dir", makeBench(), "--task", "nope", "--yes"]);
    expect(res.code).toBe(ExitCode.Usage);
    expect(res.err.join("\n")).toContain(TASK);
    expect(tempWorkspaces()).toEqual([]);
    expect(resultFiles()).toEqual([]);
  });

  test("an unknown suite is rejected and names the known suites", async () => {
    const res = await benchRun(idle(), ["--dir", makeBench(), "--suite", "nope", "--yes"]);
    expect(res.code).toBe(ExitCode.Usage);
    expect(res.err.join("\n")).toContain("golden");
  });

  test("scenario: the ponytail suite is redirected (points at `bench ponytail`)", async () => {
    const res = await benchRun(idle(), ["--dir", makeBench(), "--suite", "ponytail", "--yes"]);
    expect(res.code).toBe(ExitCode.Usage);
    expect(res.err.join("\n")).toContain("loomwright bench ponytail");
  });

  test("scenario: an out-of-range repeat is rejected (--repeat outside 1–20 or not an integer is a usage error and nothing starts)", async () => {
    const dir = makeBench();
    for (const repeat of ["0", "21", "-1", "1.5", "abc", ""]) {
      const res = await benchRun(idle(), ["--dir", dir, "--repeat", repeat, "--yes"]);
      expect(res.code).toBe(ExitCode.Usage);
      expect(res.out).toEqual([]);
    }
    expect(tempWorkspaces()).toEqual([]);
    expect(resultFiles()).toEqual([]);
  });

  test("--max-cost must be a positive number", async () => {
    const dir = makeBench();
    for (const cost of ["0", "-3", "abc", ""]) {
      const res = await benchRun(idle(), ["--dir", dir, "--max-cost", cost, "--yes"]);
      expect(res.code).toBe(ExitCode.Usage);
      expect(res.err.join("\n")).toContain("--max-cost");
    }
  });

  test("flags of other subcommands are usage errors", async () => {
    const run = await benchRun(idle(), ["--dir", makeBench(), "--runs", "3", "--yes"]);
    expect(run.code).toBe(ExitCode.Usage);
    const ponytail = await runCli(["bench", "ponytail", "--suite", "golden"], {
      cwd: fx.root,
      out: () => {},
      err: () => {},
    });
    expect(ponytail).toBe(ExitCode.Usage);
  });

  test("an option value named like a subcommand does not move the dispatch", async () => {
    const res = await benchRun(idle(), ["--dir", makeBench(), "--task", "run", "--yes"]);
    expect(res.code).toBe(ExitCode.Usage);
    expect(res.err.join("\n")).toContain('unknown task "run"');
  });
});

describe("bench run: bench config", () => {
  test("no bench directory: exit 4 and a hint to pass --dir", async () => {
    const res = await benchRun(idle(), ["--dir", join(tmp, "missing"), "--yes"]);
    expect(res.code).toBe(ExitCode.Precondition);
    expect(res.err.join("\n")).toContain("--dir");
  });

  test("an invalid model id is rejected and names the file and field", async () => {
    const res = await benchRun(idle(), [
      "--dir",
      makeBench({ implementer: "not a model" }),
      "--yes",
    ]);
    expect(res.code).toBe(ExitCode.ConfigInvalid);
    const err = res.err.join("\n");
    expect(err).toContain("bench.config.jsonc");
    expect(err).toContain("models.implementer");
    expect(tempWorkspaces()).toEqual([]);
  });

  test("pinned models reach the throwaway workspace, not the user's", async () => {
    const user = await createInitialisedSingleRepoFixture(["init", "--no-graph"]);
    try {
      const file = join(user.root, "factory.config.jsonc");
      writeFiles(user.root, {
        "factory.config.jsonc": readFileSync(file, "utf8").replace(
          /"implementer":\s*"[^"]*"/,
          '"implementer": "x/user-model"',
        ),
      });
      const configs: string[] = [];
      const runtime = new ScriptedRuntime((call) => {
        if (call.agent === "orchestrator") {
          configs.push(readFileSync(join(call.directory, "factory.config.jsonc"), "utf8"));
        }
        throw new Error("stop");
      });
      const before = readFileSync(file, "utf8");
      const code = await runCli(["bench", "run", "--dir", makeBench(), "--yes"], {
        cwd: user.root,
        out: () => {},
        err: () => {},
        runtime: () => runtime,
      });
      expect(code).toBe(ExitCode.Ok);
      expect(configs).toHaveLength(1);
      expect(configs[0]).toContain("x/bench-model");
      expect(configs[0]).not.toContain("x/user-model");
      expect(readFileSync(file, "utf8")).toBe(before);
    } finally {
      user.cleanup();
    }
  });
});

describe("bench run: preflight, estimate and confirmation", () => {
  test("scenario: helm is missing (a missing tool exits 4 naming the tool and task, with no estimate)", async () => {
    const res = await benchRun(idle(), [
      "--dir",
      makeBench({ requires: ["definitely-not-a-tool-xyz"] }),
      "--yes",
    ]);
    expect(res.code).toBe(ExitCode.Precondition);
    expect(res.out).toEqual([]);
    const err = res.err.join("\n");
    expect(err).toContain("definitely-not-a-tool-xyz");
    expect(err).toContain(TASK);
    expect(tempWorkspaces()).toEqual([]);
  });

  test("no confirmation available: exit 4 after printing the estimate, no workspace", async () => {
    const res = await benchRun(idle(), ["--dir", makeBench()]);
    expect(res.code).toBe(ExitCode.Precondition);
    expect(res.out.join("\n")).toContain("bench run: 1 run(s)");
    expect(res.err.join("\n")).toContain("--yes");
    expect(tempWorkspaces()).toEqual([]);
    expect(resultFiles()).toEqual([]);
  });

  test("the user declines: cancelled, exit 0 and no result file", async () => {
    const res = await benchRun(idle(), ["--dir", makeBench()], async () => false);
    expect(res.code).toBe(ExitCode.Ok);
    expect(res.out.at(-1)).toBe("cancelled");
    expect(resultFiles()).toEqual([]);
    expect(tempWorkspaces()).toEqual([]);
  });

  test("an unpriced model is named and only the priced cost is shown", async () => {
    const res = await benchRun(
      idle(),
      ["--dir", makeBench({ implementer: "x/unpriced-model" }), "--repeat", "2"],
      async () => false,
    );
    expect(res.code).toBe(ExitCode.Ok);
    const out = res.out.join("\n");
    expect(out).toContain("2 run(s)");
    expect(out).toContain("unpriced models (not in the total): x/unpriced-model");
  });

  test("the estimate is over the cap: exit 4 naming both amounts, no run", async () => {
    // 1.2M tokens at $10 per million is $12.
    const dir = makeBench({
      estimate: { baseTokens: 1_000_000, tokensPerTask: 200_000 },
      prices: { "x/bench-model": { input: 10, output: 10 } },
    });
    const res = await benchRun(idle(), ["--dir", dir, "--max-cost", "10", "--yes"]);
    expect(res.code).toBe(ExitCode.Precondition);
    const err = res.err.join("\n");
    expect(err).toContain("$12.00");
    expect(err).toContain("$10.00");
    expect(tempWorkspaces()).toEqual([]);
    expect(resultFiles()).toEqual([]);
  });

  test("a cap with an unpriced pinned model exits 4", async () => {
    const dir = makeBench({ prices: {} });
    const res = await benchRun(idle(), ["--dir", dir, "--max-cost", "10", "--yes"]);
    expect(res.code).toBe(ExitCode.Precondition);
    expect(res.err.join("\n")).toContain("x/bench-model");
  });

  test("a cap with an unpriced model on a role without a share exits 4", async () => {
    // Only the implementer carries share; every other role uses the unpriced bench model.
    const dir = makeBench({
      prices: { "x/priced": { input: 1, output: 1 } },
      implementer: "x/priced",
    });
    const res = await benchRun(idle(), ["--dir", dir, "--max-cost", "10", "--yes"]);
    expect(res.code).toBe(ExitCode.Precondition);
    expect(res.err.join("\n")).toContain("x/bench-model");
  });
});

describe("bench run: throwaway workspaces", () => {
  test("the user's workspace is untouched", async () => {
    const res = await benchRun(new ScriptedRuntime(failFast), [
      "--dir",
      makeBench(),
      "--task",
      TASK,
      "--yes",
    ]);
    expect(res.code).toBe(ExitCode.Ok);
    const status = (await gitOut(fx.root, "status", "--porcelain", "--untracked-files=all"))
      .split("\n")
      .filter((line) => line !== "");
    expect(status.length).toBeGreaterThan(0);
    for (const line of status) expect(line.startsWith("?? docs/bench/")).toBe(true);
    expect(existsSync(join(fx.root, ".factory", "runs"))).toBe(false);
    expect(tempWorkspaces()).toEqual([]);
    expect(readDoc().tasks.map((t) => t.id)).toEqual([TASK]);
  });

  test("the temp workspace is removed after a failure and the run records the error", async () => {
    const res = await benchRun(
      new ScriptedRuntime(() => {
        throw new Error("boom");
      }),
      ["--dir", makeBench(), "--yes"],
    );
    expect(res.code).toBe(ExitCode.Ok);
    expect(tempWorkspaces()).toEqual([]);
    const run = readDoc().tasks[0]?.runs[0];
    expect(run?.error).toContain("boom");
    expect(run?.acceptPassed).toBe(false);
  });

  test("a task runs n times: every repeat is recorded", async () => {
    const res = await benchRun(new ScriptedRuntime(failFast), [
      "--dir",
      makeBench(),
      "--task",
      TASK,
      "--repeat",
      "3",
      "--yes",
    ]);
    expect(res.code).toBe(ExitCode.Ok);
    expect(readDoc().tasks[0]?.runs.map((r) => r.repeat)).toEqual([1, 2, 3]);
    expect(tempWorkspaces()).toEqual([]);
  });

  test("a single task is selected and the result is complete", async () => {
    const res = await benchRun(new ScriptedRuntime(failFast), [
      "--dir",
      makeBench(),
      "--task",
      TASK,
      "--yes",
    ]);
    expect(res.code).toBe(ExitCode.Ok);
    const doc = readDoc();
    expect(doc.complete).toBe(true);
    expect(doc.stoppedReason).toBeNull();
    expect(doc.taskFilter).toEqual([TASK]);
    expect(doc.tasks.map((t) => t.id)).toEqual([TASK]);
    expect(doc.tasks[0]?.runs.map((r) => r.repeat)).toEqual([1]);
    expect(doc.environment.models.implementer).toBe("x/bench-model");
    expect(resultFiles().sort()).toEqual([
      `${new Date().toISOString().slice(0, 10)}-golden.json`,
      `${new Date().toISOString().slice(0, 10)}-golden.md`,
    ]);
    expect(res.out.at(-1)).toMatch(/^wrote docs\/bench\/.*-golden\.md$/);
  });

  test("the result name is taken before the first run starts, so overlapping runs do not share it", async () => {
    let seenAtStart: string[] | undefined;
    const script: Script = (call) => {
      seenAtStart ??= resultFiles();
      return failFast(call);
    };
    await benchRun(new ScriptedRuntime(script), ["--dir", makeBench(), "--task", TASK, "--yes"]);
    expect(seenAtStart?.sort()).toEqual([
      `${new Date().toISOString().slice(0, 10)}-golden.json`,
      `${new Date().toISOString().slice(0, 10)}-golden.md`,
    ]);
  });

  test("spend reaches the cap: the next run does not start and the exit code is 1", async () => {
    const res = await benchRun(costing(new ScriptedRuntime(failFast), 6), [
      "--dir",
      makeBench(),
      "--repeat",
      "3",
      "--max-cost",
      "10",
      "--json",
      "--yes",
    ]);
    expect(res.code).toBe(ExitCode.Failure);
    const doc = readDoc();
    expect(ResultDocument.parse(JSON.parse(res.out.at(-1) ?? ""))).toEqual(doc);
    expect(doc.complete).toBe(false);
    expect(doc.stoppedReason).toBe("cost-cap");
    expect(doc.finishedAt).not.toBeNull();
    expect(doc.tasks[0]?.runs.map((r) => r.repeat)).toEqual([1, 2]);
    expect(doc.tasks[0]?.runs.map((r) => r.costUsd)).toEqual([6, 6]);
    expect(
      readFileSync(
        join(fx.root, "docs", "bench", resultFiles().find((f) => f.endsWith(".md")) ?? ""),
        "utf8",
      ),
    ).toContain("cost cap");
    expect(tempWorkspaces()).toEqual([]);
  });

  test("scenario: Between-run stopping still works", async () => {
    // The first run finishes at the cap without a budget pause, so the next run never starts.
    const res = await benchRun(costing(new ScriptedRuntime(failFast), 6), [
      "--dir",
      makeBench(),
      "--repeat",
      "3",
      "--max-cost",
      "6",
      "--json",
      "--yes",
    ]);
    expect(res.code).toBe(ExitCode.Failure);
    const doc = readDoc();
    expect(doc.complete).toBe(false);
    expect(doc.stoppedReason).toBe("cost-cap");
    expect(doc.tasks[0]?.runs.map((r) => r.repeat)).toEqual([1]);
    expect(doc.tasks[0]?.runs.map((r) => r.costUsd)).toEqual([6]);
    expect(tempWorkspaces()).toEqual([]);
  });

  test("scenario: Mid-run spend reaches the bench cap", async () => {
    const base = team();
    const midTurn: Script = (call) =>
      call.agent === "explorer"
        ? {
            activity: {
              kind: "step-done",
              usage: { ...USAGE_PER_TURN, cost: 0.02 },
            },
            handoff: { task: "explore", decisions: ["entry point: src/x.ts"] },
          }
        : base(call);
    const runtime = new ScriptedRuntime(midTurn);
    const res = await benchRun(runtime, [
      "--dir",
      makeBench(),
      "--repeat",
      "2",
      "--max-cost",
      "0.01",
      "--json",
      "--yes",
    ]);
    expect(res.code).toBe(ExitCode.Failure);
    const doc = readDoc();
    expect(ResultDocument.parse(JSON.parse(res.out.at(-1) ?? ""))).toEqual(doc);
    expect(doc.complete).toBe(false);
    expect(doc.stoppedReason).toBe("cost-cap");
    expect(doc.finishedAt).not.toBeNull();
    expect(doc.tasks[0]?.runs.map((r) => r.repeat)).toEqual([1]);
    expect(doc.tasks[0]?.runs[0]?.phase).toBe("paused");
    expect(doc.tasks[0]?.runs[0]?.error).toBeNull();
    expect(doc.tasks[0]?.runs[0]?.costUsd).toBeCloseTo(0.02, 10);
    expect(runtime.calls.some((c) => c.agent === "architect")).toBe(false);
    expect(
      readFileSync(
        join(fx.root, "docs", "bench", resultFiles().find((f) => f.endsWith(".md")) ?? ""),
        "utf8",
      ),
    ).toContain("cost cap");
    expect(tempWorkspaces()).toEqual([]);
  });

  test("SIGINT during a run stops the bench: no further run starts and it stays incomplete", async () => {
    const interrupting: Script = (call) => {
      if (call.agent === "orchestrator") return team()(call);
      process.emit("SIGINT");
      throw new Error("boom");
    };
    const before = process.listenerCount("SIGINT");
    const res = await benchRun(new ScriptedRuntime(interrupting), [
      "--dir",
      makeBench(),
      "--repeat",
      "3",
      "--yes",
    ]);
    expect(res.code).toBe(ExitCode.Failure);
    const doc = readDoc();
    expect(doc.complete).toBe(false);
    expect(doc.stoppedReason).toBe("interrupted");
    expect(doc.finishedAt).not.toBeNull();
    expect(doc.tasks[0]?.runs.map((r) => r.repeat)).toEqual([1]);
    expect(process.listenerCount("SIGINT")).toBe(before);
    expect(tempWorkspaces()).toEqual([]);
  });

  test.skipIf(NO_STRESS)(
    "a full scripted run passes the acceptance check and leaves the workspace untouched",
    async () => {
      const res = await benchRun(new ScriptedRuntime(team()), [
        "--dir",
        makeBench(),
        "--task",
        TASK,
        "--yes",
      ]);
      expect(res.code).toBe(ExitCode.Ok);
      const run = readDoc().tasks[0]?.runs[0];
      expect(run?.phase).toBe("done");
      expect(run?.acceptPassed).toBe(true);
      expect(existsSync(join(fx.root, ".factory", "runs"))).toBe(false);
      expect(tempWorkspaces()).toEqual([]);
    },
  );

  test("scenario: a run times out and the command goes on to the next run (slow intake)", async () => {
    // The intake outlasts the 1 s timeout; the later sessions fail at once.
    const res = await benchRun(
      new ScriptedRuntime(async (call) =>
        call.agent === "orchestrator"
          ? { ...(await failFast(call)), delayMs: 3000 }
          : await failFast(call),
      ),
      ["--dir", makeBench({ timeoutSeconds: 1 }), "--repeat", "2", "--yes"],
    );
    expect(res.code).toBe(ExitCode.Ok);
    const runs = readDoc().tasks[0]?.runs ?? [];
    expect(runs.map((r) => r.repeat)).toEqual([1, 2]);
    expect(runs.every((r) => r.timedOut)).toBe(true);
    expect(tempWorkspaces()).toEqual([]);
  });

  test.skipIf(NO_STRESS)("a run times out: the command goes on to the next run", async () => {
    const res = await benchRun(new ScriptedRuntime(team({ delayMs: 3000 })), [
      "--dir",
      makeBench({ timeoutSeconds: 1 }),
      "--repeat",
      "2",
      "--yes",
    ]);
    expect(res.code).toBe(ExitCode.Ok);
    const runs = readDoc().tasks[0]?.runs ?? [];
    expect(runs.map((r) => r.repeat)).toEqual([1, 2]);
    expect(runs[0]?.timedOut).toBe(true);
    expect(tempWorkspaces()).toEqual([]);
  });
});
