import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { factoryScript, type ScriptedTask } from "../../../test/fixtures/factory-script.ts";
import { StubRuntime } from "../../../test/fixtures/scripted-runtime.ts";
import {
  createInitialisedSingleRepoFixture,
  type Fixture,
} from "../../../test/fixtures/workspaces.ts";
import { loadConfig } from "../src/config/load.ts";
import { MemorySink } from "../src/events/memory.ts";
import { Pipeline } from "../src/pipeline/context.ts";
import { design, intake } from "../src/pipeline/design.ts";
import { createRuntime } from "../src/runtime/registry.ts";
import type { Ask } from "../src/runtime/types.ts";
import { loadRun } from "../src/state/run.ts";

const ID = "add-health";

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

/** A `StubRuntime` whose architect raises one design question. */
const runtimeAsking = (question: string, ask?: Ask): StubRuntime => {
  const base = script();
  return new StubRuntime(
    async (call) => {
      const step = await base(call);
      if (call.agent === "architect" && call.prompt.startsWith("Write the OpenSpec change"))
        return { ...step, handoff: { ...(step.handoff ?? {}), openQuestions: [question] } };
      return step;
    },
    ask === undefined ? {} : { ask },
  );
};

async function withFixture(work: (fx: Fixture) => Promise<void>): Promise<void> {
  const fx = await createInitialisedSingleRepoFixture(["init"]);
  try {
    await work(fx);
  } finally {
    fx.cleanup();
  }
}

const clarificationFiles = (fx: Fixture): string[] => [
  join(fx.root, `openspec/changes/${ID}/questions.md`),
  join(fx.root, `.factory/clarifications/${ID}.md`),
];

describe("clarification through the runtime port", () => {
  test("scenario: runtime ask answers a clarify round", async () => {
    await withFixture(async (fx) => {
      const question = "Which storage backend?";
      const asked: {
        readonly question: string;
        readonly initial: string | undefined;
        readonly signal: AbortSignal | undefined;
      }[] = [];
      const runtime = runtimeAsking(question, async (q, initial, signal) => {
        asked.push({ question: q, initial, signal });
        return "Postgres";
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

      expect(result).toEqual({ ok: true, issues: [] });
      expect(asked.map((entry) => entry.question)).toEqual([question]);
      expect(asked[0]?.initial).toBeUndefined();
      expect(asked[0]?.signal).toBeInstanceOf(AbortSignal);
      const run = loadRun(fx.root, ID);
      expect(run?.phase).toBe("awaiting-approval");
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
      expect(sink.ofType("question.answered")).toEqual([]);
      for (const file of clarificationFiles(fx)) {
        const text = readFileSync(file, "utf8");
        expect(text).toContain(`### design: ${question}`);
        expect(text).toContain("**Answer:** Postgres");
        expect(text).not.toContain("_(awaiting answer)_");
      }
      const architectCalls = runtime.calls.filter((call) => call.agent === "architect");
      expect(architectCalls.some((call) => call.prompt.includes("Postgres"))).toBe(true);
    });
  });

  test("scenario: injected ask takes precedence", async () => {
    await withFixture(async (fx) => {
      const question = "Which storage backend?";
      const runtimeAsked: string[] = [];
      const injectedAsked: string[] = [];
      const runtime = runtimeAsking(question, async (q) => {
        runtimeAsked.push(q);
        return "Postgres";
      });
      const sink = new MemorySink();
      const p = new Pipeline(fx.root, loadConfig(fx.root).config, {
        runtime,
        out: () => {},
        signal: new AbortController().signal,
        events: { sink },
        ask: async (q) => {
          injectedAsked.push(q);
          return "MySQL";
        },
        heartbeatMs: 0,
      });
      expect(await intake(p, "Add math helpers")).toBe(ID);
      const result = await design(p, ID);
      p.progress.stop();

      expect(result).toEqual({ ok: true, issues: [] });
      expect(injectedAsked).toEqual([question]);
      expect(runtimeAsked).toEqual([]);
      const run = loadRun(fx.root, ID);
      expect(run?.clarifications).toEqual([
        {
          step: "design",
          question,
          status: "answered",
          answer: "MySQL",
          at: expect.any(String),
        },
      ]);
      expect(sink.ofType("question.raised").map((event) => event.data)).toEqual([
        { step: "design", question, status: "pending" },
        { step: "design", question, status: "answered", answer: "MySQL" },
      ]);
    });
  });

  test("scenario: no TTY leaves the question unanswered", async () => {
    await withFixture(async (fx) => {
      const question = "Which storage backend?";
      const asked: string[] = [];
      const runtime = runtimeAsking(question, async (q) => {
        asked.push(q);
        return undefined;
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

      expect(result).toEqual({ ok: true, issues: [] });
      expect(asked).toEqual([question]);
      const run = loadRun(fx.root, ID);
      expect(run?.phase).toBe("awaiting-approval");
      expect(run?.clarifications).toEqual([
        { step: "design", question, status: "unanswered", at: expect.any(String) },
      ]);
      expect(sink.ofType("question.raised").map((event) => event.data)).toEqual([
        { step: "design", question, status: "pending" },
        { step: "design", question, status: "unanswered" },
      ]);
      for (const file of clarificationFiles(fx)) {
        const text = readFileSync(file, "utf8");
        expect(text).toContain("**Answer:** _(not answered yet)_");
        expect(text).not.toContain("_(awaiting answer)_");
      }
      const architectCalls = runtime.calls.filter((call) => call.agent === "architect");
      expect(architectCalls).toHaveLength(1);
    });
  });

  test("createRuntime forwards the injected ask to the opencode adapter", async () => {
    await withFixture(async (fx) => {
      const config = loadConfig(fx.root).config;
      const calls: {
        readonly question: string;
        readonly initial: string | undefined;
        readonly signal: AbortSignal | undefined;
      }[] = [];
      const runtime = createRuntime({
        root: fx.root,
        config,
        changeId: ID,
        ask: async (question, initial, signal) => {
          calls.push({ question, initial, signal });
          return "Postgres";
        },
      });
      const signal = new AbortController().signal;
      try {
        expect(runtime.kind).toBe("opencode");
        expect(await runtime.ask("Which storage backend?", "initial", signal)).toBe("Postgres");
        expect(calls).toEqual([
          {
            question: "Which storage backend?",
            initial: "initial",
            signal,
          },
        ]);
        expect(existsSync(join(fx.root, ".factory", "opencode"))).toBe(false);
      } finally {
        await runtime.close();
      }
      const silent = createRuntime({ root: fx.root, config, changeId: ID });
      try {
        expect(await silent.ask("Which storage backend?")).toBeUndefined();
      } finally {
        await silent.close();
      }
    });
  });
});
