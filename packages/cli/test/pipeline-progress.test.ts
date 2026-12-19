import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "@loomwright/core/config/load";
import { MemorySink } from "@loomwright/core/events/memory";
import { ExitCode } from "@loomwright/core/exit-codes";
import { Pipeline } from "@loomwright/core/pipeline/context";
import { design, intake } from "@loomwright/core/pipeline/design";
import { loadRun, newRun, saveRun } from "@loomwright/core/state/run";
import { factoryScript } from "../../../test/fixtures/factory-script.ts";
import { ScriptedRuntime } from "../../../test/fixtures/scripted-runtime.ts";
import {
  createInitialisedSingleRepoFixture,
  type Fixture,
} from "../../../test/fixtures/workspaces.ts";
import { cli, cliWith, gitOut } from "../../../test/helpers.ts";
import { configure, ID, passAll, SINGLE_TASKS, singleRepoHelpers } from "./pipeline-shared.ts";

// These suites drive real git and OpenSpec; keep the repo-wide 60s default even when the
// preload from test/setup.ts is not applied (multi-file run without --timeout).
setDefaultTimeout(60_000);

/** Shrinks one exact setTimeout delay so design/intake timeout tests do not wait minutes. */
async function withShortTimeout<T>(
  configuredMs: number,
  shortMs: number,
  run: () => Promise<T>,
): Promise<{ readonly value: T; readonly delays: readonly number[] }> {
  const original = globalThis.setTimeout;
  const delays: number[] = [];
  const replacement = (
    handler: (...args: unknown[]) => void,
    timeout?: number,
    ...args: unknown[]
  ): unknown => {
    delays.push(timeout ?? 0);
    const delay = timeout === configuredMs ? shortMs : timeout;
    return Reflect.apply(original, globalThis, [handler, delay, ...args]);
  };
  Object.defineProperty(globalThis, "setTimeout", {
    configurable: true,
    writable: true,
    value: replacement,
  });
  try {
    return { value: await run(), delays };
  } finally {
    Object.defineProperty(globalThis, "setTimeout", {
      configurable: true,
      writable: true,
      value: original,
    });
  }
}

describe("pipeline: single repo", () => {
  let fx: Fixture;
  beforeEach(async () => {
    fx = await createInitialisedSingleRepoFixture(["init"]);
  });
  afterEach(() => fx.cleanup());

  const { withGates, progressRuntime } = singleRepoHelpers(() => fx);

  test("close records the report, approval and usage when artifacts.mode is git", async () => {
    await configure(fx.root, (t) =>
      t
        .replace('"overrides": {}', `"overrides": ${JSON.stringify({ app: passAll })}`)
        .replace('"mode": "local"', '"mode": "git"'),
    );
    const runtime = progressRuntime();
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    const approve = await cliWith(runtime, fx.root, "approve", ID);
    expect(approve.code).toBe(ExitCode.Ok);

    for (const rel of [
      `factory-records/reports/${ID}.md`,
      `factory-records/approvals/${ID}.json`,
      `factory-records/usage/${ID}.json`,
    ])
      expect(existsSync(join(fx.root, rel))).toBe(true);
    expect(readFileSync(join(fx.root, `factory-records/reports/${ID}.md`), "utf8")).toContain(
      `# ${ID}: done`,
    );
    expect(await gitOut(fx.root, "log", "--format=%s", "--max-count=5")).toContain(
      `docs(factory): record ${ID}`,
    );
  });

  test("implementation prints task, gate, merge and summary progress", async () => {
    await withGates(passAll);
    const runtime = progressRuntime();
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    const approve = await cliWith(runtime, fx.root, "approve", ID);
    expect(approve.code).toBe(ExitCode.Ok);
    expect(approve.out).toContain("  ▶ [1.1] Add a multiply helper · implementer-app");
    expect(approve.out).toContain("  ⚙ [1.1] gates:");
    expect(approve.out).toContain("  ✓ [1.1] gates passed in");
    expect(approve.out).toContain("  ✓ 1.1 merged (app)");
    // A failed tool call is shown even without --verbose; a successful one is not.
    expect(approve.out).toContain("  ✗ [1.1] bash failed: exit 1");
    expect(approve.out).not.toContain("· [1.1] bash: bun test");
    expect(approve.out).toContain("implement: 2/2 merged in");
  });

  test("--verbose streams tool calls", async () => {
    await withGates(passAll);
    const runtime = progressRuntime();
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    const approve = await cliWith(runtime, fx.root, "approve", ID, "--verbose");
    expect(approve.code).toBe(ExitCode.Ok);
    expect(approve.out).toContain("  · [1.1] bash: bun test");
  });

  test("--quiet drops the play-by-play but keeps merges and the summary", async () => {
    await withGates(passAll);
    const runtime = progressRuntime();
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    const approve = await cliWith(runtime, fx.root, "approve", ID, "--quiet");
    expect(approve.code).toBe(ExitCode.Ok);
    expect(approve.out).not.toContain("▶ [1.1]");
    expect(approve.out).not.toContain("⚙ [1.1]");
    expect(approve.out).toContain("  ✓ 1.1 merged (app)");
    expect(approve.out).toContain("implement: 2/2 merged in");
  });

  test("the per-invocation flag wins", async () => {
    const runtime = progressRuntime();
    const run = await cliWith(runtime, fx.root, "run", "Add math helpers", "--rewords");
    expect(run.code).toBe(ExitCode.Ok);
    expect(loadRun(fx.root, ID)?.rewords).toBe(true);
  });

  test("resume can turn the mode on", async () => {
    const runtime = progressRuntime();
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    expect(loadRun(fx.root, ID)?.rewords).toBe(false);
    const resumed = await cliWith(runtime, fx.root, "resume", ID, "--rewords");
    expect(resumed.code).toBe(ExitCode.Ok);
    expect(loadRun(fx.root, ID)?.rewords).toBe(true);
    await cliWith(runtime, fx.root, "resume", ID);
    expect(loadRun(fx.root, ID)?.rewords).toBe(true);
  });

  test("`gate <id>` checks with the change's snapshot, not today's config (audit G9)", async () => {
    await withGates(passAll);
    const runtime = new ScriptedRuntime(
      factoryScript({ changeId: ID, summary: "Math helpers", repos: ["app"], tasks: SINGLE_TASKS }),
    );
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    expect((await cliWith(runtime, fx.root, "approve", ID)).code).toBe(ExitCode.Ok);
    await configure(fx.root, (t) => t.replace('"lint":"true"', '"lint":"exit 7"'));
    const gate = await cli(fx.root, "gate", ID, "--repo", "app");
    expect(gate.out).not.toContain("exit 7");
    expect(gate.code).toBe(ExitCode.Ok);
  });
});

describe("clarify waits", () => {
  let fx: Fixture;
  beforeEach(async () => {
    fx = await createInitialisedSingleRepoFixture(["init"]);
  });
  afterEach(() => fx.cleanup());

  test("A long clarify wait prints a waiting heartbeat", async () => {
    let clock = 0;
    const lines: string[] = [];
    let p: Pipeline | undefined;
    const question = "Which storage backend?";
    const ask = async (): Promise<string> => {
      const pipeline = p;
      if (pipeline === undefined) throw new Error("pipeline missing");
      clock += 2 * 3_600_000 + 51 * 60_000;
      pipeline.progress.tick();
      return "Postgres";
    };
    const base = factoryScript({
      changeId: ID,
      summary: "Math helpers",
      repos: ["app"],
      tasks: SINGLE_TASKS,
    });
    const runtime = new ScriptedRuntime(async (call) => {
      const step = await base(call);
      if (call.agent === "architect" && call.prompt.startsWith("Write the OpenSpec change"))
        return { ...step, handoff: { ...(step.handoff ?? {}), openQuestions: [question] } };
      return step;
    });
    p = new Pipeline(fx.root, loadConfig(fx.root).config, {
      runtime,
      out: (line) => lines.push(line),
      signal: new AbortController().signal,
      ask,
      heartbeatMs: 0,
      now: () => clock,
    });
    expect(await intake(p, "Add math helpers")).toBe(ID);
    expect((await design(p, ID)).ok).toBe(true);
    p.progress.stop();

    const waitingLine = lines.find((line) =>
      line.includes("waiting for your answer (design, 1 question)"),
    );
    expect(waitingLine).toBeDefined();
    expect(waitingLine).toContain("2h51m");
    expect(waitingLine).toContain(question);
    expect(waitingLine).not.toContain("running");
  });

  test("`agent.finished` excludes the wait and elapsed resumes from work time", async () => {
    let clock = 0;
    const sink = new MemorySink();
    const question = "Which storage backend?";
    let p: Pipeline | undefined;
    const base = factoryScript({
      changeId: ID,
      summary: "Math helpers",
      repos: ["app"],
      tasks: SINGLE_TASKS,
    });
    const runtime = new ScriptedRuntime(async (call) => {
      if (call.agent === "architect" && call.prompt.startsWith("Write the OpenSpec change")) {
        clock += 2 * 60_000;
        const step = await base(call);
        return { ...step, handoff: { ...(step.handoff ?? {}), openQuestions: [question] } };
      }
      if (
        call.agent === "architect" &&
        call.prompt.includes("The user answered the open questions")
      ) {
        const pipeline = p;
        if (pipeline === undefined) throw new Error("pipeline missing");
        pipeline.progress.tick();
        clock += 60_000;
        return base(call);
      }
      return base(call);
    });
    const ask = async (): Promise<string> => {
      clock += 10 * 60_000;
      return "Postgres";
    };
    p = new Pipeline(fx.root, loadConfig(fx.root).config, {
      runtime,
      out: () => {},
      signal: new AbortController().signal,
      events: { sink },
      ask,
      heartbeatMs: 0,
      now: () => clock,
    });
    expect(await intake(p, "Add math helpers")).toBe(ID);
    await design(p, ID);
    p.progress.stop();

    const finished = sink.ofType("agent.finished").find((event) => event.data.step === "design");
    expect(finished?.data.durationMs).toBe(3 * 60_000);
    expect(sink.ofType("heartbeat").some((event) => event.data.text.includes("design 2m00s"))).toBe(
      true,
    );
  });

  test("A clarify timeout records unanswered and continues: design timeout prints the hint and skips the follow-up", async () => {
    const question = "Which storage backend?";
    const lines: string[] = [];
    const sink = new MemorySink();
    const timeoutMinutes = 7;
    const timeoutMs = timeoutMinutes * 60_000;
    const base = factoryScript({
      changeId: ID,
      summary: "Math helpers",
      repos: ["app"],
      tasks: SINGLE_TASKS,
    });
    const runtime = new ScriptedRuntime(async (call) => {
      const step = await base(call);
      if (call.agent === "architect" && call.prompt.startsWith("Write the OpenSpec change")) {
        return { ...step, handoff: { ...(step.handoff ?? {}), openQuestions: [question] } };
      }
      return step;
    });
    let askSignal: AbortSignal | undefined;
    const ask = (
      _label: string,
      _initial?: string,
      signal?: AbortSignal,
    ): Promise<string | undefined> => {
      askSignal = signal;
      return new Promise<string | undefined>((resolve) => {
        signal?.addEventListener("abort", () => resolve(undefined), { once: true });
      });
    };
    const config = loadConfig(fx.root).config;
    const p = new Pipeline(
      fx.root,
      { ...config, workflow: { ...config.workflow, clarifyTimeoutMinutes: timeoutMinutes } },
      {
        runtime,
        out: (line) => lines.push(line),
        signal: new AbortController().signal,
        events: { sink },
        ask,
        heartbeatMs: 0,
      },
    );
    expect(await intake(p, "Add math helpers")).toBe(ID);
    const ran = await withShortTimeout(timeoutMs, 10, () => design(p, ID));
    p.progress.stop();

    expect(ran.value.ok).toBe(true);
    expect(ran.delays).toContain(timeoutMs);
    expect(runtime.calls.filter((call) => call.agent === "architect")).toHaveLength(1);
    expect(askSignal?.aborted).toBe(true);
    const run = loadRun(fx.root, ID);
    expect(run?.clarifications).toEqual([
      { step: "design", question, status: "unanswered", at: expect.any(String) },
    ]);
    expect(run?.clarifications.some((record) => record.status === "pending")).toBe(false);
    expect(sink.ofType("question.raised").map((event) => event.data)).toEqual([
      { step: "design", question, status: "pending" },
      { step: "design", question, status: "unanswered" },
    ]);
    const output = lines.join("\n");
    expect(output).toContain("loomwright tui");
    expect(output).toContain("Q");
    const questionsFile = readFileSync(
      join(fx.root, `openspec/changes/${ID}/questions.md`),
      "utf8",
    );
    expect(questionsFile).toContain("_(not answered yet)_");
    expect(questionsFile).not.toContain("_(awaiting answer)_");
  });

  test("Earlier answers survive a later timeout: the follow-up clarify carries the first answer", async () => {
    const first = "Which storage backend?";
    const second = "Which migration tool?";
    const lines: string[] = [];
    const timeoutMinutes = 7;
    const timeoutMs = timeoutMinutes * 60_000;
    const base = factoryScript({
      changeId: ID,
      summary: "Math helpers",
      repos: ["app"],
      tasks: SINGLE_TASKS,
    });
    const runtime = new ScriptedRuntime(async (call) => {
      const step = await base(call);
      if (call.agent === "architect" && call.prompt.startsWith("Write the OpenSpec change")) {
        return { ...step, handoff: { ...(step.handoff ?? {}), openQuestions: [first, second] } };
      }
      return step;
    });
    const asked: string[] = [];
    const ask = (
      question: string,
      _initial?: string,
      signal?: AbortSignal,
    ): Promise<string | undefined> => {
      asked.push(question);
      if (question === first) return Promise.resolve("Postgres");
      return new Promise<string | undefined>((resolve) => {
        signal?.addEventListener("abort", () => resolve(undefined), { once: true });
      });
    };
    const config = loadConfig(fx.root).config;
    const p = new Pipeline(
      fx.root,
      { ...config, workflow: { ...config.workflow, clarifyTimeoutMinutes: timeoutMinutes } },
      {
        runtime,
        out: (line) => lines.push(line),
        signal: new AbortController().signal,
        ask,
        heartbeatMs: 0,
      },
    );
    expect(await intake(p, "Add math helpers")).toBe(ID);
    const ran = await withShortTimeout(timeoutMs, 10, () => design(p, ID));
    p.progress.stop();

    expect(ran.value.ok).toBe(true);
    expect(ran.delays).toContain(timeoutMs);
    expect(asked).toEqual([first, second]);
    const run = loadRun(fx.root, ID);
    expect(run?.clarifications).toEqual([
      {
        step: "design",
        question: first,
        status: "answered",
        answer: "Postgres",
        at: expect.any(String),
      },
      { step: "design", question: second, status: "unanswered", at: expect.any(String) },
    ]);
    expect(run?.clarifications.some((record) => record.status === "pending")).toBe(false);
    const followUps = runtime.calls.filter(
      (call) =>
        call.agent === "architect" && call.prompt.includes("The user answered the open questions"),
    );
    expect(followUps).toHaveLength(1);
    expect(followUps[0]?.prompt).toContain("Postgres");
    expect(lines.join("\n")).toContain("loomwright tui");
  });

  test("Timeout applies to intake too", async () => {
    const question = "Which repos?";
    const lines: string[] = [];
    const sink = new MemorySink();
    const timeoutMinutes = 7;
    const timeoutMs = timeoutMinutes * 60_000;
    const runtime = new ScriptedRuntime(async (call) =>
      call.agent === "orchestrator"
        ? {
            handoff: {
              task: "intake",
              decisions: [`change-id: ${ID}`, "summary: Math helpers", "repos: app"],
              openQuestions: [question],
            },
          }
        : { handoff: {} },
    );
    let askSignal: AbortSignal | undefined;
    const ask = (
      _label: string,
      _initial?: string,
      signal?: AbortSignal,
    ): Promise<string | undefined> => {
      askSignal = signal;
      return new Promise<string | undefined>((resolve) => {
        signal?.addEventListener("abort", () => resolve(undefined), { once: true });
      });
    };
    const config = loadConfig(fx.root).config;
    const p = new Pipeline(
      fx.root,
      { ...config, workflow: { ...config.workflow, clarifyTimeoutMinutes: timeoutMinutes } },
      {
        runtime,
        out: (line) => lines.push(line),
        signal: new AbortController().signal,
        events: { sink },
        ask,
        heartbeatMs: 0,
      },
    );
    const ran = await withShortTimeout(timeoutMs, 10, () => intake(p, "Add math helpers"));
    p.progress.stop();

    expect(ran.value).toBe(ID);
    expect(ran.delays).toContain(timeoutMs);
    expect(askSignal?.aborted).toBe(true);
    expect(runtime.calls.filter((call) => call.agent === "orchestrator")).toHaveLength(1);
    const run = loadRun(fx.root, ID);
    expect(run?.clarifications).toEqual([
      { step: "intake", question, status: "unanswered", at: expect.any(String) },
    ]);
    expect(run?.clarifications.some((record) => record.status === "pending")).toBe(false);
    expect(sink.ofType("question.raised").map((event) => event.data)).toEqual([
      { step: "intake", question, status: "unanswered" },
    ]);
    expect(lines.join("\n")).toContain("loomwright tui (Q)");
  });

  test("The default leaves the wait unbounded and prints no timeout hint", async () => {
    const question = "Which storage backend?";
    const lines: string[] = [];
    const base = factoryScript({
      changeId: ID,
      summary: "Math helpers",
      repos: ["app"],
      tasks: SINGLE_TASKS,
    });
    const runtime = new ScriptedRuntime(async (call) => {
      const step = await base(call);
      if (call.agent === "architect" && call.prompt.startsWith("Write the OpenSpec change")) {
        return { ...step, handoff: { ...(step.handoff ?? {}), openQuestions: [question] } };
      }
      return step;
    });
    const ask = async (): Promise<string> => {
      await Bun.sleep(20);
      return "Postgres";
    };
    const p = new Pipeline(fx.root, loadConfig(fx.root).config, {
      runtime,
      out: (line) => lines.push(line),
      signal: new AbortController().signal,
      ask,
      heartbeatMs: 0,
    });
    expect(await intake(p, "Add math helpers")).toBe(ID);
    const ran = await withShortTimeout(7 * 60_000, 1, () => design(p, ID));
    p.progress.stop();

    expect(ran.delays).not.toContain(7 * 60_000);
    expect(ran.value.ok).toBe(true);
    expect(loadRun(fx.root, ID)?.clarifications).toEqual([
      {
        step: "design",
        question,
        status: "answered",
        answer: "Postgres",
        at: expect.any(String),
      },
    ]);
    const output = lines.join("\n");
    expect(output).not.toContain("clarify timed out");
    expect(output).not.toContain("loomwright tui");
  });
});

describe("next-step hint", () => {
  let fx: Fixture;
  beforeEach(async () => {
    fx = await createInitialisedSingleRepoFixture(["init", "--no-graph"]);
  });
  afterEach(() => fx.cleanup());

  test("the done hint names the diff first", async () => {
    saveRun(fx.root, newRun(ID, "Finished", "done"));
    const run = await cli(fx.root, "resume", ID);
    expect(run.code).toBe(ExitCode.Ok);
    const diffAt = run.out.indexOf(`loomwright diff ${ID}`);
    const landAt = run.out.indexOf(`next: \`loomwright land ${ID}\``);
    expect(diffAt).toBeGreaterThanOrEqual(0);
    expect(landAt).toBeGreaterThan(diffAt);
  });

  test("a running change has no diff hint", async () => {
    // A spec finding stops the paused run before any agent runs, so this needs no runtime.
    saveRun(fx.root, {
      ...newRun(ID, "Still running", "paused"),
      specFindings: [
        {
          severity: "should",
          what: "the spec names one repo",
          problem: "the change touches two",
          fix: "list both repos",
          impact: "the second repo is never touched",
        },
      ],
    });
    const run = await cli(fx.root, "resume", ID);
    expect(run.out).toContain(`${ID}: paused`);
    expect(run.out).not.toContain("loomwright diff");
  });
});
