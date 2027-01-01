import { existsSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import type { Approval } from "./approval/approval.ts";
import {
  accountUsage,
  type BudgetConfig,
  type RunBudgetStatus,
  runBudgetStatus,
} from "./budget/accounting.ts";
import {
  BudgetExceededError,
  budgetAmount,
  type OneOffBudget,
  resolveCaps,
} from "./budget/enforce.ts";
import { findWorkspaceRoot, loadConfig } from "./config/load.ts";
import type { FactoryConfig } from "./config/schema.ts";
import { PreconditionError, UsageError } from "./errors.ts";
import {
  readCommands,
  removeCommand,
  setCommandErrorReporter,
  writeCommand,
} from "./events/inbox.ts";
import { assertRunId, Command, type RunEvent } from "./events/protocol.ts";
import { readEventLines, type SkipReason } from "./events/reader.ts";
import { openStandaloneEvents } from "./events/standalone.ts";
import { tailEvents } from "./events/tailer.ts";
import { type ForgeState, loadForgeState } from "./forge/state.ts";
import { LOCK_FILE } from "./lock/lock.ts";
import { pruneLogs } from "./logs/log.ts";
import { applyAnswerCommand } from "./pipeline/answer.ts";
import { approve as approvePipeline } from "./pipeline/approve.ts";
import type { Ask } from "./pipeline/clarify.ts";
import { interruptMessage, Pipeline } from "./pipeline/context.ts";
import { design, intake } from "./pipeline/design.ts";
import { drive } from "./pipeline/drive.ts";
import { pauseForBudget } from "./pipeline/finish.ts";
import type { Verbosity } from "./pipeline/progress.ts";
import { assertRuntimeCapabilities } from "./runtime/capabilities.ts";
import { createRuntime } from "./runtime/registry.ts";
import type { AgentRuntime } from "./runtime/types.ts";
import { retryTask } from "./scheduler/scheduler.ts";
import type { ActiveLock } from "./state/active.ts";
import {
  driverAlive,
  readActive,
  readQueue,
  releaseActive,
  releaseDriver,
  removeFromQueue,
} from "./state/active.ts";
import { factoryDir, readOrCorrupt } from "./state/files.ts";
import {
  listRuns as listRunStates,
  loadRun,
  type Phase,
  type RunScan,
  type RunState,
  scanRuns,
  updateRun,
} from "./state/run.ts";
import { effectivePrices } from "./usage/pricing.ts";
import { summarizeUsage, summarizeWorkspaceUsage } from "./usage/usage.ts";

/**
 * `Factory.open` is the library command API: the CLI's `status`, `listRuns` and `events` read
 * paths without the CLI, and the write commands over the same modules the CLI uses. Reads
 * never take a lock, write run state or append an event; write commands compose `intake`,
 * `design`, `approve` and `drive` and never start a daemon or listener.
 */

export interface FactoryOptions {
  readonly cwd?: string;
  readonly out?: (line: string) => void;
  readonly err?: (line: string) => void;
  /** When omitted, `Factory` owns SIGINT/SIGTERM for the duration of one write command. */
  readonly signal?: AbortSignal;
  readonly runtime?: (root: string, config: FactoryConfig, changeId: string) => AgentRuntime;
  readonly ask?: Ask;
  readonly verbosity?: Verbosity;
  /** Test seam. */
  readonly heartbeatMs?: number;
  /** Test seam. */
  readonly now?: () => number;
}

export interface StatusForgeRepo {
  readonly repo: string;
  readonly number: number;
  readonly state: "open" | "merged" | "closed";
  readonly url: string;
}

export interface StatusForge {
  readonly provider: string;
  readonly repos: readonly StatusForgeRepo[];
}

/** Stored forge state whose run record is gone (landed or cleaned up). */
export interface StatusPublished extends StatusForge {
  readonly id: string;
}

export interface StatusDocument {
  readonly active: ActiveLock | null;
  readonly driverAlive: boolean;
  readonly queue: string[];
  readonly workspaceUsage?: ReturnType<typeof summarizeWorkspaceUsage>;
  readonly runs: (RunState & {
    usage: ReturnType<typeof summarizeUsage>;
    /** Budget figures; always set by `Factory.status`. */
    budget?: RunBudgetStatus;
    /** Stored pull request state from `.factory/forge/<id>.json`; absent when never published. */
    forge?: StatusForge;
  })[];
  readonly corrupt: { file?: string; id?: string; error: string }[];
  /** Forge state for changes without a run record; omitted when empty. */
  readonly published?: readonly StatusPublished[];
}

export interface EventQuery {
  readonly fromSeq?: number;
  readonly follow?: boolean;
  readonly signal?: AbortSignal;
}

export interface EventLogLine {
  /** The stored JSONL line, byte-exact (no trailing newline). */
  readonly line: string;
  /** Parsed, when the line validates and names a known type. */
  readonly event?: RunEvent;
  /**
   * Why a line appended while following is not an event. The stored prefix's unusable lines are
   * reported by `readEventLines` instead, so they carry no reason here.
   */
  readonly reason?: SkipReason;
}

/** Options for `Factory.run`; `clarify: false` records questions instead of asking them. */
export interface RunCommandOptions {
  readonly clarify?: boolean;
  /** Force the run's `rewords` mode on; absent keeps `workflow.rewords`. */
  readonly rewords?: boolean;
  /** One-off change cost cap, recorded in run state so resume keeps it. */
  readonly maxCost?: number;
}

export interface ResumeCommandOptions {
  readonly rewords?: boolean;
  /** Lift one change-level cap for this run only. */
  readonly raiseBudget?: "tokens" | "cost";
}

/** What a write command reports; the exit code stays a CLI concern. */
export interface RunOutcome {
  readonly id: string;
  readonly phase: Phase;
  readonly detail?: string;
}

export interface Factory {
  // reads
  status(changeId?: string): Promise<StatusDocument>;
  listRuns(): Promise<RunState[]>;
  events(runId: string, query?: EventQuery): AsyncIterable<EventLogLine>;
  // writes
  run(request: string, options?: RunCommandOptions): Promise<RunOutcome>;
  resume(changeId: string, options?: ResumeCommandOptions): Promise<RunOutcome>;
  approve(changeId: string, options?: { continue?: boolean }): Promise<Approval>;
  retry(
    changeId: string,
    taskId: string,
    amend?: { addTouches?: readonly string[]; answer?: string },
  ): Promise<void>;
  abort(changeId: string): Promise<void>;
  setRewords(changeId: string, enabled: boolean): Promise<void>;
  answer(changeId: string, answer: string, question?: string): Promise<void>;
  pause(changeId: string): Promise<void>;
}

const noop = (): void => {};

const stderr = (line: string): void => {
  process.stderr.write(`${line}\n`);
};

function requireRun(root: string, id: string): RunState {
  assertRunId(id);
  const run = loadRun(root, id);
  if (run === undefined) throw new PreconditionError(`no change ${id} in this workspace`);
  return run;
}

interface ExceededCap {
  readonly limit: "tokens" | "cost";
  readonly spent: number;
  readonly cap: number;
}

function exceededChangeCaps(
  spend: { readonly tokens: number; readonly cost: number },
  caps: { readonly maxTokens?: number; readonly maxCost?: number } | undefined,
): ExceededCap[] {
  const exceeded: ExceededCap[] = [];
  if (caps?.maxCost !== undefined && spend.cost > caps.maxCost)
    exceeded.push({ limit: "cost", spent: spend.cost, cap: caps.maxCost });
  if (caps?.maxTokens !== undefined && spend.tokens > caps.maxTokens)
    exceeded.push({ limit: "tokens", spent: spend.tokens, cap: caps.maxTokens });
  return exceeded;
}

interface ExceededTaskCap extends ExceededCap {
  readonly task: string;
}

function exceededTaskCaps(
  byTask: Readonly<Record<string, { readonly tokens: number; readonly cost: number }>>,
  tasks: readonly { readonly id: string; readonly status: string }[],
  caps: { readonly maxTokens?: number; readonly maxCost?: number } | undefined,
): ExceededTaskCap | undefined {
  if (caps === undefined) return undefined;
  for (const task of tasks) {
    if (task.status !== "failed") continue;
    const spend = byTask[task.id];
    if (spend === undefined) continue;
    const [first] = exceededChangeCaps(spend, caps);
    if (first !== undefined) return { ...first, task: task.id };
  }
  return undefined;
}

function budgetPauseMessage(id: string, exceeded: ExceededCap, oneOffCost: boolean): string {
  const key = exceeded.limit === "cost" ? "maxCost" : "maxTokens";
  const cap = oneOffCost ? "its one-off --max-cost cap" : `tokens.budgets.change.${key}`;
  return `change ${id} is over ${cap} (${budgetAmount(exceeded.limit, exceeded.spent)} > ${budgetAmount(exceeded.limit, exceeded.cap)}); run \`loomwright resume ${id} --raise-budget ${exceeded.limit}\` to lift it for this run`;
}

function taskCapPauseMessage(id: string, exceeded: ExceededTaskCap): string {
  const key = exceeded.limit === "cost" ? "maxCost" : "maxTokens";
  return `task ${exceeded.task} of change ${id} is over \`tokens.budgets.task.${key}\` (${budgetAmount(exceeded.limit, exceeded.spent)} > ${budgetAmount(exceeded.limit, exceeded.cap)}); raise it in factory.config.jsonc, then run \`loomwright retry ${id} --task ${exceeded.task}\` and \`loomwright resume ${id}\``;
}

export function report(out: (line: string) => void, outcome: RunOutcome): void {
  out(`${outcome.id}: ${outcome.phase}${outcome.detail ? ` — ${outcome.detail}` : ""}`);
  if (outcome.phase === "done") {
    out(`review the diff first: \`loomwright diff ${outcome.id}\``);
    out(
      `next: \`loomwright land ${outcome.id}\` merges the finished change into its base branches`,
    );
  }
}

/** Worktrees a change kept (`status`/`abort` show them; the CLI owns the same list). */
function worktreesOf(root: string, id: string): string[] {
  const dir = factoryDir(root, "worktrees", id);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((repo) => repo !== ".opencode")
    .flatMap((repo) =>
      readdirSync(join(dir, repo)).map((task) => `.factory/worktrees/${id}/${repo}/${task}`),
    );
}

function statusForge(state: ForgeState): StatusForge {
  return {
    provider: state.provider,
    repos: Object.entries(state.repos).map(([repo, pr]) => ({
      repo,
      number: pr.number,
      state: pr.state,
      url: pr.url,
    })),
  };
}

interface PipelineCommandOptions {
  readonly clarify?: boolean;
  readonly oneOffBudget?: OneOffBudget;
}

/**
 * One write command: prune logs, build the runtime, wire the signal and always close both.
 * A caller-supplied `signal` is honoured as-is; only then does `Factory` install nothing,
 * because a library must not hijack its host's process handlers.
 */
async function withPipeline<T>(
  root: string,
  config: FactoryConfig,
  options: FactoryOptions,
  changeId: string,
  work: (p: Pipeline) => Promise<T>,
  commandOptions: PipelineCommandOptions = {},
): Promise<T> {
  const out = options.out ?? noop;
  const err = options.err ?? stderr;
  pruneLogs(root, config.logs.retentionDays);
  const makeRuntime =
    options.runtime ??
    ((r: string, c: FactoryConfig, id: string): AgentRuntime =>
      createRuntime({
        root: r,
        config: c,
        changeId: id,
        turnTimeoutMs: c.runtime.turnTimeoutMinutes * 60_000,
        ...(options.ask === undefined ? {} : { ask: options.ask }),
      }));
  const runtime = makeRuntime(root, config, changeId);
  try {
    assertRuntimeCapabilities(runtime, config);
  } catch (err: unknown) {
    try {
      await runtime.close();
    } catch {
      // Keep the capability refusal; a close failure must not hide why the run did not start.
    }
    throw err;
  }
  const ownSignal = options.signal === undefined;
  const controller = new AbortController();
  const signal = options.signal ?? controller.signal;
  const p = new Pipeline(root, config, {
    runtime,
    out,
    signal,
    ...(options.verbosity === undefined ? {} : { verbosity: options.verbosity }),
    ...(options.ask === undefined ? {} : { ask: options.ask }),
    ...(options.heartbeatMs === undefined ? {} : { heartbeatMs: options.heartbeatMs }),
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(commandOptions.clarify === undefined ? {} : { clarify: commandOptions.clarify }),
    ...(commandOptions.oneOffBudget === undefined
      ? {}
      : { oneOffBudget: commandOptions.oneOffBudget }),
  });
  const onSignal = (): void => {
    err(interruptMessage(p));
    controller.abort();
  };
  if (ownSignal) {
    process.once("SIGINT", onSignal);
    process.once("SIGTERM", onSignal);
  }
  setCommandErrorReporter(p, err);
  try {
    return await work(p);
  } finally {
    p.progress.stop();
    if (ownSignal) {
      process.off("SIGINT", onSignal);
      process.off("SIGTERM", onSignal);
    }
    try {
      await runtime.close();
    } finally {
      // A close that throws must not leave this pid holding the driver lock for the next command.
      const active = readOrCorrupt(() => readActive(root)).value;
      // A second command in this process must not release a change it did not drive.
      const driven = p.runId ?? changeId;
      if (active?.pid === process.pid && active.changeId === driven)
        await releaseDriver(root, driven);
    }
  }
}

/**
 * Removes inbox `answer` files for the question just applied, so a later driver cannot replay an
 * outdated answer. Unreadable or invalid files are left for the driver to report.
 */
function removeStaleAnswers(root: string, runId: string, question: string | undefined): void {
  for (const entry of readCommands(root, runId)) {
    const command = entry.command;
    if (command === undefined || command.command !== "answer") continue;
    if (command.question !== question) continue;
    removeCommand(entry.file);
  }
}

function createFactory(
  root: string,
  config: () => FactoryConfig,
  options: FactoryOptions,
): Factory {
  const out = options.out ?? noop;

  return {
    async status(changeId?: string): Promise<StatusDocument> {
      // Corrupt state files are shown, not fatal: status is how they are found (audit P15).
      const lock = readOrCorrupt(() => readActive(root));
      const queued = readOrCorrupt(() => readQueue(root));
      const active = lock.value;
      const queue = queued.value?.entries.map((entry) => entry.changeId) ?? [];
      const scan: RunScan =
        changeId === undefined
          ? scanRuns(root)
          : { runs: [requireRun(root, changeId)], corrupt: [] };
      const corrupt: StatusDocument["corrupt"][number][] = [];
      if (lock.corrupt !== undefined)
        corrupt.push({ file: lock.corrupt.file, error: lock.corrupt.message });
      if (queued.corrupt !== undefined)
        corrupt.push({ file: queued.corrupt.file, error: queued.corrupt.message });
      for (const entry of scan.corrupt)
        corrupt.push({ id: entry.id, file: entry.error.file, error: entry.error.message });
      let budgetConfig: BudgetConfig | undefined;
      try {
        budgetConfig = config();
      } catch {
        // Status stays readable in an uninitialised workspace or with a broken config.
        budgetConfig = undefined;
      }
      const runIds = new Set(scan.runs.map((run) => run.id));
      const runs = scan.runs.map((run) => {
        const forgeState = readOrCorrupt(() => loadForgeState(root, run.id));
        if (forgeState.corrupt !== undefined)
          corrupt.push({
            id: run.id,
            file: forgeState.corrupt.file,
            error: forgeState.corrupt.message,
          });
        return {
          ...run,
          usage: summarizeUsage(root, run.id),
          budget: runBudgetStatus(root, run.id, budgetConfig, run),
          ...(forgeState.value === undefined ? {} : { forge: statusForge(forgeState.value) }),
        };
      });
      const published: StatusPublished[] = [];
      const forgeDir = factoryDir(root, "forge");
      if (existsSync(forgeDir)) {
        for (const file of readdirSync(forgeDir)
          .filter((name) => name.endsWith(".json"))
          .sort()) {
          const id = file.slice(0, -".json".length);
          if (runIds.has(id)) continue;
          const forgeState = readOrCorrupt(() => loadForgeState(root, id));
          if (forgeState.corrupt !== undefined) {
            corrupt.push({
              id,
              file: forgeState.corrupt.file,
              error: forgeState.corrupt.message,
            });
            continue;
          }
          if (forgeState.value === undefined) continue;
          const forge = statusForge(forgeState.value);
          published.push({ id, provider: forge.provider, repos: forge.repos });
        }
      }
      return {
        active: active ?? null,
        driverAlive: active === undefined ? false : driverAlive(active),
        queue,
        ...(changeId === undefined ? { workspaceUsage: summarizeWorkspaceUsage(root) } : {}),
        runs,
        corrupt,
        ...(published.length > 0 ? { published } : {}),
      };
    },

    async listRuns(): Promise<RunState[]> {
      return listRunStates(root);
    },

    async *events(runId: string, query: EventQuery = {}): AsyncIterable<EventLogLine> {
      assertRunId(runId);
      const fromSeq = query.fromSeq ?? 1;
      const stored = readEventLines(root, runId);
      for (const line of stored.lines) {
        if (line.seq !== undefined && line.seq < fromSeq) continue;
        yield line.event === undefined
          ? { line: line.text }
          : { line: line.text, event: line.event };
      }
      if (query.follow !== true) return;
      let lastSeq = fromSeq - 1;
      for (const line of stored.lines) {
        if (line.seq !== undefined && line.seq > lastSeq) lastSeq = line.seq;
      }
      const signal = query.signal;
      const tail = tailEvents(root, runId, {
        fromSeq: lastSeq + 1,
        ...(signal === undefined ? {} : { signal }),
      });
      // The tail re-reads from byte 0, and it cannot drop an unsequenced stored line by seq, so
      // the prefix's unusable lines are counted and skipped; the reader already reported them.
      let prefixUnsequenced = stored.lines.filter((line) => line.seq === undefined).length;
      for await (const item of tail) {
        // Gaps are not stored events; the CLI renders them from the stream it chooses.
        if (item.kind === "gap") continue;
        if (item.kind === "raw") {
          if (item.seq === undefined && prefixUnsequenced > 0) {
            prefixUnsequenced -= 1;
            continue;
          }
          yield { line: item.text, reason: item.reason };
          continue;
        }
        yield { line: item.text, event: item.event };
      }
    },

    async run(request: string, commandOptions?: RunCommandOptions): Promise<RunOutcome> {
      const maxCost = commandOptions?.maxCost;
      if (maxCost !== undefined && (!Number.isFinite(maxCost) || maxCost <= 0))
        throw new UsageError("run: --max-cost must be a positive number");
      return withPipeline(
        root,
        config(),
        options,
        "intake",
        async (p) => {
          const id = await intake(p, request);
          if (p.deps.signal.aborted) return { id, phase: p.run(id).phase, detail: "interrupted" };
          await p.update(id, (d) => {
            d.rewords = commandOptions?.rewords ?? p.config.workflow.rewords;
            if (maxCost !== undefined) {
              const existing = d.budgetOverride;
              d.budgetOverride = {
                maxCost,
                raiseTokens: existing?.raiseTokens ?? false,
                raiseCost: existing?.raiseCost ?? false,
              };
            }
          });
          const budgetPause = await p.pauseIfOverBudget(id);
          if (budgetPause !== undefined) {
            const outcome: RunOutcome = { id, phase: "paused", detail: budgetPause };
            report(out, outcome);
            return outcome;
          }
          let result: { ok: boolean; issues: string[] };
          try {
            result = await design(p, id);
          } catch (err: unknown) {
            if (!(err instanceof BudgetExceededError)) throw err;
            const { detail } = await pauseForBudget(p, id, err.exceeded);
            const outcome: RunOutcome = { id, phase: "paused", detail };
            report(out, outcome);
            return outcome;
          }
          if (p.deps.signal.aborted) return { id, phase: p.run(id).phase, detail: "interrupted" };
          const run = p.run(id);
          if (run.clarifications.length > 0) {
            const questions = join(
              run.draft === undefined ? p.root : join(p.root, run.draft),
              "openspec",
              "changes",
              id,
              "questions.md",
            );
            if (existsSync(questions)) out(`questions: ${relative(p.root, questions)}`);
          }
          if (!result.ok) {
            out(`${id}: the spec does not validate yet:`);
            for (const issue of result.issues) out(`  - ${issue}`);
            out(
              `fix openspec/changes/${id}/ and run \`loomwright approve ${id}\`, or \`loomwright resume ${id}\` to let the architect repair it`,
            );
            return { id, phase: "paused", detail: result.issues.join("\n") };
          }
          out(
            `${id}: awaiting approval — review openspec/changes/${id}/ then run \`loomwright approve ${id}\``,
          );
          return { id, phase: "awaiting-approval" };
        },
        {
          clarify: commandOptions?.clarify ?? true,
          ...(maxCost === undefined ? {} : { oneOffBudget: { maxCost } }),
        },
      );
    },

    async resume(changeId: string, commandOptions?: ResumeCommandOptions): Promise<RunOutcome> {
      const { runId } = Command.parse({ command: "resume", runId: changeId });
      const run = requireRun(root, runId);
      const raise = commandOptions?.raiseBudget;
      const cfg = config();
      const caps = resolveCaps(cfg, run);
      if (run.pausedReason === "budget") {
        const accounting = accountUsage(root, runId, effectivePrices(cfg.tokens.prices));
        const exceeded = exceededChangeCaps(accounting.change, caps.change);
        const blocking =
          raise === undefined ? exceeded : exceeded.filter((entry) => entry.limit !== raise);
        const first = blocking[0];
        const oneOffCost =
          first?.limit === "cost" &&
          run.budgetOverride?.maxCost !== undefined &&
          !run.budgetOverride.raiseCost;
        if (first !== undefined)
          throw new PreconditionError(budgetPauseMessage(runId, first, oneOffCost));
        const taskCap = exceededTaskCaps(accounting.byTask, run.tasks, caps.task);
        if (taskCap !== undefined) throw new PreconditionError(taskCapPauseMessage(runId, taskCap));
      }
      const effective = caps.change;
      const previousCap =
        raise === undefined
          ? 0
          : raise === "cost"
            ? (effective?.maxCost ?? 0)
            : (effective?.maxTokens ?? 0);
      return withPipeline(root, config(), options, runId, async (p) => {
        if (commandOptions?.rewords === true) {
          await p.update(runId, (d) => {
            d.rewords = true;
          });
        }
        if (raise !== undefined) {
          await p.update(runId, (d) => {
            const existing = d.budgetOverride;
            d.budgetOverride = {
              ...(existing?.maxCost === undefined ? {} : { maxCost: existing.maxCost }),
              raiseTokens: (existing?.raiseTokens ?? false) || raise === "tokens",
              raiseCost: (existing?.raiseCost ?? false) || raise === "cost",
            };
          });
          p.bindRun(runId);
          // A logless run still opens with the phase it resumes at before `budget.raised`.
          if (p.events.lastSeq === 0) p.emit("run.started", { phase: p.run(runId).phase });
          p.emit("budget.raised", { limit: raise, previousCap: previousCap ?? 0 });
        }
        const outcome = await drive(p, runId);
        report(out, outcome);
        return outcome;
      });
    },

    async approve(changeId: string, commandOptions?: { continue?: boolean }): Promise<Approval> {
      const { runId } = Command.parse({ command: "approve", runId: changeId });
      return withPipeline(root, config(), options, runId, async (p) => {
        const approval = await approvePipeline(p, runId);
        if (commandOptions?.continue === false) return approval;
        report(out, await drive(p, runId));
        return approval;
      });
    },

    async retry(
      changeId: string,
      taskId: string,
      amend?: { addTouches?: readonly string[]; answer?: string },
    ): Promise<void> {
      const { runId } = Command.parse({ command: "retry", runId: changeId, task: taskId });
      const run = requireRun(root, runId);
      if (["intake", "design", "awaiting-approval"].includes(run.phase) || run.tasks.length === 0) {
        throw new PreconditionError(`retry: ${runId} is not approved yet`, [
          `until \`loomwright approve ${runId}\` the task plan is openspec/changes/${runId}/tasks.md; edit it there`,
          "after approval the run state's tasks are the plan (use retry --add-touch / --answer)",
        ]);
      }
      const task = run.tasks.find((t) => t.id === taskId);
      if (task === undefined) throw new UsageError(`retry: ${runId} has no task ${taskId}`);
      if (task.status !== "failed")
        throw new PreconditionError(`task ${task.id} is ${task.status}, not failed`);
      let added: string[] = [];
      const next = await updateRun(root, runId, (draft) => {
        added = retryTask(draft, task.id, amend);
      });
      if (added.length > 0 || amend?.answer !== undefined) {
        const events = openStandaloneEvents(root, runId, run.phase);
        try {
          events.emit("task.amended", {
            task: { id: task.id, repo: task.repo, title: task.title },
            touches: added,
            ...(amend?.answer === undefined ? {} : { answer: amend.answer }),
          });
        } finally {
          events.close();
        }
      }
      const revived = next.tasks.filter((t) => t.status === "pending").map((t) => t.id);
      out(`requeued ${task.id} with a fresh retry budget (pending: ${revived.join(", ")})`);
      if (added.length > 0) out(`added touches to ${task.id}: ${added.join(", ")}`);
      if (amend?.answer !== undefined) out(`recorded an operator answer for ${task.id}`);
      out(`continue with \`loomwright resume ${runId}\``);
    },

    async setRewords(changeId: string, enabled: boolean): Promise<void> {
      requireRun(root, changeId);
      await updateRun(root, changeId, (draft) => {
        draft.rewords = enabled;
      });
    },

    async abort(changeId: string): Promise<void> {
      const { runId } = Command.parse({ command: "abort", runId: changeId });
      const run = requireRun(root, runId);
      if (run.phase === "done") throw new PreconditionError(`${runId} is already closed`);
      // Read first: a corrupt lock refuses the abort before anything changed.
      const active = readActive(root);
      await updateRun(root, runId, (draft) => {
        draft.abortRequested = true;
        draft.phase = "aborted";
      });
      await removeFromQueue(root, runId);
      // A live driver in another process stops at its next safe point and frees the
      // workspace itself; otherwise nothing is running and the lock goes now.
      const driver =
        active?.changeId === runId &&
        active.pid !== null &&
        active.pid !== process.pid &&
        driverAlive(active)
          ? active.pid
          : undefined;
      if (driver === undefined) await releaseActive(root, runId);
      out(
        driver === undefined
          ? `aborted ${runId}`
          : `aborted ${runId}; pid ${driver} stops at its next safe point and frees the workspace`,
      );
      const branches = Object.entries(run.branches).map(([repo, b]) => `${repo}: ${b.branch}`);
      if (branches.length > 0) out(`kept branches: ${branches.join(", ")}`);
      const worktrees = worktreesOf(root, runId);
      if (worktrees.length > 0) out(`kept worktrees: ${worktrees.join(", ")}`);
    },

    async answer(changeId: string, answer: string, question?: string): Promise<void> {
      const command = Command.parse({
        command: "answer",
        runId: changeId,
        answer,
        ...(question === undefined ? {} : { question }),
      });
      if (command.command !== "answer")
        throw new Error(`not an answer command: ${command.command}`);
      const runId = command.runId;
      // Sweep before the liveness check: a driver that starts during the lock wait or a later
      // run consuming the inbox must never see an outdated answer for this question.
      removeStaleAnswers(root, runId, command.question);
      const live = (): boolean => {
        const active = readOrCorrupt(() => readActive(root)).value;
        return active !== undefined && active.changeId === runId && driverAlive(active);
      };
      if (live()) {
        removeStaleAnswers(root, runId, command.question);
        writeCommand(root, command);
        return;
      }
      let phase: Phase | undefined;
      const result = await applyAnswerCommand(
        root,
        runId,
        {
          answer: command.answer,
          ...(command.question === undefined ? {} : { question: command.question }),
        },
        {
          whenLocked: (run) => {
            phase = run.phase;
            return !live();
          },
          onApplied: (record) => {
            if (phase === undefined) throw new Error(`no phase for ${runId}`);
            const events = openStandaloneEvents(root, runId, phase);
            try {
              events.emit("question.answered", {
                step: record.step,
                question: record.question,
                status: "answered",
                answer: record.answer ?? command.answer,
              });
            } finally {
              events.close();
            }
          },
        },
      );
      switch (result) {
        case "applied":
        case "unchanged":
          removeStaleAnswers(root, runId, command.question);
          return;
        case "deferred":
          // A driver appeared while we waited for the lock: drop an older answer for the same
          // question so the driver cannot apply it before the fresh one.
          removeStaleAnswers(root, runId, command.question);
          writeCommand(root, command);
          return;
        case "missing-run":
          // The run does not exist: keep the inbox write so a later `run` can consume it.
          writeCommand(root, command);
          return;
        default: {
          const unhandled: never = result;
          throw new Error(`unhandled answer result: ${String(unhandled)}`);
        }
      }
    },

    async pause(changeId: string): Promise<void> {
      writeCommand(root, { command: "pause", runId: changeId });
    },
  };
}

async function workspaceRoot(
  workspace: string | undefined,
  cwd: string | undefined,
): Promise<string> {
  const root = workspace === undefined ? await findWorkspaceRoot(cwd ?? process.cwd()) : workspace;
  if (root === undefined) throw new PreconditionError("not inside a git repository");
  return root;
}

/** The install marker and config only `run`, `resume` and `approve` need. */
function installConfig(root: string): FactoryConfig {
  if (!existsSync(join(root, LOCK_FILE)))
    throw new PreconditionError("loomwright is not installed here", ["run `loomwright init`"]);
  return loadConfig(root).config;
}

export async function open(workspace?: string, options: FactoryOptions = {}): Promise<Factory> {
  const root = await workspaceRoot(workspace, options.cwd);
  const config = (): FactoryConfig => installConfig(root);
  // `open` rejects before init and on a broken config, as it always has.
  config();
  return createFactory(root, config, options);
}

/**
 * The read and recovery variant: no install marker and no config, so `status`, `listRuns`,
 * `events`, `abort` and `retry` still work in a git repository that is not initialised or
 * whose config does not parse. The commands that need the config load it on first use.
 */
export async function openReadOnly(
  workspace?: string,
  options: FactoryOptions = {},
): Promise<Factory> {
  const root = await workspaceRoot(workspace, options.cwd);
  return createFactory(root, () => installConfig(root), options);
}
