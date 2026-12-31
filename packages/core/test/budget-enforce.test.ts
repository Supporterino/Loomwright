import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { factoryScript, type ScriptedTask } from "../../../test/fixtures/factory-script.ts";
import { ScriptedRuntime, USAGE_PER_TURN } from "../../../test/fixtures/scripted-runtime.ts";
import {
  createInitialisedSingleRepoFixture,
  type Fixture,
  fixtureGit,
} from "../../../test/fixtures/workspaces.ts";
import { cliWith } from "../../../test/helpers.ts";
import { accountUsage } from "../src/budget/accounting.ts";
import {
  BudgetExceededError,
  checkBudget,
  checkTaskBudget,
  resolveCaps,
  spendOfUsage,
  withTaskBudget,
} from "../src/budget/enforce.ts";
import { FactoryConfig } from "../src/config/schema.ts";
import { MemorySink } from "../src/events/memory.ts";
import { RunEvent } from "../src/events/protocol.ts";
import { readEvents } from "../src/events/reader.ts";
import { TerminalSink } from "../src/events/terminal.ts";
import { ExitCode } from "../src/exit-codes.ts";
import { GraphUpdater } from "../src/graph/updater.ts";
import { Pipeline } from "../src/pipeline/context.ts";
import { writePauseReport } from "../src/pipeline/finish.ts";
import { PipelineTaskRunner } from "../src/pipeline/implement.ts";
import { Progress } from "../src/pipeline/progress.ts";
import type { AgentRuntime, AgentSession, SessionSpec, Turn, Usage } from "../src/runtime/types.ts";
import { withFileLock } from "../src/state/files.ts";
import { loadRun, newRun, saveRun, TaskState } from "../src/state/run.ts";
import { recordUsage, type UsageEntry } from "../src/usage/usage.ts";

const ID = "h1";
const MODEL = "anthropic/claude-sonnet-5-5";

const usage = (parts: Partial<Usage> = {}): Usage => ({
  input: 0,
  output: 0,
  reasoning: 0,
  cacheRead: 0,
  cacheWrite: 0,
  cost: 0,
  ...parts,
});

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
  {
    id: "1.2",
    title: "Add a divide helper",
    repo: "app",
    deps: [],
    touches: ["src/div.ts"],
    file: "src/div.ts",
    content: "export const div = (a: number, b: number): number => a / b;\n",
  },
];

function makeConfig(options: {
  readonly mode?: "report" | "warn" | "enforce";
  readonly maxTokens?: number;
  readonly maxCost?: number;
  readonly taskMaxTokens?: number;
  readonly taskMaxCost?: number;
  readonly warnAt?: number;
}): FactoryConfig {
  return FactoryConfig.parse({
    schemaVersion: 5,
    layout: "single",
    repos: [{ name: "app", path: ".", languages: ["typescript"] }],
    models: {
      orchestrator: MODEL,
      architect: MODEL,
      reviewer: MODEL,
      implementer: MODEL,
      tester: MODEL,
      explorer: MODEL,
    },
    gates: { overrides: { app: PASS_ALL } },
    tokens: {
      mode: options.mode ?? "enforce",
      budgets: {
        ...(options.maxTokens === undefined && options.maxCost === undefined
          ? {}
          : {
              change: {
                ...(options.maxTokens === undefined ? {} : { maxTokens: options.maxTokens }),
                ...(options.maxCost === undefined ? {} : { maxCost: options.maxCost }),
              },
            }),
        ...(options.taskMaxTokens === undefined && options.taskMaxCost === undefined
          ? {}
          : {
              task: {
                ...(options.taskMaxTokens === undefined
                  ? {}
                  : { maxTokens: options.taskMaxTokens }),
                ...(options.taskMaxCost === undefined ? {} : { maxCost: options.taskMaxCost }),
              },
            }),
        ...(options.warnAt === undefined ? {} : { warnAt: options.warnAt }),
      },
    },
  });
}

/** Delegates to a scripted runtime while replacing each turn's usage. */
class UsageRuntime implements AgentRuntime {
  #index = 0;
  constructor(
    readonly inner: AgentRuntime,
    readonly usageFor: (call: { agent: string; prompt: string; index: number }) => Usage,
  ) {}
  get kind(): string {
    return this.inner.kind;
  }
  get capabilities(): AgentRuntime["capabilities"] {
    return this.inner.capabilities;
  }
  start(): Promise<void> {
    return this.inner.start();
  }
  stop(): Promise<void> {
    return this.inner.stop();
  }
  close(): Promise<void> {
    return this.inner.close();
  }
  checkAvailability(): ReturnType<AgentRuntime["checkAvailability"]> {
    return this.inner.checkAvailability();
  }
  listModels(): ReturnType<AgentRuntime["listModels"]> {
    return this.inner.listModels();
  }
  listCredentials(): ReturnType<AgentRuntime["listCredentials"]> {
    return this.inner.listCredentials();
  }
  ask(question: string, initial?: string, signal?: AbortSignal): ReturnType<AgentRuntime["ask"]> {
    return this.inner.ask(question, initial, signal);
  }
  async open(spec: SessionSpec): Promise<AgentSession> {
    const session = await this.inner.open(spec);
    return {
      id: session.id,
      provider: session.provider,
      cancel: () => session.cancel(),
      prompt: async (text: string, signal?: AbortSignal): Promise<Turn> => {
        const index = this.#index++;
        const turn = await session.prompt(text, signal);
        return { ...turn, usage: this.usageFor({ agent: spec.agent, prompt: text, index }) };
      },
    };
  }
}

class HoldingRuntime implements AgentRuntime {
  #next = 0;
  readonly kind = "holding";
  readonly capabilities = {
    mcp: true,
    skills: true,
    webSearch: true,
    variants: true,
    structuredHandoff: false,
  };
  constructor(readonly calls: { agent: string; prompt: string }[] = []) {}
  async start(): Promise<void> {}
  async stop(): Promise<void> {}
  async close(): Promise<void> {}
  async checkAvailability() {
    return { ok: true } as const;
  }
  async listModels() {
    return { ok: true, models: [] } as const;
  }
  async listCredentials() {
    return { ok: true, credentials: [] } as const;
  }
  async ask() {
    return undefined;
  }
  async open(spec: SessionSpec): Promise<AgentSession> {
    const id = `ses_${++this.#next}`;
    return {
      id,
      provider: "test",
      cancel: () => {},
      prompt: async (text: string): Promise<Turn> => {
        this.calls.push({ agent: spec.agent, prompt: text });
        return {
          text: 'Done.\n```json\n{"status":"done","task":"x"}\n```',
          outcome: "succeeded",
          usage: { ...USAGE_PER_TURN },
        };
      },
    };
  }
}

const tempRoots: string[] = [];
afterEach(() => {
  for (const dir of tempRoots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "loomwright-budget-enforce-"));
  tempRoots.push(root);
  const run = newRun(ID, "Add math helpers", "design");
  run.branches["."] = { branch: `change/${ID}`, base: "HEAD" };
  saveRun(root, run);
  return root;
}

function pipeline(
  root: string,
  config: FactoryConfig,
  runtime: AgentRuntime,
  lines: string[] = [],
  sink = new MemorySink(),
): Pipeline {
  const p = new Pipeline(root, config, {
    runtime,
    out: (line) => lines.push(line),
    signal: new AbortController().signal,
    events: { sink },
    heartbeatMs: 0,
  });
  p.bindRun(ID);
  return p;
}

let callIndex = 0;
const call = (p: Pipeline, step = "design", kind?: "attempt" | "step") =>
  p.call({
    changeId: ID,
    agent: "architect",
    role: "architect",
    modelRole: "architect",
    context: { directory: p.root, workspace: p.root },
    title: `turn ${++callIndex}`,
    step,
    ...(kind === undefined ? {} : { kind }),
    prompt: `Do ${step}`,
  });

const ledgerEntry = (overrides: Partial<UsageEntry> & { usage: Usage }): UsageEntry => ({
  at: "2026-12-31T10:00:00.000Z",
  sessionId: "s1",
  agent: "architect",
  role: "architect",
  model: MODEL,
  step: "design",
  kind: "step",
  ...overrides,
});

async function configureFixture(root: string, tokens: Record<string, unknown>): Promise<void> {
  const file = join(root, "factory.config.jsonc");
  const text = readFileSync(file, "utf8").replace(
    '"overrides": {}',
    `"overrides": ${JSON.stringify({ app: PASS_ALL })}`,
  );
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
  await fixtureGit(root, "commit", "-q", "-am", "chore: configure tokens");
}

const scriptRuntime = (options: { implementActivity?: boolean } = {}) =>
  new UsageRuntime(
    new ScriptedRuntime(
      factoryScript({
        changeId: ID,
        summary: "Math helpers",
        repos: ["app"],
        tasks: TASKS,
        ...(options.implementActivity === true
          ? {
              implement: (task) => ({
                edits: { [task.file]: task.content },
                handoff: { task: task.id },
                activity: { kind: "step-done", usage: usage({ input: 10_000 }) },
              }),
            }
          : {}),
      }),
    ),
    (c) =>
      options.implementActivity === true && c.agent.startsWith("implementer-")
        ? usage({ input: 10_000 })
        : { ...USAGE_PER_TURN },
  );

describe("budget enforcement", () => {
  test("scenario: Report mode does not pause over a configured cap", async () => {
    const root = tempRoot();
    const lines: string[] = [];
    const sink = new MemorySink();
    const runtime = new UsageRuntime(new ScriptedRuntime(() => ({ handoff: { task: "x" } })), () =>
      usage({ input: 100 }),
    );
    const p = pipeline(root, makeConfig({ mode: "report", maxTokens: 10 }), runtime, lines, sink);
    const result = await call(p);
    p.progress.stop();

    expect(result.outcome).toBe("succeeded");
    expect(loadRun(root, ID)?.phase).toBe("design");
    expect(sink.ofType("budget.warning")).toHaveLength(0);
    expect(sink.ofType("budget.exceeded")).toHaveLength(0);
    expect(lines.some((line) => line.includes("budget"))).toBe(false);
  });

  test("scenario: Crossing the warn threshold warns once", async () => {
    const root = tempRoot();
    const lines: string[] = [];
    const sink = new MemorySink();
    const spend = [800, 50];
    const runtime = new UsageRuntime(new ScriptedRuntime(() => ({ handoff: { task: "x" } })), (c) =>
      usage({ input: spend[c.index] ?? 0 }),
    );
    const p = pipeline(
      root,
      makeConfig({ mode: "warn", maxTokens: 1000, warnAt: 0.8 }),
      runtime,
      lines,
      sink,
    );
    await call(p, "design");
    await call(p, "context-packs");
    p.progress.stop();

    const warnings = sink.ofType("budget.warning");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.data).toMatchObject({
      scope: "change",
      limit: "tokens",
      spent: 800,
      cap: 1000,
      warnAt: 0.8,
    });
    const warningLines = lines.filter((line) => line.includes("budget warning"));
    expect(warningLines).toHaveLength(1);
    expect(warningLines[0]).toContain("80%");
  });

  test("scenario: Usage below the threshold emits no event", async () => {
    const root = tempRoot();
    const lines: string[] = [];
    const sink = new MemorySink();
    const runtime = new UsageRuntime(new ScriptedRuntime(() => ({ handoff: { task: "x" } })), () =>
      usage({ input: 790 }),
    );
    const p = pipeline(
      root,
      makeConfig({ mode: "warn", maxTokens: 1000, warnAt: 0.8 }),
      runtime,
      lines,
      sink,
    );
    await call(p);
    p.progress.stop();

    expect(sink.ofType("budget.warning")).toHaveLength(0);
    expect(lines.some((line) => line.includes("budget warning"))).toBe(false);
  });

  test("scenario: Pre-turn check blocks a turn already over the cap", async () => {
    const fx: Fixture = await createInitialisedSingleRepoFixture(["init"]);
    try {
      await configureFixture(fx.root, {
        mode: "enforce",
        budgets: { change: { maxTokens: 1_000_000 } },
      });
      const runtime = scriptRuntime();
      expect((await cliWith(runtime, fx.root, "run", "Add math helpers")).code).toBe(ExitCode.Ok);
      const approve = await cliWith(runtime, fx.root, "approve", ID, "--no-continue");
      expect(approve.code).toBe(ExitCode.Ok);
      await recordUsage(
        fx.root,
        ID,
        ledgerEntry({ usage: usage({ input: 1_000_000 }), step: "design" }),
      );
      const promptsBefore =
        runtime.inner instanceof ScriptedRuntime ? runtime.inner.calls.length : 0;
      const resumed = await cliWith(runtime, fx.root, "resume", ID);
      expect(resumed.code).toBe(ExitCode.Paused);
      if (runtime.inner instanceof ScriptedRuntime)
        expect(runtime.inner.calls.length).toBe(promptsBefore);
      const run = loadRun(fx.root, ID);
      expect(run?.phase).toBe("paused");
      expect(run?.pausedReason).toBe("budget");
      expect(existsSync(join(fx.root, ".factory/reports", `${ID}-paused.md`))).toBe(true);
    } finally {
      fx.cleanup();
    }
  }, 120_000);

  test("scenario: In-turn usage update interrupts the turn", async () => {
    const fx: Fixture = await createInitialisedSingleRepoFixture(["init"]);
    try {
      await configureFixture(fx.root, {
        mode: "enforce",
        budgets: { change: { maxTokens: 10_000 } },
      });
      const runtime = scriptRuntime({ implementActivity: true });
      expect((await cliWith(runtime, fx.root, "run", "Add math helpers")).code).toBe(ExitCode.Ok);
      const approve = await cliWith(runtime, fx.root, "approve", ID);
      expect(approve.code).toBe(ExitCode.Paused);
      const run = loadRun(fx.root, ID);
      expect(run?.phase).toBe("paused");
      expect(run?.pausedReason).toBe("budget");
      expect(run?.tasks.every((task) => task.status !== "failed")).toBe(true);
      const events = readEvents(fx.root, ID).events;
      expect(events.some((event) => event.type === "budget.exceeded")).toBe(true);
      expect(events.some((event) => event.type === "run.paused")).toBe(true);
      const finished = events.filter(
        (event) => event.type === "agent.finished" && event.data.outcome === "interrupted",
      );
      expect(finished.length).toBeGreaterThan(0);
    } finally {
      fx.cleanup();
    }
  }, 120_000);

  test("scenario: Change cap pauses during design", async () => {
    const fx: Fixture = await createInitialisedSingleRepoFixture(["init"]);
    try {
      await configureFixture(fx.root, {
        mode: "enforce",
        budgets: { change: { maxCost: 1 } },
      });
      const runtime = new UsageRuntime(
        new ScriptedRuntime(
          factoryScript({ changeId: ID, summary: "Math helpers", repos: ["app"], tasks: TASKS }),
        ),
        (c) =>
          c.agent === "orchestrator"
            ? usage({ input: 10, cost: 0 })
            : usage({ input: 10, cost: 1.01 }),
      );
      const result = await cliWith(runtime, fx.root, "run", "Add math helpers");
      expect(result.code).toBe(ExitCode.Paused);
      const run = loadRun(fx.root, ID);
      expect(run?.phase).toBe("paused");
      expect(run?.pausedReason).toBe("budget");
      expect(run?.tasks).toHaveLength(0);
      expect(run?.tasks.some((task) => task.status === "failed")).toBe(false);
    } finally {
      fx.cleanup();
    }
  }, 120_000);

  test("intake step-done usage warns and aborts when it crosses the change cap", async () => {
    const root = tempRoot();
    const lines: string[] = [];
    const sink = new MemorySink();
    const runtime = new ScriptedRuntime(() => ({
      handoff: { task: "x" },
      activity: [
        { kind: "step-done", usage: usage({ input: 80 }) },
        { kind: "step-done", usage: usage({ input: 30 }) },
      ],
    }));
    const p = pipeline(
      root,
      makeConfig({ mode: "enforce", maxTokens: 100, warnAt: 0.8 }),
      runtime,
      lines,
      sink,
    );
    const result = await p.call({
      changeId: "intake",
      agent: "orchestrator",
      role: "orchestrator",
      modelRole: "orchestrator",
      context: { directory: p.root, workspace: p.root },
      title: "intake",
      step: "intake",
      prompt: "intake",
    });
    p.progress.stop();

    expect(result.outcome).toBe("interrupted");
    expect(result.problem).toContain("change tokens cap exceeded");
    expect(p.budgetExceeded).toMatchObject({ scope: "change", limit: "tokens", cap: 100 });
    expect(runtime.calls).toHaveLength(1);
    expect(sink.ofType("budget.warning")).toHaveLength(1);
    expect(sink.ofType("budget.exceeded")).toHaveLength(1);
    expect(lines.filter((line) => line.includes("budget warning"))).toHaveLength(1);
  });

  test("intake budget warnings replay when the run stream binds", async () => {
    const root = tempRoot();
    const sink = new MemorySink();
    const runtime = new ScriptedRuntime(() => ({
      handoff: { task: "x" },
      activity: { kind: "step-done", usage: usage({ input: 800 }) },
    }));
    const p = new Pipeline(root, makeConfig({ mode: "warn", maxTokens: 1000, warnAt: 0.8 }), {
      runtime,
      out: () => {},
      signal: new AbortController().signal,
      events: { sink },
      heartbeatMs: 0,
    });
    const result = await p.call({
      changeId: "intake",
      agent: "orchestrator",
      role: "orchestrator",
      modelRole: "orchestrator",
      context: { directory: p.root, workspace: p.root },
      title: "intake",
      step: "intake",
      prompt: "intake",
    });
    expect(result.outcome).toBe("succeeded");
    expect(sink.ofType("budget.warning")).toHaveLength(0);
    p.bindRun(ID);
    p.flushBudgetWarnings();
    expect(sink.ofType("budget.warning")).toHaveLength(1);
    p.progress.stop();
  });

  test("clarify follow-up is blocked when the returned turn usage crosses the cap", async () => {
    const root = tempRoot();
    const runtime = new ScriptedRuntime(() => ({ handoff: { task: "x" } }));
    const p = pipeline(root, makeConfig({ mode: "enforce", maxTokens: 100 }), runtime);
    await expect(
      p.call({
        changeId: ID,
        agent: "architect",
        role: "architect",
        modelRole: "architect",
        context: { directory: p.root, workspace: p.root },
        title: "clarify turn",
        step: "design",
        prompt: "Do design",
        clarify: async () => "answer",
      }),
    ).rejects.toThrow(BudgetExceededError);
    p.progress.stop();

    expect(runtime.calls).toHaveLength(1);
  });

  test("retry follow-up is blocked when the returned turn usage crosses the cap", async () => {
    const root = tempRoot();
    const runtime = new ScriptedRuntime(() => ({ handoff: { task: "x" } }));
    const p = pipeline(root, makeConfig({ mode: "enforce", maxTokens: 100 }), runtime);
    await expect(
      p.call({
        changeId: ID,
        agent: "architect",
        role: "architect",
        modelRole: "architect",
        context: { directory: p.root, workspace: p.root },
        title: "retry turn",
        step: "design",
        prompt: "Do design",
        retry: async (_handoff, attempt) => (attempt === 1 ? "repair" : undefined),
      }),
    ).rejects.toThrow(BudgetExceededError);
    p.progress.stop();

    expect(runtime.calls).toHaveLength(1);
  });

  test("run --max-cost aborts a runaway intake turn", async () => {
    const fx: Fixture = await createInitialisedSingleRepoFixture(["init"]);
    try {
      const base = factoryScript({
        changeId: ID,
        summary: "Math helpers",
        repos: ["app"],
        tasks: TASKS,
      });
      const runtime = new ScriptedRuntime(async (call) => {
        const step = await base(call);
        if (call.agent !== "orchestrator") return step;
        return {
          ...step,
          activity: { kind: "step-done" as const, usage: usage({ cost: 0.02 }) },
        };
      });
      const result = await cliWith(
        runtime,
        fx.root,
        "run",
        "Add math helpers",
        "--max-cost",
        "0.005",
      );
      expect(result.code).toBe(ExitCode.Paused);
      expect(result.out).toContain(`.factory/reports/${ID}-paused.md`);
      expect(result.out).toContain(`loomwright resume ${ID} --raise-budget cost`);
      expect(runtime.calls.filter((call) => call.agent !== "orchestrator")).toHaveLength(0);
      const run = loadRun(fx.root, ID);
      expect(run?.phase).toBe("paused");
      expect(run?.pausedReason).toBe("budget");
      expect(run?.budgetOverride?.maxCost).toBe(0.005);
      expect(accountUsage(fx.root, ID).change.cost).toBeGreaterThan(0.005);
      const report = readFileSync(join(fx.root, ".factory/reports", `${ID}-paused.md`), "utf8");
      expect(report).toContain("one-off `--max-cost` cap");
      expect(report).toContain(`loomwright resume ${ID} --raise-budget cost`);
      const events = readEvents(fx.root, ID).events;
      expect(events.some((event) => event.type === "budget.exceeded")).toBe(true);
      expect(events.some((event) => event.type === "run.paused")).toBe(true);
    } finally {
      fx.cleanup();
    }
  }, 120_000);

  test("Change caps cover intake: change cap pauses during intake", async () => {
    const fx: Fixture = await createInitialisedSingleRepoFixture(["init"]);
    try {
      await configureFixture(fx.root, {
        mode: "enforce",
        budgets: { change: { maxCost: 1 } },
      });
      const scripted = new ScriptedRuntime(
        factoryScript({ changeId: ID, summary: "Math helpers", repos: ["app"], tasks: TASKS }),
      );
      const runtime = new UsageRuntime(scripted, (c) =>
        c.agent === "orchestrator"
          ? usage({ input: 10, cost: 1.01 })
          : usage({ input: 10, cost: 0 }),
      );
      const result = await cliWith(runtime, fx.root, "run", "Add math helpers");
      expect(result.code).toBe(ExitCode.Paused);
      expect(result.out).toContain(`.factory/reports/${ID}-paused.md`);
      expect(scripted.calls.filter((call) => call.agent !== "orchestrator")).toHaveLength(0);
      const run = loadRun(fx.root, ID);
      expect(run?.phase).toBe("paused");
      expect(run?.pausedReason).toBe("budget");
      expect(run?.budgetOverride).toBeUndefined();
      expect(accountUsage(fx.root, ID).change.cost).toBeCloseTo(1.01, 6);
      const report = readFileSync(join(fx.root, ".factory/reports", `${ID}-paused.md`), "utf8");
      expect(report).toContain("change cost cap");
      expect(report).toContain(`loomwright resume ${ID} --raise-budget cost`);
      const events = readEvents(fx.root, ID).events;
      expect(events.some((event) => event.type === "budget.exceeded")).toBe(true);
      expect(events.some((event) => event.type === "run.paused")).toBe(true);
    } finally {
      fx.cleanup();
    }
  }, 120_000);

  test("scenario: Task cap pauses the change once", async () => {
    const fx: Fixture = await createInitialisedSingleRepoFixture(["init"]);
    try {
      await configureFixture(fx.root, {
        mode: "enforce",
        budgets: { task: { maxTokens: 100 } },
      });
      const first = TASKS[0];
      const second = TASKS[1];
      if (first === undefined || second === undefined) throw new Error("missing fixture tasks");
      const tasks: ScriptedTask[] = [first, { ...second, deps: ["1.1"] }];
      const runtime = new UsageRuntime(
        new ScriptedRuntime(
          factoryScript({ changeId: ID, summary: "Math helpers", repos: ["app"], tasks }),
        ),
        (c) => (c.agent.startsWith("implementer-") ? usage({ input: 120 }) : usage({ input: 10 })),
      );
      expect((await cliWith(runtime, fx.root, "run", "Add math helpers")).code).toBe(ExitCode.Ok);
      const approve = await cliWith(runtime, fx.root, "approve", ID);
      expect(approve.code).toBe(ExitCode.Paused);
      const run = loadRun(fx.root, ID);
      const failed = run?.tasks.find((task) => task.id === "1.1");
      const dependent = run?.tasks.find((task) => task.id === "1.2");
      expect(run?.phase).toBe("paused");
      expect(run?.pausedReason).toBe("budget");
      expect(failed).toMatchObject({ status: "failed", failures: 1 });
      expect(failed?.lastError).toContain("budgets.task.maxTokens");
      expect(failed?.lastError).toContain("120");
      expect(dependent?.status).toBe("cancelled");
      const report = readFileSync(join(fx.root, ".factory/reports", `${ID}-paused.md`), "utf8");
      expect(report).toContain(`loomwright retry ${ID} --task 1.1`);
      const refused = await cliWith(runtime, fx.root, "resume", ID);
      expect(refused.code).toBe(ExitCode.Precondition);
      expect(refused.err).toContain("tokens.budgets.task.maxTokens");
      expect(refused.err).toContain(`loomwright retry ${ID} --task 1.1`);
      expect(loadRun(fx.root, ID)?.pausedReason).toBe("budget");
      expect(readFileSync(join(fx.root, ".factory/reports", `${ID}-paused.md`), "utf8")).toBe(
        report,
      );
      const events = readEvents(fx.root, ID).events;
      const attempts = events.filter(
        (event) =>
          event.type === "agent.started" &&
          event.data.agent !== undefined &&
          String(event.data.agent).startsWith("implementer"),
      );
      expect(attempts).toHaveLength(1);
      expect(events.some((event) => event.type === "budget.exceeded")).toBe(true);
      expect(events.some((event) => event.type === "run.paused")).toBe(true);
    } finally {
      fx.cleanup();
    }
  }, 120_000);

  test("scenario: Retry and resume start a new attempt after raising the task cap", async () => {
    const fx: Fixture = await createInitialisedSingleRepoFixture(["init"]);
    try {
      await configureFixture(fx.root, {
        mode: "enforce",
        budgets: { task: { maxTokens: 100 } },
      });
      const first = TASKS[0];
      const second = TASKS[1];
      if (first === undefined || second === undefined) throw new Error("missing fixture tasks");
      const tasks: ScriptedTask[] = [first, { ...second, deps: ["1.1"] }];
      let implementerTurns = 0;
      const runtime = new UsageRuntime(
        new ScriptedRuntime(
          factoryScript({ changeId: ID, summary: "Math helpers", repos: ["app"], tasks }),
        ),
        (c) => {
          if (!c.agent.startsWith("implementer-")) return usage({ input: 10 });
          implementerTurns += 1;
          return usage({ input: implementerTurns === 1 ? 120 : 10 });
        },
      );
      expect((await cliWith(runtime, fx.root, "run", "Add math helpers")).code).toBe(ExitCode.Ok);
      const approve = await cliWith(runtime, fx.root, "approve", ID);
      expect(approve.code).toBe(ExitCode.Paused);
      const paused = loadRun(fx.root, ID);
      expect(paused?.pausedReason).toBe("budget");
      expect(paused?.tasks.find((task) => task.id === "1.1")).toMatchObject({
        status: "failed",
        failures: 1,
      });
      const attemptsBefore = readEvents(fx.root, ID).events.filter(
        (event) => event.type === "agent.started" && event.data.step === "1.1",
      ).length;
      expect(attemptsBefore).toBe(1);

      // Retry keeps the 120 tokens of cumulative task spend: with the cap still at 100 the next
      // attempt fails the pre-turn check and opens no session.
      const retryAtCap = await cliWith(runtime, fx.root, "retry", ID, "--task", "1.1");
      expect(retryAtCap.code).toBe(ExitCode.Ok);
      expect(loadRun(fx.root, ID)?.tasks.find((task) => task.id === "1.1")?.status).toBe("pending");
      const stillOver = await cliWith(runtime, fx.root, "resume", ID);
      expect(stillOver.code).toBe(ExitCode.Paused);
      const stillPaused = loadRun(fx.root, ID);
      expect(stillPaused?.pausedReason).toBe("budget");
      expect(stillPaused?.tasks.find((task) => task.id === "1.1")).toMatchObject({
        status: "failed",
        failures: 1,
      });
      expect(stillPaused?.tasks.find((task) => task.id === "1.1")?.lastError).toContain(
        "budgets.task.maxTokens",
      );
      expect(stillPaused?.tasks.find((task) => task.id === "1.1")?.lastError).toContain("120");
      const attemptsStill = readEvents(fx.root, ID).events.filter(
        (event) => event.type === "agent.started" && event.data.step === "1.1",
      );
      expect(attemptsStill).toHaveLength(attemptsBefore);

      await configureFixture(fx.root, {
        mode: "enforce",
        budgets: { task: { maxTokens: 200 } },
      });
      const retry = await cliWith(runtime, fx.root, "retry", ID, "--task", "1.1");
      expect(retry.code).toBe(ExitCode.Ok);
      expect(loadRun(fx.root, ID)?.tasks.find((task) => task.id === "1.1")?.status).toBe("pending");

      const resumed = await cliWith(runtime, fx.root, "resume", ID);
      expect(resumed.code).toBe(ExitCode.Ok);
      const attemptsAfter = readEvents(fx.root, ID).events.filter(
        (event) => event.type === "agent.started" && event.data.step === "1.1",
      );
      expect(attemptsAfter.length).toBeGreaterThan(attemptsBefore);
    } finally {
      fx.cleanup();
    }
  }, 120_000);

  test("scenario: Task cap pauses the change once on a pre-turn resume", async () => {
    const fx: Fixture = await createInitialisedSingleRepoFixture(["init"]);
    try {
      await configureFixture(fx.root, {
        mode: "enforce",
        budgets: { task: { maxTokens: 100 } },
      });
      // One task keeps the cap check deterministic: an independent task could run first.
      const runtime = new UsageRuntime(
        new ScriptedRuntime(
          factoryScript({
            changeId: ID,
            summary: "Math helpers",
            repos: ["app"],
            tasks: TASKS.slice(0, 1),
          }),
        ),
        () => ({ ...USAGE_PER_TURN }),
      );
      expect((await cliWith(runtime, fx.root, "run", "Add math helpers")).code).toBe(ExitCode.Ok);
      const approve = await cliWith(runtime, fx.root, "approve", ID, "--no-continue");
      expect(approve.code).toBe(ExitCode.Ok);
      await recordUsage(
        fx.root,
        ID,
        ledgerEntry({
          agent: "implementer-app",
          role: "implementer",
          step: "1.1",
          kind: "attempt",
          attempt: 1,
          usage: usage({ input: 120 }),
        }),
      );
      const resumed = await cliWith(runtime, fx.root, "resume", ID);
      expect(resumed.code).toBe(ExitCode.Paused);
      const run = loadRun(fx.root, ID);
      expect(run?.phase).toBe("paused");
      expect(run?.pausedReason).toBe("budget");
      expect(run?.tasks.find((task) => task.id === "1.1")).toMatchObject({
        status: "failed",
        failures: 1,
      });
      const events = readEvents(fx.root, ID).events;
      expect(
        events.some((event) => event.type === "agent.started" && event.data.step === "1.1"),
      ).toBe(false);
      const exceeded = events.filter((event) => event.type === "budget.exceeded");
      expect(exceeded).toHaveLength(1);
      expect(exceeded[0]?.data).toMatchObject({
        scope: "task",
        limit: "tokens",
        spent: 120,
        cap: 100,
        task: "1.1",
      });
      expect(events.some((event) => event.type === "run.paused")).toBe(true);
    } finally {
      fx.cleanup();
    }
  }, 120_000);

  test("scenario: Report mode does not enforce task caps", async () => {
    const fx: Fixture = await createInitialisedSingleRepoFixture(["init"]);
    try {
      await configureFixture(fx.root, {
        mode: "report",
        budgets: { task: { maxTokens: 100 } },
      });
      const runtime = new UsageRuntime(
        new ScriptedRuntime(
          factoryScript({ changeId: ID, summary: "Math helpers", repos: ["app"], tasks: TASKS }),
        ),
        (c) => (c.agent.startsWith("implementer-") ? usage({ input: 120 }) : usage({ input: 10 })),
      );
      expect((await cliWith(runtime, fx.root, "run", "Add math helpers")).code).toBe(ExitCode.Ok);
      expect((await cliWith(runtime, fx.root, "approve", ID)).code).toBe(ExitCode.Ok);
    } finally {
      fx.cleanup();
    }
  }, 120_000);

  test("scenario: Change cap pauses while tasks are under their own caps", async () => {
    const fx: Fixture = await createInitialisedSingleRepoFixture(["init"]);
    try {
      await configureFixture(fx.root, {
        mode: "enforce",
        budgets: { change: { maxTokens: 10_500 }, task: { maxTokens: 5_000 } },
      });
      const runtime = scriptRuntime();
      expect((await cliWith(runtime, fx.root, "run", "Add math helpers")).code).toBe(ExitCode.Ok);
      const approve = await cliWith(runtime, fx.root, "approve", ID);
      expect(approve.code).toBe(ExitCode.Paused);
      const run = loadRun(fx.root, ID);
      expect(run?.phase).toBe("paused");
      expect(run?.pausedReason).toBe("budget");
      expect(run?.tasks.every((task) => task.status !== "failed")).toBe(true);
      const accounting = accountUsage(fx.root, ID);
      for (const task of run?.tasks ?? []) {
        expect(accounting.byTask[task.id]?.tokens ?? 0).toBeLessThan(5_000);
      }
      expect(accounting.change.tokens).toBeGreaterThan(10_500);
    } finally {
      fx.cleanup();
    }
  }, 120_000);

  test("scenario: Report states the cap, spend and resume command", async () => {
    const root = tempRoot();
    const config = makeConfig({ mode: "enforce", maxCost: 1 });
    await recordUsage(
      root,
      ID,
      ledgerEntry({
        role: "implementer",
        agent: "implementer-app",
        step: "1.1",
        usage: usage({ input: 100, cost: 0.6 }),
      }),
    );
    await recordUsage(
      root,
      ID,
      ledgerEntry({
        role: "architect",
        step: "design",
        usage: usage({ input: 100, cost: 0.5 }),
      }),
    );
    const run = loadRun(root, ID);
    if (run === undefined) throw new Error("missing seeded run");
    run.phase = "paused";
    run.pausedReason = "budget";
    saveRun(root, run);
    const p = pipeline(root, config, new HoldingRuntime());
    const file = writePauseReport(p, ID);
    p.progress.stop();
    const report = readFileSync(file, "utf8");

    expect(file).toBe(join(root, ".factory/reports", `${ID}-paused.md`));
    expect(existsSync(join(root, ".factory/reports", `${ID}.md`))).toBe(false);
    expect(report).toContain("change cost cap");
    expect(report).toContain("Spend by role");
    expect(report).toContain("implementer");
    expect(report).toContain("architect");
    expect(report).toContain("Spend by task");
    expect(report).toContain("1.1");
    expect(report).toContain("design");
    expect(report).toContain(`loomwright resume ${ID} --raise-budget cost`);
  });

  test("a task-cap report ignores non-task ledger steps that exceeded the cap earlier", async () => {
    const root = tempRoot();
    const config = makeConfig({ mode: "enforce", taskMaxTokens: 100 });
    await recordUsage(
      root,
      ID,
      ledgerEntry({
        role: "architect",
        agent: "architect",
        step: "design",
        usage: usage({ input: 500 }),
      }),
    );
    await recordUsage(
      root,
      ID,
      ledgerEntry({
        role: "implementer",
        agent: "implementer-app",
        step: "1.1",
        kind: "attempt",
        attempt: 0,
        usage: usage({ input: 120 }),
      }),
    );
    const run = loadRun(root, ID);
    if (run === undefined) throw new Error("missing seeded run");
    run.phase = "paused";
    run.pausedReason = "budget";
    run.tasks.push(
      TaskState.parse({
        id: "1.1",
        title: "Add a multiply helper",
        repo: "app",
        deps: [],
        touches: ["src/mul.ts"],
        status: "failed",
      }),
    );
    saveRun(root, run);
    const p = pipeline(root, config, new HoldingRuntime());
    const file = writePauseReport(p, ID);
    p.progress.stop();
    const report = readFileSync(file, "utf8");

    expect(report).toContain(`loomwright retry ${ID} --task 1.1`);
    expect(report).not.toContain(`--task design`);
  });

  test("scenario: Task-cap report prints the cap raise before retry and resume", async () => {
    const root = tempRoot();
    const config = makeConfig({ mode: "enforce", taskMaxTokens: 100 });
    await recordUsage(
      root,
      ID,
      ledgerEntry({
        role: "implementer",
        agent: "implementer-app",
        step: "1.1",
        kind: "attempt",
        attempt: 0,
        usage: usage({ input: 120 }),
      }),
    );
    const run = loadRun(root, ID);
    if (run === undefined) throw new Error("missing seeded run");
    run.phase = "paused";
    run.pausedReason = "budget";
    run.tasks.push(
      TaskState.parse({
        id: "1.1",
        title: "Add a multiply helper",
        repo: "app",
        deps: [],
        touches: ["src/mul.ts"],
        status: "failed",
      }),
    );
    saveRun(root, run);
    const p = pipeline(root, config, new HoldingRuntime());
    const file = writePauseReport(p, ID);
    p.progress.stop();
    const report = readFileSync(file, "utf8");

    expect(report).toContain("task tokens cap exceeded: 120 tokens spent of 100 tokens");
    const next = report.slice(report.indexOf("## Next steps"));
    const raise = next.indexOf("tokens.budgets.task.maxTokens");
    const retry = next.indexOf(`loomwright retry ${ID} --task 1.1`);
    const resume = next.indexOf(`loomwright resume ${ID}`);
    expect(next).toContain("above the recorded task spend (120 tokens)");
    expect(raise).toBeGreaterThanOrEqual(0);
    expect(retry).toBeGreaterThan(raise);
    expect(resume).toBeGreaterThan(retry);
  });

  test("scenario: Warning dedup repeated usage updates do not emit duplicate events", async () => {
    const root = tempRoot();
    const lines: string[] = [];
    const sink = new MemorySink();
    let emitted = 0;
    const runtime = new UsageRuntime(
      new ScriptedRuntime(async () => ({
        handoff: { task: "x" },
        ...(emitted++ === 0
          ? {
              activity: [
                { kind: "step-done" as const, usage: usage({ input: 800 }) },
                { kind: "step-done" as const, usage: usage({ input: 100 }) },
              ],
            }
          : {}),
      })),
      () => usage({ input: 900 }),
    );
    const p = pipeline(
      root,
      makeConfig({ mode: "warn", maxTokens: 1000, warnAt: 0.8 }),
      runtime,
      lines,
      sink,
    );
    await call(p);
    await call(p);
    p.progress.stop();

    expect(sink.ofType("budget.warning")).toHaveLength(1);
    expect(lines.filter((line) => line.includes("budget warning"))).toHaveLength(1);
  });

  test("binding a queued run warns again for the same scope and limit", async () => {
    const root = tempRoot();
    const lines: string[] = [];
    const sink = new MemorySink();
    const second = newRun("h2", "Second change", "design");
    second.branches["."] = { branch: "change/h2", base: "HEAD" };
    saveRun(root, second);
    const runtime = new UsageRuntime(new ScriptedRuntime(() => ({ handoff: { task: "x" } })), () =>
      usage({ input: 10 }),
    );
    const p = pipeline(
      root,
      makeConfig({ mode: "warn", maxTokens: 1000, warnAt: 0.8 }),
      runtime,
      lines,
      sink,
    );
    await recordUsage(root, ID, ledgerEntry({ step: "design", usage: usage({ input: 790 }) }));
    await call(p);
    expect(sink.ofType("budget.warning")).toHaveLength(1);

    p.bindRun("h2");
    await recordUsage(root, "h2", ledgerEntry({ step: "design", usage: usage({ input: 790 }) }));
    await p.call({
      changeId: "h2",
      agent: "architect",
      role: "architect",
      modelRole: "architect",
      context: { directory: p.root, workspace: p.root },
      title: "queued turn",
      step: "design",
      prompt: "Do design",
    });
    p.progress.stop();

    const warnings = sink.ofType("budget.warning");
    expect(warnings).toHaveLength(2);
    expect(warnings[1]?.data).toMatchObject({
      scope: "change",
      limit: "tokens",
      spent: 800,
      cap: 1000,
    });
    expect(lines.filter((line) => line.includes("budget warning"))).toHaveLength(2);
  });

  test("binding a queued run clears budget exceeded state", () => {
    const root = tempRoot();
    const sink = new MemorySink();
    saveRun(root, newRun("h2", "Second change", "design"));
    const p = pipeline(
      root,
      makeConfig({ mode: "enforce", maxTokens: 1000 }),
      new HoldingRuntime(),
      [],
      sink,
    );
    const exceeded = { scope: "change" as const, limit: "tokens" as const, spent: 1001, cap: 1000 };
    p.markBudgetExceeded(exceeded);
    expect(p.budgetExceeded).toBeDefined();

    p.bindRun("h2");
    expect(p.budgetExceeded).toBeUndefined();
    p.markBudgetExceeded(exceeded);
    p.progress.stop();

    expect(sink.ofType("budget.exceeded")).toHaveLength(2);
  });

  test("in-turn budget checks count usage recorded by another call during the turn", async () => {
    const root = tempRoot();
    const sink = new MemorySink();
    await recordUsage(root, ID, ledgerEntry({ step: "design", usage: usage({ input: 500 }) }));
    let exceededDuringTurn = -1;
    class InterleavingRuntime extends ScriptedRuntime {
      override async open(spec: SessionSpec): Promise<AgentSession> {
        const session = await super.open(spec);
        return {
          ...session,
          prompt: async (text, signal) => {
            spec.onActivity?.({ kind: "step-done", usage: usage({ input: 100 }) });
            await recordUsage(
              root,
              ID,
              ledgerEntry({ step: "other", usage: usage({ input: 1000 }) }),
            );
            spec.onActivity?.({ kind: "step-done", usage: usage({ input: 100 }) });
            exceededDuringTurn = sink.ofType("budget.exceeded").length;
            return session.prompt(text, signal);
          },
        };
      }
    }
    const p = pipeline(
      root,
      makeConfig({ mode: "enforce", maxTokens: 1000 }),
      new InterleavingRuntime(() => ({ handoff: { task: "x" } })),
      [],
      sink,
    );
    await expect(call(p)).rejects.toThrow(BudgetExceededError);
    p.progress.stop();

    expect(exceededDuringTurn).toBe(1);
    expect(sink.ofType("budget.exceeded")[0]?.data).toMatchObject({
      scope: "change",
      limit: "tokens",
      spent: 1700,
      cap: 1000,
    });
  });

  test("two parallel calls share in-flight spend and abort together at the change cap", async () => {
    const root = tempRoot();
    const sink = new MemorySink();
    const turnUsage = usage({ input: 600 });
    const waitAbort = (signal?: AbortSignal): Promise<boolean> =>
      new Promise((resolve) => {
        if (signal?.aborted) {
          resolve(true);
          return;
        }
        const timer = setTimeout(() => resolve(false), 500);
        signal?.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            resolve(true);
          },
          { once: true },
        );
      });
    let started = 0;
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    class ParallelRuntime implements AgentRuntime {
      readonly kind = "parallel";
      readonly capabilities = {
        mcp: true,
        skills: true,
        webSearch: true,
        variants: true,
        structuredHandoff: false,
      };
      async start(): Promise<void> {}
      async stop(): Promise<void> {}
      async close(): Promise<void> {}
      async checkAvailability() {
        return { ok: true } as const;
      }
      async listModels() {
        return { ok: true, models: [] } as const;
      }
      async listCredentials() {
        return { ok: true, credentials: [] } as const;
      }
      async ask() {
        return undefined;
      }
      async open(spec: SessionSpec): Promise<AgentSession> {
        const id = `ses_${started + 1}`;
        return {
          id,
          provider: "test",
          cancel: () => {},
          prompt: async (_text: string, signal?: AbortSignal): Promise<Turn> => {
            started += 1;
            if (started === 2) release?.();
            await gate;
            spec.onActivity?.({ kind: "step-done", usage: turnUsage });
            const aborted = await waitAbort(signal);
            return {
              text: 'Done.\n```json\n{"status":"done","task":"x"}\n```',
              outcome: aborted ? "interrupted" : "succeeded",
              usage: turnUsage,
            };
          },
        };
      }
    }
    const p = pipeline(
      root,
      makeConfig({ mode: "enforce", maxTokens: 1000 }),
      new ParallelRuntime(),
      [],
      sink,
    );
    const results = await Promise.allSettled([call(p, "design"), call(p, "context-packs")]);
    p.progress.stop();

    for (const result of results) {
      expect(result.status).toBe("rejected");
      if (result.status === "rejected") expect(result.reason).toBeInstanceOf(BudgetExceededError);
    }
    expect(started).toBe(2);
    const run = loadRun(root, ID);
    expect(run?.phase).toBe("paused");
    expect(run?.pausedReason).toBe("budget");
    expect(sink.ofType("budget.exceeded")).toHaveLength(1);
  });

  test("a concurrent call finishing mid-turn counts its ledger usage against the change cap", async () => {
    const root = tempRoot();
    const sink = new MemorySink();
    const bUsage = usage({ input: 600 });
    const aUsage = usage({ input: 500 });
    let aEntered: (() => void) | undefined;
    const aStarted = new Promise<void>((resolve) => {
      aEntered = resolve;
    });
    let releaseAResolve: (() => void) | undefined;
    const aReleased = new Promise<void>((resolve) => {
      releaseAResolve = resolve;
    });
    let aAborted = false;
    const waitAbort = (signal?: AbortSignal): Promise<boolean> =>
      new Promise((resolve) => {
        if (signal?.aborted) {
          resolve(true);
          return;
        }
        const timer = setTimeout(() => resolve(false), 500);
        signal?.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            resolve(true);
          },
          { once: true },
        );
      });
    let sessions = 0;
    class ParallelRuntime implements AgentRuntime {
      readonly kind = "parallel";
      readonly capabilities = {
        mcp: true,
        skills: true,
        webSearch: true,
        variants: true,
        structuredHandoff: false,
      };
      async start(): Promise<void> {}
      async stop(): Promise<void> {}
      async close(): Promise<void> {}
      async checkAvailability() {
        return { ok: true } as const;
      }
      async listModels() {
        return { ok: true, models: [] } as const;
      }
      async listCredentials() {
        return { ok: true, credentials: [] } as const;
      }
      async ask() {
        return undefined;
      }
      async open(spec: SessionSpec): Promise<AgentSession> {
        const id = `ses_${++sessions}`;
        return {
          id,
          provider: "test",
          cancel: () => {},
          prompt: async (text: string, signal?: AbortSignal): Promise<Turn> => {
            if (!text.includes("Do design")) {
              spec.onActivity?.({ kind: "step-done", usage: bUsage });
              return {
                text: 'Done.\n```json\n{"status":"done","task":"x","filesChanged":[],"decisions":[],"risks":[],"openQuestions":[]}\n```',
                outcome: "succeeded",
                usage: bUsage,
              };
            }
            aEntered?.();
            await aReleased;
            spec.onActivity?.({ kind: "step-done", usage: aUsage });
            const aborted = await waitAbort(signal);
            aAborted = aborted;
            return {
              text: 'Done.\n```json\n{"status":"done","task":"x","filesChanged":[],"decisions":[],"risks":[],"openQuestions":[]}\n```',
              outcome: aborted ? "interrupted" : "succeeded",
              usage: aUsage,
            };
          },
        };
      }
    }
    const p = pipeline(
      root,
      makeConfig({ mode: "enforce", maxTokens: 1000 }),
      new ParallelRuntime(),
      [],
      sink,
    );
    const a = call(p, "design");
    await aStarted;
    const b = await call(p, "context-packs");
    releaseAResolve?.();
    const [aResult] = await Promise.allSettled([a]);
    p.progress.stop();

    expect(b.outcome).toBe("succeeded");
    expect(aResult.status).toBe("rejected");
    if (aResult.status === "rejected") expect(aResult.reason).toBeInstanceOf(BudgetExceededError);
    expect(aAborted).toBe(true);
    expect(sink.ofType("budget.exceeded")).toHaveLength(1);
    expect(sink.ofType("budget.exceeded")[0]?.data).toMatchObject({
      scope: "change",
      limit: "tokens",
      spent: 1100,
      cap: 1000,
    });
  });

  test("a finishing call keeps its pending spend counted while recordUsage waits on the ledger lock", async () => {
    const root = tempRoot();
    const sink = new MemorySink();
    const turnUsage = usage({ input: 600 });
    let releaseLock: (() => void) | undefined;
    const lockGate = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });
    const holdingLock = withFileLock(
      join(root, ".factory", "usage", `${ID}.json.lock`),
      () => lockGate,
    );
    let resolvedBDone: (() => void) | undefined;
    const bDone = new Promise<void>((resolve) => {
      resolvedBDone = resolve;
    });
    let checkedA: (() => void) | undefined;
    const aChecked = new Promise<void>((resolve) => {
      checkedA = resolve;
    });
    let aAborted = false;
    let sessions = 0;
    class ParallelRuntime implements AgentRuntime {
      readonly kind = "parallel";
      readonly capabilities = {
        mcp: true,
        skills: true,
        webSearch: true,
        variants: true,
        structuredHandoff: false,
      };
      async start(): Promise<void> {}
      async stop(): Promise<void> {}
      async close(): Promise<void> {}
      async checkAvailability() {
        return { ok: true } as const;
      }
      async listModels() {
        return { ok: true, models: [] } as const;
      }
      async listCredentials() {
        return { ok: true, credentials: [] } as const;
      }
      async ask() {
        return undefined;
      }
      async open(spec: SessionSpec): Promise<AgentSession> {
        const id = `ses_${++sessions}`;
        return {
          id,
          provider: "test",
          cancel: () => {},
          prompt: async (text: string, signal?: AbortSignal): Promise<Turn> => {
            if (!text.includes("Do design")) {
              resolvedBDone?.();
              return {
                text: 'Done.\n```json\n{"status":"done","task":"x","filesChanged":[],"decisions":[],"risks":[],"openQuestions":[]}\n```',
                outcome: "succeeded",
                usage: turnUsage,
              };
            }
            spec.onActivity?.({ kind: "step-done", usage: turnUsage });
            aAborted = signal?.aborted ?? false;
            checkedA?.();
            return {
              text: 'Done.\n```json\n{"status":"done","task":"x","filesChanged":[],"decisions":[],"risks":[],"openQuestions":[]}\n```',
              outcome: aAborted ? "interrupted" : "succeeded",
              usage: turnUsage,
            };
          },
        };
      }
    }
    const p = pipeline(
      root,
      makeConfig({ mode: "enforce", maxTokens: 1000 }),
      new ParallelRuntime(),
      [],
      sink,
    );
    const b = call(p, "context-packs");
    await bDone;
    // Let B reach recordUsage and block on the held ledger lock.
    await new Promise((resolve) => setTimeout(resolve, 20));
    const a = call(p, "design");
    await aChecked;
    releaseLock?.();
    await holdingLock;
    const results = await Promise.allSettled([a, b]);
    p.progress.stop();

    expect(aAborted).toBe(true);
    for (const result of results) {
      expect(result.status).toBe("rejected");
      if (result.status === "rejected") expect(result.reason).toBeInstanceOf(BudgetExceededError);
    }
    expect(sink.ofType("budget.exceeded")[0]?.data).toMatchObject({
      scope: "change",
      limit: "tokens",
      spent: 1200,
      cap: 1000,
    });
  });

  test("concurrent tasks only count their own in-flight spend against the task cap", async () => {
    const root = tempRoot();
    const turnUsage = usage({ input: 60 });
    let sessions = 0;
    let started = 0;
    let releaseStart: (() => void) | undefined;
    const bothStarted = new Promise<void>((resolve) => {
      releaseStart = resolve;
    });
    let activityDone = 0;
    let releaseActivity: (() => void) | undefined;
    const bothActive = new Promise<void>((resolve) => {
      releaseActivity = resolve;
    });
    class ParallelTaskRuntime implements AgentRuntime {
      readonly kind = "parallel";
      readonly capabilities = {
        mcp: true,
        skills: true,
        webSearch: true,
        variants: true,
        structuredHandoff: false,
      };
      async start(): Promise<void> {}
      async stop(): Promise<void> {}
      async close(): Promise<void> {}
      async checkAvailability() {
        return { ok: true } as const;
      }
      async listModels() {
        return { ok: true, models: [] } as const;
      }
      async listCredentials() {
        return { ok: true, credentials: [] } as const;
      }
      async ask() {
        return undefined;
      }
      async open(spec: SessionSpec): Promise<AgentSession> {
        const id = `ses_${++sessions}`;
        return {
          id,
          provider: "test",
          cancel: () => {},
          prompt: async (): Promise<Turn> => {
            started += 1;
            if (started === 2) releaseStart?.();
            await bothStarted;
            spec.onActivity?.({ kind: "step-done", usage: turnUsage });
            activityDone += 1;
            if (activityDone === 2) releaseActivity?.();
            await bothActive;
            return {
              text: 'Done.\n```json\n{"status":"done","task":"x","filesChanged":[],"decisions":[],"risks":[],"openQuestions":[]}\n```',
              outcome: "succeeded",
              usage: turnUsage,
            };
          },
        };
      }
    }

    const p = pipeline(
      root,
      makeConfig({ mode: "enforce", taskMaxTokens: 100 }),
      new ParallelTaskRuntime(),
    );
    const results = await Promise.all([
      withTaskBudget("1.1", () => call(p, "1.1", "attempt")),
      withTaskBudget("1.2", () => call(p, "1.2", "attempt")),
    ]);
    p.progress.stop();

    expect(results.map((result) => result.outcome)).toEqual(["succeeded", "succeeded"]);
    expect(p.budgetExceeded).toBeUndefined();
  });

  test("in-turn task checks use the task captured at call entry across a shared event loop", async () => {
    const root = tempRoot();
    const sink = new MemorySink();
    const turnUsage = usage({ input: 120 });
    let deliver: ((job: () => void) => void) | undefined;
    let delivered: (() => void) | undefined;
    const activityDelivered = new Promise<void>((resolve) => {
      delivered = resolve;
    });
    // Started inside an earlier task attempt, like the adapter's shared SSE loop, so its async
    // context holds a stale task id when it invokes a later call's onActivity.
    let sharedLoop: Promise<void> | undefined;
    await withTaskBudget("1.0", async () => {
      sharedLoop = (async () => {
        const job = await new Promise<() => void>((resolve) => {
          deliver = resolve;
        });
        job();
        delivered?.();
      })();
    });
    let abortedInTurn = false;
    let warningsInTurn = 0;
    class SharedLoopRuntime implements AgentRuntime {
      readonly kind = "shared-loop";
      readonly capabilities = {
        mcp: true,
        skills: true,
        webSearch: true,
        variants: true,
        structuredHandoff: false,
      };
      async start(): Promise<void> {}
      async stop(): Promise<void> {}
      async close(): Promise<void> {}
      async checkAvailability() {
        return { ok: true } as const;
      }
      async listModels() {
        return { ok: true, models: [] } as const;
      }
      async listCredentials() {
        return { ok: true, credentials: [] } as const;
      }
      async ask() {
        return undefined;
      }
      async open(spec: SessionSpec): Promise<AgentSession> {
        return {
          id: "ses_shared",
          provider: "test",
          cancel: () => {},
          prompt: async (_text: string, signal?: AbortSignal): Promise<Turn> => {
            deliver?.(() => spec.onActivity?.({ kind: "step-done", usage: turnUsage }));
            await activityDelivered;
            abortedInTurn = signal?.aborted ?? false;
            warningsInTurn = sink.ofType("budget.warning").length;
            return {
              text: 'Done.\n```json\n{"status":"done","task":"x"}\n```',
              outcome: abortedInTurn ? "interrupted" : "succeeded",
              usage: turnUsage,
            };
          },
        };
      }
    }
    const p = pipeline(
      root,
      makeConfig({ mode: "enforce", taskMaxTokens: 100, warnAt: 0.8 }),
      new SharedLoopRuntime(),
      [],
      sink,
    );
    await expect(withTaskBudget("1.1", () => call(p, "1.1", "attempt"))).rejects.toThrow(
      BudgetExceededError,
    );
    await sharedLoop;
    p.progress.stop();

    expect(abortedInTurn).toBe(true);
    expect(warningsInTurn).toBe(1);
    expect(sink.ofType("budget.exceeded")[0]?.data).toMatchObject({
      scope: "task",
      limit: "tokens",
      spent: 120,
      cap: 100,
      task: "1.1",
    });
  });

  test("scenario: Terminal and TUI events stay in parity", () => {
    const lines: string[] = [];
    const progress = new Progress({ out: (line) => lines.push(line), heartbeatMs: 0 });
    const sink = new TerminalSink(progress);
    const event = (type: string, data: unknown) =>
      RunEvent.parse({
        v: 1,
        runId: ID,
        seq: 1,
        ts: "2026-12-31T10:00:00.000Z",
        type,
        data,
      });
    expect(() => {
      sink.write(
        event("budget.warning", {
          scope: "change",
          limit: "tokens",
          spent: 800,
          cap: 1000,
          warnAt: 0.8,
        }),
      );
      sink.write(
        event("budget.exceeded", { scope: "change", limit: "tokens", spent: 1100, cap: 1000 }),
      );
      sink.write(event("budget.raised", { limit: "cost", previousCap: 1 }));
      progress.stop();
    }).not.toThrow();
  });

  test("checkBudget resolves caps and prices in-turn usage", () => {
    const config = makeConfig({ mode: "enforce", maxTokens: 100, warnAt: 0.8 });
    const caps = resolveCaps(config);
    const spend = spendOfUsage(usage({ input: 101 }), MODEL, {});
    expect(spend.tokens).toBe(101);
    const check = checkBudget({
      scope: "change",
      accounting: {
        change: { tokens: 0, cost: 0, usage: usage() },
        byTask: {},
        byRole: {},
        byModel: {},
        unpriced: [],
      },
      caps,
      pending: spend,
    });
    expect(check.exceeded?.cap).toBe(100);
  });

  test("checkBudget warns for both token and cost limits", () => {
    const caps = resolveCaps(
      makeConfig({ mode: "warn", maxTokens: 1000, maxCost: 1, warnAt: 0.8 }),
    );
    const check = checkBudget({
      scope: "change",
      accounting: {
        change: { tokens: 800, cost: 0.85, usage: usage() },
        byTask: {},
        byRole: {},
        byModel: {},
        unpriced: [],
      },
      caps,
    });
    expect(check.warnings?.map((warning) => warning.limit)).toEqual(["tokens", "cost"]);
  });

  test("checkBudget returns warnings when a limit is exceeded", () => {
    const caps = resolveCaps(
      makeConfig({ mode: "enforce", maxTokens: 1000, maxCost: 1, warnAt: 0.8 }),
    );
    const check = checkBudget({
      scope: "change",
      accounting: {
        change: { tokens: 1100, cost: 0.9, usage: usage() },
        byTask: {},
        byRole: {},
        byModel: {},
        unpriced: [],
      },
      caps,
    });
    expect(check.exceeded).toMatchObject({ scope: "change", limit: "tokens" });
    expect(check.warnings?.map((warning) => warning.limit)).toEqual(["tokens", "cost"]);
  });

  test("conflict resolution applies the task cap", async () => {
    const root = tempRoot();
    await recordUsage(
      root,
      ID,
      ledgerEntry({
        agent: "implementer-app",
        role: "implementer",
        step: "1.1",
        kind: "conflict",
        usage: usage({ input: 120 }),
      }),
    );
    const runtime = new HoldingRuntime();
    const p = pipeline(root, makeConfig({ mode: "enforce", taskMaxTokens: 100 }), runtime);
    const runner = new PipelineTaskRunner(p, ID, new GraphUpdater(async () => {}));
    const task = TaskState.parse({
      id: "1.1",
      title: "Add a multiply helper",
      repo: "app",
      deps: [],
      touches: ["src/mul.ts"],
      status: "merging",
    });
    await expect(runner.resolveConflict(task, ["src/mul.ts"])).rejects.toMatchObject({
      exceeded: { scope: "task", task: "1.1" },
    });
    expect(runtime.calls).toHaveLength(0);
    p.progress.stop();
  });

  test("checkTaskBudget returns all reached task warnings", async () => {
    const root = tempRoot();
    await recordUsage(
      root,
      ID,
      ledgerEntry({
        agent: "implementer-app",
        role: "implementer",
        step: "1.1",
        usage: usage({ input: 90, cost: 0.85 }),
      }),
    );
    const check = checkTaskBudget({
      config: makeConfig({
        mode: "warn",
        taskMaxTokens: 100,
        taskMaxCost: 1,
        warnAt: 0.8,
      }),
      root,
      id: ID,
      task: "1.1",
    });
    expect(check.warnings?.map((warning) => [warning.scope, warning.limit])).toEqual([
      ["task", "tokens"],
      ["task", "cost"],
    ]);
  });

  test("checkBudget returns warnings for change and active task scopes", async () => {
    const caps = resolveCaps(
      makeConfig({ mode: "warn", maxTokens: 1000, taskMaxTokens: 100, warnAt: 0.8 }),
    );
    const accounting = {
      change: { tokens: 800, cost: 0, usage: usage() },
      byTask: { "1.1": { tokens: 90, cost: 0, usage: usage() } },
      byRole: {},
      byModel: {},
      unpriced: [],
    };
    const check = await withTaskBudget("1.1", async () =>
      checkBudget({ scope: "change", accounting, caps }),
    );
    expect(check.warnings?.map((warning) => [warning.scope, warning.spent])).toEqual([
      ["change", 800],
      ["task", 90],
    ]);
  });
});
