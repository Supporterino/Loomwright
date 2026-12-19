import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Handoff } from "../handoff/schema.ts";
import type { Clarification } from "../state/run.ts";

/** Asks one free-text question; undefined means nobody can answer (no TTY) or the user stopped. */
export type Ask = (
  question: string,
  initial?: string,
  signal?: AbortSignal,
) => Promise<string | undefined>;

/** External answers (e.g. the command inbox) that can settle a prompt while it waits. */
export interface ExternalAnswerSource {
  /** An answer already recorded for `question`, if any. */
  readonly existing?: (question: string) => string | undefined;
  /** Calls `onAnswer` for answers arriving while the round runs; returns an unsubscribe function. */
  readonly subscribe?: (onAnswer: (question: string, answer: string) => void) => () => void;
}

const START = "<!-- loomwright:questions:start -->";
const END = "<!-- loomwright:questions:end -->";
// Deprecated markers: a block written by an older factory is replaced in place.
const LEGACY_START = "<!-- ai-factory:questions:start -->";
const LEGACY_END = "<!-- ai-factory:questions:end -->";
const PAIRS = [
  [START, END],
  [LEGACY_START, LEGACY_END],
] as const;

function findBlock(text: string): { start: number; stop: number } | undefined {
  for (const [open, close] of PAIRS) {
    const start = text.indexOf(open);
    const end = text.indexOf(close);
    if (start !== -1 && end > start) return { start, stop: end + close.length };
  }
  return undefined;
}

const key = (step: string, question: string): string => `${step}\0${question.trim()}`;

/** Questions from a handoff that the user has not answered or skipped yet. */
export function unansweredQuestions(
  handoff: Handoff | undefined,
  existing: readonly Clarification[],
  step: string,
): string[] {
  if (handoff === undefined) return [];
  const answered = new Set(
    existing
      .filter((c) => c.status === "answered" || c.status === "skipped")
      .map((c) => key(c.step, c.question)),
  );
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of handoff.openQuestions) {
    const question = raw.trim();
    const k = key(step, question);
    if (question === "" || answered.has(k) || seen.has(k)) continue;
    seen.add(k);
    out.push(question);
  }
  return out;
}

export function recordUnanswered(
  step: string,
  questions: readonly string[],
  at = new Date().toISOString(),
): Clarification[] {
  return questions.map((question) => ({ step, question, status: "unanswered", at }));
}

export function recordPending(
  step: string,
  questions: readonly string[],
  at = new Date().toISOString(),
): Clarification[] {
  return questions.map((question) => ({ step, question, status: "pending", at }));
}

type PromptResult =
  | { readonly kind: "answer"; readonly text: string }
  | { readonly kind: "stopped" };

/**
 * Asks questions in order. A blank answer is "skipped"; undefined, a rejection, a caller abort or
 * a per-question timeout stops asking and marks the rest unanswered, so a closed stdin never
 * fails a run.
 */
export async function askQuestions(input: {
  readonly ask: Ask;
  readonly step: string;
  readonly questions: readonly string[];
  readonly signal?: AbortSignal;
  /** Per-question wait limit in ms; 0 or absent leaves the prompt unbounded. */
  readonly timeoutMs?: number;
  /** Called when a question's timeout expires, before the current and remaining become unanswered. */
  readonly onTimeout?: (question: string) => void;
  /** Answers from outside the terminal prompt (e.g. the inbox). */
  readonly externalAnswers?: ExternalAnswerSource;
  readonly now?: () => string;
  /** Called when a question becomes the active prompt (questions settled externally are skipped). */
  readonly onQuestion?: (question: string) => void;
}): Promise<Clarification[]> {
  const at = input.now ?? (() => new Date().toISOString());
  const out: Clarification[] = [];
  const external = new Map<string, string>();
  let current:
    | { readonly question: string; readonly resolve: (answer: string) => void }
    | undefined;
  const onExternalAnswer = (question: string, answer: string): void => {
    const trimmed = question.trim();
    external.set(trimmed, answer);
    if (current?.question === trimmed) {
      const waiter = current;
      current = undefined;
      waiter.resolve(answer);
    }
  };
  const unsubscribe = input.externalAnswers?.subscribe?.(onExternalAnswer);
  const settle = (question: string, answer: string): void => {
    const text = answer.trim();
    out.push(
      text === ""
        ? { step: input.step, question, status: "skipped", at: at() }
        : { step: input.step, question, status: "answered", answer: text, at: at() },
    );
  };
  let stopped = false;
  try {
    for (const question of input.questions) {
      const qkey = question.trim();
      const known = external.get(qkey) ?? input.externalAnswers?.existing?.(question);
      if (known !== undefined) {
        settle(question, known);
        continue;
      }
      if (stopped || input.signal?.aborted === true) {
        out.push({ step: input.step, question, status: "unanswered", at: at() });
        continue;
      }
      input.onQuestion?.(question);
      const controller = new AbortController();
      const onCallerAbort = (): void => controller.abort();
      if (input.signal !== undefined) {
        if (input.signal.aborted) controller.abort();
        else input.signal.addEventListener("abort", onCallerAbort, { once: true });
      }
      let timedOut = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      if (input.timeoutMs !== undefined && input.timeoutMs > 0) {
        timer = setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, input.timeoutMs);
      }
      let result: PromptResult;
      try {
        result = await new Promise<PromptResult>((resolve) => {
          let settled = false;
          let onAbort: (() => void) | undefined;
          const finish = (value: PromptResult): void => {
            if (settled) return;
            settled = true;
            if (onAbort !== undefined) controller.signal.removeEventListener("abort", onAbort);
            current = undefined;
            resolve(value);
          };
          onAbort = () => finish({ kind: "stopped" });
          if (controller.signal.aborted) {
            finish({ kind: "stopped" });
            return;
          }
          controller.signal.addEventListener("abort", onAbort, { once: true });
          current = {
            question: qkey,
            resolve: (text) => {
              finish({ kind: "answer", text });
              // Close the terminal prompt; its eventual undefined is ignored.
              controller.abort();
            },
          };
          let prompt: Promise<string | undefined>;
          try {
            prompt = input.ask(question, undefined, controller.signal);
          } catch {
            // A prompt that throws synchronously is unanswered; the run continues.
            finish({ kind: "stopped" });
            return;
          }
          prompt.then(
            (text) => finish(text === undefined ? { kind: "stopped" } : { kind: "answer", text }),
            () => finish({ kind: "stopped" }),
          );
        });
      } finally {
        if (timer !== undefined) clearTimeout(timer);
        input.signal?.removeEventListener("abort", onCallerAbort);
      }
      if (result.kind === "stopped") {
        stopped = true;
        if (timedOut) input.onTimeout?.(question);
        out.push({ step: input.step, question, status: "unanswered", at: at() });
        continue;
      }
      settle(question, result.text);
    }
  } finally {
    current = undefined;
    unsubscribe?.();
  }
  return out;
}

/** Maps stale `pending` records to `unanswered`, keeping order, fields and other statuses. */
export function normalizePendingClarifications(records: readonly Clarification[]): Clarification[] {
  return records.map((record) =>
    record.status === "pending"
      ? { step: record.step, question: record.question, status: "unanswered", at: record.at }
      : record,
  );
}

/** Merge new records by step+question, keeping the original order. */
export function upsertClarifications(
  existing: readonly Clarification[],
  incoming: readonly Clarification[],
): Clarification[] {
  const map = new Map(existing.map((c) => [key(c.step, c.question), c]));
  for (const record of incoming) map.set(key(record.step, record.question), record);
  return [...map.values()];
}

/**
 * Incoming `unanswered` records keep an existing `answered` or `skipped` record for the same
 * step and question; every other incoming record wins.
 */
export function keepSettledClarifications(
  existing: readonly Clarification[],
  incoming: readonly Clarification[],
): Clarification[] {
  const settled = new Map(
    existing
      .filter((record) => record.status === "answered" || record.status === "skipped")
      .map((record) => [key(record.step, record.question), record]),
  );
  return incoming.map((record) =>
    record.status === "unanswered"
      ? (settled.get(key(record.step, record.question)) ?? record)
      : record,
  );
}

const answerLine = (record: Clarification): string => {
  switch (record.status) {
    case "answered":
      return record.answer ?? "";
    case "skipped":
      return "_(skipped)_";
    case "pending":
      return "_(awaiting answer)_";
    case "unanswered":
      return "_(not answered yet)_";
    default: {
      const unhandled: never = record.status;
      throw new Error(`unhandled clarification status: ${String(unhandled)}`);
    }
  }
};

/** The marked block written into the change's `questions.md`. */
export function renderQuestions(records: readonly Clarification[]): string {
  const lines = [START, "## Clarifications", ""];
  for (const record of records) {
    lines.push(`### ${record.step}: ${record.question.replace(/\s+/g, " ").trim()}`, "");
    lines.push(`**Answer:** ${answerLine(record)}`, "");
  }
  lines.push(END);
  return `${lines.join("\n")}\n`;
}

/** Replaces the marked block, keeping anything the architect wrote in the file. */
export function mergeQuestionsBlock(existing: string, block: string): string {
  const found = findBlock(existing);
  const before = (found ? existing.slice(0, found.start) : existing).trimEnd();
  const after = found ? existing.slice(found.stop).trimStart() : "";
  const parts = [before, block.trimEnd(), after].filter((part) => part !== "");
  return `${parts.join("\n\n")}\n`;
}

/** The checkout holding the change: its draft worktree, or the workspace root. */
export function specDirFor(root: string, draft: string | undefined): string {
  return draft === undefined ? root : join(root, draft);
}

/**
 * Writes the Q&A twice: under `.factory/clarifications/` (gitignored, for resume and reports)
 * and, once the change folder exists, into `openspec/changes/<id>/questions.md`.
 */
export function writeClarifications(input: {
  readonly root: string;
  readonly id: string;
  readonly specDir?: string;
  readonly records: readonly Clarification[];
}): void {
  if (input.records.length === 0) return;
  const block = renderQuestions(input.records);
  const local = join(input.root, ".factory", "clarifications", `${input.id}.md`);
  mkdirSync(dirname(local), { recursive: true });
  writeFileSync(local, `# Clarifications: ${input.id}\n\n${block}`);
  if (input.specDir === undefined) return;
  const change = join(input.specDir, "openspec", "changes", input.id);
  // A done run's spec is archived; answering it must not recreate the change folder.
  if (!existsSync(change)) return;
  const file = join(change, "questions.md");
  const existing = existsSync(file) ? readFileSync(file, "utf8") : "";
  writeFileSync(file, mergeQuestionsBlock(existing, block));
}
