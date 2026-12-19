import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { writeCommand } from "@loomwright/core/events/inbox";
import { RunEvent } from "@loomwright/core/events/protocol";
import { ExitCode } from "@loomwright/core/exit-codes";
import { open } from "@loomwright/core/factory";
import type { Handoff } from "@loomwright/core/handoff/schema";
import { inboxAnswerSource } from "@loomwright/core/pipeline/answer";
import {
  askQuestions,
  keepSettledClarifications,
  mergeQuestionsBlock,
  normalizePendingClarifications,
  recordPending,
  renderQuestions,
  unansweredQuestions,
  upsertClarifications,
  writeClarifications,
} from "@loomwright/core/pipeline/clarify";
import { design, intake } from "@loomwright/core/pipeline/design";
import { clarifyPrompt } from "@loomwright/core/pipeline/prompts";
import { type Clarification, loadRun, newRun, saveRun } from "@loomwright/core/state/run";
import { factoryScript, type ScriptedTask } from "../../../test/fixtures/factory-script.ts";
import { ScriptedRuntime } from "../../../test/fixtures/scripted-runtime.ts";
import {
  createInitialisedSingleRepoFixture,
  type Fixture,
} from "../../../test/fixtures/workspaces.ts";
import { withPipeline } from "../src/commands/pipeline-commands.ts";
import { askText, runCli } from "../src/main.ts";

const mainPath = fileURLToPath(new URL("../src/main.ts", import.meta.url));

async function runAskTextProbe(input: string | undefined, source: string): Promise<string> {
  const child = Bun.spawn([process.execPath, "-e", source], {
    stdin: input === undefined ? "pipe" : new TextEncoder().encode(input),
    stdout: "pipe",
    stderr: "pipe",
  });
  const timer = setTimeout(() => child.kill("SIGKILL"), 3000);
  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    if (exitCode !== 0) throw new Error(`askText probe failed (${String(exitCode)}): ${stderr}`);
    return stdout.trim();
  } finally {
    clearTimeout(timer);
  }
}

const handoff = (openQuestions: string[]): Handoff => ({
  status: "done",
  task: "design",
  filesChanged: [],
  decisions: [],
  risks: [],
  openQuestions,
});

const record = (
  question: string,
  status: Clarification["status"],
  answer?: string,
): Clarification => ({
  step: "design",
  question,
  status,
  ...(answer === undefined ? {} : { answer }),
  at: "t",
});

describe("clarification records", () => {
  test("filters answered and skipped questions and removes duplicates", () => {
    expect(
      unansweredQuestions(
        handoff(["Which repo?", "Which repo?", " ", "Could it break consumers?"]),
        [record("Could it break consumers?", "answered", "Yes")],
        "design",
      ),
    ).toEqual(["Which repo?"]);
  });

  test("asks in order, skips blanks and stops on a closed input", async () => {
    const answers = [" A1 ", "", undefined, "A4"];
    let asked = 0;
    const records = await askQuestions({
      ask: async () => answers[asked++],
      step: "design",
      questions: ["Q1", "Q2", "Q3", "Q4"],
      now: () => "t",
    });
    expect(asked).toBe(3);
    expect(records.map((r) => [r.question, r.status, r.answer])).toEqual([
      ["Q1", "answered", "A1"],
      ["Q2", "skipped", undefined],
      ["Q3", "unanswered", undefined],
      ["Q4", "unanswered", undefined],
    ]);
  });

  test("a stopped input leaves the remaining questions unanswered", async () => {
    const records = await askQuestions({
      ask: async () => undefined,
      step: "intake",
      questions: ["Q1", "Q2"],
      now: () => "t",
    });
    expect(records.map((r) => r.status)).toEqual(["unanswered", "unanswered"]);
  });

  test("upserts by step and question, keeping the order", () => {
    const existing = [record("Q1", "unanswered"), record("Q2", "answered", "old")];
    const merged = upsertClarifications(existing, [
      { ...record("Q2", "answered", "new") },
      { ...record("Q3", "skipped") },
    ]);
    expect(merged.map((r) => [r.question, r.status, r.answer])).toEqual([
      ["Q1", "unanswered", undefined],
      ["Q2", "answered", "new"],
      ["Q3", "skipped", undefined],
    ]);
  });

  test("A pending question is asked again", () => {
    expect(
      unansweredQuestions(
        handoff(["Pending?", "Answered?", "Skipped?", "Unanswered?"]),
        [
          record("Pending?", "pending"),
          record("Answered?", "answered", "yes"),
          record("Skipped?", "skipped"),
          record("Unanswered?", "unanswered"),
        ],
        "design",
      ),
    ).toEqual(["Pending?", "Unanswered?"]);
  });

  test("Settling replaces the pending record", () => {
    const merged = upsertClarifications(
      [record("Q1", "pending"), record("Q2", "pending")],
      [record("Q1", "answered", "Postgres"), record("Q2", "skipped")],
    );
    expect(merged.map((r) => [r.question, r.status, r.answer])).toEqual([
      ["Q1", "answered", "Postgres"],
      ["Q2", "skipped", undefined],
    ]);
    expect(merged.some((r) => r.status === "pending")).toBe(false);
  });

  test("Settling keeps an existing answered or skipped record over unanswered", () => {
    const merged = keepSettledClarifications(
      [record("Q1", "answered", "Postgres"), record("Q2", "skipped"), record("Q3", "pending")],
      [
        record("Q1", "unanswered"),
        record("Q2", "unanswered"),
        record("Q3", "unanswered"),
        record("Q4", "unanswered"),
      ],
    );
    expect(merged.map((r) => [r.question, r.status, r.answer])).toEqual([
      ["Q1", "answered", "Postgres"],
      ["Q2", "skipped", undefined],
      ["Q3", "unanswered", undefined],
      ["Q4", "unanswered", undefined],
    ]);
  });

  test("Pending is recorded and announced before asking: recordPending marks every question pending", () => {
    expect(recordPending("design", ["Q1", "Q2"], "t")).toEqual([
      { step: "design", question: "Q1", status: "pending", at: "t" },
      { step: "design", question: "Q2", status: "pending", at: "t" },
    ]);
  });

  test("askQuestions reports each question that becomes the active prompt", async () => {
    const seen: string[] = [];
    await askQuestions({
      ask: async (question) => `answer ${question}`,
      step: "design",
      questions: ["Q1", "Q2", "Q3"],
      now: () => "t",
      onQuestion: (question) => seen.push(question),
      externalAnswers: { existing: (question) => (question === "Q2" ? "known" : undefined) },
    });
    expect(seen).toEqual(["Q1", "Q3"]);
  });

  test("Resume normalizes a stale pending record", () => {
    const pendingWithAnswer: Clarification = {
      ...record("Q2", "pending"),
      answer: "stale",
    };
    const records = [
      record("Q1", "answered", "yes"),
      pendingWithAnswer,
      record("Q3", "skipped"),
      record("Q4", "unanswered"),
    ];
    const normalized = normalizePendingClarifications(records);
    expect(normalized.map((r) => [r.question, r.status, r.answer])).toEqual([
      ["Q1", "answered", "yes"],
      ["Q2", "unanswered", undefined],
      ["Q3", "skipped", undefined],
      ["Q4", "unanswered", undefined],
    ]);
    expect(records[1]?.status).toBe("pending");
  });

  test("an aborted wait settles the current and remaining questions as unanswered", async () => {
    const controller = new AbortController();
    let promptSignal: AbortSignal | undefined;
    const records = await askQuestions({
      ask: (question, _initial, signal) => {
        if (question === "Q1") return Promise.resolve("A1");
        promptSignal = signal;
        controller.abort();
        return new Promise(() => {});
      },
      step: "design",
      questions: ["Q1", "Q2", "Q3"],
      signal: controller.signal,
      now: () => "t",
    });
    expect(promptSignal?.aborted).toBe(true);
    expect(records.map((r) => [r.question, r.status, r.answer])).toEqual([
      ["Q1", "answered", "A1"],
      ["Q2", "unanswered", undefined],
      ["Q3", "unanswered", undefined],
    ]);
  });

  test("The default leaves the wait unbounded", async () => {
    for (const timeout of [undefined, 0] as const) {
      const signals: (AbortSignal | undefined)[] = [];
      const timeouts: string[] = [];
      const records = await askQuestions({
        ask: async (_question, _initial, signal) => {
          signals.push(signal);
          await Bun.sleep(5);
          return "A";
        },
        step: "design",
        questions: ["Q1"],
        ...(timeout === undefined ? {} : { timeoutMs: timeout }),
        onTimeout: (question) => timeouts.push(question),
        now: () => "t",
      });
      expect(records.map((r) => [r.question, r.status, r.answer])).toEqual([
        ["Q1", "answered", "A"],
      ]);
      expect(timeouts).toEqual([]);
      expect(signals[0]?.aborted).toBe(false);
    }
  });

  test("A clarify timeout records unanswered and continues", async () => {
    const timeouts: string[] = [];
    const records = await askQuestions({
      ask: (question) => (question === "Q1" ? Promise.resolve("A1") : new Promise(() => {})),
      step: "design",
      questions: ["Q1", "Q2", "Q3"],
      timeoutMs: 5,
      onTimeout: (question) => timeouts.push(question),
      now: () => "t",
    });
    expect(records.map((r) => [r.question, r.status, r.answer])).toEqual([
      ["Q1", "answered", "A1"],
      ["Q2", "unanswered", undefined],
      ["Q3", "unanswered", undefined],
    ]);
    expect(records.map((r) => [r.question, r.status, r.answer])).toEqual([
      ["Q1", "answered", "A1"],
      ["Q2", "unanswered", undefined],
      ["Q3", "unanswered", undefined],
    ]);
    expect(timeouts).toEqual(["Q2"]);
  });

  test("A clarify timeout aborts the current prompt and skips remaining questions", async () => {
    const asked: string[] = [];
    let abortedOnTimeout: boolean | undefined;
    const timeouts: string[] = [];
    const records = await askQuestions({
      ask: (question, _initial, signal) => {
        asked.push(question);
        return new Promise<string | undefined>((resolve) => {
          signal?.addEventListener(
            "abort",
            () => {
              abortedOnTimeout = signal.aborted;
              resolve(undefined);
            },
            { once: true },
          );
        });
      },
      step: "design",
      questions: ["Q1", "Q2", "Q3"],
      timeoutMs: 5,
      onTimeout: (question) => timeouts.push(question),
      now: () => "t",
    });
    expect(asked).toEqual(["Q1"]);
    expect(abortedOnTimeout).toBe(true);
    expect(timeouts).toEqual(["Q1"]);
    expect(records.map((r) => [r.question, r.status])).toEqual([
      ["Q1", "unanswered"],
      ["Q2", "unanswered"],
      ["Q3", "unanswered"],
    ]);
  });

  test("Earlier answers survive a later timeout", async () => {
    const records = await askQuestions({
      ask: (question) => (question === "Q1" ? Promise.resolve("A1") : new Promise(() => {})),
      step: "design",
      questions: ["Q1", "Q2"],
      timeoutMs: 5,
      now: () => "t",
    });
    expect(records.map((r) => [r.question, r.status, r.answer])).toEqual([
      ["Q1", "answered", "A1"],
      ["Q2", "unanswered", undefined],
    ]);
  });

  test("a later external answer survives a timeout of the current question", async () => {
    const records = await askQuestions({
      ask: () => new Promise(() => {}),
      step: "design",
      questions: ["Q1", "Q2"],
      timeoutMs: 5,
      now: () => "t",
      externalAnswers: { existing: (question) => (question === "Q2" ? "A2" : undefined) },
    });
    expect(records.map((r) => [r.question, r.status, r.answer])).toEqual([
      ["Q1", "unanswered", undefined],
      ["Q2", "answered", "A2"],
    ]);
  });

  test("a later external answer survives a caller abort of the current question", async () => {
    const controller = new AbortController();
    const records = await askQuestions({
      ask: (question) => {
        if (question === "Q1") controller.abort();
        return new Promise(() => {});
      },
      step: "design",
      questions: ["Q1", "Q2"],
      signal: controller.signal,
      now: () => "t",
      externalAnswers: { existing: (question) => (question === "Q2" ? "A2" : undefined) },
    });
    expect(records.map((r) => [r.question, r.status, r.answer])).toEqual([
      ["Q1", "unanswered", undefined],
      ["Q2", "answered", "A2"],
    ]);
  });

  test("an external answer closes the current prompt and later answers skip their prompt", async () => {
    const asked: string[] = [];
    let promptSignal: AbortSignal | undefined;
    const records = await askQuestions({
      ask: (question, _initial, signal) => {
        asked.push(question);
        promptSignal = signal;
        return new Promise(() => {});
      },
      step: "design",
      questions: ["Q1", "Q2", "Q3"],
      now: () => "t",
      externalAnswers: {
        existing: (question) => (question === "Q3" ? " A3 " : undefined),
        subscribe: (onAnswer) => {
          queueMicrotask(() => {
            onAnswer("Q1", " A1 ");
            onAnswer("Q2", " A2 ");
          });
          return () => {};
        },
      },
    });
    expect(promptSignal?.aborted).toBe(true);
    expect(asked).toEqual(["Q1"]);
    expect(records.map((r) => [r.question, r.status, r.answer])).toEqual([
      ["Q1", "answered", "A1"],
      ["Q2", "answered", "A2"],
      ["Q3", "answered", "A3"],
    ]);
  });

  test("a blank external answer is skipped", async () => {
    const records = await askQuestions({
      ask: async () => "not asked",
      step: "design",
      questions: ["Q1", "Q2"],
      now: () => "t",
      externalAnswers: {
        existing: (question) => (question === "Q1" ? "   " : undefined),
      },
    });
    expect(records.map((r) => [r.question, r.status, r.answer])).toEqual([
      ["Q1", "skipped", undefined],
      ["Q2", "answered", "not asked"],
    ]);
  });
});

describe("inbox answers while a clarify prompt waits", () => {
  const id = "add-search";
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  const waitFor = async (label: string, check: () => boolean): Promise<void> => {
    const deadline = Date.now() + 3000;
    while (!check()) {
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
      await Bun.sleep(5);
    }
  };

  const seed = (questions: readonly string[]) => {
    const root = mkdtempSync(join(tmpdir(), "loomwright-inbox-"));
    roots.push(root);
    const run = newRun(id, "Add search", "design");
    run.clarifications = recordPending("design", questions, "t");
    mkdirSync(join(root, "openspec", "changes", id), { recursive: true });
    saveRun(root, run);
    const events: { readonly type: string; readonly data: unknown }[] = [];
    const target = {
      root,
      emit: (type: string, data: unknown): void => {
        events.push({ type, data });
      },
    };
    return { root, events, target };
  };

  test("A TUI answer resolves the waiting prompt", async () => {
    const question = "Which storage backend?";
    const { root, events, target } = seed([question]);
    let promptSignal: AbortSignal | undefined;
    const asked: string[] = [];
    const answers = askQuestions({
      ask: (q, _initial, signal) => {
        asked.push(q);
        promptSignal = signal;
        return new Promise<string>(() => {});
      },
      step: "design",
      questions: [question],
      now: () => "t",
      externalAnswers: inboxAnswerSource({
        target,
        id,
        step: "design",
        questions: [question],
        pollMs: 5,
      }),
    });
    await waitFor("the prompt to start", () => asked.includes(question));
    const file = writeCommand(root, {
      command: "answer",
      runId: id,
      question,
      answer: "Postgres",
    });
    expect(existsSync(file)).toBe(true);

    const records = await answers;

    expect(promptSignal?.aborted).toBe(true);
    expect(asked).toEqual([question]);
    expect(records).toEqual([
      { step: "design", question, status: "answered", answer: "Postgres", at: "t" },
    ]);
    expect(events).toEqual([
      {
        type: "question.answered",
        data: { step: "design", question, status: "answered", answer: "Postgres" },
      },
    ]);
    expect(loadRun(root, id)?.clarifications).toMatchObject([
      { step: "design", question, status: "answered", answer: "Postgres" },
    ]);
    expect(existsSync(file)).toBe(false);
    expect(readFileSync(join(root, ".factory", "clarifications", `${id}.md`), "utf8")).toContain(
      "**Answer:** Postgres",
    );
    expect(readFileSync(join(root, "openspec", "changes", id, "questions.md"), "utf8")).toContain(
      "**Answer:** Postgres",
    );
  });

  test("A later pending question can be answered first", async () => {
    const first = "Which storage backend?";
    const second = "Which migration tool?";
    const { root, events, target } = seed([first, second]);
    let promptSignal: AbortSignal | undefined;
    const asked: string[] = [];
    const answers = askQuestions({
      ask: (q, _initial, signal) => {
        asked.push(q);
        promptSignal = signal;
        return new Promise<string>(() => {});
      },
      step: "design",
      questions: [first, second],
      now: () => "t",
      externalAnswers: inboxAnswerSource({
        target,
        id,
        step: "design",
        questions: [first, second],
        pollMs: 5,
      }),
    });
    await waitFor("the first prompt", () => asked.includes(first));
    const secondFile = writeCommand(root, {
      command: "answer",
      runId: id,
      question: second,
      answer: "Prisma",
    });

    await waitFor("the second answer to apply", () => events.length === 1);
    expect(loadRun(root, id)?.clarifications.find((r) => r.question === second)).toMatchObject({
      status: "answered",
      answer: "Prisma",
    });
    expect(asked).toEqual([first]);
    expect(promptSignal?.aborted).toBe(false);
    expect(existsSync(secondFile)).toBe(false);

    const firstFile = writeCommand(root, {
      command: "answer",
      runId: id,
      question: first,
      answer: "Postgres",
    });
    const records = await answers;

    expect(asked).toEqual([first]);
    expect(promptSignal?.aborted).toBe(true);
    expect(existsSync(firstFile)).toBe(false);
    expect(events.map((event) => event.data)).toEqual([
      { step: "design", question: second, status: "answered", answer: "Prisma" },
      { step: "design", question: first, status: "answered", answer: "Postgres" },
    ]);
    expect(records).toEqual([
      { step: "design", question: first, status: "answered", answer: "Postgres", at: "t" },
      { step: "design", question: second, status: "answered", answer: "Prisma", at: "t" },
    ]);
  });

  test("Other inbox commands wait for a safe point", async () => {
    const question = "Which storage backend?";
    const { root, events, target } = seed([question]);
    const asked: string[] = [];
    let promptSignal: AbortSignal | undefined;
    let release: (text: string) => void = () => {};
    const answers = askQuestions({
      ask: (q, _initial, signal) => {
        asked.push(q);
        promptSignal = signal;
        return new Promise<string>((resolve) => {
          release = resolve;
        });
      },
      step: "design",
      questions: [question],
      now: () => "t",
      externalAnswers: inboxAnswerSource({
        target,
        id,
        step: "design",
        questions: [question],
        pollMs: 5,
      }),
    });
    await waitFor("the prompt to start", () => asked.includes(question));
    const pauseFile = writeCommand(root, { command: "pause", runId: id });
    const rewordFile = writeCommand(root, { command: "reword", runId: id, prompt: "tighten" });
    const otherQuestionFile = writeCommand(root, {
      command: "answer",
      runId: id,
      question: "Not pending?",
      answer: "x",
    });
    const questionlessFile = writeCommand(root, {
      command: "answer",
      runId: id,
      answer: "x",
    });
    const inbox = join(root, ".factory", "commands", id);
    const invalidFile = join(inbox, "broken.json");
    writeFileSync(invalidFile, "not json");

    await Bun.sleep(80);

    expect(asked).toEqual([question]);
    expect(promptSignal?.aborted).toBe(false);
    expect(events).toEqual([]);
    expect(loadRun(root, id)?.clarifications).toMatchObject([{ status: "pending" }]);
    const files = [pauseFile, rewordFile, otherQuestionFile, questionlessFile, invalidFile];
    for (const file of files) expect(existsSync(file)).toBe(true);

    release("Postgres");
    const records = await answers;

    expect(records).toMatchObject([{ question, status: "answered", answer: "Postgres" }]);
    for (const file of files) expect(existsSync(file)).toBe(true);
    expect(events).toEqual([]);
  });
});

describe("clarification files", () => {
  let root: string | undefined;
  afterEach(() => {
    if (root !== undefined) rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  test("renders a marked block and preserves architect content", () => {
    const records = [record("Which repo?", "answered", "backend"), record("Skip?", "skipped")];
    const block = renderQuestions(records);
    expect(block).toContain("<!-- loomwright:questions:start -->");
    expect(block).not.toContain("ai-factory:questions");
    expect(block).toContain("**Answer:** backend");
    expect(block).toContain("**Answer:** _(skipped)_");
    const merged = mergeQuestionsBlock("# Architect notes\n\nKeep me.\n", block);
    expect(merged).toContain("Keep me.");
    expect(merged).toContain("Which repo?");
    expect(
      mergeQuestionsBlock(merged, renderQuestions([record("Only?", "unanswered")])),
    ).not.toContain("Which repo?");
  });

  test("Pending is recorded and announced before asking: renders pending as awaiting answer", () => {
    const block = renderQuestions([
      record("Pending?", "pending"),
      record("Answered?", "answered", "backend"),
      record("Skipped?", "skipped"),
      record("Open?", "unanswered"),
    ]);
    expect(block).toContain("**Answer:** _(awaiting answer)_");
    expect(block).toContain("**Answer:** backend");
    expect(block).toContain("**Answer:** _(skipped)_");
    expect(block).toContain("**Answer:** _(not answered yet)_");
  });

  test("writes the local copy and the change's questions.md", () => {
    root = mkdtempSync(join(tmpdir(), "loomwright-clarify-"));
    const id = "add-search";
    const change = join(root, "openspec", "changes", id);
    mkdirSync(change, { recursive: true });
    writeFileSync(join(change, "questions.md"), "# Architect notes\n");
    const records = [record("Which repo?", "answered", "backend")];
    writeClarifications({ root, id, specDir: root, records });

    const local = join(root, ".factory", "clarifications", `${id}.md`);
    expect(existsSync(local)).toBe(true);
    expect(readFileSync(local, "utf8")).toContain("Which repo?");
    const questions = readFileSync(join(change, "questions.md"), "utf8");
    expect(questions).toContain("Architect notes");
    expect(questions).toContain("**Answer:** backend");
  });

  test("a new questions.md gets loomwright markers", () => {
    root = mkdtempSync(join(tmpdir(), "loomwright-clarify-"));
    const id = "add-search";
    const change = join(root, "openspec", "changes", id);
    mkdirSync(change, { recursive: true });
    writeClarifications({ root, id, specDir: root, records: [record("New?", "answered", "no")] });

    const text = readFileSync(join(change, "questions.md"), "utf8");
    expect(text.split("<!-- loomwright:questions:start -->").length - 1).toBe(1);
    expect(text.split("<!-- loomwright:questions:end -->").length - 1).toBe(1);
    expect(text).not.toContain("ai-factory:questions");
  });

  test("questions.md with old markers is rewritten once", () => {
    root = mkdtempSync(join(tmpdir(), "loomwright-clarify-"));
    const id = "add-search";
    const change = join(root, "openspec", "changes", id);
    mkdirSync(change, { recursive: true });
    const old =
      "# Architect notes\n\nKeep me.\n\n<!-- ai-factory:questions:start -->\n## Clarifications\n\n" +
      "### design: Old?\n\n**Answer:** yes\n\n<!-- ai-factory:questions:end -->\n\nTrailing note.\n";
    writeFileSync(join(change, "questions.md"), old);
    const all = upsertClarifications(
      [record("Old?", "answered", "yes")],
      [record("New?", "answered", "no")],
    );
    writeClarifications({ root, id, specDir: root, records: all });

    const text = readFileSync(join(change, "questions.md"), "utf8");
    expect(text.split("<!-- loomwright:questions:start -->").length - 1).toBe(1);
    expect(text).not.toContain("ai-factory:questions");
    for (const kept of ["Old?", "New?", "Keep me.", "Trailing note."]) {
      expect(text).toContain(kept);
    }
    expect(mergeQuestionsBlock(old, renderQuestions(all))).toBe(text);
  });
});

describe("clarify prompt", () => {
  test("names the step, answers and assumptions", () => {
    const prompt = clarifyPrompt("design", [record("Which status?", "answered", "404")]);
    expect(prompt).toContain("design handoff");
    expect(prompt).toContain("Q: Which status?");
    expect(prompt).toContain("A: 404");
    expect(prompt).toContain("narrowest reasonable reading");
  });
});

describe("CLI askText", () => {
  test("askText resolves undefined when the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    expect(await askText("Question?", "initial", controller.signal)).toBeUndefined();
  });

  test("A timeout records unanswered and continues: aborting while waiting closes askText", async () => {
    const source = `
      import { askText } from ${JSON.stringify(mainPath)};
      const controller = new AbortController();
      setTimeout(() => controller.abort(), 20);
      const answer = await askText("Question?", undefined, controller.signal);
      console.log("RESULT:" + String(answer));
    `;
    expect(await runAskTextProbe(undefined, source)).toContain("RESULT:undefined");
  });

  test("askText returns the typed text and falls back to initial on blank", async () => {
    const typed = `
      import { askText } from ${JSON.stringify(mainPath)};
      const controller = new AbortController();
      const answer = await askText("Question?", undefined, controller.signal);
      controller.abort();
      console.log("RESULT:" + JSON.stringify(answer));
    `;
    expect(await runAskTextProbe("  typed  \n", typed)).toContain('RESULT:"typed"');

    const blank = `
      import { askText } from ${JSON.stringify(mainPath)};
      const answer = await askText("Question?", "fallback");
      console.log("RESULT:" + JSON.stringify(answer));
    `;
    expect(await runAskTextProbe("\n", blank)).toContain('RESULT:"fallback"');
  });
});

describe("--interactive removal", () => {
  test("explains the replacement instead of failing on an unknown option", async () => {
    const err: string[] = [];
    const code = await runCli(["run", "--interactive", "add search"], {
      cwd: process.cwd(),
      out: () => {},
      err: (text) => err.push(text),
    });
    expect(code).toBe(ExitCode.Usage);
    expect(err.join("\n")).toContain("--interactive was removed");
    expect(err.join("\n")).toContain("refine");
  });
});
describe("clarify interrupt guidance", () => {
  const ID = "add-health";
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

  let fx: Fixture;
  beforeEach(async () => {
    fx = await createInitialisedSingleRepoFixture(["init"]);
  });
  afterEach(() => fx.cleanup());

  const askingRuntime = (): ScriptedRuntime => {
    const base = factoryScript({
      changeId: ID,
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

  const clarificationFiles = (): string[] => [
    join(fx.root, `openspec/changes/${ID}/questions.md`),
    join(fx.root, `.factory/clarifications/${ID}.md`),
  ];

  test("Ctrl-C during a design prompt prints the resume guidance", async () => {
    const runtime = askingRuntime();
    const err: string[] = [];
    const prompt = interruptingAsk();
    const before = process.listenerCount("SIGINT");
    const code = await runCli(["run", "Add math helpers"], {
      cwd: fx.root,
      out: () => {},
      err: (line) => err.push(line),
      runtime: () => runtime,
      ask: prompt.ask,
    });
    expect(code).toBe(ExitCode.Paused);
    expect(err.join("\n")).toContain(
      "answer in loomwright tui (Q), then loomwright resume add-health",
    );
    expect(err.join("\n")).not.toContain("interrupt: stopping safely");
    expect(prompt.signal()?.aborted).toBe(true);
    expect(prompt.count()).toBe(1);
    expect(process.listenerCount("SIGINT")).toBe(before);
    const run = loadRun(fx.root, ID);
    if (run === undefined) throw new Error("the interrupted design left no run state");
    expect(run.phase).toBe("design");
    expect(run.branches["."]?.branch).toBe(`change/${ID}`);
    expect(run.clarifications).toEqual([
      { step: "design", question, status: "unanswered", at: expect.any(String) },
    ]);
    expect(run.clarifications.some((record) => record.status === "pending")).toBe(false);
    for (const file of clarificationFiles()) {
      const text = readFileSync(file, "utf8");
      expect(text).toContain("_(not answered yet)_");
      expect(text).not.toContain("_(awaiting answer)_");
    }
  });

  test("Ctrl-C on the second of two questions starts no follow-up architect turn", async () => {
    const second = "Which auth method?";
    const base = factoryScript({
      changeId: ID,
      summary: "Math helpers",
      repos: ["app"],
      tasks: TASKS,
    });
    const runtime = new ScriptedRuntime(async (call) => {
      const step = await base(call);
      if (call.agent === "architect" && call.prompt.startsWith("Write the OpenSpec change"))
        return {
          ...step,
          handoff: { ...(step.handoff ?? {}), task: "design", openQuestions: [question, second] },
        };
      return step;
    });
    const asked: string[] = [];
    const ask = (q: string): Promise<string | undefined> => {
      asked.push(q);
      if (asked.length === 1) return Promise.resolve("Postgres");
      process.emit("SIGINT");
      return Promise.resolve(undefined);
    };
    const before = process.listenerCount("SIGINT");
    const code = await runCli(["run", "Add math helpers"], {
      cwd: fx.root,
      out: () => {},
      err: () => {},
      runtime: () => runtime,
      ask,
    });
    expect(code).toBe(ExitCode.Paused);
    expect(asked).toEqual([question, second]);
    expect(runtime.calls.filter((call) => call.agent === "architect")).toHaveLength(1);
    expect(process.listenerCount("SIGINT")).toBe(before);
    const run = loadRun(fx.root, ID);
    if (run === undefined) throw new Error("the interrupted design left no run state");
    expect(run.phase).toBe("design");
    expect(run.clarifications.map((record) => [record.question, record.status])).toEqual([
      [question, "answered"],
      [second, "unanswered"],
    ]);
  });

  test("The CLI withPipeline signal handler prints the resume guidance", async () => {
    const runtime = askingRuntime();
    const err: string[] = [];
    const prompt = interruptingAsk();
    const before = process.listenerCount("SIGINT");
    const result = await withPipeline(
      {
        cwd: fx.root,
        out: () => {},
        err: (line) => err.push(line),
        runtime: () => runtime,
        ask: prompt.ask,
      },
      ID,
      {},
      async (p) => {
        const id = await intake(p, "Add math helpers");
        await design(p, id);
        return { id, phase: p.run(id).phase };
      },
    );
    expect(result).toEqual({ id: ID, phase: "design" });
    expect(err.join("\n")).toContain(
      "answer in loomwright tui (Q), then loomwright resume add-health",
    );
    expect(prompt.signal()?.aborted).toBe(true);
    expect(process.listenerCount("SIGINT")).toBe(before);
    expect(loadRun(fx.root, ID)?.phase).toBe("design");
  });

  test("Answering in the TUI after Ctrl-C and resuming works", async () => {
    const runtime = askingRuntime();
    const prompt = interruptingAsk();
    const code = await runCli(["run", "Add math helpers"], {
      cwd: fx.root,
      out: () => {},
      err: () => {},
      runtime: () => runtime,
      ask: prompt.ask,
    });
    expect(code).toBe(ExitCode.Paused);

    const factory = await open(fx.root);
    await factory.answer(ID, "Postgres", question);
    expect(loadRun(fx.root, ID)?.clarifications).toEqual([
      { step: "design", question, status: "answered", answer: "Postgres", at: expect.any(String) },
    ]);
    for (const file of clarificationFiles())
      expect(readFileSync(file, "utf8")).toContain("**Answer:** Postgres");

    const resumeAsked: string[] = [];
    const resumeRuntime = askingRuntime();
    const resumed = await runCli(["resume", ID], {
      cwd: fx.root,
      out: () => {},
      err: () => {},
      runtime: () => resumeRuntime,
      ask: (q) => {
        resumeAsked.push(q);
        return Promise.resolve("unexpected");
      },
    });
    expect(resumed).toBe(ExitCode.Ok);
    expect(resumeAsked).toEqual([]);
    const run = loadRun(fx.root, ID);
    expect(run?.phase).toBe("awaiting-approval");
    expect(run?.clarifications).toEqual([
      { step: "design", question, status: "answered", answer: "Postgres", at: expect.any(String) },
    ]);
    for (const file of clarificationFiles())
      expect(readFileSync(file, "utf8")).toContain("**Answer:** Postgres");
  });

  test("Ctrl-C during intake keeps the generic message", async () => {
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
    const err: string[] = [];
    const prompt = interruptingAsk();
    const before = process.listenerCount("SIGINT");
    const code = await runCli(["run", "Add math helpers"], {
      cwd: fx.root,
      out: () => {},
      err: (line) => err.push(line),
      runtime: () => runtime,
      ask: prompt.ask,
    });
    expect(code).toBe(ExitCode.Paused);
    expect(err.join("\n")).toContain(
      "interrupt: stopping safely (state is kept; continue with `loomwright resume`)",
    );
    expect(err.join("\n")).not.toContain("answer in loomwright tui");
    expect(err.join("\n")).not.toContain(`loomwright resume ${ID}`);
    expect(prompt.signal()?.aborted).toBe(true);
    expect(process.listenerCount("SIGINT")).toBe(before);
  });

  test("An answer recorded before Ctrl-C settles is kept and emitted as answered", async () => {
    const runtime = askingRuntime();
    const factory = await open(fx.root);
    const ask = async (q: string, _initial?: string, signal?: AbortSignal) => {
      await factory.answer(ID, "Postgres", q);
      process.emit("SIGINT");
      if (signal?.aborted === true) return undefined;
      return new Promise<string | undefined>((resolve) => {
        signal?.addEventListener("abort", () => resolve(undefined), { once: true });
      });
    };
    const before = process.listenerCount("SIGINT");
    const code = await runCli(["run", "Add math helpers"], {
      cwd: fx.root,
      out: () => {},
      err: () => {},
      runtime: () => runtime,
      ask,
    });
    expect(code).toBe(ExitCode.Paused);
    expect(process.listenerCount("SIGINT")).toBe(before);
    const run = loadRun(fx.root, ID);
    expect(run?.clarifications).toEqual([
      { step: "design", question, status: "answered", answer: "Postgres", at: expect.any(String) },
    ]);
    for (const file of clarificationFiles())
      expect(readFileSync(file, "utf8")).toContain("**Answer:** Postgres");
    const events = readFileSync(join(fx.root, `.factory/events/${ID}.jsonl`), "utf8")
      .trim()
      .split("\n")
      .map((line) => RunEvent.parse(JSON.parse(line)));
    expect(
      events.filter((event) => event.type === "question.raised").map((event) => event.data),
    ).toEqual([
      { step: "design", question, status: "pending" },
      { step: "design", question, status: "answered", answer: "Postgres" },
    ]);
  });
});
