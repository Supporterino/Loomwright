import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { factoryScript, type ScriptedTask } from "../../../test/fixtures/factory-script.ts";
import { ScriptedRuntime } from "../../../test/fixtures/scripted-runtime.ts";
import {
  createSingleRepoFixture,
  type Fixture,
  fixtureGit,
} from "../../../test/fixtures/workspaces.ts";
import { cli } from "../../../test/helpers.ts";
import { ConfigError, PreconditionError } from "../src/errors.ts";
import { eventLogPath } from "../src/events/jsonl.ts";
import { type EventType, RunEvent } from "../src/events/protocol.ts";
import { readEvents } from "../src/events/reader.ts";
import { ExitCode } from "../src/exit-codes.ts";
import {
  type EventLogLine,
  type Factory,
  open,
  openReadOnly,
  type StatusDocument,
} from "../src/factory.ts";
import { claimActive, enqueue } from "../src/state/active.ts";
import { loadRun, newRun, RunState, runFile, saveRun, TaskState } from "../src/state/run.ts";

const RUN = "add-health";
const ISO = "2026-11-17T10:00:00.000Z";

let fx: Fixture;

beforeEach(async () => {
  fx = await createSingleRepoFixture();
});

afterEach(() => fx.cleanup());

/** The smallest config that validates; `open` only needs a config to resolve. */
const CONFIG = {
  schemaVersion: 4,
  layout: "single",
  repos: [{ name: "app", path: ".", languages: ["typescript"] }],
  models: {
    orchestrator: "test/model",
    architect: "test/model",
    reviewer: "test/model",
    implementer: "test/model",
    tester: "test/model",
    explorer: "test/model",
  },
} as const;

function installWorkspace(root: string): void {
  writeFileSync(join(root, "factory.config.jsonc"), `${JSON.stringify(CONFIG, null, 2)}\n`);
  writeFileSync(join(root, "factory.lock.json"), "{}\n");
}

/** One active, one queued and one paused run with a task, plus a corrupt run file. */
function seedRuns(root: string): void {
  saveRun(root, newRun("add-x", "Add a health endpoint", "implementing"));
  saveRun(root, newRun("next-thing", "Later", "queued"));
  const paused = newRun("paused-y", "Paused", "paused");
  paused.tasks = [
    TaskState.parse({
      id: "1.1",
      title: "Task 1.1",
      repo: "app",
      deps: [],
      touches: ["src/**"],
      status: "failed",
    }),
  ];
  saveRun(root, paused);
  mkdirSync(join(root, ".factory/runs"), { recursive: true });
  writeFileSync(join(root, ".factory/runs/broken.json"), "{not json");
}

const lineFor = (
  seq: number,
  type: EventType = "heartbeat",
  data: unknown = { text: `beat ${seq}` },
): string => JSON.stringify(RunEvent.parse({ v: 1, runId: RUN, seq, ts: ISO, type, data }));

function writeLog(root: string, runId: string, lines: readonly string[]): string {
  const path = eventLogPath(root, runId);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, lines.map((line) => `${line}\n`).join(""));
  return path;
}

async function collect(stream: AsyncIterable<EventLogLine>): Promise<EventLogLine[]> {
  const items: EventLogLine[] = [];
  for await (const item of stream) items.push(item);
  return items;
}

// Bun's default test budget: `fs.watch` delivery is OS-scheduled, so 2 s was too tight.
async function withTimeout<T>(promise: Promise<T>, ms = 5000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

interface SnapshotEntry {
  readonly path: string;
  readonly mtimeMs: number;
}

function snapshotFactory(root: string): SnapshotEntry[] {
  const base = join(root, ".factory");
  const entries: SnapshotEntry[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const abs = join(dir, name);
      const stat = statSync(abs);
      entries.push({ path: relative(base, abs), mtimeMs: stat.mtimeMs });
      if (stat.isDirectory()) walk(abs);
    }
  };
  if (existsSync(base)) walk(base);
  return entries;
}

describe("Factory read API", () => {
  test("read methods do not mutate", async () => {
    installWorkspace(fx.root);
    seedRuns(fx.root);
    await claimActive(fx.root, "add-x");
    await enqueue(fx.root, "next-thing");
    writeLog(fx.root, "add-x", [lineFor(1), lineFor(2)]);
    const factory = await open(fx.root);

    const before = snapshotFactory(fx.root);
    await factory.status();
    await factory.listRuns();
    expect(await collect(factory.events("add-x"))).toHaveLength(2);
    const after = snapshotFactory(fx.root);

    expect(after).toEqual(before);
    expect(
      before.some((entry) => entry.path.endsWith(".guard") || entry.path.endsWith(".json.lock")),
    ).toBe(false);
  });

  test("status() equals status --json", async () => {
    installWorkspace(fx.root);
    seedRuns(fx.root);
    await claimActive(fx.root, "add-x");
    await enqueue(fx.root, "next-thing");
    const factory = await open(fx.root);

    // `status --json` serialises the same document this type describes.
    const all = JSON.parse((await cli(fx.root, "status", "--json")).out) as StatusDocument;
    expect(await factory.status()).toEqual(all);

    const one = JSON.parse((await cli(fx.root, "status", "add-x", "--json")).out) as StatusDocument;
    expect(await factory.status("add-x")).toEqual(one);
    expect("workspaceUsage" in (await factory.status("add-x"))).toBe(false);

    const runCorrupt = (await factory.status()).corrupt.find((entry) => entry.id === "broken");
    if (runCorrupt === undefined) throw new Error("the corrupt run file is not reported");
    expect(Object.keys(runCorrupt).sort()).toEqual(["error", "file", "id"]);

    // Corrupt lock and queue entries use the { file, error } shape, in lock/queue/run order.
    writeFileSync(join(fx.root, ".factory/active.lock"), "");
    writeFileSync(join(fx.root, ".factory/queue.json"), "");
    const corruptDocs = JSON.parse((await cli(fx.root, "status", "--json")).out) as StatusDocument;
    const after = await factory.status();
    expect(after).toEqual(corruptDocs);
    expect(after.corrupt.map((entry) => Object.keys(entry).sort())).toEqual([
      ["error", "file"],
      ["error", "file"],
      ["error", "file", "id"],
    ]);
  });

  test("listRuns() returns the parseable runs and omits the corrupt one", async () => {
    installWorkspace(fx.root);
    saveRun(fx.root, newRun("alpha", "First", "paused"));
    saveRun(fx.root, newRun("beta", "Second", "done"));
    mkdirSync(join(fx.root, ".factory/runs"), { recursive: true });
    writeFileSync(join(fx.root, ".factory/runs/broken.json"), "{not json");
    const factory = await open(fx.root);

    const runs = await factory.listRuns();

    expect(runs.map((run) => run.id).sort()).toEqual(["alpha", "beta"]);
  });

  test("events on a finished stream yields the stored lines in order", async () => {
    installWorkspace(fx.root);
    const lines = [lineFor(1), lineFor(2), lineFor(3)];
    writeLog(fx.root, RUN, lines);
    const factory = await open(fx.root);

    const all = await collect(factory.events(RUN));
    expect(all.map((item) => item.line)).toEqual(lines);
    expect(all.map((item) => item.event?.seq)).toEqual([1, 2, 3]);

    const fromTwo = await collect(factory.events(RUN, { fromSeq: 2 }));
    expect(fromTwo.map((item) => item.line)).toEqual(lines.slice(1));
  });

  test("a missing event log is not an error", async () => {
    installWorkspace(fx.root);
    const factory = await open(fx.root);

    expect(await collect(factory.events("never-ran"))).toEqual([]);
  });

  test("status and events reject an id that is not a change id", async () => {
    installWorkspace(fx.root);
    const factory = await open(fx.root);

    await expect(factory.status("../../x")).rejects.toThrow(/expected a change id/);
    await expect(collect(factory.events("../../x"))).rejects.toThrow(/expected a change id/);
  });

  test("events reports an unknown type with the line and no event", async () => {
    installWorkspace(fx.root);
    const unknown = JSON.stringify({
      v: 1,
      runId: RUN,
      seq: 2,
      ts: ISO,
      type: "future.thing",
      data: {},
    });
    const lines = [lineFor(1), unknown, lineFor(3)];
    writeLog(fx.root, RUN, lines);
    const factory = await open(fx.root);

    const items = await collect(factory.events(RUN));

    expect(items).toHaveLength(3);
    const second = items[1];
    if (second === undefined) throw new Error("missing second line");
    expect(second.line).toBe(unknown);
    expect(second.event).toBeUndefined();
    expect(items[0]?.event?.seq).toBe(1);
    expect(items[2]?.event?.seq).toBe(3);
  });

  test("events follow yields appended lines until the signal aborts", async () => {
    installWorkspace(fx.root);
    const path = writeLog(fx.root, RUN, [lineFor(1), lineFor(2), lineFor(3)]);
    const factory = await open(fx.root);
    const controller = new AbortController();
    const iterator = factory
      .events(RUN, {
        follow: true,
        signal: controller.signal,
      })
      [Symbol.asyncIterator]();

    try {
      const prefix: EventLogLine[] = [];
      for (let index = 0; index < 3; index += 1) {
        const next = await withTimeout(iterator.next());
        if (next.done === true) throw new Error("follow ended before the stored prefix");
        prefix.push(next.value);
      }
      expect(prefix.map((item) => item.event?.seq)).toEqual([1, 2, 3]);

      const fourth = lineFor(4);
      appendFileSync(path, `${fourth}\n`);
      const next = await withTimeout(iterator.next());
      if (next.done === true) throw new Error("follow ended before the appended event");
      expect(next.value.event?.seq).toBe(4);
      expect(next.value.line).toBe(fourth);

      controller.abort();
      const done = await withTimeout(iterator.next());
      expect(done.done).toBe(true);
    } finally {
      controller.abort();
      await iterator.return?.(undefined);
    }
  });

  test("events follow yields the stored bytes of an appended line, unknown fields included", async () => {
    installWorkspace(fx.root);
    const path = writeLog(fx.root, RUN, [lineFor(1)]);
    const factory = await open(fx.root);
    const controller = new AbortController();
    const iterator = factory
      .events(RUN, { follow: true, signal: controller.signal })
      [Symbol.asyncIterator]();

    try {
      const first = await withTimeout(iterator.next());
      if (first.done === true) throw new Error("follow ended before the stored prefix");
      expect(first.value.event?.seq).toBe(1);

      // A newer writer's field the schema does not know, and keys in its own order: the stored
      // line must come back untouched, as a restart would print it.
      const appended = JSON.stringify({
        writer: "a-newer-loomwright",
        data: { text: "beat 4" },
        type: "heartbeat",
        ts: ISO,
        seq: 4,
        runId: RUN,
        v: 1,
      });
      appendFileSync(path, `${appended}\n`);

      const next = await withTimeout(iterator.next());
      if (next.done === true) throw new Error("follow ended before the appended event");
      expect(next.value.event?.seq).toBe(4);
      expect(next.value.line).toBe(appended);

      controller.abort();
      const done = await withTimeout(iterator.next());
      expect(done.done).toBe(true);
    } finally {
      controller.abort();
      await iterator.return?.(undefined);
    }
  });

  test("events follow prints an appended corrupt or unknown line with its reason", async () => {
    installWorkspace(fx.root);
    const corruptPrefix = "{not json";
    const path = writeLog(fx.root, RUN, [lineFor(1), corruptPrefix]);
    const factory = await open(fx.root);
    const controller = new AbortController();
    const iterator = factory
      .events(RUN, { follow: true, signal: controller.signal })
      [Symbol.asyncIterator]();

    try {
      const first = await withTimeout(iterator.next());
      if (first.done === true) throw new Error("follow ended before the stored prefix");
      expect(first.value.event?.seq).toBe(1);

      // The stored prefix's unusable line is printed once, by the initial pass, not the tail.
      const prefix = await withTimeout(iterator.next());
      if (prefix.done === true) throw new Error("follow ended before the stored prefix");
      expect(prefix.value.line).toBe(corruptPrefix);
      expect(prefix.value.reason).toBeUndefined();

      const corrupt = "{still not json";
      appendFileSync(path, `${corrupt}\n`);
      const appended = await withTimeout(iterator.next());
      if (appended.done === true) throw new Error("follow ended before the appended line");
      expect(appended.value.line).toBe(corrupt);
      expect(appended.value.event).toBeUndefined();
      expect(appended.value.reason).toBe("invalid");

      // A newer writer's unknown type is tolerated and printed, not dropped.
      const unknown = JSON.stringify({
        v: 1,
        runId: RUN,
        seq: 3,
        ts: ISO,
        type: "future.thing",
        data: {},
      });
      appendFileSync(path, `${unknown}\n`);
      const future = await withTimeout(iterator.next());
      if (future.done === true) throw new Error("follow ended before the unknown line");
      expect(future.value.line).toBe(unknown);
      expect(future.value.event).toBeUndefined();
      expect(future.value.reason).toBe("unknown-type");

      controller.abort();
      const done = await withTimeout(iterator.next());
      expect(done.done).toBe(true);
    } finally {
      controller.abort();
      await iterator.return?.(undefined);
    }
  });

  test("open rejects an empty directory that is not installed", async () => {
    const dir = mkdtempSync(join(tmpdir(), "loom-factory-empty-"));
    try {
      await open(dir);
      throw new Error("open should have rejected");
    } catch (err: unknown) {
      if (!(err instanceof PreconditionError)) throw err;
      expect(err.message).toBe("loomwright is not installed here");
      expect(err.details).toContain("run `loomwright init`");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("open rejects a broken config with the CLI's config error", async () => {
    writeFileSync(join(fx.root, "factory.lock.json"), "{}\n");
    writeFileSync(join(fx.root, "factory.config.jsonc"), "{ not jsonc");
    try {
      await open(fx.root);
      throw new Error("open should have rejected");
    } catch (err: unknown) {
      if (!(err instanceof ConfigError)) throw err;
      expect(err.exitCode).toBe(ExitCode.ConfigInvalid);
    }
  });

  test("openReadOnly reads without an install marker or a parseable config", async () => {
    seedRuns(fx.root);
    const factory = await openReadOnly(fx.root);
    const status = await factory.status();
    expect(status.runs.map((run) => run.id).sort()).toEqual(["add-x", "next-thing", "paused-y"]);
    expect((await factory.listRuns()).map((run) => run.id)).toContain("add-x");

    writeFileSync(join(fx.root, "factory.lock.json"), "{}\n");
    writeFileSync(join(fx.root, "factory.config.jsonc"), "{ not jsonc");
    const configured = await openReadOnly(fx.root);
    expect((await configured.status()).queue).toEqual([]);

    await expect(configured.run("a change")).rejects.toBeInstanceOf(ConfigError);
  });

  test("an answer needs no install marker", async () => {
    const id = "answer-me";
    const run = newRun(id, "Answer me", "awaiting-approval");
    run.clarifications = [{ step: "design", question: "Why?", status: "unanswered", at: ISO }];
    saveRun(fx.root, run);
    expect(existsSync(join(fx.root, "factory.lock.json"))).toBe(false);

    const factory = await openReadOnly(fx.root);
    await factory.answer(id, "because", "Why?");

    expect(loadRun(fx.root, id)?.clarifications).toEqual([
      {
        step: "design",
        question: "Why?",
        status: "answered",
        answer: "because",
        at: expect.any(String),
      },
    ]);
    const answered = readEvents(fx.root, id).events.filter(
      (event) => event.type === "question.answered",
    );
    expect(answered).toHaveLength(1);
    expect(answered[0]?.data).toMatchObject({
      step: "design",
      question: "Why?",
      status: "answered",
      answer: "because",
    });
  });

  test("the API surface is complete", async () => {
    installWorkspace(fx.root);
    const factory: Factory = await open(fx.root);

    const members = [
      "run",
      "resume",
      "approve",
      "retry",
      "abort",
      "setRewords",
      "answer",
      "pause",
      "status",
      "listRuns",
      "events",
    ] as const;
    for (const member of members) expect(typeof factory[member]).toBe("function");
  });
});

describe("rewords mode", () => {
  const REWORD_TASKS: ScriptedTask[] = [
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

  const rewordScript = (changeId: string) =>
    factoryScript({ changeId, summary: "Math helpers", repos: ["app"], tasks: REWORD_TASKS });

  const installed = async (): Promise<void> => {
    expect((await cli(fx.root, "init")).code).toBe(0);
  };

  test("the mode is off by default", async () => {
    const stored = RunState.parse({
      version: 1,
      id: "earlier",
      factoryVersion: "1.0.0",
      request: "Earlier",
      createdAt: ISO,
      updatedAt: ISO,
      phase: "paused",
    });
    expect(stored.rewords).toBe(false);
    expect(newRun("fresh", "Fresh").rewords).toBe(false);

    await installed();
    const factory = await open(fx.root, {
      runtime: () => new ScriptedRuntime(rewordScript("add-health")),
    });
    expect((await factory.run("Add math helpers")).phase).toBe("awaiting-approval");
    expect(loadRun(fx.root, "add-health")?.rewords).toBe(false);
  });

  test("a workspace setting enables new runs", async () => {
    await installed();
    saveRun(fx.root, newRun("earlier-run", "Earlier", "paused"));
    const file = join(fx.root, "factory.config.jsonc");
    writeFileSync(file, readFileSync(file, "utf8").replace('"rewords": false', '"rewords": true'));
    await fixtureGit(fx.root, "commit", "-q", "-am", "chore: enable rewords");

    const factory = await open(fx.root, {
      runtime: () => new ScriptedRuntime(rewordScript("add-math")),
    });
    expect((await factory.run("Add math helpers")).phase).toBe("awaiting-approval");
    expect(loadRun(fx.root, "add-math")?.rewords).toBe(true);
    expect(loadRun(fx.root, "earlier-run")?.rewords).toBe(false);
  });

  test("the per-invocation flag wins", async () => {
    await installed();
    const factory = await open(fx.root, {
      runtime: () => new ScriptedRuntime(rewordScript("add-flag")),
    });
    expect((await factory.run("Add math helpers", { rewords: true })).phase).toBe(
      "awaiting-approval",
    );
    expect(loadRun(fx.root, "add-flag")?.rewords).toBe(true);
  });

  test("resume can turn the mode on", async () => {
    installWorkspace(fx.root);
    saveRun(fx.root, newRun("toggle-me", "Toggle", "awaiting-approval"));
    const factory = await open(fx.root, { runtime: () => new ScriptedRuntime(() => ({})) });

    expect((await factory.resume("toggle-me", { rewords: true })).phase).toBe("awaiting-approval");
    expect(loadRun(fx.root, "toggle-me")?.rewords).toBe(true);

    await factory.resume("toggle-me");
    expect(loadRun(fx.root, "toggle-me")?.rewords).toBe(true);
  });

  test("setRewords writes the toggle through updateRun", async () => {
    installWorkspace(fx.root);
    mkdirSync(join(fx.root, ".factory/runs"), { recursive: true });
    const stored = { ...newRun("toggle", "Toggle", "paused"), updatedAt: ISO };
    writeFileSync(runFile(fx.root, "toggle"), JSON.stringify(stored));
    const factory = await open(fx.root);

    await factory.setRewords("toggle", true);
    const on = loadRun(fx.root, "toggle");
    expect(on?.rewords).toBe(true);
    expect(on?.updatedAt).not.toBe(ISO);

    await factory.setRewords("toggle", false);
    expect(loadRun(fx.root, "toggle")?.rewords).toBe(false);
  });
});
describe("clarify wait interrupts", () => {
  const question = "Which storage backend?";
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
  const askingRuntime = (): ScriptedRuntime => {
    const base = factoryScript({
      changeId: RUN,
      summary: "Math helpers",
      repos: ["app"],
      tasks: TASKS,
    });
    return new ScriptedRuntime(async (call) => {
      const step = await base(call);
      if (call.agent === "architect" && call.prompt.startsWith("Write the OpenSpec change"))
        return { ...step, handoff: { ...(step.handoff ?? {}), openQuestions: [question] } };
      return step;
    });
  };
  const interruptingAsk = () => {
    let promptSignal: AbortSignal | undefined;
    let asked = 0;
    const ask = (
      _question: string,
      _initial?: string,
      signal?: AbortSignal,
    ): Promise<string | undefined> => {
      asked++;
      promptSignal = signal;
      process.emit("SIGINT");
      if (signal?.aborted === true) return Promise.resolve(undefined);
      return new Promise((resolve) => {
        signal?.addEventListener("abort", () => resolve(undefined), { once: true });
      });
    };
    return { ask, signal: () => promptSignal, count: () => asked };
  };
  const init = async (): Promise<void> => {
    expect((await cli(fx.root, "init")).code).toBe(ExitCode.Ok);
  };

  test("Ctrl-C during a design prompt prints the resume guidance", async () => {
    await init();
    const err: string[] = [];
    const prompt = interruptingAsk();
    const before = process.listenerCount("SIGINT");
    const factory = await open(fx.root, {
      out: () => {},
      err: (line) => err.push(line),
      runtime: () => askingRuntime(),
      ask: prompt.ask,
    });
    const outcome = await factory.run("Add math helpers");
    expect(outcome).toEqual({ id: RUN, phase: "design", detail: "interrupted" });
    expect(err.join("\n")).toContain(`answer in loomwright tui (Q), then loomwright resume ${RUN}`);
    expect(err.join("\n")).not.toContain("interrupt: stopping safely");
    expect(prompt.signal()?.aborted).toBe(true);
    expect(prompt.count()).toBe(1);
    expect(process.listenerCount("SIGINT")).toBe(before);
    const run = loadRun(fx.root, RUN);
    if (run === undefined) throw new Error("the interrupted design left no run state");
    expect(run.phase).toBe("design");
    expect(run.branches["."]?.branch).toBe(`change/${RUN}`);
    expect(run.clarifications).toEqual([
      { step: "design", question, status: "unanswered", at: expect.any(String) },
    ]);
    expect(run.clarifications.some((record) => record.status === "pending")).toBe(false);
    for (const file of [
      join(fx.root, `openspec/changes/${RUN}/questions.md`),
      join(fx.root, `.factory/clarifications/${RUN}.md`),
    ]) {
      const text = readFileSync(file, "utf8");
      expect(text).toContain("_(not answered yet)_");
      expect(text).not.toContain("_(awaiting answer)_");
    }
  });

  test("Answering in the TUI after Ctrl-C and resuming works", async () => {
    await init();
    const prompt = interruptingAsk();
    const runFactory = await open(fx.root, {
      out: () => {},
      err: () => {},
      runtime: () => askingRuntime(),
      ask: prompt.ask,
    });
    expect(await runFactory.run("Add math helpers")).toEqual({
      id: RUN,
      phase: "design",
      detail: "interrupted",
    });

    const answerFactory = await open(fx.root);
    await answerFactory.answer(RUN, "Postgres", question);
    expect(loadRun(fx.root, RUN)?.clarifications).toEqual([
      { step: "design", question, status: "answered", answer: "Postgres", at: expect.any(String) },
    ]);
    const fileOf = (rel: string): string => join(fx.root, rel);
    for (const file of [
      fileOf(`openspec/changes/${RUN}/questions.md`),
      fileOf(`.factory/clarifications/${RUN}.md`),
    ])
      expect(readFileSync(file, "utf8")).toContain("**Answer:** Postgres");

    const resumedAsked: string[] = [];
    const resumeFactory = await open(fx.root, {
      out: () => {},
      err: () => {},
      runtime: () => askingRuntime(),
      ask: (q: string) => {
        resumedAsked.push(q);
        return Promise.resolve("unexpected");
      },
    });
    const resumed = await resumeFactory.resume(RUN);
    expect(resumed.phase).toBe("awaiting-approval");
    expect(resumedAsked).toEqual([]);
    expect(loadRun(fx.root, RUN)?.clarifications).toEqual([
      { step: "design", question, status: "answered", answer: "Postgres", at: expect.any(String) },
    ]);
    for (const file of [
      fileOf(`openspec/changes/${RUN}/questions.md`),
      fileOf(`.factory/clarifications/${RUN}.md`),
    ])
      expect(readFileSync(file, "utf8")).toContain("**Answer:** Postgres");
  });

  test("Ctrl-C during intake keeps the generic message", async () => {
    await init();
    const err: string[] = [];
    const prompt = interruptingAsk();
    const before = process.listenerCount("SIGINT");
    const runtime = new ScriptedRuntime(async (call) =>
      call.agent === "orchestrator"
        ? {
            handoff: {
              task: "intake",
              decisions: [`change-id: ${RUN}`, "summary: Math helpers", "repos: app"],
              openQuestions: [question],
            },
          }
        : { handoff: {} },
    );
    const factory = await open(fx.root, {
      out: () => {},
      err: (line) => err.push(line),
      runtime: () => runtime,
      ask: prompt.ask,
    });
    const outcome = await factory.run("Add math helpers");
    expect(outcome).toEqual({ id: RUN, phase: "design", detail: "interrupted" });
    expect(err.join("\n")).toContain(
      "interrupt: stopping safely (state is kept; continue with `loomwright resume`)",
    );
    expect(err.join("\n")).not.toContain("answer in loomwright tui");
    expect(err.join("\n")).not.toContain(`loomwright resume ${RUN}`);
    expect(prompt.signal()?.aborted).toBe(true);
    expect(process.listenerCount("SIGINT")).toBe(before);
  });
});
