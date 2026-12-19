import { readCommands, removeCommand, reportCommandProblem } from "../events/inbox.ts";
import type { EventType } from "../events/protocol.ts";
import {
  type Clarification,
  now as defaultNow,
  loadRun,
  type RunState,
  saveRun,
  withRunLock,
} from "../state/run.ts";
import { type ExternalAnswerSource, specDirFor, writeClarifications } from "./clarify.ts";
import type { Pipeline } from "./context.ts";

export type AnswerResult = "applied" | "unchanged" | "deferred" | "missing-run";

export interface AnswerOptions {
  /** Re-checked under the run lock; return false to defer to a driver that appeared. */
  readonly whenLocked?: (run: RunState) => boolean;
  /** Called once with the record that was answered, only for `applied`. */
  readonly onApplied?: (record: Clarification) => void;
  readonly now?: () => string;
}

type Locked =
  | { readonly result: "applied"; readonly record: Clarification }
  | { readonly result: "unchanged" | "deferred" | "missing-run" };

function findRecord(
  records: readonly Clarification[],
  command: { readonly answer: string; readonly question?: string },
): Clarification | undefined {
  if (command.question === undefined) {
    // A questionless answer cannot name a record, so it only ever matches the fallback it
    // appended: a re-delivery is a no-op instead of answering another unanswered record.
    return records.find((record) => record.step === "answer" && record.question === "answer");
  }
  // An earlier step may have answered the same question text; settle the pending record first.
  return (
    records.find((record) => record.question === command.question && record.status === "pending") ??
    records.find((record) => record.question === command.question)
  );
}

/**
 * The one state transition for an `answer`: both the driver consuming its inbox and the direct
 * path when no driver owns the run call it. The caller owns the inbox file.
 */
export async function applyAnswerCommand(
  root: string,
  id: string,
  command: { readonly answer: string; readonly question?: string },
  options?: AnswerOptions,
): Promise<AnswerResult> {
  const locked = await withRunLock<Locked>(root, id, (current) => {
    if (current === undefined) return { result: "missing-run" };
    if (options?.whenLocked?.(current) === false) return { result: "deferred" };
    const records = current.clarifications;
    const record = findRecord(records, command);
    if (record?.status === "answered") {
      // A re-delivered answer keeps the recorded text; the rewrite repairs a stale file.
      writeClarifications({
        root,
        id,
        specDir: specDirFor(root, current.draft),
        records,
      });
      return { result: "unchanged" };
    }
    let answered: Clarification;
    if (record === undefined) {
      // A TUI can answer before an ask loop recorded the question: keep the answer anyway.
      answered = {
        step: "answer",
        question: command.question ?? "answer",
        status: "answered",
        answer: command.answer,
        at: (options?.now ?? defaultNow)(),
      };
      records.push(answered);
    } else {
      record.status = "answered";
      record.answer = command.answer;
      record.at = (options?.now ?? defaultNow)();
      answered = record;
    }
    saveRun(root, current);
    // Emit before the rewrite: a failing rewrite must not swallow the durable answer's event.
    options?.onApplied?.(answered);
    writeClarifications({
      root,
      id,
      specDir: specDirFor(root, current.draft),
      records,
    });
    return { result: "applied", record: answered };
  });
  return locked.result;
}

export type InboxAnswerResult = AnswerResult | "error";

export interface InboxAnswerTarget {
  readonly root: string;
  emit(type: EventType, data: unknown): void;
}

/**
 * Applies one inbox `answer` file through the shared transition: emits `question.answered`,
 * reports failures and removes the file once applied or unchanged. Both `consumeCommands` and
 * the live clarify wait use this path.
 */
export async function applyInboxAnswer(
  target: InboxAnswerTarget,
  id: string,
  file: string,
  command: { readonly answer: string; readonly question?: string },
  options?: AnswerOptions,
): Promise<InboxAnswerResult> {
  try {
    const result = await applyAnswerCommand(target.root, id, command, {
      ...(options?.whenLocked === undefined ? {} : { whenLocked: options.whenLocked }),
      ...(options?.now === undefined ? {} : { now: options.now }),
      onApplied: (record) => {
        target.emit("question.answered", {
          step: record.step,
          question: record.question,
          status: "answered",
          answer: record.answer ?? command.answer,
        });
        options?.onApplied?.(record);
      },
    });
    switch (result) {
      case "missing-run":
        reportCommandProblem(target, `${file}: no run state for ${id}`);
        return result;
      case "deferred":
        return result;
      case "applied":
      case "unchanged":
        removeCommand(file);
        return result;
      default: {
        const unhandled: never = result;
        throw new Error(`unhandled answer result: ${String(unhandled)}`);
      }
    }
  } catch (err: unknown) {
    reportCommandProblem(target, `${file}: ${err instanceof Error ? err.message : String(err)}`);
    return "error";
  }
}

const INBOX_POLL_MS = 250;

/**
 * Polls `.factory/commands/<id>/` while a clarify round waits. Only answers naming a pending
 * question of this round are applied; every other command or file is left for `consumeCommands`.
 */
export function inboxAnswerSource(input: {
  readonly target: Pick<Pipeline, "root" | "emit">;
  readonly id: string;
  readonly step: string;
  readonly questions: readonly string[];
  readonly pollMs?: number;
}): ExternalAnswerSource {
  const { target, id, step } = input;
  const round = new Set(input.questions);
  const pollMs = input.pollMs ?? INBOX_POLL_MS;
  return {
    existing: (question) => {
      const run = loadRun(target.root, id);
      const record = run?.clarifications.find(
        (entry) =>
          entry.step === step && entry.question === question && entry.status === "answered",
      );
      return record?.answer;
    },
    subscribe: (onAnswer) => {
      let stopped = false;
      let polling = false;
      const notified = new Set<string>();
      // A file that failed once stays for consumeCommands; retrying it every tick only repeats the error.
      const failed = new Set<string>();
      const notify = (question: string, answer: string): void => {
        if (notified.has(question)) return;
        notified.add(question);
        onAnswer(question, answer);
      };
      // An answer applied to run state without the inbox (a direct `Factory.answer` path) still
      // closes the prompt.
      const notifyFromRunState = (): void => {
        const run = loadRun(target.root, id);
        for (const question of input.questions) {
          if (notified.has(question)) continue;
          const record = run?.clarifications.find(
            (entry) =>
              entry.step === step && entry.question === question && entry.status === "answered",
          );
          if (record?.answer !== undefined) notify(question, record.answer);
        }
      };
      const poll = async (): Promise<void> => {
        if (polling || stopped) return;
        polling = true;
        try {
          notifyFromRunState();
          for (const entry of readCommands(target.root, id)) {
            if (stopped) return;
            if (failed.has(entry.file)) continue;
            const command = entry.command;
            if (entry.error !== undefined || command === undefined) continue;
            if (command.command !== "answer" || command.runId !== id) continue;
            const question = command.question;
            if (question === undefined || !round.has(question)) continue;
            const result = await applyInboxAnswer(
              target,
              id,
              entry.file,
              { answer: command.answer, question },
              {
                whenLocked: (run) =>
                  run.clarifications.some(
                    (record) =>
                      record.step === step &&
                      record.question === question &&
                      record.status === "pending",
                  ),
              },
            );
            if (result === "error" || result === "missing-run") {
              failed.add(entry.file);
            }
            if (result === "applied" || result === "unchanged") {
              const stored = loadRun(target.root, id)?.clarifications.find(
                (record) => record.step === step && record.question === question,
              );
              notify(question, stored?.answer ?? command.answer);
            }
          }
          notifyFromRunState();
        } finally {
          polling = false;
        }
      };
      const tick = (): void => {
        poll().catch((err: unknown) => {
          reportCommandProblem(
            target,
            `.factory/commands/${id}/: ${err instanceof Error ? err.message : String(err)}`,
          );
        });
      };
      const timer = setInterval(() => {
        if (!stopped) tick();
      }, pollMs);
      tick();
      return () => {
        stopped = true;
        clearInterval(timer);
      };
    },
  };
}
