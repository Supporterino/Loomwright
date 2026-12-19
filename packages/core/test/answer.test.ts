import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setCommandErrorReporter, writeCommand } from "../src/events/inbox.ts";
import { readEvents } from "../src/events/reader.ts";
import { openStandaloneEvents } from "../src/events/standalone.ts";
import { applyAnswerCommand, applyInboxAnswer, inboxAnswerSource } from "../src/pipeline/answer.ts";
import { loadRun, newRun, type RunState, saveRun } from "../src/state/run.ts";

const ID = "add-health";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "loomwright-answer-"));
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

function save(records: RunState["clarifications"], options: { draft?: string } = {}): RunState {
  const run = newRun(ID, "Add math helpers", "awaiting-approval");
  run.clarifications = records;
  if (options.draft !== undefined) run.draft = options.draft;
  // A real designed run has a change folder; the writer only adds questions.md to it.
  mkdirSync(changeDir(options.draft === undefined ? root : join(root, options.draft)), {
    recursive: true,
  });
  return saveRun(root, run);
}

const unanswered = {
  step: "design",
  question: "Ship it?",
  status: "unanswered",
  at: "2026-01-01T00:00:00.000Z",
} as const;

const changeDir = (dir = root): string => join(dir, "openspec", "changes", ID);

const questionsFile = (dir = root): string => join(changeDir(dir), "questions.md");

const localFile = (): string => join(root, ".factory", "clarifications", `${ID}.md`);

describe("applyAnswerCommand", () => {
  test("an answer is delivered and consumed", async () => {
    save([unanswered]);
    const events: string[] = [];

    const result = await applyAnswerCommand(
      root,
      ID,
      { question: "Ship it?", answer: "yes" },
      { onApplied: (record) => events.push(`${record.step}:${record.question}`) },
    );

    expect(result).toBe("applied");
    const record = loadRun(root, ID)?.clarifications[0];
    expect(record).toMatchObject({ status: "answered", answer: "yes" });
    expect(events).toEqual(["design:Ship it?"]);
    expect(existsSync(localFile())).toBe(true);
    expect(readFileSync(questionsFile(), "utf8")).toContain("**Answer:** yes");
  });

  test("A direct answer settles a pending record", async () => {
    save([{ ...unanswered, status: "pending" }]);
    const events: string[] = [];

    const result = await applyAnswerCommand(
      root,
      ID,
      { question: "Ship it?", answer: "yes" },
      { onApplied: (record) => events.push(`${record.step}:${record.question}:${record.status}`) },
    );

    expect(result).toBe("applied");
    expect(events).toEqual(["design:Ship it?:answered"]);
    expect(loadRun(root, ID)?.clarifications).toEqual([
      {
        step: "design",
        question: "Ship it?",
        status: "answered",
        answer: "yes",
        at: expect.any(String),
      },
    ]);
    expect(readFileSync(localFile(), "utf8")).toContain("**Answer:** yes");
    expect(readFileSync(questionsFile(), "utf8")).toContain("**Answer:** yes");

    const repeat = await applyAnswerCommand(
      root,
      ID,
      { question: "Ship it?", answer: "second" },
      { onApplied: (record) => events.push(`${record.step}:${record.question}`) },
    );
    expect(repeat).toBe("unchanged");
    expect(events).toHaveLength(1);
    expect(loadRun(root, ID)?.clarifications[0]).toMatchObject({
      status: "answered",
      answer: "yes",
    });
  });

  test("a pending record wins over an earlier answered record with the same question", async () => {
    const earlier = {
      step: "intake",
      question: "Ship it?",
      status: "answered",
      answer: "yes",
      at: "2026-01-01T00:00:00.000Z",
    } as const;
    save([earlier, { ...unanswered, status: "pending" }]);
    const applied: string[] = [];

    const result = await applyAnswerCommand(
      root,
      ID,
      { question: "Ship it?", answer: "shipping" },
      {
        onApplied: (record) => applied.push(`${record.step}:${record.question}:${record.answer}`),
      },
    );

    expect(result).toBe("applied");
    expect(applied).toEqual(["design:Ship it?:shipping"]);
    const records = loadRun(root, ID)?.clarifications;
    expect(records?.[0]).toMatchObject({ step: "intake", status: "answered", answer: "yes" });
    expect(records?.[1]).toMatchObject({ step: "design", status: "answered", answer: "shipping" });
  });

  test("a live driver owns the answer and both clarification files are rewritten", async () => {
    save([unanswered]);
    let applied = 0;

    const result = await applyAnswerCommand(
      root,
      ID,
      { question: "Ship it?", answer: "yes" },
      { onApplied: () => (applied += 1) },
    );

    expect(result).toBe("applied");
    expect(applied).toBe(1);
    expect(loadRun(root, ID)?.clarifications[0]?.status).toBe("answered");
    expect(readFileSync(localFile(), "utf8")).toContain("**Answer:** yes");
    expect(readFileSync(questionsFile(), "utf8")).toContain("**Answer:** yes");
  });

  test("a re-delivered answer is a no-op", async () => {
    save([{ ...unanswered, status: "answered", answer: "first" }]);
    let applied = 0;

    const result = await applyAnswerCommand(
      root,
      ID,
      { question: "Ship it?", answer: "second" },
      { onApplied: () => (applied += 1) },
    );

    expect(result).toBe("unchanged");
    expect(applied).toBe(0);
    const record = loadRun(root, ID)?.clarifications[0];
    expect(record).toMatchObject({ status: "answered", answer: "first", at: unanswered.at });
    // Self-healing: the files are rewritten even though nothing was emitted.
    expect(readFileSync(questionsFile(), "utf8")).toContain("**Answer:** first");
  });

  test("an unrecorded question keeps the fallback", async () => {
    save([]);
    const applied: RunState["clarifications"] = [];

    await applyAnswerCommand(
      root,
      ID,
      { question: "Unrecorded?", answer: "late" },
      { onApplied: (record) => applied.push(record) },
    );

    expect(applied).toHaveLength(1);
    expect(applied[0]).toMatchObject({
      step: "answer",
      question: "Unrecorded?",
      status: "answered",
      answer: "late",
    });
    expect(loadRun(root, ID)?.clarifications).toHaveLength(1);
  });

  test("a re-delivered no-question answer is a no-op (re-delivered answer is a no-op)", async () => {
    save([]);
    const applied: string[] = [];
    const options = {
      onApplied: (record: RunState["clarifications"][number]) => applied.push(record.question),
    };

    const first = await applyAnswerCommand(root, ID, { answer: "first" }, options);
    const second = await applyAnswerCommand(root, ID, { answer: "second" }, options);

    expect(first).toBe("applied");
    expect(second).toBe("unchanged");
    expect(applied).toEqual(["answer"]);
    const records = loadRun(root, ID)?.clarifications;
    expect(records).toHaveLength(1);
    expect(records?.[0]).toMatchObject({
      step: "answer",
      question: "answer",
      status: "answered",
      answer: "first",
    });
    expect(readFileSync(questionsFile(), "utf8")).toContain("**Answer:** first");
  });

  test("a re-delivered answer is a no-op for a questionless answer beside a real record", async () => {
    save([unanswered, { ...unanswered, question: "And this?" }]);
    const applied: string[] = [];
    const options = {
      onApplied: (record: RunState["clarifications"][number]) => applied.push(record.question),
    };

    const first = await applyAnswerCommand(root, ID, { answer: "first" }, options);
    const second = await applyAnswerCommand(root, ID, { answer: "second" }, options);

    expect(first).toBe("applied");
    expect(second).toBe("unchanged");
    // Only the fallback is recorded and emitted; no real record is answered by mistake.
    expect(applied).toEqual(["answer"]);
    const records = loadRun(root, ID)?.clarifications;
    expect(records).toHaveLength(3);
    expect(records?.[0]).toMatchObject({ question: "Ship it?", status: "unanswered" });
    expect(records?.[1]).toMatchObject({ question: "And this?", status: "unanswered" });
    expect(records?.filter((record) => record.step === "answer")).toHaveLength(1);
    expect(records?.[2]).toMatchObject({
      step: "answer",
      question: "answer",
      status: "answered",
      answer: "first",
    });
  });

  test("an answer whose clarification rewrite fails still emits the durable answer once", async () => {
    save([unanswered]);
    // Block the local clarification write so the rewrite throws after the run is saved.
    mkdirSync(join(root, ".factory"), { recursive: true });
    writeFileSync(join(root, ".factory", "clarifications"), "");
    const applied: string[] = [];

    await expect(
      applyAnswerCommand(
        root,
        ID,
        { question: "Ship it?", answer: "yes" },
        { onApplied: (record) => applied.push(record.question) },
      ),
    ).rejects.toThrow();

    expect(applied).toEqual(["Ship it?"]);
    expect(loadRun(root, ID)?.clarifications[0]).toMatchObject({
      status: "answered",
      answer: "yes",
    });

    rmSync(join(root, ".factory", "clarifications"));
    const result = await applyAnswerCommand(
      root,
      ID,
      { question: "Ship it?", answer: "yes" },
      { onApplied: (record) => applied.push(record.question) },
    );

    expect(result).toBe("unchanged");
    expect(applied).toEqual(["Ship it?"]);
    expect(readFileSync(questionsFile(), "utf8")).toContain("**Answer:** yes");
  });

  test("an answer with no driver is persisted immediately and emits one event", async () => {
    const run = save([unanswered]);
    const events = openStandaloneEvents(root, ID, run.phase);

    const result = await applyAnswerCommand(
      root,
      ID,
      { question: "Ship it?", answer: "yes" },
      {
        onApplied: (record) =>
          events.emit("question.answered", {
            step: record.step,
            question: record.question,
            status: "answered",
            answer: record.answer ?? "yes",
          }),
      },
    );
    events.close();
    events.close(); // idempotent

    expect(result).toBe("applied");
    const after = loadRun(root, ID);
    expect(after?.clarifications[0]).toMatchObject({ status: "answered", answer: "yes" });
    expect(after?.phase).toBe(run.phase);
    expect(after?.tasks).toEqual(run.tasks);
    const log = readEvents(root, ID).events;
    expect(log[0]?.type).toBe("run.started");
    const answered = log.filter((event) => event.type === "question.answered");
    expect(answered).toHaveLength(1);
    expect(answered[0]?.data).toMatchObject({
      step: "design",
      question: "Ship it?",
      status: "answered",
      answer: "yes",
    });
    expect(readFileSync(localFile(), "utf8")).toContain("**Answer:** yes");
    expect(readFileSync(questionsFile(), "utf8")).toContain("**Answer:** yes");
  });

  test("the draft's questions file is the one rewritten", async () => {
    const draft = join(".factory", "drafts", ID);
    save([unanswered], { draft });

    await applyAnswerCommand(root, ID, { question: "Ship it?", answer: "yes" });

    expect(readFileSync(questionsFile(join(root, draft)), "utf8")).toContain("**Answer:** yes");
    expect(existsSync(questionsFile())).toBe(false);
  });

  test("an answer after the spec is archived does not recreate the change folder", async () => {
    save([unanswered]);
    rmSync(changeDir(), { recursive: true, force: true });

    const result = await applyAnswerCommand(root, ID, { question: "Ship it?", answer: "yes" });

    expect(result).toBe("applied");
    expect(existsSync(changeDir())).toBe(false);
    // The local copy still carries the answer for resume and reports.
    expect(readFileSync(localFile(), "utf8")).toContain("**Answer:** yes");
  });

  test("a deferred answer writes nothing", async () => {
    save([unanswered]);
    const runPath = join(root, ".factory", "runs", `${ID}.json`);
    const before = readFileSync(runPath, "utf8");
    let applied = 0;

    const result = await applyAnswerCommand(
      root,
      ID,
      { question: "Ship it?", answer: "yes" },
      { whenLocked: () => false, onApplied: () => (applied += 1) },
    );

    expect(result).toBe("deferred");
    expect(applied).toBe(0);
    expect(readFileSync(runPath, "utf8")).toBe(before);
    expect(existsSync(localFile())).toBe(false);
  });

  test("a missing run reports missing-run without a write", async () => {
    mkdirSync(join(root, ".factory"), { recursive: true });

    const result = await applyAnswerCommand(root, ID, { answer: "yes" });

    expect(result).toBe("missing-run");
    expect(loadRun(root, ID)).toBeUndefined();
    expect(existsSync(join(root, ".factory", "clarifications", `${ID}.md`))).toBe(false);
  });
});

describe("inboxAnswerSource", () => {
  test("an inbox answer settles the pending record over an earlier answered one", async () => {
    save([
      {
        step: "intake",
        question: "Ship it?",
        status: "answered",
        answer: "yes",
        at: "2026-01-01T00:00:00.000Z",
      },
      { step: "design", question: "Ship it?", status: "pending", at: "t" },
    ]);
    const target = { root, emit: () => {} };
    const file = writeCommand(root, {
      command: "answer",
      runId: ID,
      question: "Ship it?",
      answer: "shipping",
    });

    const result = await applyInboxAnswer(target, ID, file, {
      question: "Ship it?",
      answer: "shipping",
    });

    expect(result).toBe("applied");
    expect(existsSync(file)).toBe(false);
    const records = loadRun(root, ID)?.clarifications;
    expect(records?.[0]).toMatchObject({ step: "intake", answer: "yes" });
    expect(records?.[1]).toMatchObject({ step: "design", status: "answered", answer: "shipping" });
  });

  test("a failed inbox answer is reported once per wait, not every poll", async () => {
    save([{ step: "design", question: "Ship it?", status: "pending", at: "t" }]);
    // Block the local clarification write so applying the answer throws.
    writeFileSync(join(root, ".factory", "clarifications"), "");
    const problems: string[] = [];
    const target = { root, emit: () => {} };
    setCommandErrorReporter(target, (line) => problems.push(line));
    const file = writeCommand(root, {
      command: "answer",
      runId: ID,
      question: "Ship it?",
      answer: "yes",
    });
    const source = inboxAnswerSource({
      target,
      id: ID,
      step: "design",
      questions: ["Ship it?"],
      pollMs: 5,
    });
    const stop = source.subscribe?.(() => {});
    if (stop === undefined) throw new Error("inboxAnswerSource did not provide subscribe");

    const deadline = Date.now() + 1000;
    while (problems.length === 0 && Date.now() < deadline) await Bun.sleep(5);
    await Bun.sleep(60);
    stop();

    expect(problems).toHaveLength(1);
    expect(existsSync(file)).toBe(true);
  });
});
