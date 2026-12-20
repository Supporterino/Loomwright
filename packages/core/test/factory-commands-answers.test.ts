import { describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { ScriptedRuntime } from "../../../test/fixtures/scripted-runtime.ts";
import { PreconditionError, UsageError } from "../src/errors.ts";
import { writeCommand } from "../src/events/inbox.ts";
import { open } from "../src/factory.ts";
import type { AgentRuntime } from "../src/runtime/types.ts";
import { claimActive, readActive } from "../src/state/active.ts";
import { factoryDir, withFileLock } from "../src/state/files.ts";
import { loadRun, newRun, saveRun, TaskState } from "../src/state/run.ts";
import {
  fx,
  harness,
  ID,
  inboxOf,
  pausedOnQuestion,
  questionEvents,
  RUN_REQUEST,
  script,
  seedQuestion,
  useFactoryFixture,
  writeStaleAnswer,
} from "./factory-commands-shared.ts";

setDefaultTimeout(60_000);

useFactoryFixture();

describe("Factory commands", () => {
  test("an answer is delivered and consumed", async () => {
    const h = await pausedOnQuestion(script({ questions: ["Ship it?"] }));
    const designedRun = loadRun(fx.root, ID);
    expect(designedRun?.clarifications.some((c) => c.status === "unanswered")).toBe(true);

    writeCommand(fx.root, {
      command: "answer",
      runId: ID,
      question: "Ship it?",
      answer: "yes",
    });
    expect(readdirSync(inboxOf())).toHaveLength(1);
    const outcome = await h.factory.resume(ID);
    expect(outcome.phase).toBe("awaiting-approval");

    const run = loadRun(fx.root, ID);
    const record = run?.clarifications.find((c) => c.question === "Ship it?");
    expect(record?.status).toBe("answered");
    expect(record?.answer).toBe("yes");
    expect(readdirSync(inboxOf())).toHaveLength(0);

    const answered = questionEvents();
    expect(answered).toHaveLength(1);
    expect(answered[0]?.data).toMatchObject({
      question: "Ship it?",
      status: "answered",
      answer: "yes",
    });
  });

  test("a live driver owns the answer", async () => {
    const h = await pausedOnQuestion(script({ questions: ["Ship it?"] }));
    // A live pid makes `driverAlive` accept this process as the driver.
    await claimActive(fx.root, ID);
    const before = loadRun(fx.root, ID);

    await h.factory.answer(ID, "yes", "Ship it?");

    expect(readdirSync(inboxOf())).toHaveLength(1);
    expect(loadRun(fx.root, ID)).toEqual(before);
    expect(questionEvents()).toHaveLength(0);

    const outcome = await h.factory.resume(ID);
    expect(outcome.phase).toBe("awaiting-approval");
    expect(
      loadRun(fx.root, ID)?.clarifications.find((c) => c.question === "Ship it?"),
    ).toMatchObject({ status: "answered", answer: "yes" });
    expect(readdirSync(inboxOf())).toHaveLength(0);
    expect(questionEvents()).toHaveLength(1);
    expect(readFileSync(join(fx.root, ".factory", "clarifications", `${ID}.md`), "utf8")).toContain(
      "**Answer:** yes",
    );
    expect(
      readFileSync(join(fx.root, "openspec", "changes", ID, "questions.md"), "utf8"),
    ).toContain("**Answer:** yes");
  });

  test("an answer with no driver is persisted immediately", async () => {
    seedQuestion();
    const before = loadRun(fx.root, ID);
    const factory = await open(fx.root);

    await factory.answer(ID, "yes", "Ship it?");

    const after = loadRun(fx.root, ID);
    expect(after?.clarifications).toEqual([
      {
        step: "design",
        question: "Ship it?",
        status: "answered",
        answer: "yes",
        at: expect.any(String),
      },
    ]);
    expect(after?.phase).toBe(before?.phase);
    expect(after?.tasks).toEqual(before?.tasks);
    expect(existsSync(join(fx.root, ".factory", "approvals", `${ID}.json`))).toBe(false);

    const answered = questionEvents();
    expect(answered).toHaveLength(1);
    expect(answered[0]?.data).toMatchObject({
      step: "design",
      question: "Ship it?",
      status: "answered",
      answer: "yes",
    });

    expect(readFileSync(join(fx.root, ".factory", "clarifications", `${ID}.md`), "utf8")).toContain(
      "**Answer:** yes",
    );
    expect(
      readFileSync(join(fx.root, "openspec", "changes", ID, "questions.md"), "utf8"),
    ).toContain("**Answer:** yes");
    expect(existsSync(inboxOf())).toBe(false);
  });

  test("A direct answer settles a pending record: Factory.answer with no live driver", async () => {
    const run = newRun(ID, RUN_REQUEST, "awaiting-approval");
    run.clarifications = [
      { step: "design", question: "Ship it?", status: "pending", at: "2026-01-01T00:00:00.000Z" },
    ];
    mkdirSync(join(fx.root, "openspec", "changes", ID), { recursive: true });
    saveRun(fx.root, run);
    const factory = await open(fx.root);

    await factory.answer(ID, "Postgres", "Ship it?");

    const after = loadRun(fx.root, ID);
    expect(after?.clarifications).toEqual([
      {
        step: "design",
        question: "Ship it?",
        status: "answered",
        answer: "Postgres",
        at: expect.any(String),
      },
    ]);
    expect(after?.clarifications.some((record) => record.status === "pending")).toBe(false);
    const answered = questionEvents();
    expect(answered).toHaveLength(1);
    expect(answered[0]?.data).toMatchObject({
      step: "design",
      question: "Ship it?",
      status: "answered",
      answer: "Postgres",
    });
    expect(readFileSync(join(fx.root, ".factory", "clarifications", `${ID}.md`), "utf8")).toContain(
      "**Answer:** Postgres",
    );
    expect(
      readFileSync(join(fx.root, "openspec", "changes", ID, "questions.md"), "utf8"),
    ).toContain("**Answer:** Postgres");
  });

  test("the draft's questions file is the one rewritten", async () => {
    const draft = join(".factory", "worktrees", ID, "app", "draft");
    seedQuestion({ draft });
    const factory = await open(fx.root);

    await factory.answer(ID, "yes", "Ship it?");

    expect(
      readFileSync(join(fx.root, draft, "openspec", "changes", ID, "questions.md"), "utf8"),
    ).toContain("**Answer:** yes");
    expect(existsSync(join(fx.root, "openspec", "changes", ID, "questions.md"))).toBe(false);
  });

  test("a direct apply removes a stale answer file", async () => {
    seedQuestion();
    writeCommand(fx.root, {
      command: "answer",
      runId: ID,
      question: "Ship it?",
      answer: "stale",
    });
    const factory = await open(fx.root);

    await factory.answer(ID, "fresh", "Ship it?");

    expect(readdirSync(inboxOf())).toHaveLength(0);
    expect(
      loadRun(fx.root, ID)?.clarifications.find((c) => c.question === "Ship it?")?.answer,
    ).toBe("fresh");
    expect(questionEvents()).toHaveLength(1);
  });

  test("a deferred answer removes a stale answer file", async () => {
    seedQuestion();
    writeStaleAnswer("stale");
    const factory = await open(fx.root);
    const lock = join(factoryDir(fx.root, "runs"), `${ID}.json.lock`);
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const locked = withFileLock(lock, () => held);

    const answering = factory.answer(ID, "fresh", "Ship it?");
    // A driver claims the run while the answer waits for the lock, so it is deferred to the inbox.
    await claimActive(fx.root, ID);
    release();
    await locked;
    await answering;

    const files = readdirSync(inboxOf());
    expect(files).toHaveLength(1);
    const fileName = files[0];
    if (fileName === undefined) throw new Error("the deferred answer did not write an inbox file");
    expect(JSON.parse(readFileSync(join(inboxOf(), fileName), "utf8"))).toMatchObject({
      command: "answer",
      runId: ID,
      question: "Ship it?",
      answer: "fresh",
    });
  });

  test("a live driver answer replaces a stale answer file", async () => {
    const h = await pausedOnQuestion(script({ questions: ["Ship it?"] }));
    await claimActive(fx.root, ID);
    writeStaleAnswer("stale");

    await h.factory.answer(ID, "fresh", "Ship it?");

    const files = readdirSync(inboxOf());
    expect(files).toHaveLength(1);
    const fileName = files[0];
    if (fileName === undefined) throw new Error("the live answer did not write an inbox file");
    expect(JSON.parse(readFileSync(join(inboxOf(), fileName), "utf8"))).toMatchObject({
      command: "answer",
      runId: ID,
      question: "Ship it?",
      answer: "fresh",
    });
    expect(questionEvents()).toHaveLength(0);
  });

  test("an answer for a missing run keeps the inbox file", async () => {
    const factory = await open(fx.root);

    await factory.answer(ID, "yes", "Ship it?");

    // The run file does not exist, so the writer keeps the inbox write for a later process.
    expect(loadRun(fx.root, ID)).toBeUndefined();
    const files = readdirSync(inboxOf());
    expect(files).toHaveLength(1);
    const fileName = files[0];
    if (fileName === undefined) throw new Error("the answer did not write an inbox file");
    expect(JSON.parse(readFileSync(join(inboxOf(), fileName), "utf8"))).toMatchObject({
      command: "answer",
      runId: ID,
      question: "Ship it?",
      answer: "yes",
    });
    expect(existsSync(join(fx.root, ".factory", "clarifications", `${ID}.md`))).toBe(false);
    expect(existsSync(join(fx.root, ".factory", "events", `${ID}.jsonl`))).toBe(false);
  });

  test("a missing-run answer removes a stale answer file", async () => {
    writeStaleAnswer("stale");
    const missing = await open(fx.root);

    await missing.answer(ID, "fresh", "Ship it?");

    // Only the fresh file remains, so a later driver cannot apply the older one first.
    const files = readdirSync(inboxOf()).sort();
    const fileName = files[0];
    if (fileName === undefined) throw new Error("the answer did not write an inbox file");
    expect(files).not.toContain("answer-0.json");
    expect(JSON.parse(readFileSync(join(inboxOf(), fileName), "utf8"))).toMatchObject({
      command: "answer",
      runId: ID,
      question: "Ship it?",
      answer: "fresh",
    });

    // A later driver that now owns the run applies the fresh answer, not the stale one.
    seedQuestion();
    const h = await harness(script());
    const outcome = await h.factory.resume(ID);
    expect(outcome.phase).toBe("awaiting-approval");
    expect(
      loadRun(fx.root, ID)?.clarifications.find((c) => c.question === "Ship it?")?.answer,
    ).toBe("fresh");
  });

  test("a re-delivered answer is a no-op", async () => {
    seedQuestion();
    const factory = await open(fx.root);
    await factory.answer(ID, "first", "Ship it?");
    expect(questionEvents()).toHaveLength(1);
    writeCommand(fx.root, {
      command: "answer",
      runId: ID,
      question: "Ship it?",
      answer: "stale",
    });

    await factory.answer(ID, "second", "Ship it?");

    expect(
      loadRun(fx.root, ID)?.clarifications.find((c) => c.question === "Ship it?")?.answer,
    ).toBe("first");
    expect(questionEvents()).toHaveLength(1);
    expect(readdirSync(inboxOf())).toHaveLength(0);
    // Idempotency still repairs the clarification files.
    expect(readFileSync(join(fx.root, ".factory", "clarifications", `${ID}.md`), "utf8")).toContain(
      "**Answer:** first",
    );
    expect(
      readFileSync(join(fx.root, "openspec", "changes", ID, "questions.md"), "utf8"),
    ).toContain("**Answer:** first");
  });

  test("a re-delivered answer is a no-op when the driver consumes the inbox", async () => {
    seedQuestion();
    const h = await harness(script());
    await h.factory.answer(ID, "first", "Ship it?");
    expect(questionEvents()).toHaveLength(1);
    writeCommand(fx.root, {
      command: "answer",
      runId: ID,
      question: "Ship it?",
      answer: "stale",
    });

    const outcome = await h.factory.resume(ID);

    expect(outcome.phase).toBe("awaiting-approval");
    expect(
      loadRun(fx.root, ID)?.clarifications.find((c) => c.question === "Ship it?")?.answer,
    ).toBe("first");
    // The driver's unchanged branch emits nothing and still removes the stale file.
    expect(questionEvents()).toHaveLength(1);
    expect(readdirSync(inboxOf())).toHaveLength(0);
    expect(readFileSync(join(fx.root, ".factory", "clarifications", `${ID}.md`), "utf8")).toContain(
      "**Answer:** first",
    );
  });

  test("an unrecorded question keeps the fallback", async () => {
    saveRun(fx.root, newRun(ID, RUN_REQUEST, "awaiting-approval"));
    const h = await harness(script());

    await h.factory.answer(ID, "late answer", "Unrecorded?");

    const record = loadRun(fx.root, ID)?.clarifications.find((c) => c.question === "Unrecorded?");
    expect(record).toMatchObject({
      step: "answer",
      status: "answered",
      answer: "late answer",
    });
    const answered = questionEvents();
    expect(answered).toHaveLength(1);
    expect(answered[0]?.data).toMatchObject({
      step: "answer",
      question: "Unrecorded?",
      status: "answered",
      answer: "late answer",
    });
    expect(existsSync(inboxOf())).toBe(false);
  });

  test("an invalid command file is rejected", async () => {
    saveRun(fx.root, newRun(ID, RUN_REQUEST, "awaiting-approval"));
    const inbox = inboxOf();
    mkdirSync(inbox, { recursive: true });
    writeFileSync(join(inbox, "clean-1.json"), JSON.stringify({ command: "clean", runId: ID }));
    writeFileSync(join(inbox, "broken-1.json"), "not json");
    writeFileSync(join(inbox, "approve-1.json"), JSON.stringify({ command: "approve", runId: ID }));
    const h = await harness(script());

    const outcome = await h.factory.resume(ID);
    expect(outcome.phase).toBe("awaiting-approval");
    expect(h.err.some((line) => line.includes("clean-1.json"))).toBe(true);
    expect(h.err.some((line) => line.includes("broken-1.json"))).toBe(true);
    expect(h.err.some((line) => line.includes("approve-1.json"))).toBe(true);
    expect(readdirSync(inbox).sort()).toEqual(["approve-1.json", "broken-1.json", "clean-1.json"]);
  });

  test("a partial or temp command file is ignored until it is renamed", async () => {
    saveRun(fx.root, newRun(ID, RUN_REQUEST, "awaiting-approval"));
    const inbox = inboxOf();
    mkdirSync(inbox, { recursive: true });
    const temp = join(inbox, "pause-123.json.tmp");
    writeFileSync(temp, JSON.stringify({ command: "pause", runId: ID }));
    const h = await harness(script());

    await h.factory.resume(ID);
    expect(loadRun(fx.root, ID)?.phase).toBe("awaiting-approval");
    expect(existsSync(temp)).toBe(true);

    renameSync(temp, join(inbox, "pause-123.json"));
    const outcome = await h.factory.resume(ID);
    expect(outcome.phase).toBe("paused");
    expect(loadRun(fx.root, ID)?.pausedReason).toBe("pause requested");
  });

  test("abort is unchanged", async () => {
    const run = newRun(ID, RUN_REQUEST, "paused");
    run.branches["."] = { branch: `change/${ID}`, base: "0".repeat(40) };
    saveRun(fx.root, run);
    await claimActive(fx.root, ID);
    const h = await harness(script());

    await h.factory.abort(ID);

    const after = loadRun(fx.root, ID);
    expect(after?.phase).toBe("aborted");
    expect(after?.abortRequested).toBe(true);
    expect(after?.branches).toEqual(run.branches);
    expect(readActive(fx.root)).toBeUndefined();
  });

  test("a malformed runId is rejected before a control command acts", async () => {
    const factory = await open(fx.root);
    const commands: (() => Promise<unknown>)[] = [
      () => factory.resume("../../x"),
      () => factory.approve("../../x"),
      () => factory.retry("../../x", "1.1"),
      () => factory.abort("../../x"),
      () => factory.answer("../../x", "yes"),
      () => factory.pause("../../x"),
    ];
    for (const command of commands) {
      await expect(command()).rejects.toThrow(/expected a change id/);
    }
    expect(existsSync(join(fx.root, "x"))).toBe(false);
    expect(existsSync(join(fx.root, ".factory", "commands"))).toBe(false);
  });

  test("no listener is started", async () => {
    const eventsDir = join(import.meta.dir, "..", "src", "events");
    const sources = [
      join(import.meta.dir, "..", "src", "factory.ts"),
      ...readdirSync(eventsDir)
        .filter((name) => name.endsWith(".ts"))
        .map((name) => join(eventsDir, name)),
    ];
    const forbidden = /from\s+"node:(?:net|http|http2|dgram|child_process)"/;
    for (const file of sources) expect(readFileSync(file, "utf8")).not.toMatch(forbidden);

    saveRun(fx.root, newRun(ID, RUN_REQUEST, "awaiting-approval"));
    const scripted = new ScriptedRuntime(script());
    let opens = 0;
    const counted: AgentRuntime = {
      kind: scripted.kind,
      capabilities: scripted.capabilities,
      start: () => scripted.start(),
      stop: () => scripted.stop(),
      close: () => scripted.close(),
      checkAvailability: () => scripted.checkAvailability(),
      open: (spec) => {
        opens += 1;
        return scripted.open(spec);
      },
      listModels: () => scripted.listModels(),
      listCredentials: () => scripted.listCredentials(),
      ask: (question, initial, signal) => scripted.ask(question, initial, signal),
    };
    const factory = await open(fx.root, { runtime: () => counted });
    await factory.status();
    await factory.listRuns();
    const lines: string[] = [];
    for await (const line of factory.events(ID)) lines.push(line.line);
    expect(lines).toEqual([]);
    await factory.pause(ID);
    await factory.answer(ID, "yes");
    expect(opens).toBe(0);
    // The direct answer left no inbox file; only the pause request remains.
    expect(readdirSync(inboxOf())).toEqual([expect.stringContaining("pause")]);
  });

  test("retry keeps its usage errors", async () => {
    const run = newRun(ID, RUN_REQUEST, "implementing");
    run.tasks = [
      TaskState.parse({
        id: "1.1",
        title: "Task 1.1",
        repo: "app",
        deps: [],
        touches: ["src/**"],
        status: "pending",
      }),
    ];
    saveRun(fx.root, run);
    const factory = await open(fx.root);

    try {
      await factory.retry(ID, "nope");
      throw new Error("retry should have rejected an unknown task");
    } catch (err: unknown) {
      if (!(err instanceof UsageError)) throw err;
      expect(err.message).toBe(`retry: ${ID} has no task nope`);
    }
    try {
      await factory.retry(ID, "1.1");
      throw new Error("retry should have rejected a task that is not failed");
    } catch (err: unknown) {
      if (!(err instanceof PreconditionError)) throw err;
      expect(err.message).toBe("task 1.1 is pending, not failed");
    }
  });
});
