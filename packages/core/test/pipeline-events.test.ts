import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  factoryScript,
  type ScriptedTask,
  tasksMd,
} from "../../../test/fixtures/factory-script.ts";
import { ScriptedRuntime } from "../../../test/fixtures/scripted-runtime.ts";
import {
  createInitialisedSingleRepoFixture,
  type Fixture,
  fixtureGit,
} from "../../../test/fixtures/workspaces.ts";
import { cliWith } from "../../../test/helpers.ts";
import { readApproval } from "../src/approval/approval.ts";
import { loadConfig } from "../src/config/load.ts";
import { FactoryConfig } from "../src/config/schema.ts";
import { writeCommand } from "../src/events/inbox.ts";
import { eventLogPath } from "../src/events/jsonl.ts";
import { MemorySink } from "../src/events/memory.ts";
import { compareSnapshots } from "../src/events/parity.ts";
import { RunEvent, reduce } from "../src/events/protocol.ts";
import { readEventLines, readEvents } from "../src/events/reader.ts";
import { TerminalSink } from "../src/events/terminal.ts";
import { ExitCode } from "../src/exit-codes.ts";
import { open } from "../src/factory.ts";
import type { Finding } from "../src/handoff/schema.ts";
import { approve } from "../src/pipeline/approve.ts";
import { recordPending } from "../src/pipeline/clarify.ts";
import { interruptMessage, Pipeline } from "../src/pipeline/context.ts";
import { design, intake } from "../src/pipeline/design.ts";
import { drive } from "../src/pipeline/drive.ts";
import { Progress } from "../src/pipeline/progress.ts";
import type { AgentRuntime, Usage } from "../src/runtime/types.ts";
import { claimActive, releaseActive } from "../src/state/active.ts";
import { loadRun, newRun, saveRun, updateRun } from "../src/state/run.ts";
import { loadUsage } from "../src/usage/usage.ts";

const ID = "add-health";

const PASS_ALL = {
  format: "true",
  lint: "true",
  types: "true",
  test: "true",
  testAffected: "true",
} as const;

const TASKS: ScriptedTask[] = [
  {
    id: "1.1",
    title: "Add a multiply helper",
    repo: "app",
    deps: [],
    touches: ["src/mul.ts"],
    file: "src/mul.ts",
    content: "export const mul = (a: number, b: number): number => a * b;\n",
  },
];

const script = () =>
  factoryScript({ changeId: ID, summary: "Math helpers", repos: ["app"], tasks: TASKS });

const runtimeAsking = (question: string): ScriptedRuntime => {
  const base = script();
  return new ScriptedRuntime(async (call) => {
    const step = await base(call);
    if (call.agent === "architect" && call.prompt.startsWith("Write the OpenSpec change"))
      return { ...step, handoff: { ...(step.handoff ?? {}), openQuestions: [question] } };
    return step;
  });
};

const blockingAsk = () => {
  let resolveAsk: (answer: string) => void = () => {};
  let resolveAsked: () => void = () => {};
  const asked = new Promise<void>((resolve) => {
    resolveAsked = resolve;
  });
  return {
    ask: (): Promise<string> => {
      resolveAsked();
      return new Promise<string>((resolve) => {
        resolveAsk = resolve;
      });
    },
    asked,
    answer: (text: string): void => resolveAsk(text),
  };
};

const collect = () => {
  const lines: string[] = [];
  return { lines, out: (line: string) => lines.push(line) };
};

/** Replays events through a fresh sink: the post-bind output a reader can reconstruct. */
const replay = (events: readonly RunEvent[], changeId?: string): string[] => {
  const { lines, out } = collect();
  const progress = new Progress({
    out,
    heartbeatMs: 0,
    ...(changeId === undefined ? {} : { changeId }),
  });
  const sink = new TerminalSink(progress);
  for (const event of events) sink.write(event);
  progress.stop();
  return lines;
};

describe("pipeline event wiring", () => {
  let fx: Fixture;
  const sink = new MemorySink();
  const out: string[] = [];

  beforeAll(async () => {
    fx = await createInitialisedSingleRepoFixture(["init"]);
    const p = new Pipeline(fx.root, loadConfig(fx.root).config, {
      runtime: new ScriptedRuntime(script()),
      out: (line) => out.push(line),
      signal: new AbortController().signal,
      events: { sink },
      heartbeatMs: 0,
    });
    const id = await intake(p, "Add math helpers");
    expect(id).toBe(ID);
    await design(p, id);
    p.progress.stop();
  });

  afterAll(() => fx.cleanup());

  test("intake usage entry records the orchestrator role", () => {
    const entries = loadUsage(fx.root, ID).entries;
    const intakeEntry = entries.find((entry) => entry.step === "intake");
    expect(intakeEntry?.role).toBe("orchestrator");
    expect(entries.every((entry) => entry.role !== undefined)).toBe(true);
  });

  test("intake lines before the run exist are terminal-only", () => {
    const first = sink.events[0];
    expect(first?.type).toBe("run.started");
    expect(first?.seq).toBe(1);
    expect(first?.runId).toBe(ID);
    expect(sink.ofType("run.started")[0]?.data.phase).toBe("design");
    expect(out).toContain("▶ intake");
    const streamed = sink.ofType("progress.line").map((event) => event.data.text);
    expect(streamed.some((text) => text.includes("▶ intake"))).toBe(false);
  });

  test("free-form progress uses the note channel", () => {
    const lines = sink.ofType("progress.line").map((event) => event.data);
    for (const prefix of ["▶ explore:", "▶ design:"]) {
      const banner = lines.find((line) => line.text.startsWith(prefix));
      expect(banner?.level).toBe("always");
    }
  });

  test("the terminal sink is byte-identical: the run replays exactly", () => {
    const expected = replay(sink.events);
    expect(expected.length).toBeGreaterThan(0);
    const start = out.indexOf(expected[0] ?? "");
    expect(start).toBeGreaterThanOrEqual(0);
    expect(out.slice(start)).toEqual(expected);
  });

  test("a queued reword replays byte-identically and prints its progress", async () => {
    const local = await createInitialisedSingleRepoFixture(["init"]);
    try {
      const configFile = join(local.root, "factory.config.jsonc");
      writeFileSync(
        configFile,
        readFileSync(configFile, "utf8").replace(
          '"overrides": {}',
          `"overrides": ${JSON.stringify({ app: PASS_ALL })}`,
        ),
      );
      await fixtureGit(local.root, "commit", "-q", "-am", "chore: configure the factory");

      const specFinding: Finding = {
        severity: "must",
        file: `openspec/changes/${ID}/specs/health/spec.md`,
        line: 5,
        what: "The requirement says the body carries `status`.",
        problem: "The handler returns a bare 200 and the spec does not say what the body is.",
        fix: "State the response body explicitly.",
        impact: "Tests cannot agree on the response shape.",
      };
      const specFile = `openspec/changes/${ID}/specs/health/spec.md`;
      const runtime = new ScriptedRuntime(
        factoryScript({
          changeId: ID,
          summary: "Math helpers",
          repos: ["app"],
          tasks: TASKS,
          findings: { app: [specFinding] },
          reword: (call) => ({
            edits: {
              [specFile]: readFileSync(join(call.directory, specFile), "utf8").replace(
                "returning 200 with status ok.",
                "returning 200 with a body that carries `status`.",
              ),
            },
            handoff: { task: "reword" },
          }),
        }),
      );
      expect((await cliWith(runtime, local.root, "run", "Add math helpers")).code).toBe(
        ExitCode.Ok,
      );
      expect((await cliWith(runtime, local.root, "approve", ID)).code).toBe(ExitCode.Paused);
      expect(loadRun(local.root, ID)?.specFindings).toHaveLength(1);

      const localSink = new MemorySink();
      const lines: string[] = [];
      const p = new Pipeline(local.root, loadConfig(local.root).config, {
        runtime,
        out: (line) => lines.push(line),
        signal: new AbortController().signal,
        events: { sink: localSink },
        heartbeatMs: 0,
      });
      writeCommand(local.root, { command: "reword", runId: ID, finding: [1] });
      const outcome = await drive(p, ID);
      p.progress.stop();

      expect(outcome.phase).toBe("done");
      expect(
        localSink
          .ofType("progress.line")
          .some((event) => event.data.text.includes(`✓ reworded ${ID}`)),
      ).toBe(true);
      const expected = replay(localSink.events, ID);
      const start = lines.indexOf(expected[0] ?? "");
      expect(start).toBeGreaterThanOrEqual(0);
      expect(lines.slice(start)).toEqual(expected);
    } finally {
      local.cleanup();
    }
  }, 120_000);
});

describe("intake clarifications", () => {
  test("intake questions are replayed as question.raised so the reduced snapshot matches", async () => {
    const fx = await createInitialisedSingleRepoFixture(["init"]);
    try {
      const runtime = new ScriptedRuntime(async (call) =>
        call.agent === "orchestrator"
          ? {
              handoff: {
                task: "intake",
                decisions: [`change-id: ${ID}`, "summary: Math helpers", "repos: app"],
                openQuestions: ["Which repos?"],
              },
            }
          : { handoff: {} },
      );
      const sink = new MemorySink();
      const p = new Pipeline(fx.root, loadConfig(fx.root).config, {
        runtime,
        out: () => {},
        signal: new AbortController().signal,
        events: { sink },
        ask: async () => "app",
        heartbeatMs: 0,
      });
      const id = await intake(p, "Add math helpers");
      p.progress.stop();

      const run = loadRun(fx.root, id);
      if (run === undefined) throw new Error("intake did not save the run");
      expect(sink.ofType("question.raised").map((event) => event.data)).toEqual([
        { step: "intake", question: "Which repos?", status: "answered", answer: "app" },
      ]);
      const uptoSeq = sink.events.at(-1)?.seq ?? 0;
      expect(compareSnapshots(sink.events, [{ name: "after intake", run, uptoSeq }])).toEqual([]);
    } finally {
      fx.cleanup();
    }
  });
});

describe("intake clarify waits", () => {
  test("Intake clarify waits before the run exists", async () => {
    const fx = await createInitialisedSingleRepoFixture(["init"]);
    try {
      const question = "Which repos?";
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
      const sink = new MemorySink();
      const lines: string[] = [];
      let p: Pipeline | undefined;
      let duringWait: { runExists: boolean; events: number; beat: string | undefined } | undefined;
      const ask = async (): Promise<string> => {
        const pipeline = p;
        if (pipeline === undefined) throw new Error("pipeline missing");
        const runExists = loadRun(fx.root, ID) !== undefined;
        const events = sink.events.length;
        pipeline.progress.tick();
        duringWait = { runExists, events, beat: lines.at(-1) };
        return "app";
      };
      p = new Pipeline(fx.root, loadConfig(fx.root).config, {
        runtime,
        out: (line) => lines.push(line),
        signal: new AbortController().signal,
        events: { sink },
        ask,
        heartbeatMs: 0,
      });
      const id = await intake(p, "Add math helpers");
      p.progress.stop();

      expect(id).toBe(ID);
      expect(duringWait?.runExists).toBe(false);
      expect(duringWait?.events).toBe(0);
      expect(duringWait?.beat).toContain("waiting for your answer (intake, 1 question)");
      expect(duringWait?.beat).toContain(question);
      expect(duringWait?.beat).not.toContain("running");

      const run = loadRun(fx.root, id);
      expect(run?.clarifications).toEqual([
        { step: "intake", question, status: "answered", answer: "app", at: expect.any(String) },
      ]);
      expect(sink.ofType("question.raised").map((event) => event.data)).toEqual([
        { step: "intake", question, status: "answered", answer: "app" },
      ]);
      expect(sink.ofType("question.raised").some((event) => event.data.status === "pending")).toBe(
        false,
      );
    } finally {
      fx.cleanup();
    }
  });
});

describe("design clarify wait lifecycle", () => {
  test("Pending is recorded and announced before asking; Settling replaces the pending record", async () => {
    const fx = await createInitialisedSingleRepoFixture(["init"]);
    try {
      const question = "Which storage backend?";
      const sink = new MemorySink();
      const blocker = blockingAsk();
      const p = new Pipeline(fx.root, loadConfig(fx.root).config, {
        runtime: runtimeAsking(question),
        out: () => {},
        signal: new AbortController().signal,
        events: { sink },
        ask: blocker.ask,
        heartbeatMs: 0,
      });
      expect(await intake(p, "Add math helpers")).toBe(ID);
      const designing = design(p, ID);
      await blocker.asked;

      expect(loadRun(fx.root, ID)?.clarifications).toEqual([
        { step: "design", question, status: "pending", at: expect.any(String) },
      ]);
      const questionsFile = join(fx.root, `openspec/changes/${ID}/questions.md`);
      const localFile = join(fx.root, `.factory/clarifications/${ID}.md`);
      expect(readFileSync(questionsFile, "utf8")).toContain("_(awaiting answer)_");
      expect(readFileSync(localFile, "utf8")).toContain("_(awaiting answer)_");
      expect(sink.ofType("question.raised").map((event) => event.data)).toEqual([
        { step: "design", question, status: "pending" },
      ]);

      blocker.answer("Postgres");
      await designing;
      p.progress.stop();

      const run = loadRun(fx.root, ID);
      expect(run?.clarifications).toEqual([
        {
          step: "design",
          question,
          status: "answered",
          answer: "Postgres",
          at: expect.any(String),
        },
      ]);
      expect(run?.clarifications.some((record) => record.status === "pending")).toBe(false);
      expect(sink.ofType("question.raised").map((event) => event.data)).toEqual([
        { step: "design", question, status: "pending" },
        { step: "design", question, status: "answered", answer: "Postgres" },
      ]);
      expect(readFileSync(questionsFile, "utf8")).toContain("**Answer:** Postgres");
      expect(readFileSync(questionsFile, "utf8")).not.toContain("_(awaiting answer)_");
      expect(readFileSync(localFile, "utf8")).not.toContain("_(awaiting answer)_");
    } finally {
      fx.cleanup();
    }
  });

  test("A TUI answer resolves the waiting prompt", async () => {
    const fx = await createInitialisedSingleRepoFixture(["init"]);
    try {
      const question = "Which storage backend?";
      const runtime = runtimeAsking(question);
      const sink = new MemorySink();
      const blocker = blockingAsk();
      const p = new Pipeline(fx.root, loadConfig(fx.root).config, {
        runtime,
        out: () => {},
        signal: new AbortController().signal,
        events: { sink },
        ask: blocker.ask,
        heartbeatMs: 0,
      });
      expect(await intake(p, "Add math helpers")).toBe(ID);
      // A live driver owns the run, so the TUI answer travels through the command inbox.
      await claimActive(fx.root, ID);
      const designing = design(p, ID);
      await blocker.asked;
      const factory = await open(fx.root);

      await factory.answer(ID, "Postgres", question);
      await designing;
      p.progress.stop();

      const run = loadRun(fx.root, ID);
      expect(run?.clarifications).toEqual([
        {
          step: "design",
          question,
          status: "answered",
          answer: "Postgres",
          at: expect.any(String),
        },
      ]);
      expect(sink.ofType("question.answered").map((event) => event.data)).toEqual([
        { step: "design", question, status: "answered", answer: "Postgres" },
      ]);
      expect(sink.ofType("question.raised").map((event) => event.data)).toEqual([
        { step: "design", question, status: "pending" },
        { step: "design", question, status: "answered", answer: "Postgres" },
      ]);
      expect(readdirSync(join(fx.root, `.factory/commands/${ID}`))).toEqual([]);
      expect(readFileSync(join(fx.root, `openspec/changes/${ID}/questions.md`), "utf8")).toContain(
        "**Answer:** Postgres",
      );
      expect(readFileSync(join(fx.root, `.factory/clarifications/${ID}.md`), "utf8")).toContain(
        "**Answer:** Postgres",
      );
      const architectCalls = runtime.calls.filter((call) => call.agent === "architect");
      expect(architectCalls.some((call) => call.prompt.includes("Postgres"))).toBe(true);
    } finally {
      await releaseActive(fx.root, ID).catch(() => {
        // The fixture removes the workspace; a missing lock is fine.
      });
      fx.cleanup();
    }
  });

  test("A direct answer resolves the waiting prompt without an active lock", async () => {
    const fx = await createInitialisedSingleRepoFixture(["init"]);
    try {
      const question = "Which storage backend?";
      const runtime = runtimeAsking(question);
      const sink = new MemorySink();
      const blocker = blockingAsk();
      const p = new Pipeline(fx.root, loadConfig(fx.root).config, {
        runtime,
        out: () => {},
        signal: new AbortController().signal,
        events: { sink },
        ask: blocker.ask,
        heartbeatMs: 0,
      });
      expect(await intake(p, "Add math helpers")).toBe(ID);
      // No active lock: a real run or resume wait leaves nobody driving, so the answer is
      // applied directly to run state and the prompt's poll closes it.
      const designing = design(p, ID);
      await blocker.asked;
      const factory = await open(fx.root);

      await factory.answer(ID, "Postgres", question);
      await designing;
      p.progress.stop();

      const run = loadRun(fx.root, ID);
      expect(run?.clarifications).toEqual([
        {
          step: "design",
          question,
          status: "answered",
          answer: "Postgres",
          at: expect.any(String),
        },
      ]);
      expect(readFileSync(join(fx.root, `openspec/changes/${ID}/questions.md`), "utf8")).toContain(
        "**Answer:** Postgres",
      );
      expect(readFileSync(join(fx.root, `.factory/clarifications/${ID}.md`), "utf8")).toContain(
        "**Answer:** Postgres",
      );
      const architectCalls = runtime.calls.filter((call) => call.agent === "architect");
      expect(architectCalls.some((call) => call.prompt.includes("Postgres"))).toBe(true);
      const stored = readEvents(fx.root, ID);
      const seqs = stored.events.map((event) => event.seq);
      expect(stored.missing).toEqual([]);
      expect(stored.skipped).toEqual([]);
      expect(seqs).toEqual(seqs.map((_, index) => index + 1));
      expect(new Set(seqs).size).toBe(seqs.length);
    } finally {
      fx.cleanup();
    }
  });

  test("Resume normalizes a stale pending record and announces it as unanswered", async () => {
    const fx = await createInitialisedSingleRepoFixture(["init"]);
    try {
      const question = "Which storage backend?";
      const sink = new MemorySink();
      const p = new Pipeline(fx.root, loadConfig(fx.root).config, {
        runtime: new ScriptedRuntime(script()),
        out: () => {},
        signal: new AbortController().signal,
        events: { sink },
        heartbeatMs: 0,
      });
      expect(await intake(p, "Add math helpers")).toBe(ID);
      // A crash right after the pending question was persisted and announced.
      await updateRun(fx.root, ID, (d) => {
        d.phase = "design";
        d.clarifications = recordPending("design", [question], "2026-01-01T00:00:00.000Z");
      });
      p.emit("question.raised", { step: "design", question, status: "pending" });

      const outcome = await drive(p, ID);
      p.progress.stop();

      expect(outcome.phase).toBe("awaiting-approval");
      const run = loadRun(fx.root, ID);
      if (run === undefined) throw new Error("the resumed run state is missing");
      expect(run.clarifications).toEqual([
        {
          step: "design",
          question,
          status: "unanswered",
          at: "2026-01-01T00:00:00.000Z",
        },
      ]);
      expect(sink.ofType("question.raised").map((event) => event.data)).toEqual([
        { step: "design", question, status: "pending" },
        { step: "design", question, status: "unanswered" },
      ]);
      const uptoSeq = sink.events.at(-1)?.seq ?? 0;
      expect(compareSnapshots(sink.events, [{ name: "after resume", run, uptoSeq }])).toEqual([]);
    } finally {
      fx.cleanup();
    }
  });

  test("Parity holds while pending", async () => {
    const fx = await createInitialisedSingleRepoFixture(["init"]);
    try {
      const question = "Which storage backend?";
      const sink = new MemorySink();
      const blocker = blockingAsk();
      const p = new Pipeline(fx.root, loadConfig(fx.root).config, {
        runtime: runtimeAsking(question),
        out: () => {},
        signal: new AbortController().signal,
        events: { sink },
        ask: blocker.ask,
        heartbeatMs: 0,
      });
      expect(await intake(p, "Add math helpers")).toBe(ID);
      const designing = design(p, ID);
      await blocker.asked;

      const pendingRun = loadRun(fx.root, ID);
      if (pendingRun === undefined) throw new Error("the pending run state is missing");
      const pendingSeq = sink.events.at(-1)?.seq ?? 0;
      expect(pendingRun.clarifications).toEqual([
        { step: "design", question, status: "pending", at: expect.any(String) },
      ]);

      blocker.answer("Postgres");
      await designing;
      p.progress.stop();

      const settledRun = loadRun(fx.root, ID);
      if (settledRun === undefined) throw new Error("the settled run state is missing");
      const settledSeq = sink.events.at(-1)?.seq ?? 0;
      expect(
        compareSnapshots(sink.events, [
          { name: "while pending", run: pendingRun, uptoSeq: pendingSeq },
          { name: "after settling", run: settledRun, uptoSeq: settledSeq },
        ]),
      ).toEqual([]);
    } finally {
      fx.cleanup();
    }
  });
});

describe("clarify wait interrupts", () => {
  const question = "Which storage backend?";

  const waitForPrompt = (
    onAsk: (signal: AbortSignal | undefined) => void = () => {},
  ): {
    ask: (question: string, initial?: string, signal?: AbortSignal) => Promise<string | undefined>;
    asked: Promise<void>;
    signal: () => AbortSignal | undefined;
  } => {
    let resolveAsked: () => void = () => {};
    const asked = new Promise<void>((resolve) => {
      resolveAsked = resolve;
    });
    let promptSignal: AbortSignal | undefined;
    return {
      ask: (_question, _initial, signal) => {
        promptSignal = signal;
        resolveAsked();
        onAsk(signal);
        return new Promise<string | undefined>((resolve) => {
          if (signal?.aborted === true) {
            resolve(undefined);
            return;
          }
          signal?.addEventListener("abort", () => resolve(undefined), { once: true });
        });
      },
      asked,
      signal: () => promptSignal,
    };
  };

  test("Ctrl-C during a design prompt prints the resume guidance", async () => {
    const fx = await createInitialisedSingleRepoFixture(["init"]);
    try {
      const controller = new AbortController();
      const sink = new MemorySink();
      const lines: string[] = [];
      let clock = 0;
      const prompt = waitForPrompt();
      const p = new Pipeline(fx.root, loadConfig(fx.root).config, {
        runtime: runtimeAsking(question),
        out: (line) => lines.push(line),
        signal: controller.signal,
        events: { sink },
        ask: prompt.ask,
        heartbeatMs: 0,
        now: () => clock,
      });
      expect(await intake(p, "Add math helpers")).toBe(ID);
      expect(p.waiting).toBe(false);
      expect(p.runId).toBe(ID);
      const driving = drive(p, ID);
      await prompt.asked;
      expect(p.waiting).toBe(true);
      expect(interruptMessage(p)).toBe(
        `answer in loomwright tui (Q), then loomwright resume ${ID}`,
      );

      clock += 10 * 60_000;
      controller.abort();
      const outcome = await driving;
      lines.length = 0;
      p.progress.tick();
      expect(lines.join("\n")).not.toContain("waiting for your answer");
      p.progress.stop();

      expect(outcome).toEqual({ id: ID, phase: "design", detail: "interrupted" });
      expect(p.waiting).toBe(false);
      expect(prompt.signal()?.aborted).toBe(true);
      const run = loadRun(fx.root, ID);
      if (run === undefined) throw new Error("the interrupted design left no run state");
      expect(run.phase).toBe("design");
      expect(run.branches["."]?.branch).toBe(`change/${ID}`);
      expect(run.clarifications).toEqual([
        { step: "design", question, status: "unanswered", at: expect.any(String) },
      ]);
      expect(run.clarifications.some((record) => record.status === "pending")).toBe(false);
      for (const file of [
        join(fx.root, `openspec/changes/${ID}/questions.md`),
        join(fx.root, `.factory/clarifications/${ID}.md`),
      ]) {
        const text = readFileSync(file, "utf8");
        expect(text).toContain("_(not answered yet)_");
        expect(text).not.toContain("_(awaiting answer)_");
      }
      expect(sink.ofType("question.raised").map((event) => event.data.status)).toEqual([
        "pending",
        "unanswered",
      ]);
      const finished = sink.ofType("agent.finished").find((event) => event.data.step === "design");
      expect(finished?.data.durationMs).toBe(0);
    } finally {
      fx.cleanup();
    }
  });

  test("Ctrl-C during a design clarify wait on an invalid spec returns interrupted", async () => {
    const fx = await createInitialisedSingleRepoFixture(["init"]);
    try {
      const controller = new AbortController();
      const prompt = waitForPrompt();
      const base = script();
      const runtime = new ScriptedRuntime(async (call) => {
        const step = await base(call);
        if (call.agent === "architect" && call.prompt.startsWith("Write the OpenSpec change"))
          return {
            edits: {
              [`openspec/changes/${ID}/proposal.md`]: "## What Changes\n- Add math helpers\n",
              [`openspec/changes/${ID}/tasks.md`]: tasksMd(TASKS),
            },
            handoff: { ...(step.handoff ?? {}), openQuestions: [question] },
          };
        return step;
      });
      const p = new Pipeline(fx.root, loadConfig(fx.root).config, {
        runtime,
        out: () => {},
        signal: controller.signal,
        ask: prompt.ask,
        heartbeatMs: 0,
      });
      expect(await intake(p, "Add math helpers")).toBe(ID);
      const driving = drive(p, ID);
      await prompt.asked;
      controller.abort();
      const outcome = await driving;
      p.progress.stop();

      expect(outcome).toEqual({ id: ID, phase: "design", detail: "interrupted" });
      expect(p.run(ID).phase).toBe("design");
      expect(p.run(ID).pausedReason).toBeUndefined();
    } finally {
      fx.cleanup();
    }
  });

  test("Ctrl-C during intake keeps the generic message and records no pending", async () => {
    const fx = await createInitialisedSingleRepoFixture(["init"]);
    try {
      const controller = new AbortController();
      const sink = new MemorySink();
      const prompt = waitForPrompt();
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
      const p = new Pipeline(fx.root, loadConfig(fx.root).config, {
        runtime,
        out: () => {},
        signal: controller.signal,
        events: { sink },
        ask: prompt.ask,
        heartbeatMs: 0,
      });
      const intakeDone = intake(p, "Add math helpers");
      await prompt.asked;
      expect(p.waiting).toBe(true);
      expect(p.runId).toBeUndefined();
      expect(p.bound).toBe(false);
      expect(interruptMessage(p)).toBe(
        "interrupt: stopping safely (state is kept; continue with `loomwright resume`)",
      );

      controller.abort();
      const id = await intakeDone;
      p.progress.stop();

      expect(id).toBe(ID);
      expect(p.waiting).toBe(false);
      const run = loadRun(fx.root, ID);
      expect(run?.clarifications).toEqual([
        { step: "intake", question, status: "unanswered", at: expect.any(String) },
      ]);
      expect(run?.clarifications.some((record) => record.status === "pending")).toBe(false);
      expect(sink.ofType("question.raised").map((event) => event.data)).toEqual([
        { step: "intake", question, status: "unanswered" },
      ]);
    } finally {
      fx.cleanup();
    }
  });
});

describe("logless runs", () => {
  test("a run with no event log resumes at seq 1 with run.started carrying its phase", async () => {
    const fx = await createInitialisedSingleRepoFixture(["init"]);
    try {
      // A run created before the event stream existed (or killed before `run.started`).
      saveRun(fx.root, newRun(ID, "Add math helpers", "awaiting-approval"));
      const sink = new MemorySink();
      const p = new Pipeline(fx.root, loadConfig(fx.root).config, {
        runtime: new ScriptedRuntime(() => ({})),
        out: () => {},
        signal: new AbortController().signal,
        events: { sink },
        heartbeatMs: 0,
      });
      const outcome = await drive(p, ID);
      p.progress.stop();

      expect(outcome).toMatchObject({ id: ID, phase: "awaiting-approval" });
      expect(sink.events[0]?.type).toBe("run.started");
      expect(sink.events[0]?.seq).toBe(1);
      expect(sink.events[0]?.data).toMatchObject({ phase: "awaiting-approval" });
      expect(reduce(sink.events).phase).toBe("awaiting-approval");
      expect(readEventLines(fx.root, ID).lines[0]?.event?.type).toBe("run.started");
    } finally {
      fx.cleanup();
    }
  });
});

describe("landed change ids", () => {
  test("a landed change's kept event log does not absorb a later change's stream", async () => {
    const fx = await createInitialisedSingleRepoFixture(["init"]);
    try {
      // `land` removes the run state and the spec but keeps the stream for replay.
      const landedLog = eventLogPath(fx.root, ID);
      mkdirSync(dirname(landedLog), { recursive: true });
      const landedLine = `${JSON.stringify({
        v: 1,
        runId: ID,
        seq: 9,
        ts: "2026-01-01T00:00:00.000Z",
        type: "run.started",
        data: { phase: "design" },
      })}\n`;
      writeFileSync(landedLog, landedLine);

      const sink = new MemorySink();
      const p = new Pipeline(fx.root, loadConfig(fx.root).config, {
        runtime: new ScriptedRuntime(script()),
        out: () => {},
        signal: new AbortController().signal,
        events: { sink },
        heartbeatMs: 0,
      });
      const id = await intake(p, "Add math helpers");
      p.progress.stop();

      expect(id).toBe(`${ID}-2`);
      expect(sink.events[0]?.type).toBe("run.started");
      expect(sink.events[0]?.seq).toBe(1);
      expect(sink.events[0]?.runId).toBe(`${ID}-2`);
      expect(readFileSync(landedLog, "utf8")).toBe(landedLine);
      expect(readEventLines(fx.root, id).lines[0]?.seq).toBe(1);
    } finally {
      fx.cleanup();
    }
  });
});

describe("heartbeats in the event stream", () => {
  const usage: Usage = {
    input: 1000,
    output: 100,
    reasoning: 0,
    cacheRead: 600,
    cacheWrite: 200,
    cost: 0.01,
  };

  /** A pipeline whose one session reports a completed step, then ticks the heartbeat. */
  const runSession = async (
    pulses: (pipeline: Pipeline) => void,
  ): Promise<{ root: string; sink: MemorySink; lines: string[]; atPulse: string[] }> => {
    const root = mkdtempSync(join(tmpdir(), "loomwright-heartbeat-"));
    const sink = new MemorySink();
    const lines: string[] = [];
    const atPulse: string[] = [];
    const config = FactoryConfig.parse({
      schemaVersion: 2,
      layout: "single",
      repos: [{ name: "app", path: ".", languages: [] }],
      models: {
        orchestrator: "anthropic/claude-sonnet-5-5",
        architect: "anthropic/claude-sonnet-5-5",
        reviewer: "anthropic/claude-sonnet-5-5",
        implementer: "anthropic/claude-sonnet-5-5",
        tester: "anthropic/claude-sonnet-5-5",
        explorer: "anthropic/claude-sonnet-5-5",
      },
    });
    let pipeline: Pipeline | undefined;
    const runtime: AgentRuntime = {
      kind: "stub",
      capabilities: {
        mcp: true,
        skills: true,
        webSearch: true,
        variants: true,
        structuredHandoff: false,
      },
      async start() {},
      async stop() {},
      async close() {},
      async checkAvailability() {
        return { ok: true };
      },
      async listModels() {
        return { ok: true, models: [] };
      },
      async listCredentials() {
        return { ok: true, credentials: [] };
      },
      async ask() {
        return undefined;
      },
      async open(spec) {
        return {
          id: "ses_test",
          provider: "anthropic",
          cancel() {},
          prompt: async () => {
            spec.onActivity?.({ kind: "step-started", model: "stub/model" });
            spec.onActivity?.({ kind: "step-done", usage });
            if (pipeline !== undefined) {
              pulses(pipeline);
              const last = lines.at(-1);
              if (last !== undefined) atPulse.push(last);
            }
            const handoff = {
              status: "done",
              task: "x",
              filesChanged: [],
              decisions: [],
              risks: [],
              openQuestions: [],
            };
            return {
              text: `Done.\n\`\`\`json\n${JSON.stringify(handoff)}\n\`\`\``,
              outcome: "succeeded",
              usage,
            };
          },
        };
      },
    };
    pipeline = new Pipeline(root, config, {
      runtime,
      out: (line) => lines.push(line),
      signal: new AbortController().signal,
      events: { sink },
      heartbeatMs: 0,
      now: () => 1000,
    });
    pipeline.bindRun(ID);
    await pipeline.call({
      changeId: ID,
      agent: "implementer-app",
      role: "implementer",
      modelRole: "implementer",
      context: { directory: root, workspace: root },
      title: "Heartbeat",
      prompt: "Do the thing.",
      step: "1.1",
    });
    pipeline.progress.stop();
    pipeline.events.close();
    return { root, sink, lines, atPulse };
  };

  test("a step-done activity streams its usage so the heartbeat keeps the token count", async () => {
    const { root, sink } = await runSession((pipeline) => pipeline.progress.tick());
    try {
      const stepDone = sink
        .ofType("agent.activity")
        .find((event) => event.data.kind === "step-done");
      expect(stepDone?.data.usage).toEqual(usage);
      const beat = sink.ofType("heartbeat")[0];
      expect(beat?.data.text).toContain("1.1 0ms");
      expect(beat?.data.text).toContain("1.9k tok");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("the heartbeat line is emitted as a heartbeat event and rendered by the sink", async () => {
    const { root, sink, lines, atPulse } = await runSession((pipeline) => pipeline.progress.tick());
    try {
      const beat = sink.ofType("heartbeat")[0];
      if (beat === undefined) throw new Error("no heartbeat event was written");
      expect(beat.data.text).toContain("running 1");
      // With the hook set the renderer prints nothing itself; the sink replays the event text.
      expect(atPulse).toEqual([beat.data.text]);
      expect(lines.filter((line) => line.includes("running 1"))).toHaveLength(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("agent.finished carries the role, outcome, duration, usage and session id", async () => {
    const { root, sink } = await runSession(() => {});
    try {
      const finished = sink.ofType("agent.finished")[0];
      if (finished === undefined) throw new Error("the agent session was not finished");
      expect(finished.data).toMatchObject({
        step: "1.1",
        role: "implementer",
        outcome: "succeeded",
        durationMs: 0,
        usage,
        sessionId: "ses_test",
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("approval events", () => {
  test("approval events carry the hash and the approver", async () => {
    const fx = await createInitialisedSingleRepoFixture(["init"]);
    try {
      const runtime = new ScriptedRuntime(script());
      expect((await cliWith(runtime, fx.root, "run", "Add math helpers")).code).toBe(ExitCode.Ok);

      const sink = new MemorySink();
      const p = new Pipeline(fx.root, loadConfig(fx.root).config, {
        runtime,
        out: () => {},
        signal: new AbortController().signal,
        events: { sink },
        heartbeatMs: 0,
      });
      await approve(p, ID);

      const approval = readApproval(fx.root, ID);
      if (approval === undefined) throw new Error("approve did not record an approval");
      const requested = sink.ofType("approval.requested");
      expect(requested).toHaveLength(1);
      expect(requested[0]?.data).toEqual({
        specHash: approval.hash,
        specCommit: approval.specCommit,
      });
      const granted = sink.ofType("approval.granted");
      expect(granted).toHaveLength(1);
      expect(granted[0]?.data).toEqual({
        approver: approval.approver,
        specHash: approval.hash,
        specCommit: approval.specCommit,
      });
    } finally {
      fx.cleanup();
    }
  });

  test("design announces the gate with the hash", async () => {
    const fx = await createInitialisedSingleRepoFixture(["init"]);
    try {
      const sink = new MemorySink();
      const p = new Pipeline(fx.root, loadConfig(fx.root).config, {
        runtime: new ScriptedRuntime(script()),
        out: () => {},
        signal: new AbortController().signal,
        events: { sink },
        heartbeatMs: 0,
      });
      expect(await intake(p, "Add math helpers")).toBe(ID);
      const result = await design(p, ID);
      p.progress.stop();

      expect(result.ok).toBe(true);
      const pending = sink.ofType("approval.pending");
      expect(pending).toHaveLength(1);
      expect(pending[0]?.data.changeDir).toBe(`openspec/changes/${ID}`);
      expect(sink.ofType("approval.requested")).toHaveLength(0);
      expect(sink.ofType("approval.granted")).toHaveLength(0);

      await approve(p, ID);
      const approval = readApproval(fx.root, ID);
      if (approval === undefined) throw new Error("approve did not record an approval");
      expect(pending[0]?.data.specHash).toBe(approval.hash);
    } finally {
      fx.cleanup();
    }
  }, 120_000);

  test("no gate is announced for an invalid spec", async () => {
    const fx = await createInitialisedSingleRepoFixture(["init"]);
    try {
      const base = script();
      const runtime = new ScriptedRuntime(async (call) => {
        if (call.agent === "architect" && call.prompt.startsWith("Write the OpenSpec change")) {
          return {
            edits: {
              [`openspec/changes/${ID}/proposal.md`]: "## What Changes\n- Add math helpers\n",
              [`openspec/changes/${ID}/tasks.md`]: tasksMd(TASKS),
            },
            handoff: { task: "design" },
          };
        }
        return base(call);
      });
      const sink = new MemorySink();
      const p = new Pipeline(fx.root, loadConfig(fx.root).config, {
        runtime,
        out: () => {},
        signal: new AbortController().signal,
        events: { sink },
        heartbeatMs: 0,
      });
      expect(await intake(p, "Add math helpers")).toBe(ID);
      const result = await design(p, ID);
      p.progress.stop();

      expect(result.ok).toBe(false);
      expect(p.run(ID).phase).toBe("paused");
      expect(sink.ofType("approval.pending")).toHaveLength(0);
      expect(sink.ofType("run.paused").length).toBeGreaterThan(0);
      expect(reduce(sink.events).pendingApproval).toBeNull();
    } finally {
      fx.cleanup();
    }
  }, 120_000);

  test("the terminal output is unchanged: approval.pending prints nothing", () => {
    const pending = RunEvent.parse({
      v: 1,
      runId: ID,
      seq: 1,
      ts: "1970-01-01T00:00:00.000Z",
      type: "approval.pending",
      data: { specHash: "hash", changeDir: `openspec/changes/${ID}` },
    });
    expect(replay([pending])).toEqual([]);
  });
});

describe("failed-task pauses", () => {
  test("a failed-task pause keeps reduce(events) equal to projectRunState(run)", async () => {
    const fx = await createInitialisedSingleRepoFixture(["init"]);
    try {
      const runtime = new ScriptedRuntime(
        factoryScript({
          changeId: ID,
          summary: "Math helpers",
          repos: ["app"],
          tasks: TASKS,
          implement: () => ({
            handoff: {
              status: "blocked",
              task: "1.1",
              risks: ["needs a decision only a human can make"],
            },
          }),
        }),
      );
      expect((await cliWith(runtime, fx.root, "run", "Add math helpers")).code).toBe(ExitCode.Ok);

      const sink = new MemorySink();
      const p = new Pipeline(fx.root, loadConfig(fx.root).config, {
        runtime,
        out: () => {},
        signal: new AbortController().signal,
        events: { sink },
        heartbeatMs: 0,
      });
      await approve(p, ID);
      await drive(p, ID);
      p.progress.stop();

      const run = loadRun(fx.root, ID);
      if (run === undefined) throw new Error("the failed task left no run state");
      expect(run.phase).toBe("paused");
      expect(run.pausedReason).toContain("failed: 1.1");
      const approval = readApproval(fx.root, ID);
      const uptoSeq = sink.events.at(-1)?.seq ?? 0;
      expect(
        compareSnapshots(sink.events, [{ name: "after the failed task", run, uptoSeq }], {
          approvalOf: () => approval,
        }),
      ).toEqual([]);
    } finally {
      fx.cleanup();
    }
  }, 120_000);
});

describe("gate events", () => {
  test("gate.finished carries an output reference, never the output text", async () => {
    const fx = await createInitialisedSingleRepoFixture(["init"]);
    try {
      const configFile = join(fx.root, "factory.config.jsonc");
      writeFileSync(
        configFile,
        readFileSync(configFile, "utf8").replace(
          '"overrides": {}',
          `"overrides": ${JSON.stringify({ app: PASS_ALL })}`,
        ),
      );
      await fixtureGit(fx.root, "commit", "-q", "-am", "chore: configure the factory");
      const runtime = new ScriptedRuntime(script());
      expect((await cliWith(runtime, fx.root, "run", "Add math helpers")).code).toBe(ExitCode.Ok);
      const approved = await cliWith(runtime, fx.root, "approve", ID);
      expect({ code: approved.code, err: approved.err }).toEqual({ code: ExitCode.Ok, err: "" });

      const events = readFileSync(eventLogPath(fx.root, ID), "utf8")
        .split("\n")
        .filter((line) => line.trim() !== "")
        .map((line): RunEvent => RunEvent.parse(JSON.parse(line)));
      const finished = events.filter((event) => event.type === "gate.finished");
      expect(finished.length).toBeGreaterThan(0);
      for (const event of finished) {
        expect(event.data).not.toHaveProperty("output");
        const ref = event.data.outputRef;
        expect(ref?.path.startsWith(".factory/logs/")).toBe(true);
        if (ref === undefined) continue;
        const log = readFileSync(join(fx.root, ref.path));
        const line = log.subarray(ref.offset, ref.offset + ref.bytes).toString();
        const entry: unknown = JSON.parse(line);
        expect(entry).toMatchObject({ kind: "gate", status: event.data.status });
        expect(entry).toHaveProperty("output");
      }
      const reports = events.filter((event) => event.type === "gate.report");
      expect(reports.length).toBeGreaterThan(0);
      for (const event of reports) expect(event.data.durationMs).toBeGreaterThanOrEqual(0);
    } finally {
      fx.cleanup();
    }
  }, 120_000);
});

describe("only the orchestrator writes events", () => {
  test("only the orchestrator constructs the emitter", () => {
    const dir = join(import.meta.dir, "../src/pipeline");
    for (const file of readdirSync(dir)) {
      if (!file.endsWith(".ts") || file === "context.ts") continue;
      const source = readFileSync(join(dir, file), "utf8");
      expect(source).not.toMatch(/from "\.\.\/events\/(?:emitter|jsonl)\.ts"/);
    }
  });
});
