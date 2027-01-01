import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Factory, StatusDocument } from "@loomwright/core/factory";
import type { ChangeDiff } from "@loomwright/core/pipeline/diff";
import { RunState, TaskState } from "@loomwright/core/state/run";
import type { UsageSummary } from "@loomwright/core/usage/usage";
import { approvalStarted } from "../src/approval/overlay.ts";
import {
  confirmFor,
  confirmKeys,
  confirmPanel,
  landFor,
  publishFor,
  resumeFor,
  retryFor,
} from "../src/controls/actions.ts";
import {
  openQuestions,
  type QuestionsState,
  questionsKeys,
  questionsPanel,
  recordAnswerInState,
  recordKey,
} from "../src/controls/questions.tsx";
import { initialReword, openReword, type RewordState, rewordKeys } from "../src/controls/reword.ts";
import { runInSession, viewOf } from "../src/entry.tsx";
import {
  actionArgs,
  type ExitResult,
  type LaunchAction,
  type LaunchResult,
} from "../src/launch/launcher.ts";
import {
  createLandGuard,
  createResumeGuard,
  landConfirmation,
  landFailed,
  landSettled,
  performControl,
  publishFailed,
  recordAnswer,
  resumeFailed,
  resumeStarted,
  rewordFailed,
  setRewords,
  settleLanding,
  startDiff,
  startLand,
  startPublish,
  startResume,
  startReword,
} from "../src/model/controls.ts";
import { collectFacts } from "../src/model/facts.ts";
import type { KeyInput } from "../src/model/keys.ts";
import type { UiData } from "../src/model/ui-data.ts";
import { buildViewModel, type RunDetail, type ViewModelInput } from "../src/model/view-model.ts";
import { createTerminalSession, type TerminalSession } from "../src/session.ts";
import { answerRecorded } from "../src/strings.ts";
import { ASCII_GLYPHS, UNICODE_GLYPHS } from "../src/theme/glyphs.ts";

const ISO = "2026-11-18T10:00:00.000Z";
const RUN = "add-health";
const LOG = ".factory/logs/tui-spawn-test.log";
const ZERO_USAGE = {
  input: 0,
  output: 0,
  reasoning: 0,
  cacheRead: 0,
  cacheWrite: 0,
  cost: 0,
};

function runState(overrides: Record<string, unknown> = {}): RunState {
  return RunState.parse({
    version: 1,
    id: RUN,
    factoryVersion: "0.0.0",
    request: "Add health endpoints",
    createdAt: ISO,
    updatedAt: ISO,
    phase: "implementing",
    summary: "Add health endpoints",
    ...overrides,
  });
}

function taskState(overrides: Record<string, unknown>): TaskState {
  return TaskState.parse({
    id: "first",
    title: "Health endpoint",
    repo: "app",
    deps: [],
    touches: [],
    status: "pending",
    ...overrides,
  });
}

function usageSummary(): UsageSummary {
  return {
    total: ZERO_USAGE,
    sessions: 0,
    byAgent: {},
    byStep: {},
    byModel: {},
    retryOverhead: ZERO_USAGE,
    top: [],
    wastedReads: 0,
  };
}

function statusDoc(run: RunState): StatusDocument {
  return {
    active: null,
    driverAlive: false,
    queue: [],
    corrupt: [],
    runs: [{ ...run, usage: usageSummary() }],
  };
}

function viewInput(run: RunState, overrides: Partial<ViewModelInput> = {}): ViewModelInput {
  return {
    source: "live",
    screen: "run",
    columns: 120,
    rows: 40,
    now: Date.parse(ISO),
    snapshot: null,
    facts: collectFacts([]),
    status: statusDoc(run),
    runs: [run],
    selectedRunId: run.id,
    selectedTaskId: run.tasks.find((task) => task.status === "failed")?.id ?? null,
    panel: null,
    notice: null,
    ...overrides,
  };
}

function detail(run: RunState): RunDetail {
  const view = buildViewModel(viewInput(run));
  if (view.run === null) throw new Error("the fixture has no run detail");
  return view.run;
}

function key(overrides: Partial<KeyInput> = {}): KeyInput {
  return {
    upArrow: false,
    downArrow: false,
    leftArrow: false,
    rightArrow: false,
    return: false,
    escape: false,
    tab: false,
    ctrl: false,
    shift: false,
    meta: false,
    pageUp: false,
    pageDown: false,
    delete: false,
    backspace: false,
    ...overrides,
  };
}

function askRun(
  records: readonly {
    readonly step: string;
    readonly question: string;
    readonly status: "pending" | "answered" | "skipped" | "unanswered";
    readonly answer?: string;
  }[],
  overrides: Record<string, unknown> = {},
): RunDetail {
  return detail(
    runState({
      clarifications: records.map((record) => ({ ...record, at: ISO })),
      ...overrides,
    }),
  );
}

function panelText(run: RunDetail, state: QuestionsState, rows?: number): string {
  const panel = questionsPanel({
    run,
    state,
    glyphs: UNICODE_GLYPHS,
    ...(rows === undefined ? {} : { rows }),
  });
  return [
    panel.title,
    ...panel.lines,
    panel.notice ?? "",
    ...panel.keys.map((hint) => hint.key),
  ].join("\n");
}

function typeText(run: RunDetail, state: QuestionsState, text: string): QuestionsState {
  let current = state;
  for (const character of text) {
    current = questionsKeys(run, current, character, key()).state;
  }
  return current;
}

function fakeFactory(): {
  readonly factory: Pick<Factory, "abort" | "retry" | "answer" | "resume" | "setRewords">;
  readonly aborts: readonly string[];
  readonly retries: readonly { readonly id: string; readonly taskId: string }[];
  readonly answers: readonly {
    readonly id: string;
    readonly answer: string;
    readonly question: string;
  }[];
  readonly resumes: readonly string[];
  readonly rewords: readonly { readonly id: string; readonly enabled: boolean }[];
} {
  const aborts: string[] = [];
  const retries: { id: string; taskId: string }[] = [];
  const answers: { id: string; answer: string; question: string }[] = [];
  const resumes: string[] = [];
  const rewords: { id: string; enabled: boolean }[] = [];
  return {
    aborts,
    retries,
    answers,
    resumes,
    rewords,
    factory: {
      abort: async (id) => {
        aborts.push(id);
      },
      retry: async (id, taskId) => {
        retries.push({ id, taskId });
      },
      answer: async (id, answer, question) => {
        answers.push({ id, answer, question: question ?? "" });
      },
      resume: async (id) => {
        resumes.push(id);
        return { id, phase: "implementing" };
      },
      setRewords: async (id, enabled) => {
        rewords.push({ id, enabled });
      },
    },
  };
}

function fakeLauncher(): {
  readonly launcher: { launch(action: LaunchAction): Promise<never> };
  readonly launches: readonly LaunchAction[];
} {
  const launches: LaunchAction[] = [];
  return {
    launches,
    launcher: {
      async launch(action: LaunchAction): Promise<never> {
        launches.push(action);
        throw new Error("the launcher fake never resolves");
      },
    },
  };
}

/** A launcher that spawns at once and lets the test decide when (and how) the child exits. */
function resumeLauncher(
  logPath = LOG,
  displayPath = LOG,
): {
  readonly launcher: { launch(action: LaunchAction): Promise<LaunchResult> };
  readonly launches: readonly LaunchAction[];
  readonly exit: (code: number | null) => void;
} {
  const launches: LaunchAction[] = [];
  let settle: (result: ExitResult) => void = () => {};
  const exited = new Promise<ExitResult>((resolve) => {
    settle = resolve;
  });
  return {
    launches,
    exit: (code) => settle({ code, signal: null }),
    launcher: {
      async launch(action: LaunchAction): Promise<LaunchResult> {
        launches.push(action);
        return { pid: 4242, logPath, displayPath, exited };
      },
    },
  };
}

function uiData(overrides: Partial<UiData> = {}): UiData {
  const run = runState();
  return {
    screen: "run",
    selectedRunId: run.id,
    selectedTaskId: null,
    columns: 120,
    rows: 40,
    status: statusDoc(run),
    runs: [run],
    snapshot: null,
    facts: collectFacts([]),
    notice: null,
    intake: null,
    approval: null,
    questions: null,
    confirmation: null,
    help: false,
    identity: null,
    pendingLand: null,
    ...overrides,
  };
}

describe("Q opens the questions pane only when questions exist", () => {
  test("openQuestions returns null for a run with no questions", () => {
    expect(openQuestions(askRun([]))).toBeNull();
  });

  test("the Q footer hint appears only when the run asked something", () => {
    const asked = buildViewModel(
      viewInput(
        runState({
          clarifications: [
            {
              step: "design",
              question: "Which endpoints should be public?",
              status: "unanswered",
              at: ISO,
            },
          ],
        }),
      ),
    );
    expect(asked.footer.some((hint) => hint.key === "Q")).toBe(true);

    const quiet = buildViewModel(viewInput(runState()));
    expect(quiet.footer.some((hint) => hint.key === "Q")).toBe(false);
  });

  test("openQuestions selects the first unanswered record with focus record and no text", () => {
    const run = askRun([
      { step: "design", question: "Which endpoints should be public?", status: "unanswered" },
      { step: "design", question: "Do health checks need auth?", status: "skipped" },
    ]);
    const state = openQuestions(run);
    expect(state).toEqual({
      selected: 0,
      focus: "record",
      text: "",
      offset: 0,
      recorded: new Set(),
      notice: null,
    });
    if (state === null) throw new Error("the pane did not open");
    expect(questionsPanel({ run, state, glyphs: UNICODE_GLYPHS }).kind).toBe("questions");
    expect(panelText(run, state)).toContain("unanswered");
    expect(panelText(run, state)).not.toContain("answer>");
  });
});

describe("an answer is recorded, then confirmed", () => {
  test("a typed answer emits one answer with the question text and Factory.answer records it", async () => {
    const run = askRun([
      { step: "design", question: "Which endpoints should be public?", status: "unanswered" },
    ]);
    const opened = openQuestions(run);
    if (opened === null) throw new Error("the pane did not open");
    const composing = questionsKeys(run, opened, "Enter", key({ return: true })).state;
    const typed = typeText(run, composing, "public /health");

    const outcome = questionsKeys(run, typed, "Enter", key({ return: true }));
    expect(outcome.answer).toEqual({
      answer: "public /health",
      question: "Which endpoints should be public?",
      rawQuestion: "Which endpoints should be public?",
    });

    const fake = fakeFactory();
    if (outcome.answer !== undefined) {
      await recordAnswer(fake.factory, run.id, outcome.answer.answer, outcome.answer.question);
    }
    expect(fake.answers).toEqual([
      { id: RUN, answer: "public /health", question: "Which endpoints should be public?" },
    ]);
    expect(fake.resumes).toEqual([]);
  });

  test("a two-line question sends its raw text to Factory.answer so the pipeline matches it", async () => {
    const raw = "Which endpoints?\nShould health be public?";
    const run = askRun([{ step: "design", question: raw, status: "unanswered" }]);
    const opened = openQuestions(run);
    if (opened === null) throw new Error("the pane did not open");
    const composing = questionsKeys(run, opened, "Enter", key({ return: true })).state;
    const typed = typeText(run, composing, "public /health");

    const outcome = questionsKeys(run, typed, "Enter", key({ return: true }));
    expect(outcome.answer).toEqual({
      answer: "public /health",
      question: "Which endpoints? Should health be public?",
      rawQuestion: raw,
    });

    const fake = fakeFactory();
    if (outcome.answer === undefined) throw new Error("the typed answer did not emit");
    await recordAnswer(fake.factory, run.id, outcome.answer.answer, outcome.answer.rawQuestion);
    expect(fake.answers).toEqual([{ id: RUN, answer: "public /health", question: raw }]);

    // Display and the recorded-answer key stay flattened, so the row still flips to recorded.
    const recorded = recordAnswerInState(run, outcome.state, "design", outcome.answer.question);
    expect(recorded.recorded.has(recordKey("design", outcome.answer.question))).toBe(true);
    const panel = panelText(run, recorded);
    expect(panel).toContain(answerRecorded);
    expect(panel).toContain("Which endpoints? Should health be public?");
  });

  test("blank answer does not emit and the row is recorded only after the call", () => {
    const run = askRun([
      { step: "design", question: "Which endpoints should be public?", status: "unanswered" },
    ]);
    const opened = openQuestions(run);
    if (opened === null) throw new Error("the pane did not open");
    const composing = questionsKeys(run, opened, "Enter", key({ return: true })).state;

    const blank = questionsKeys(run, composing, "Enter", key({ return: true }));
    expect(blank.answer).toBeUndefined();
    expect(blank.state.notice).toBe("the answer is empty");

    const typed = typeText(run, blank.state, "public");
    const emitted = questionsKeys(run, typed, "Enter", key({ return: true }));
    if (emitted.answer === undefined) throw new Error("the typed answer did not emit");
    const recorded = recordAnswerInState(
      run,
      emitted.state,
      "design",
      "Which endpoints should be public?",
    );
    const pending = panelText(run, recorded);
    expect(pending).toContain(answerRecorded);
    expect(pending).not.toContain("answered -");

    const answeredRun = askRun([
      {
        step: "design",
        question: "Which endpoints should be public?",
        status: "answered",
        answer: "public /health",
      },
    ]);
    const answeredState = openQuestions(answeredRun);
    if (answeredState === null) throw new Error("the pane did not open");
    const answered = panelText(answeredRun, answeredState);
    expect(answered).toContain("answered");
    expect(answered).toContain("public /health");
  });

  test("a second Enter before question.answered does not emit the answer again", () => {
    const run = askRun([
      { step: "design", question: "Which endpoints should be public?", status: "unanswered" },
    ]);
    const opened = openQuestions(run);
    if (opened === null) throw new Error("the pane did not open");
    const composing = questionsKeys(run, opened, "Enter", key({ return: true })).state;
    const typed = typeText(run, composing, "public /health");
    const first = questionsKeys(run, typed, "Enter", key({ return: true }));
    if (first.answer === undefined) throw new Error("the first Enter did not emit");

    const recorded: QuestionsState = {
      ...first.state,
      recorded: new Set([recordKey("design", "Which endpoints should be public?")]),
    };
    const second = questionsKeys(run, recorded, "Enter", key({ return: true }));
    expect(second.answer).toBeUndefined();
    expect(second.state).toEqual(recorded);
  });
});

describe("The TUI selects and renders a pending question", () => {
  test("The TUI selects and renders a pending question: a pending first record is selected and awaits an Enter answer", () => {
    const run = askRun([
      { step: "design", question: "Which endpoints should be public?", status: "pending" },
      {
        step: "review",
        question: "Do health checks need auth?",
        status: "answered",
        answer: "yes",
      },
    ]);
    const state = openQuestions(run);
    if (state === null) throw new Error("the pane did not open");
    expect(state.selected).toBe(0);
    const panel = questionsPanel({ run, state, glyphs: UNICODE_GLYPHS });
    const text = panel.lines.join("\n");
    expect(text).toContain("awaiting answer — Enter answers");
    expect(text).not.toContain("unanswered");
    expect(panel.keys.map((hint) => `${hint.key} ${hint.label}`)).toEqual([
      "j/k navigate",
      "Enter answer",
      "Esc close",
    ]);
  });

  test("The TUI selects and renders a pending question: a pending record is selected before an earlier unanswered record", () => {
    const run = askRun([
      { step: "intake", question: "Which repo?", status: "unanswered" },
      { step: "design", question: "Which endpoints should be public?", status: "pending" },
    ]);
    const state = openQuestions(run);
    if (state === null) throw new Error("the pane did not open");
    expect(state.selected).toBe(1);
    const text = panelText(run, state);
    expect(text).toContain("awaiting answer — Enter answers");
    expect(text).toContain("Which endpoints should be public?");
  });
});

describe("A direct answer settles a pending record", () => {
  test("A direct answer settles a pending record: Enter opens the composer and sends the pending answer", async () => {
    const question = "Which endpoints should be public?";
    const run = askRun([{ step: "design", question, status: "pending" }]);
    const opened = openQuestions(run);
    if (opened === null) throw new Error("the pane did not open");
    const composing = questionsKeys(run, opened, "Enter", key({ return: true })).state;
    expect(composing.focus).toBe("composer");
    const typed = typeText(run, composing, "public /health");
    const outcome = questionsKeys(run, typed, "Enter", key({ return: true }));
    expect(outcome.answer).toEqual({
      answer: "public /health",
      question,
      rawQuestion: question,
    });

    const fake = fakeFactory();
    if (outcome.answer === undefined) throw new Error("the typed answer did not emit");
    await recordAnswer(fake.factory, run.id, outcome.answer.answer, outcome.answer.rawQuestion);
    expect(fake.answers).toEqual([{ id: RUN, answer: "public /health", question }]);

    const recorded = recordAnswerInState(run, outcome.state, "design", question);
    const recordedPanel = questionsPanel({ run, state: recorded, glyphs: UNICODE_GLYPHS });
    expect(recordedPanel.lines.join("\n")).toContain(answerRecorded);
    expect(recordedPanel.keys.map((hint) => hint.key)).toEqual(["j/k", "Esc"]);

    const answeredRun = askRun([
      { step: "design", question, status: "answered", answer: "public /health" },
    ]);
    const settled = openQuestions(answeredRun);
    if (settled === null) throw new Error("the pane did not reopen");
    const settledPanel = questionsPanel({
      run: answeredRun,
      state: settled,
      glyphs: UNICODE_GLYPHS,
    });
    expect(settledPanel.lines.join("\n")).toContain("answered — public /health");
    expect(settledPanel.lines.join("\n")).not.toContain("awaiting answer");
    expect(settledPanel.keys.map((hint) => hint.key)).toEqual(["j/k", "Esc"]);
  });

  test("A direct answer settles a pending record: a recorded pending row does not emit a second answer", () => {
    const question = "Which endpoints should be public?";
    const run = askRun([
      { step: "design", question, status: "pending" },
      { step: "design", question: "Second?", status: "unanswered" },
    ]);
    const opened = openQuestions(run);
    if (opened === null) throw new Error("the pane did not open");
    const state: QuestionsState = {
      ...opened,
      recorded: new Set([recordKey("design", question)]),
    };
    const panel = questionsPanel({ run, state, glyphs: UNICODE_GLYPHS });
    expect(panel.lines.join("\n")).toContain(answerRecorded);
    expect(panel.keys.map((hint) => hint.key)).toEqual(["j/k", "Esc"]);

    const enter = questionsKeys(run, state, "Enter", key({ return: true }));
    expect(enter.answer).toBeUndefined();
    expect(enter.state).toEqual(state);
    expect(enter.state.focus).toBe("record");
  });

  test("A direct answer settles a pending record: recording advances to the next answerable record", () => {
    const run = askRun([
      { step: "design", question: "First?", status: "pending" },
      { step: "review", question: "Second?", status: "pending" },
    ]);
    const opened = openQuestions(run);
    if (opened === null) throw new Error("the pane did not open");
    const recorded = recordAnswerInState(run, opened, "design", "First?");
    expect(recorded.selected).toBe(1);
    expect(recorded.focus).toBe("record");
  });
});

describe("the rewords toggle is written in process", () => {
  test("M turns the mode on and persists it", async () => {
    const fake = fakeFactory();
    await setRewords(fake.factory, RUN, true);
    expect(fake.rewords).toEqual([{ id: RUN, enabled: true }]);
  });

  test("M turns the mode off again", async () => {
    const fake = fakeFactory();
    await setRewords(fake.factory, RUN, false);
    expect(fake.rewords).toEqual([{ id: RUN, enabled: false }]);
  });

  test("a failed toggle write is reported to the caller", async () => {
    const failure = new Error("run state is unwritable");
    const factory: Pick<Factory, "setRewords"> = {
      setRewords: async () => {
        throw failure;
      },
    };
    await expect(setRewords(factory, RUN, true)).rejects.toBe(failure);
  });
});

describe("an idle answer is persisted and shown answered", () => {
  test("after the refresh the row reads answered — <answer> from run state, not recorded", async () => {
    const question = "Which endpoints should be public?";
    const before = askRun([{ step: "design", question, status: "unanswered" }]);
    const opened = openQuestions(before);
    if (opened === null) throw new Error("the pane did not open");
    const composing = questionsKeys(before, opened, "Enter", key({ return: true })).state;
    const typed = typeText(before, composing, "public /health");
    const outcome = questionsKeys(before, typed, "Enter", key({ return: true }));
    if (outcome.answer === undefined) throw new Error("the typed answer did not emit");

    const fake = fakeFactory();
    await recordAnswer(fake.factory, before.id, outcome.answer.answer, outcome.answer.question);
    expect(fake.answers).toEqual([{ id: RUN, answer: "public /health", question }]);

    const after = askRun([
      { step: "design", question, status: "answered", answer: "public /health" },
    ]);
    const reopened = openQuestions(after);
    if (reopened === null) throw new Error("the pane did not reopen");
    const panel = panelText(after, reopened);
    expect(panel).toContain("answered — public /health");
    expect(panel).not.toContain(answerRecorded);
    expect(
      questionsPanel({ run: after, state: reopened, glyphs: UNICODE_GLYPHS }).keys.map(
        (hint) => `${hint.key} ${hint.label}`,
      ),
    ).toEqual(["j/k navigate", "Esc close"]);
  });

  test("reopening in a fresh TUI reads the same row and offers no composer", () => {
    const answered = askRun([
      {
        step: "design",
        question: "Which endpoints should be public?",
        status: "answered",
        answer: "public /health",
      },
    ]);
    // A fresh TUI starts with an empty `recorded` set; only run state can settle the row.
    const state = openQuestions(answered);
    if (state === null) throw new Error("the pane did not open");
    // No unanswered record remains, so opening selects the first record.
    expect(state.selected).toBe(0);
    expect(state.recorded.size).toBe(0);
    expect(panelText(answered, state)).toContain("answered — public /health");
    expect(panelText(answered, state)).not.toContain(answerRecorded);
    const hints = questionsPanel({ run: answered, state, glyphs: UNICODE_GLYPHS }).keys.map(
      (hint) => `${hint.key} ${hint.label}`,
    );
    expect(hints).not.toContain("Enter answer");

    const enter = questionsKeys(answered, state, "Enter", key({ return: true }));
    expect(enter.answer).toBeUndefined();
    expect(enter.state).toEqual(state);
    expect(enter.state.focus).toBe("record");
  });
});

describe("a driven answer stays recorded until the driver applies it", () => {
  test("the row reads recorded until question.answered arrives, then answered", () => {
    const question = "Which endpoints should be public?";
    const driven = askRun([{ step: "design", question, status: "unanswered" }]);
    const opened = openQuestions(driven);
    if (opened === null) throw new Error("the pane did not open");
    const composing = questionsKeys(driven, opened, "Enter", key({ return: true })).state;
    const typed = typeText(driven, composing, "public /health");
    const emitted = questionsKeys(driven, typed, "Enter", key({ return: true }));
    if (emitted.answer === undefined) throw new Error("the typed answer did not emit");

    const recorded = recordAnswerInState(driven, emitted.state, "design", emitted.answer.question);
    const pending = panelText(driven, recorded);
    expect(pending).toContain(answerRecorded);
    expect(pending).not.toContain("answered —");

    const applied = askRun([
      { step: "design", question, status: "answered", answer: "public /health" },
    ]);
    const settled = openQuestions(applied);
    if (settled === null) throw new Error("the pane did not open");
    const text = panelText(applied, settled);
    expect(text).toContain("answered — public /health");
    expect(text).not.toContain(answerRecorded);
  });
});

describe("answer then advance keeps the pane open", () => {
  test("answering the first of three records selects the second and keeps the pane open", () => {
    const run = askRun([
      { step: "design", question: "First?", status: "unanswered" },
      { step: "design", question: "Second?", status: "unanswered" },
      { step: "design", question: "Third?", status: "answered", answer: "done" },
    ]);
    const opened = openQuestions(run);
    if (opened === null) throw new Error("the pane did not open");
    const composing = questionsKeys(run, opened, "Enter", key({ return: true })).state;
    const typed = typeText(run, composing, "one");
    const emitted = questionsKeys(run, typed, "Enter", key({ return: true }));
    if (emitted.answer === undefined) throw new Error("the answer did not emit");

    const recorded = recordAnswerInState(run, emitted.state, "design", "First?");
    expect(recorded.selected).toBe(1);
    expect(recorded.focus).toBe("record");
    expect(recorded.text).toBe("");
    expect(recorded.recorded.has(recordKey("design", "First?"))).toBe(true);

    const panel = questionsPanel({ run, state: recorded, glyphs: UNICODE_GLYPHS });
    expect(panel.kind).toBe("questions");
    const text = panel.lines.join("\n");
    expect(text).toContain(answerRecorded);
    expect(text).toContain("Second?");
    expect(text).toContain("Enter answers");
    expect(panel.keys.map((hint) => `${hint.key} ${hint.label}`)).toEqual([
      "j/k navigate",
      "Enter answer",
      "Esc close",
    ]);
  });
});

describe("a re-opened questions pane keeps what it already recorded", () => {
  test("answer a record, close the pane and press Q: the row stays recorded and Enter emits no second answer", () => {
    const run = askRun([
      { step: "design", question: "Which endpoints should be public?", status: "unanswered" },
      { step: "design", question: "Do health checks need auth?", status: "unanswered" },
    ]);
    const opened = openQuestions(run);
    if (opened === null) throw new Error("the pane did not open");
    const composing = questionsKeys(run, opened, "Enter", key({ return: true })).state;
    const typed = typeText(run, composing, "public /health");
    const emitted = questionsKeys(run, typed, "Enter", key({ return: true }));
    if (emitted.answer === undefined) throw new Error("the answer did not emit");
    const recorded = recordAnswerInState(
      run,
      emitted.state,
      "design",
      "Which endpoints should be public?",
    );

    // Esc closes the pane; Q re-opens it over the same run.
    const closed = questionsKeys(run, recorded, "", key({ escape: true }));
    expect(closed.close).toBe(true);
    const reopened = openQuestions(run, recorded.recorded);
    if (reopened === null) throw new Error("the pane did not reopen");

    const panel = questionsPanel({ run, state: reopened, glyphs: UNICODE_GLYPHS });
    const answeredBlock = panel.lines.slice(1, 4).join("\n");
    expect(answeredBlock).toContain(answerRecorded);
    expect(answeredBlock).not.toContain("unanswered");
    expect(panel.keys.map((hint) => hint.key)).toEqual(["j/k", "Esc"]);

    const enter = questionsKeys(run, reopened, "Enter", key({ return: true }));
    expect(enter.state).toEqual(reopened);
    expect(enter.answer).toBeUndefined();
    expect(enter.state.focus).toBe("record");
  });
});

describe("Ctrl-J inserts a newline", () => {
  test("first, Ctrl-J, second emits one answer with a newline and the composer shows two lines", () => {
    const run = askRun([
      { step: "design", question: "Which endpoints should be public?", status: "unanswered" },
    ]);
    const opened = openQuestions(run);
    if (opened === null) throw new Error("the pane did not open");
    const composing = questionsKeys(run, opened, "Enter", key({ return: true })).state;
    const first = typeText(run, composing, "first");
    const newline = questionsKeys(run, first, "j", key({ ctrl: true }));
    expect(newline.state.text).toBe("first\n");
    const second = typeText(run, newline.state, "second");

    const outcome = questionsKeys(run, second, "Enter", key({ return: true }));
    expect(outcome.answer).toEqual({
      answer: "first\nsecond",
      question: "Which endpoints should be public?",
      rawQuestion: "Which endpoints should be public?",
    });
    const panel = questionsPanel({ run, state: outcome.state, glyphs: UNICODE_GLYPHS });
    expect(panel.lines).toContain("answer> first");
    expect(panel.lines).toContain("  second");
  });
});

describe("Esc discards the composer, then closes", () => {
  test("the first Esc clears the text and keeps the pane, the second closes it", () => {
    const run = askRun([
      { step: "design", question: "First?", status: "unanswered" },
      { step: "design", question: "Second?", status: "unanswered" },
    ]);
    const opened = openQuestions(run);
    if (opened === null) throw new Error("the pane did not open");
    const composing = questionsKeys(run, opened, "Enter", key({ return: true })).state;
    const typed = typeText(run, composing, "draft");

    const left = questionsKeys(run, typed, "", key({ escape: true }));
    expect(left.close).toBeUndefined();
    expect(left.answer).toBeUndefined();
    expect(left.state.focus).toBe("record");
    expect(left.state.text).toBe("");
    expect(left.state.selected).toBe(0);

    const moved = questionsKeys(run, left.state, "j", key()).state;
    expect(moved.selected).toBe(1);

    const closed = questionsKeys(run, moved, "", key({ escape: true }));
    expect(closed.close).toBe(true);
  });
});

describe("an empty answer is refused", () => {
  test("spaces and newlines show the notice and record nothing", () => {
    const run = askRun([
      { step: "design", question: "Which endpoints should be public?", status: "unanswered" },
    ]);
    const opened = openQuestions(run);
    if (opened === null) throw new Error("the pane did not open");
    let state = questionsKeys(run, opened, "Enter", key({ return: true })).state;
    state = typeText(run, state, "  ");
    state = questionsKeys(run, state, "j", key({ ctrl: true })).state;
    state = typeText(run, state, " ");

    const refused = questionsKeys(run, state, "Enter", key({ return: true }));
    expect(refused.answer).toBeUndefined();
    expect(refused.state.notice).toBe("the answer is empty");
    expect(refused.state.focus).toBe("composer");
    expect(panelText(run, refused.state)).toContain("the answer is empty");
  });
});

describe("many records scroll", () => {
  test("eight records at 80x24 show the selected last record and not the first", () => {
    const run = askRun(
      Array.from({ length: 8 }, (_, index) => ({
        step: "design",
        question: `Question ${index}?`,
        status: "unanswered" as const,
      })),
    );
    let state = openQuestions(run);
    if (state === null) throw new Error("the pane did not open");
    for (let step = 0; step < 7; step += 1) {
      state = questionsKeys(run, state, "j", key(), 24).state;
    }
    expect(state.selected).toBe(7);
    expect(state.offset).toBeGreaterThan(0);

    const panel = questionsPanel({
      run,
      state,
      glyphs: ASCII_GLYPHS,
      rows: 24,
    });
    const text = panel.lines.join("\n");
    expect(text).toContain("Question 7?");
    expect(text).not.toContain("Question 0?");

    // The window moves with the selection: back at the top the first record is visible again.
    for (let step = 0; step < 7; step += 1) {
      state = questionsKeys(run, state, "k", key(), 24).state;
    }
    expect(state.selected).toBe(0);
    expect(state.offset).toBe(0);
    expect(panelText(run, state, 24)).toContain("Question 0?");
  });
});

describe("the questions footer names the keys that work", () => {
  test("record focus lists j/k, Enter and Esc and composer focus names Ctrl-J and Esc leaves", () => {
    const run = askRun([
      { step: "design", question: "Which endpoints should be public?", status: "unanswered" },
    ]);
    const opened = openQuestions(run);
    if (opened === null) throw new Error("the pane did not open");
    const recordPanel = questionsPanel({ run, state: opened, glyphs: UNICODE_GLYPHS });
    expect(recordPanel.keys.map((hint) => `${hint.key} ${hint.label}`)).toEqual([
      "j/k navigate",
      "Enter answer",
      "Esc close",
    ]);

    const composing = questionsKeys(run, opened, "Enter", key({ return: true })).state;
    const composerPanel = questionsPanel({ run, state: composing, glyphs: UNICODE_GLYPHS });
    expect(composerPanel.keys.map((hint) => `${hint.key} ${hint.label}`)).toEqual([
      "Ctrl-J newline",
      "Enter record",
      "Esc leaves the composer to navigate",
    ]);
  });
});

describe("printable keys append in the composer", () => {
  test("j appends text and leaves the selection alone", () => {
    const run = askRun([
      { step: "design", question: "First?", status: "unanswered" },
      { step: "design", question: "Second?", status: "unanswered" },
    ]);
    const opened = openQuestions(run);
    if (opened === null) throw new Error("the pane did not open");
    const composing = questionsKeys(run, opened, "Enter", key({ return: true })).state;
    const typed = questionsKeys(run, composing, "j", key()).state;
    expect(typed.text).toBe("j");
    expect(typed.selected).toBe(0);
  });

  test("a paste with an embedded ESC is stripped before the composer renders it", () => {
    const run = askRun([{ step: "design", question: "First?", status: "unanswered" }]);
    const opened = openQuestions(run);
    if (opened === null) throw new Error("the pane did not open");
    const composing = questionsKeys(run, opened, "Enter", key({ return: true })).state;
    const pasted = questionsKeys(run, composing, "prefix\u001b]52;c;aGFjaw==", key()).state;
    expect(pasted.text).not.toContain("\u001b");
    expect(pasted.text).toBe("prefix]52;c;aGFjaw==");
  });
});

describe("Backspace deletes the last character in the composer", () => {
  test("the physical Backspace key Ink reports as delete removes one code point", () => {
    const run = askRun([{ step: "design", question: "First?", status: "unanswered" }]);
    const opened = openQuestions(run);
    if (opened === null) throw new Error("the pane did not open");
    const composing = questionsKeys(run, opened, "Enter", key({ return: true })).state;
    const typed = typeText(run, composing, "draft");
    const deleted = questionsKeys(run, typed, "", key({ delete: true })).state;
    expect(deleted.text).toBe("draf");
  });
});

describe("the run is not asked", () => {
  test("an unanswered question is listed and the pane points at questions.md", () => {
    const run = askRun([
      { step: "design", question: "Which endpoints should be public?", status: "unanswered" },
    ]);
    const state = openQuestions(run);
    if (state === null) throw new Error("the pane did not open");
    const text = panelText(run, state);
    expect(text).toContain("openspec/changes/add-health/questions.md");
    expect(text).toContain("Which endpoints should be public?");
    expect(text).toContain("unanswered");
    expect(text).not.toContain("answer>");
    // No stdin prompt: the record has no composer until the user presses Enter.
    expect(text.split("\n").some((line) => line.trim().startsWith("answered"))).toBe(false);
  });

  test("a draft run points at the draft's questions.md", () => {
    const run = askRun([{ step: "design", question: "Which endpoints?", status: "unanswered" }], {
      draft: ".factory/drafts/add-health",
    });
    const state = openQuestions(run);
    if (state === null) throw new Error("the pane did not open");
    expect(panelText(run, state)).toContain(
      ".factory/drafts/add-health/openspec/changes/add-health/questions.md",
    );
  });
});

describe("a skipped question is shown as skipped", () => {
  test("the row says skipped, offers no prompt and Enter emits nothing", () => {
    const run = askRun([
      { step: "design", question: "Do health checks need auth?", status: "skipped" },
    ]);
    const state = openQuestions(run);
    if (state === null) throw new Error("the pane did not open");
    expect(state.focus).toBe("record");
    expect(state.text).toBe("");
    const text = panelText(run, state);
    expect(text).toContain("skipped");
    expect(text).not.toContain("Enter answers");
    expect(text).not.toContain("answer>");

    const outcome = questionsKeys(run, state, "Enter", key({ return: true }));
    expect(outcome.answer).toBeUndefined();
    expect(outcome.state).toEqual(state);
  });
});

describe("abort needs its own confirmation", () => {
  test("x names the change id and keeps branches and worktrees; cancel calls nothing", async () => {
    const run = runState();
    const view = buildViewModel(viewInput(run));
    const action = confirmFor(view);
    expect(action).toEqual({ kind: "abort", id: RUN });
    if (action === null) throw new Error("the abort confirmation did not open");

    const panel = confirmPanel(action, ASCII_GLYPHS);
    expect(panel.kind).toBe("confirm");
    expect(panel.title).toBe(`Abort ${RUN}?`);
    expect(panel.lines.join("\n")).toContain(RUN);
    expect(panel.lines.join("\n")).toContain("branches and worktrees are kept");

    const fake = fakeFactory();
    const { launcher } = fakeLauncher();
    expect(confirmKeys("n", key())).toBe("cancel");
    expect(confirmKeys("", key({ escape: true }))).toBe("cancel");
    expect(fake.aborts).toEqual([]);

    expect(confirmKeys("", key({ return: true }))).toBe("confirm");
    await performControl({ factory: fake.factory, launcher }, action);
    expect(fake.aborts).toEqual([RUN]);
  });

  test("y confirms and a done or aborted run offers no abort", () => {
    expect(confirmKeys("y", key())).toBe("confirm");
    expect(confirmFor(buildViewModel(viewInput(runState({ phase: "done" }))))).toBeNull();
    expect(confirmFor(buildViewModel(viewInput(runState({ phase: "aborted" }))))).toBeNull();
  });
});

describe("retry is limited to failed tasks", () => {
  test("a failed selected task retries with the change id and task id", async () => {
    const run = runState({
      tasks: [taskState({ id: "first", status: "failed" })],
    });
    const view = buildViewModel(viewInput(run));
    const action = retryFor(view);
    expect(action).toEqual({ kind: "retry", id: RUN, taskId: "first" });
    if (action === null) throw new Error("retry was not offered");

    const fake = fakeFactory();
    const { launcher } = fakeLauncher();
    await performControl({ factory: fake.factory, launcher }, action);
    expect(fake.retries).toEqual([{ id: RUN, taskId: "first" }]);
    expect(fake.resumes).toEqual([]);
  });

  test("a task that is not failed offers no retry", () => {
    const run = runState({
      tasks: [taskState({ id: "first", status: "running" })],
    });
    expect(retryFor(buildViewModel(viewInput(run)))).toBeNull();
    expect(retryFor(buildViewModel(viewInput(runState())))).toBeNull();
  });
});

describe("resume is a child, not a call", () => {
  test("r on a paused run launches the detached resume and never calls Factory.resume", async () => {
    const run = runState({ phase: "paused" });
    const view = buildViewModel(viewInput(run));
    const action = resumeFor(view);
    expect(action).toEqual({ kind: "resume", id: RUN });
    if (action === null) throw new Error("resume was not offered");

    const fake = fakeFactory();
    const { launcher, launches } = fakeLauncher();
    await expect(performControl({ factory: fake.factory, launcher }, action)).rejects.toThrow(
      "the launcher fake never resolves",
    );
    expect(launches).toEqual([{ kind: "resume", id: RUN }]);
    expect(fake.resumes).toEqual([]);
  });

  test("an aborted and a queued run resume the same way and an implementing run offers nothing", () => {
    expect(resumeFor(buildViewModel(viewInput(runState({ phase: "aborted" }))))).toEqual({
      kind: "resume",
      id: RUN,
    });
    // Approve only leaves the run queued: the footer and `r` must still offer resume.
    const queued = buildViewModel(viewInput(runState({ phase: "queued" })));
    expect(resumeFor(queued)).toEqual({ kind: "resume", id: RUN });
    expect(queued.footer.some((hint) => hint.key === "r")).toBe(true);
    expect(resumeFor(buildViewModel(viewInput(runState())))).toBeNull();
  });

  test("the footer lists r resume for an aborted run too, the same predicate as resumeFor", () => {
    const aborted = buildViewModel(viewInput(runState({ phase: "aborted" })));
    expect(aborted.footer).toContainEqual({ key: "r", label: "resume", enabled: true });

    // The footer hint and `r` share one predicate: neither appears for an implementing or done run.
    for (const phase of ["paused", "aborted", "queued", "implementing", "done"] as const) {
      const view = buildViewModel(viewInput(runState({ phase })));
      expect(view.footer.some((hint) => hint.key === "r")).toBe(resumeFor(view) !== null);
    }
  });

  test("resume hands back the child's LaunchResult and abort returns null", async () => {
    const fake = fakeFactory();
    const { launcher } = resumeLauncher();
    const result = await performControl(
      { factory: fake.factory, launcher },
      {
        kind: "resume",
        id: RUN,
      },
    );
    expect(result.pid).toBe(4242);
    expect(result.displayPath).toBe(LOG);
    expect(
      await performControl({ factory: fake.factory, launcher }, { kind: "abort", id: RUN }),
    ).toBeNull();
  });
});

describe("a resumed child is guarded and observed", () => {
  test("a double-tapped r launches one resume child for the run", async () => {
    const fake = fakeFactory();
    const { launcher, launches, exit } = resumeLauncher();
    const deps = {
      factory: fake.factory,
      launcher,
      guard: createResumeGuard(),
      update: () => {},
      refresh: async () => {},
    };

    startResume(deps, RUN);
    startResume(deps, RUN);
    await Bun.sleep(0);
    expect(launches).toEqual([{ kind: "resume", id: RUN }]);

    // The guard clears on the child's exit, so the next `r` is a new resume rather than a lost key.
    exit(0);
    await Bun.sleep(0);
    startResume(deps, RUN);
    await Bun.sleep(0);
    expect(launches).toHaveLength(2);
  });

  test("a failed child is visible: a non-zero resume exit shows the code and the last ten log lines", () => {
    const dir = mkdtempSync(join(tmpdir(), "loomwright-resume-"));
    try {
      const logPath = join(dir, "resume.log");
      const lines = Array.from(
        { length: 12 },
        (_, index) => `log line ${String(index + 1).padStart(2, "0")}`,
      );
      writeFileSync(logPath, lines.join("\n"));
      const data = resumeFailed(uiData(), RUN, { logPath, displayPath: LOG }, 3);
      expect(data.approval).toBeNull();
      expect(data.notice).toContain(`resume ${RUN} exited with code 3`);
      expect(data.notice).toContain(`spawn log: ${LOG}`);
      for (const line of lines.slice(-10)) expect(data.notice).toContain(line);
      expect(data.notice).not.toContain(lines[0]);
      expect(data.notice).not.toContain(lines[1]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a non-zero resume from the approve-only wait fails the overlay with its code and tail", () => {
    const dir = mkdtempSync(join(tmpdir(), "loomwright-resume-"));
    try {
      const logPath = join(dir, "resume.log");
      writeFileSync(logPath, "boom\n");
      const waiting = approvalStarted({ kind: "launching", action: "approve-only" }, LOG);
      const data = resumeFailed(
        uiData({ approval: waiting }),
        RUN,
        { logPath, displayPath: LOG },
        4,
      );
      expect(data.notice).toBeNull();
      expect(data.approval).toEqual({
        kind: "failed",
        action: "approve-only",
        code: 4,
        tail: ["boom"],
        logPath: LOG,
      });

      // An overlay state with nothing to fail keeps its state and reports through the notice.
      const idle = resumeFailed(
        uiData({ approval: { kind: "idle" } }),
        RUN,
        { logPath, displayPath: LOG },
        4,
      );
      expect(idle.approval).toEqual({ kind: "idle" });
      expect(idle.notice).toContain("exited with code 4");
      expect(idle.notice).toContain(`spawn log: ${LOG}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a running resume keeps its spawn log path on screen", async () => {
    const fake = fakeFactory();
    const { launcher } = resumeLauncher(join(tmpdir(), "resume.log"), LOG);
    const states: UiData[] = [];
    startResume(
      {
        factory: fake.factory,
        launcher,
        guard: createResumeGuard(),
        update: (change: (data: UiData) => UiData) => states.push(change(uiData())),
        refresh: async () => {},
      },
      RUN,
    );
    await Bun.sleep(0);

    expect(states.at(-1)?.notice).toContain(`resume ${RUN}`);
    expect(states.at(-1)?.notice).toContain(`spawn log: ${LOG}`);
  });

  test("a resume from the approve-only wait points the overlay at the resume child's log", () => {
    const waiting = approvalStarted({ kind: "launching", action: "approve-only" }, "old.log");
    const started = resumeStarted(uiData({ approval: waiting }), RUN, LOG);
    expect(started.notice).toContain(`spawn log: ${LOG}`);
    expect(started.approval).toMatchObject({
      kind: "waiting",
      action: "approve-only",
      logPath: LOG,
    });

    // Without the overlay the same path goes to the notice alone.
    expect(resumeStarted(uiData(), RUN, LOG).notice).toContain(`spawn log: ${LOG}`);
  });

  test("startResume surfaces a failed child through the UI update", async () => {
    const fake = fakeFactory();
    const dir = mkdtempSync(join(tmpdir(), "loomwright-resume-"));
    try {
      const logPath = join(dir, "resume.log");
      writeFileSync(logPath, "boom\n");
      const { launcher, exit } = resumeLauncher(logPath, LOG);
      const states: UiData[] = [];
      startResume(
        {
          factory: fake.factory,
          launcher,
          guard: createResumeGuard(),
          update: (change: (data: UiData) => UiData) => states.push(change(uiData())),
          refresh: async () => {},
        },
        RUN,
      );
      await Bun.sleep(0);
      exit(3);
      await Bun.sleep(0);
      expect(states.at(-1)?.notice).toContain("exited with code 3");
      expect(states.at(-1)?.notice).toContain("boom");
      expect(states.at(-1)?.notice).toContain(`spawn log: ${LOG}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a resume that threw releases the guard and shows the message", async () => {
    const fake = fakeFactory();
    let attempts = 0;
    const launcher = {
      async launch(_action: LaunchAction): Promise<LaunchResult> {
        attempts += 1;
        throw new Error("spawn failed");
      },
    };
    const notices: string[] = [];
    const deps = {
      factory: fake.factory,
      launcher,
      guard: createResumeGuard(),
      update: (change: (data: UiData) => UiData) => notices.push(change(uiData()).notice ?? ""),
      refresh: async () => {},
    };

    startResume(deps, RUN);
    await Bun.sleep(0);
    expect(notices).toEqual(["spawn failed"]);
    startResume(deps, RUN);
    await Bun.sleep(0);
    expect(attempts).toBe(2);
  });
});

describe("publish confirms before pushing", () => {
  test("the confirmation names the change id, branch pushes and open pull requests", () => {
    const view = buildViewModel(viewInput(runState({ phase: "done" })));
    const action = publishFor(view);
    expect(action).toEqual({ kind: "publish", id: RUN });
    if (action === null) throw new Error("the publish confirmation did not open");

    const panel = confirmPanel(action, ASCII_GLYPHS);
    expect(panel.kind).toBe("confirm");
    expect(panel.title).toBe(`Publish ${RUN}?`);
    expect(panel.keys.map((hint) => hint.key)).toEqual(["Enter", "Esc"]);
    expect(panel.notice).toBeNull();
    const text = panel.lines.join("\n");
    expect(text).toContain(RUN);
    expect(text).toContain("pushed");
    expect(text).toContain("pull requests are opened");
  });

  test("scenario: p launches publish — performControl launches the detached publish child", async () => {
    const fake = fakeFactory();
    const { launcher, launches } = resumeLauncher();
    const view = buildViewModel(viewInput(runState({ phase: "done" })));
    const action = publishFor(view);
    if (action === null) throw new Error("publish was not offered");

    expect(confirmKeys("n", key())).toBe("cancel");
    expect(confirmKeys("", key({ escape: true }))).toBe("cancel");
    expect(confirmKeys("", key({ return: true }))).toBe("confirm");
    expect(confirmKeys("y", key())).toBe("confirm");
    await performControl({ factory: fake.factory, launcher }, action);
    expect(launches).toEqual([{ kind: "publish", id: RUN }]);
  });

  test("publish is offered only for a done run and no confirmation opens for other phases", () => {
    for (const phase of [
      "paused",
      "aborted",
      "queued",
      "implementing",
      "reviewing",
      "awaiting-approval",
    ] as const) {
      const view = buildViewModel(viewInput(runState({ phase })));
      expect(publishFor(view), phase).toBeNull();
      expect(
        view.footer.some((hint) => hint.key === "p"),
        phase,
      ).toBe(false);
    }

    const done = buildViewModel(viewInput(runState({ phase: "done" })));
    expect(publishFor(done)).toEqual({ kind: "publish", id: RUN });
    expect(done.footer).toContainEqual({ key: "p", label: "publish", enabled: true });
  });
});

describe("a publish child is guarded and observed", () => {
  test("a double-tapped p launches one publish child and the guard frees on exit", async () => {
    const fake = fakeFactory();
    const { launcher, launches, exit } = resumeLauncher();
    const deps = {
      factory: fake.factory,
      launcher,
      guard: createLandGuard(),
      update: () => {},
      refresh: async () => null,
    };

    startPublish(deps, RUN);
    startPublish(deps, RUN);
    await Bun.sleep(0);
    expect(launches).toEqual([{ kind: "publish", id: RUN }]);

    exit(0);
    await Bun.sleep(0);
    startPublish(deps, RUN);
    await Bun.sleep(0);
    expect(launches).toHaveLength(2);
  });

  test("a failed publish shows the code, log path and last ten lines and never says it finished", () => {
    const dir = mkdtempSync(join(tmpdir(), "loomwright-publish-"));
    try {
      const logPath = join(dir, "publish.log");
      const lines = Array.from(
        { length: 12 },
        (_, index) => `log line ${String(index + 1).padStart(2, "0")}`,
      );
      writeFileSync(logPath, lines.join("\n"));
      const data = publishFailed(uiData(), RUN, { logPath, displayPath: LOG }, 4);
      expect(data.notice).toContain(`publish ${RUN} exited with code 4`);
      expect(data.notice).toContain(`spawn log: ${LOG}`);
      for (const line of lines.slice(-10)) expect(data.notice).toContain(line);
      expect(data.notice).not.toContain(lines[0]);
      expect(data.notice).not.toContain(lines[1]);
      expect(data.notice).not.toContain("finished");
      expect(data.selectedRunId).toBe(RUN);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("startPublish shows the spawn log, surfaces a failure tail and refreshes after a zero exit", async () => {
    const fake = fakeFactory();
    const dir = mkdtempSync(join(tmpdir(), "loomwright-publish-"));
    try {
      const logPath = join(dir, "publish.log");
      writeFileSync(logPath, "push rejected\n");
      const { launcher, exit } = resumeLauncher(logPath, LOG);
      const states: UiData[] = [];
      let refreshes = 0;
      startPublish(
        {
          factory: fake.factory,
          launcher,
          guard: createLandGuard(),
          update: (change) => states.push(change(uiData())),
          refresh: async () => {
            refreshes += 1;
            return null;
          },
        },
        RUN,
      );
      await Bun.sleep(0);
      expect(states.at(-1)?.notice).toContain(`publish ${RUN}`);
      expect(states.at(-1)?.notice).toContain(`spawn log: ${LOG}`);

      exit(4);
      await Bun.sleep(0);
      expect(states.at(-1)?.notice).toContain("exited with code 4");
      expect(states.at(-1)?.notice).toContain("push rejected");
      expect(refreshes).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }

    const success = resumeLauncher();
    const successes: UiData[] = [];
    let refreshed = 0;
    startPublish(
      {
        factory: fake.factory,
        launcher: success.launcher,
        guard: createLandGuard(),
        update: (change) => successes.push(change(uiData())),
        refresh: async () => {
          refreshed += 1;
          return null;
        },
      },
      RUN,
    );
    await Bun.sleep(0);
    success.exit(0);
    await Bun.sleep(0);
    expect(successes.at(-1)?.notice).toContain(`publish ${RUN} finished`);
    expect(refreshed).toBe(1);
    expect(successes.at(-1)?.screen).toBe("run");
  });
});

describe("land confirms before merging", () => {
  test("the confirmation names the change id, local merges, cleanup and that nothing is pushed", () => {
    const view = buildViewModel(viewInput(runState({ phase: "done" })));
    const action = landFor(view);
    expect(action).toEqual({ kind: "land", id: RUN });
    if (action === null) throw new Error("the land confirmation did not open");

    const panel = confirmPanel(action, ASCII_GLYPHS);
    expect(panel.kind).toBe("confirm");
    expect(panel.title).toBe(`Land ${RUN}?`);
    expect(panel.keys.map((hint) => hint.key)).toEqual(["Enter", "Esc"]);
    const text = panel.lines.join("\n");
    expect(text).toContain(RUN);
    expect(text).toContain("merged into their base branches locally");
    expect(text).toContain("worktrees and run state removed");
    expect(text).toContain("nothing is pushed");
  });

  test("no child runs until Enter or y confirms and Esc or n cancels", async () => {
    const fake = fakeFactory();
    const { launcher, launches } = resumeLauncher();
    const view = buildViewModel(viewInput(runState({ phase: "done" })));
    const action = landFor(view);
    if (action === null) throw new Error("land was not offered");

    expect(confirmKeys("n", key())).toBe("cancel");
    expect(confirmKeys("", key({ escape: true }))).toBe("cancel");
    expect(launches).toEqual([]);

    expect(confirmKeys("", key({ return: true }))).toBe("confirm");
    expect(confirmKeys("y", key())).toBe("confirm");
    await performControl({ factory: fake.factory, launcher }, action);
    expect(launches).toEqual([{ kind: "land", id: RUN }]);
  });
});

describe("land is offered only for a done run", () => {
  test("every other phase has no l hint, no landFor and no confirmation", () => {
    for (const phase of [
      "paused",
      "aborted",
      "queued",
      "implementing",
      "reviewing",
      "awaiting-approval",
    ] as const) {
      const view = buildViewModel(viewInput(runState({ phase })));
      expect(
        view.footer.some((hint) => hint.key === "l"),
        phase,
      ).toBe(false);
      expect(landFor(view), phase).toBeNull();
    }

    const done = buildViewModel(viewInput(runState({ phase: "done" })));
    expect(landFor(done)).toEqual({ kind: "land", id: RUN });
    expect(done.footer).toContainEqual({ key: "l", label: "land", enabled: true });
  });
});

describe("a double-tapped land launches one child", () => {
  test("two startLand calls launch one child and a finished child frees the guard", async () => {
    const fake = fakeFactory();
    const { launcher, launches, exit } = resumeLauncher();
    const run = runState({ phase: "done" });
    const deps = {
      factory: fake.factory,
      launcher,
      guard: createLandGuard(),
      update: () => {},
      refresh: async () => ({ status: statusDoc(run), runs: [run] }),
      stopTail: () => {},
    };

    startLand(deps, RUN);
    startLand(deps, RUN);
    await Bun.sleep(0);
    expect(launches).toEqual([{ kind: "land", id: RUN }]);

    exit(0);
    await Bun.sleep(0);
    startLand(deps, RUN);
    await Bun.sleep(0);
    expect(launches).toHaveLength(2);
  });

  test("status is polled once a second: a land spawn triggers one refresh immediately", async () => {
    const fake = fakeFactory();
    const { launcher } = resumeLauncher();
    const notices: (string | null)[] = [];
    let refreshes = 0;
    const refreshNotices: (string | null)[] = [];
    startLand(
      {
        factory: fake.factory,
        launcher,
        guard: createLandGuard(),
        update: (change) => {
          const data = change(uiData());
          notices.push(data.notice);
          return data;
        },
        refresh: async () => {
          refreshes += 1;
          refreshNotices.push(notices.at(-1) ?? null);
          return null;
        },
        stopTail: () => {},
      },
      RUN,
    );
    await Bun.sleep(0);

    // One refresh right after the spawn, once the spawn's log path is already on screen.
    expect(refreshes).toBe(1);
    const noticeAtRefresh = refreshNotices[0] ?? null;
    expect(noticeAtRefresh).toContain(`land ${RUN}`);
    expect(noticeAtRefresh).toContain(`spawn log: ${LOG}`);
  });

  test("the second confirmation is ignored while the land child is in flight", () => {
    const view = buildViewModel(viewInput(runState({ phase: "done" })));
    const guard = createLandGuard();
    expect(landConfirmation(view, guard)).toEqual({ kind: "land", id: RUN });

    expect(guard.begin()).toBe(true);
    expect(landConfirmation(view, guard)).toBeNull();

    guard.end();
    expect(landConfirmation(view, guard)).toEqual({ kind: "land", id: RUN });
  });

  test("a land child for one run blocks a land started for another run", async () => {
    const fake = fakeFactory();
    const { launcher, launches, exit } = resumeLauncher();
    const other = "add-other";
    const run = runState({ phase: "done" });
    const otherRun = runState({ id: other, phase: "done" });
    const deps = {
      factory: fake.factory,
      launcher,
      guard: createLandGuard(),
      update: () => {},
      refresh: async () => ({ status: statusDoc(run), runs: [run, otherRun] }),
      stopTail: () => {},
    };

    startLand(deps, RUN);
    startLand(deps, other);
    await Bun.sleep(0);
    expect(launches).toEqual([{ kind: "land", id: RUN }]);

    exit(0);
    await Bun.sleep(0);
    startLand(deps, other);
    await Bun.sleep(0);
    expect(launches).toEqual([
      { kind: "land", id: RUN },
      { kind: "land", id: other },
    ]);
  });
});

describe("a landed run leaves the screen", () => {
  test("a zero exit and a refreshed status without the run returns to the list with a notice", async () => {
    const fake = fakeFactory();
    const { launcher, exit } = resumeLauncher();
    const empty: StatusDocument = {
      active: null,
      driverAlive: false,
      queue: [],
      corrupt: [],
      runs: [],
    };
    const states: UiData[] = [];
    let stopped = 0;
    startLand(
      {
        factory: fake.factory,
        launcher,
        guard: createLandGuard(),
        update: (change) => states.push(change(uiData())),
        refresh: async () => ({ status: empty, runs: [] }),
        stopTail: () => {
          stopped += 1;
        },
      },
      RUN,
    );
    await Bun.sleep(0);
    exit(0);
    await Bun.sleep(0);

    const last = states.at(-1);
    expect(last?.screen).toBe("list");
    expect(last?.selectedRunId).toBeNull();
    expect(last?.selectedTaskId).toBeNull();
    expect(last?.snapshot).toBeNull();
    expect(last?.notice).toContain(`landed ${RUN}`);
    expect(last?.notice).toContain("the run is gone");
    expect(stopped).toBe(1);
  });

  test("a land that settles while the diff pane is open clears it and shows the landed notice", async () => {
    const empty: StatusDocument = {
      active: null,
      driverAlive: false,
      queue: [],
      corrupt: [],
      runs: [],
    };
    const fake = fakeFactory();
    const { launcher, exit } = resumeLauncher();
    let state = uiData({
      diff: { id: RUN, lines: [`app: main <- change/${RUN} (diff)`], offset: 0 },
    });
    const states: UiData[] = [];
    startLand(
      {
        factory: fake.factory,
        launcher,
        guard: createLandGuard(),
        update: (change) => {
          state = change(state);
          states.push(state);
        },
        refresh: async () => ({ status: empty, runs: [] }),
        stopTail: () => {},
      },
      RUN,
    );
    await Bun.sleep(0);
    exit(0);
    await Bun.sleep(0);

    // The pane opened while the land child ran must not cover the list and its landed notice.
    const last = states.at(-1);
    expect(last?.diff).toBeNull();
    expect(viewOf(last ?? state, ASCII_GLYPHS).panel).toBeNull();
    expect(last?.screen).toBe("list");
    expect(last?.notice).toContain(`landed ${RUN}`);
  });

  test("a still-listed run stays selected after a zero exit", () => {
    const run = runState({ phase: "done" });
    const next = landSettled(uiData(), RUN, { status: statusDoc(run), runs: [run] });
    expect(next.screen).toBe("run");
    expect(next.selectedRunId).toBe(RUN);
    expect(next.notice).toBeNull();
  });

  test("a landed run leaves the screen when its first refresh fails and the retry succeeds", async () => {
    const empty: StatusDocument = {
      active: null,
      driverAlive: false,
      queue: [],
      corrupt: [],
      runs: [],
    };
    const run = runState({ phase: "done" });
    const fake = fakeFactory();
    const { launcher, exit } = resumeLauncher();
    let state = uiData();
    const states: UiData[] = [];
    let exited = false;
    let failures = 0;
    startLand(
      {
        factory: fake.factory,
        launcher,
        guard: createLandGuard(),
        update: (change) => {
          state = change(state);
          states.push(state);
        },
        refresh: async () => {
          if (!exited) return { status: statusDoc(run), runs: [run] };
          if (failures === 0) {
            failures += 1;
            return null;
          }
          return { status: empty, runs: [] };
        },
        stopTail: () => {},
      },
      RUN,
    );
    await Bun.sleep(0);
    exited = true;
    exit(0);
    await Bun.sleep(0);

    expect(failures).toBe(1);
    const last = states.at(-1);
    expect(last?.screen).toBe("list");
    expect(last?.selectedRunId).toBeNull();
    expect(last?.pendingLand).toBeNull();
    expect(last?.notice).toContain(`landed ${RUN}`);
  });

  test("a landed run leaves the screen when its first refresh fails and a later poll succeeds", async () => {
    const empty: StatusDocument = {
      active: null,
      driverAlive: false,
      queue: [],
      corrupt: [],
      runs: [],
    };
    const fake = fakeFactory();
    const { launcher, exit } = resumeLauncher();
    let state = uiData();
    const states: UiData[] = [];
    startLand(
      {
        factory: fake.factory,
        launcher,
        guard: createLandGuard(),
        update: (change) => {
          state = change(state);
          states.push(state);
        },
        refresh: async () => null,
        stopTail: () => {},
      },
      RUN,
    );
    await Bun.sleep(0);
    exit(0);
    await Bun.sleep(0);

    // The zero exit armed the settlement even though its own refresh failed.
    const armed = states.at(-1);
    expect(armed?.pendingLand).toBe(RUN);
    expect(armed?.screen).toBe("run");

    // The next successful poll sees the run is gone and leaves the screen.
    const settled = settleLanding({ ...(armed ?? uiData()), status: empty, runs: [] });
    expect(settled.screen).toBe("list");
    expect(settled.selectedRunId).toBeNull();
    expect(settled.pendingLand).toBeNull();
    expect(settled.notice).toContain(`landed ${RUN}`);
  });

  test("a still-listed run keeps its selection when a later poll settles the land", () => {
    const run = runState({ phase: "done" });
    const armed: UiData = { ...uiData(), pendingLand: RUN };
    const settled = settleLanding({ ...armed, status: statusDoc(run), runs: [run] });
    expect(settled.screen).toBe("run");
    expect(settled.selectedRunId).toBe(RUN);
    expect(settled.pendingLand).toBeNull();
    expect(settled.notice).toBeNull();
  });
});

describe("a failed land is visible", () => {
  test("a non-zero exit shows the code and the last ten log lines and never says it landed", () => {
    const dir = mkdtempSync(join(tmpdir(), "loomwright-land-"));
    try {
      const logPath = join(dir, "land.log");
      const lines = Array.from(
        { length: 12 },
        (_, index) => `log line ${String(index + 1).padStart(2, "0")}`,
      );
      writeFileSync(logPath, lines.join("\n"));
      const data = landFailed(uiData(), RUN, { logPath, displayPath: LOG }, 5);
      expect(data.notice).toContain(`land ${RUN} exited with code 5`);
      expect(data.notice).toContain(`spawn log: ${LOG}`);
      for (const line of lines.slice(-10)) expect(data.notice).toContain(line);
      expect(data.notice).not.toContain(lines[0]);
      expect(data.notice).not.toContain(lines[1]);
      expect(data.notice).not.toContain("landed");
      expect(data.selectedRunId).toBe(RUN);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a running land keeps its spawn log path on screen until the child settles", async () => {
    const fake = fakeFactory();
    const { launcher, exit } = resumeLauncher(join(tmpdir(), "land.log"), LOG);
    const states: UiData[] = [];
    startLand(
      {
        factory: fake.factory,
        launcher,
        guard: createLandGuard(),
        update: (change) => states.push(change(uiData())),
        refresh: async () => null,
        stopTail: () => {},
      },
      RUN,
    );
    await Bun.sleep(0);
    expect(states.at(-1)?.notice).toContain(`land ${RUN}`);
    expect(states.at(-1)?.notice).toContain(`spawn log: ${LOG}`);

    // A child that never reports a code keeps the path next to the reason.
    exit(null);
    await Bun.sleep(0);
    expect(states.at(-1)?.notice).toContain("ended without an exit code");
    expect(states.at(-1)?.notice).toContain(`spawn log: ${LOG}`);
  });

  test("startLand surfaces a failed child and leaves the run selected", async () => {
    const fake = fakeFactory();
    const dir = mkdtempSync(join(tmpdir(), "loomwright-land-"));
    try {
      const logPath = join(dir, "land.log");
      writeFileSync(logPath, "merge conflict\n");
      const { launcher, exit } = resumeLauncher(logPath, LOG);
      const states: UiData[] = [];
      startLand(
        {
          factory: fake.factory,
          launcher,
          guard: createLandGuard(),
          update: (change) => states.push(change(uiData())),
          refresh: async () => null,
          stopTail: () => {},
        },
        RUN,
      );
      await Bun.sleep(0);
      exit(3);
      await Bun.sleep(0);

      const last = states.at(-1);
      expect(last?.notice).toContain("exited with code 3");
      expect(last?.notice).toContain(`spawn log: ${LOG}`);
      expect(last?.notice).toContain("merge conflict");
      expect(last?.notice).not.toContain("landed");
      expect(last?.selectedRunId).toBe(RUN);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("land is a child, not a call", () => {
  test("performControl launches the detached land and never calls Factory.land", async () => {
    const fake = fakeFactory();
    const { launcher, launches } = resumeLauncher();
    const result = await performControl(
      { factory: fake.factory, launcher },
      { kind: "land", id: RUN },
    );
    expect(result.pid).toBe(4242);
    expect(launches).toEqual([{ kind: "land", id: RUN }]);
    expect("land" in fake.factory).toBe(false);
  });
});

describe("quit restores the terminal", () => {
  function fakeStreams(): {
    readonly stdin: NodeJS.ReadStream;
    readonly stdout: NodeJS.WriteStream;
    readonly writes: string[];
    readonly raw: boolean[];
  } {
    const writes: string[] = [];
    const raw: boolean[] = [];
    const stdin = {
      isRaw: false,
      setRawMode(value: boolean): void {
        raw.push(value);
      },
      on(): void {},
      off(): void {},
      resume(): void {},
      pause(): void {},
    };
    const stdout = {
      columns: 80,
      rows: 24,
      write(chunk: string): boolean {
        writes.push(chunk);
        return true;
      },
      on(): void {},
      off(): void {},
    };
    return {
      writes,
      raw,
      stdin: stdin as unknown as NodeJS.ReadStream,
      stdout: stdout as unknown as NodeJS.WriteStream,
    };
  }

  test("quit leaves once and the last write is the cursor-show and alternate-screen-off", async () => {
    const streams = fakeStreams();
    const real = createTerminalSession(streams.stdin, streams.stdout);
    let leaves = 0;
    const session: TerminalSession = {
      enter: () => real.enter(),
      leave: () => {
        leaves += 1;
        real.leave();
      },
      get columns(): number {
        return real.columns;
      },
      get rows(): number {
        return real.rows;
      },
      onKey: (handler) => real.onKey(handler),
      onResize: (handler) => real.onResize(handler),
      onSignal: (handler) => real.onSignal(handler),
    };

    await runInSession({ session, render: async () => {} });

    expect(leaves).toBe(1);
    expect(streams.writes.at(-1)).toContain("[?25h");
    expect(streams.writes.at(-1)).toContain("[?1049l");
    expect(streams.raw).toEqual([true, false]);
  });

  test("a thrown render leaves once too", async () => {
    const streams = fakeStreams();
    const real = createTerminalSession(streams.stdin, streams.stdout);
    let leaves = 0;
    const session: TerminalSession = {
      enter: () => real.enter(),
      leave: () => {
        leaves += 1;
        real.leave();
      },
      get columns(): number {
        return real.columns;
      },
      get rows(): number {
        return real.rows;
      },
      onKey: (handler) => real.onKey(handler),
      onResize: (handler) => real.onResize(handler),
      onSignal: (handler) => real.onSignal(handler),
    };

    await expect(
      runInSession({
        session,
        render: async () => {
          throw new Error("view threw");
        },
      }),
    ).rejects.toThrow("view threw");

    expect(leaves).toBe(1);
    expect(streams.writes.at(-1)).toContain("[?25h");
    expect(streams.writes.at(-1)).toContain("[?1049l");
  });
});

function typeReword(run: RunDetail, state: RewordState, text: string): RewordState {
  let current = state;
  for (const character of text) {
    current = rewordKeys(run, current, character, key(), 24, 120).state;
  }
  return current;
}

describe("a diff read is guarded", () => {
  function deferred(): {
    readonly promise: Promise<ChangeDiff>;
    readonly settle: (diff: ChangeDiff) => void;
  } {
    let settle: (diff: ChangeDiff) => void = () => {};
    const promise = new Promise<ChangeDiff>((resolve) => {
      settle = resolve;
    });
    return { promise, settle };
  }

  test("a read that still owns the screen opens the diff pane and clears the notice", async () => {
    let state = uiData();
    const read = deferred();
    startDiff(
      {
        read: { current: 0 },
        update: (change) => {
          state = change(state);
        },
      },
      RUN,
      () => read.promise,
    );
    expect(state.notice).toContain(`reading the diff of ${RUN}`);

    read.settle({ id: RUN, repos: [] });
    await Bun.sleep(0);
    expect(state.diff?.id).toBe(RUN);
    expect(state.notice).toBeNull();
  });

  test("a read that lands after the selection moved opens no pane and drops its notice", async () => {
    let state = uiData();
    const read = deferred();
    startDiff(
      {
        read: { current: 0 },
        update: (change) => {
          state = change(state);
        },
      },
      RUN,
      () => read.promise,
    );

    state = { ...state, selectedRunId: "other-run" };
    read.settle({ id: RUN, repos: [] });
    await Bun.sleep(0);
    expect(state.diff ?? null).toBeNull();
    expect(state.notice).toBeNull();
  });

  test("a pane opened while the read is pending keeps the screen and clears the notice", async () => {
    let state = uiData();
    const read = deferred();
    startDiff(
      {
        read: { current: 0 },
        update: (change) => {
          state = change(state);
        },
      },
      RUN,
      () => read.promise,
    );

    state = { ...state, help: true };
    read.settle({ id: RUN, repos: [] });
    await Bun.sleep(0);
    expect(state.diff ?? null).toBeNull();
    expect(state.help).toBe(true);
    expect(state.notice).toBeNull();
  });
});

describe("the reword panel is a detached child", () => {
  test("an open reword state renders the panel through viewOf", () => {
    const view = viewOf(uiData({ reword: initialReword }), ASCII_GLYPHS);
    expect(view.panel?.kind).toBe("reword");
    expect(view.panel?.title).toContain(RUN);
    expect(view.footer).toEqual(view.panel?.keys ?? []);
  });

  test("confirming with a prompt launches one reword with the prompt", async () => {
    const run = detail(
      runState({
        phase: "paused",
        specFindings: [
          { severity: "must", what: "w", problem: "p", fix: "f", impact: "i" },
          { severity: "should", what: "w", problem: "p", fix: "f", impact: "i" },
        ],
      }),
    );
    const opened = openReword(run);
    if (opened === null) throw new Error("the reword panel did not open");
    const typed = typeReword(run, opened, "apply finding 1");
    const outcome = rewordKeys(run, typed, "Enter", key({ return: true }), 24, 120);
    if (outcome.launch === undefined) throw new Error("the confirm did not launch");

    const { launcher, launches } = resumeLauncher();
    startReword(
      { launcher, guard: createResumeGuard(), update: () => {} },
      RUN,
      outcome.launch.prompt,
    );
    await Bun.sleep(0);
    expect(launches).toEqual([{ kind: "reword", id: RUN, prompt: "apply finding 1" }]);
  });

  test("a whitespace prompt is no prompt: the child gets reword <id> without a prompt key", async () => {
    const { launcher, launches } = resumeLauncher();
    startReword({ launcher, guard: createResumeGuard(), update: () => {} }, RUN, "   ");
    await Bun.sleep(0);
    expect(launches).toEqual([{ kind: "reword", id: RUN }]);
    expect(Object.keys(launches[0] ?? {})).not.toContain("prompt");
  });

  test("the reword panel becomes actionable again after a failed child", () => {
    const dir = mkdtempSync(join(tmpdir(), "loomwright-reword-"));
    try {
      const logPath = join(dir, "reword.log");
      const lines = Array.from(
        { length: 12 },
        (_, index) => `log line ${String(index + 1).padStart(2, "0")}`,
      );
      writeFileSync(logPath, lines.join("\n"));
      const data = rewordFailed(
        uiData({ reword: initialReword }),
        RUN,
        { logPath, displayPath: LOG },
        3,
      );
      expect(data.notice).toBeNull();
      expect(data.reword?.failure?.code).toBe(3);
      expect(data.reword?.failure?.logPath).toBe(LOG);
      for (const line of lines.slice(-10)) expect(data.reword?.failure?.lines).toContain(line);
      expect(data.reword?.failure?.lines).not.toContain(lines[0]);
      expect(data.reword?.failure?.lines).not.toContain(lines[1]);

      const state = data.reword;
      if (state === null || state === undefined) throw new Error("the panel closed on failure");
      const typed = typeReword(detail(runState()), state, "apply finding 1");
      const outcome = rewordKeys(
        detail(runState()),
        typed,
        "Enter",
        key({ return: true }),
        24,
        120,
      );
      expect(outcome.launch).toEqual({ prompt: "apply finding 1" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("startReword surfaces a failed child as code and tail on the open panel", async () => {
    const dir = mkdtempSync(join(tmpdir(), "loomwright-reword-"));
    try {
      const logPath = join(dir, "reword.log");
      writeFileSync(logPath, "prompt rejected\n");
      const { launcher, exit } = resumeLauncher(logPath, LOG);
      const states: UiData[] = [];
      startReword(
        {
          launcher,
          guard: createResumeGuard(),
          update: (change) => states.push(change(uiData({ reword: initialReword }))),
        },
        RUN,
      );
      await Bun.sleep(0);
      exit(3);
      await Bun.sleep(0);
      expect(states.at(-1)?.reword?.failure?.code).toBe(3);
      expect(states.at(-1)?.reword?.failure?.lines).toContain("prompt rejected");
      expect(states.at(-1)?.reword?.failure?.logPath).toBe(LOG);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the launcher matrix is complete", () => {
  test("resume is already in the argv matrix and the UI never waits for it", () => {
    const actions: readonly LaunchAction[] = [
      { kind: "run-text", text: "add a health endpoint" },
      { kind: "run-file", path: "/ws/request.md" },
      { kind: "approve", id: RUN },
      { kind: "approve-only", id: RUN },
      { kind: "reword", id: RUN },
      { kind: "reapprove", id: RUN },
      { kind: "resume", id: RUN },
      { kind: "land", id: RUN },
    ];
    expect(actions.map((action) => actionArgs(action)[0])).toEqual([
      "run",
      "run",
      "approve",
      "approve",
      "reword",
      "reapprove",
      "resume",
      "land",
    ]);
  });
});
