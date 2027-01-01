import { existsSync, readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import {
  type BudgetConfig,
  type BudgetFigures,
  type RunBudgetStatus,
  runBudgetStatus,
} from "@loomwright/core/budget/accounting";
import { findWorkspaceRoot, loadConfig } from "@loomwright/core/config/load";
import { PreconditionError, UsageError } from "@loomwright/core/errors";
import { eventLogPath, lastCompleteSeq } from "@loomwright/core/events/jsonl";
import { ExitCode } from "@loomwright/core/exit-codes";
import { type ForgeState, loadForgeState } from "@loomwright/core/forge/state";
import { CHANGE_ID } from "@loomwright/core/git/repo";
import { type ActiveLock, driverAlive, readActive, readQueue } from "@loomwright/core/state/active";
import { type CorruptStateError, factoryDir, readOrCorrupt } from "@loomwright/core/state/files";
import { loadRun, type RunState, scanRuns, type TaskState } from "@loomwright/core/state/run";
import {
  formatTokens,
  summarizeUsage,
  summarizeWorkspaceUsage,
  totalTokens,
  usageLine,
} from "@loomwright/core/usage/usage";
import { type Command, type CommandOptions, type Io, parseCommandArgs } from "../command.ts";
import { openReadOnlyFactory } from "./pipeline-commands.ts";
import { budgetText } from "./usage.ts";

async function workspace(io: Io): Promise<string> {
  const root = await findWorkspaceRoot(io.cwd);
  if (root === undefined) throw new PreconditionError("not inside a git repository");
  return root;
}

function changeId(command: string, positionals: readonly string[]): string {
  const id = positionals[0];
  if (id === undefined || positionals.length > 1)
    throw new UsageError(`${command}: expected exactly one <change-id>`);
  if (!CHANGE_ID.test(id)) throw new UsageError(`${command}: invalid change id "${id}"`);
  return id;
}

function requireRun(root: string, id: string): RunState {
  const run = loadRun(root, id);
  if (run === undefined) throw new PreconditionError(`no change ${id} in this workspace`);
  return run;
}

const ICON: Record<TaskState["status"], string> = {
  pending: "·",
  running: "▶",
  merging: "⇢",
  merged: "✓",
  failed: "✗",
  cancelled: "⊘",
};

function taskDetail(run: RunState, task: TaskState): string {
  const merged = (id: string) => run.tasks.find((t) => t.id === id)?.status === "merged";
  switch (task.status) {
    case "merged":
      return `merged ${task.commit?.slice(0, 12) ?? ""}`.trim();
    case "failed":
      return `failed: ${task.lastError ?? "unknown"}`;
    case "cancelled":
      return "cancelled (a dependency failed)";
    case "pending": {
      const waiting = task.deps.filter((d) => !merged(d));
      const base = waiting.length > 0 ? `waiting on ${waiting.join(", ")}` : "ready";
      return task.serial ? `${base} (serial)` : base;
    }
    default:
      return `${task.status} · attempt ${task.failures + 1}`;
  }
}

function worktreesOf(root: string, id: string): string[] {
  const dir = factoryDir(root, "worktrees", id);
  if (!existsSync(dir)) return [];
  // `.opencode` holds the change's agent snapshot, not a worktree.
  return readdirSync(dir)
    .filter((repo) => repo !== ".opencode")
    .flatMap((repo) =>
      readdirSync(join(dir, repo)).map((task) => `.factory/worktrees/${id}/${repo}/${task}`),
    );
}

function loadBudgetConfig(root: string): BudgetConfig | undefined {
  try {
    return loadConfig(root).config;
  } catch {
    // Status stays readable with a broken config; budget caps simply stay unresolved (P15).
    return undefined;
  }
}

function hasCap(figures: BudgetFigures): boolean {
  return figures.cap.maxTokens !== undefined || figures.cap.maxCost !== undefined;
}

interface ForgeScan {
  readonly entries: { readonly id: string; readonly state: ForgeState }[];
  readonly corrupt: { readonly id: string; readonly error: CorruptStateError }[];
}

/** Every `.factory/forge/<id>.json`; unreadable files are listed, never fatal. */
function scanForgeStates(root: string): ForgeScan {
  const dir = factoryDir(root, "forge");
  const entries: { id: string; state: ForgeState }[] = [];
  const corrupt: { id: string; error: CorruptStateError }[] = [];
  if (!existsSync(dir)) return { entries, corrupt };
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".json"))) {
    const id = f.slice(0, -".json".length);
    const loaded = readOrCorrupt(() => loadForgeState(root, id));
    if (loaded.corrupt !== undefined) corrupt.push({ id, error: loaded.corrupt });
    else if (loaded.value !== undefined) entries.push({ id, state: loaded.value });
  }
  return { entries, corrupt };
}

function printForgePrs(io: Io, state: ForgeState): void {
  for (const [repo, pr] of Object.entries(state.repos))
    io.out(`  pr: ${repo} #${pr.number} ${pr.state} ${pr.url}`);
}

function printPublished(io: Io, id: string, state: ForgeState): void {
  io.out(`published ${id}`);
  printForgePrs(io, state);
}

/** One frame of `status`; `--watch` calls this with a collecting `Io`. */
function renderStatus(io: Io, root: string, positionals: readonly string[]): void {
  // Corrupt state files are shown, not fatal: status is how they are found (audit P15).
  const lock = readOrCorrupt(() => readActive(root));
  const active = lock.value;
  const queued = readOrCorrupt(() => readQueue(root));
  const queue = queued.value?.entries.map((e) => e.changeId) ?? [];
  const budgetConfig = loadBudgetConfig(root);
  let runs: RunState[];
  let corrupt: { readonly id: string; readonly error: CorruptStateError }[];
  let published: { readonly id: string; readonly state: ForgeState }[] = [];
  let forgeCorrupt: { readonly id: string; readonly error: CorruptStateError }[] = [];
  if (positionals.length > 0) {
    const id = changeId("status", positionals);
    const run = loadRun(root, id);
    if (run !== undefined) {
      runs = [run];
      corrupt = [];
    } else {
      const forge = readOrCorrupt(() => loadForgeState(root, id));
      if (forge.value !== undefined) {
        runs = [];
        corrupt = [];
        published = [{ id, state: forge.value }];
      } else if (forge.corrupt !== undefined) {
        runs = [];
        corrupt = [];
        forgeCorrupt = [{ id, error: forge.corrupt }];
      } else {
        throw new PreconditionError(`no change ${id} in this workspace`);
      }
    }
  } else {
    const scan = scanRuns(root);
    runs = scan.runs;
    corrupt = scan.corrupt;
    const runIds = new Set(runs.map((run) => run.id));
    const forgeScan = scanForgeStates(root);
    // A run's own corrupt forge file is printed under that run by printRun.
    forgeCorrupt = forgeScan.corrupt.filter((c) => !runIds.has(c.id));
    published = forgeScan.entries.filter((entry) => !runIds.has(entry.id));
  }

  if (positionals.length === 0) {
    io.out(
      lock.corrupt
        ? `active: unreadable: ${lock.corrupt.message}\n  ${lock.corrupt.fix}`
        : active
          ? `active: ${active.changeId}`
          : "active: none",
    );
    io.out(
      queued.corrupt
        ? `queue: unreadable: ${queued.corrupt.message}\n  ${queued.corrupt.fix}`
        : `queue: ${queue.length > 0 ? queue.join(", ") : "empty"}`,
    );
    const workspaceUsage = summarizeWorkspaceUsage(root);
    if (workspaceUsage.sessions > 0)
      io.out(
        `usage: ${usageLine(workspaceUsage.total)} across ${workspaceUsage.changes} change${workspaceUsage.changes === 1 ? "" : "s"}, ${workspaceUsage.sessions} session${workspaceUsage.sessions === 1 ? "" : "s"}`,
      );
    if (
      runs.length === 0 &&
      corrupt.length === 0 &&
      published.length === 0 &&
      forgeCorrupt.length === 0
    )
      io.out('no changes yet (start one with `loomwright run "<request>"`)');
  }
  for (const run of runs) printRun(io, root, run, active, queue.indexOf(run.id), budgetConfig);
  for (const entry of published) printPublished(io, entry.id, entry.state);
  for (const c of corrupt)
    io.out(`change ${c.id} — unreadable: ${c.error.message}\n  ${c.error.fix}`);
  for (const c of forgeCorrupt)
    io.out(`forge ${c.id} — unreadable: ${c.error.message}\n  ${c.error.fix}`);
}

function printRun(
  io: Io,
  root: string,
  run: RunState,
  active: ActiveLock | undefined,
  queuePos: number,
  budgetConfig: BudgetConfig | undefined,
): void {
  const role =
    active?.changeId === run.id
      ? `active, ${driverAlive(active) ? `driven by pid ${active.pid}` : "no process driving it (resume to continue)"}`
      : queuePos >= 0
        ? `queued #${queuePos + 1}`
        : "not active";
  io.out(`change ${run.id} — ${run.phase} (${role}; factory ${run.factoryVersion})`);
  if (run.pausedReason) io.out(`  paused: ${run.pausedReason}`);
  let budget: RunBudgetStatus | undefined;
  try {
    budget = runBudgetStatus(root, run.id, budgetConfig, run);
  } catch {
    // A corrupt usage/run ledger only hides the budget line; the rest of status stays readable.
  }
  if (budget !== undefined) {
    const figures = budget.change;
    if (hasCap(figures) || figures.pausedReason !== null)
      io.out(`  budget: ${budgetText(figures)}`);
  }
  const pending = run.clarifications.filter((c) => c.status === "pending");
  if (pending.length > 0) {
    const steps = [...new Set(pending.map((c) => c.step))];
    io.out(
      `  awaiting answer: ${steps.join(", ")} — ${pending.length} question${pending.length === 1 ? "" : "s"} (loomwright tui (Q))`,
    );
  }
  if (run.specFindings.length > 0) {
    io.out(
      `  spec findings (${run.specFindings.length}): run \`loomwright reword ${run.id}\` or \`loomwright reapprove ${run.id}\``,
    );
    for (const f of run.specFindings)
      io.out(
        `    [${f.severity}] ${f.file ?? ""}${f.line ? `:${f.line}` : ""} ${f.problem.split("\n")[0] ?? ""}`,
      );
  }
  if (run.abortRequested) io.out("  abort requested");
  const branches = Object.entries(run.branches).map(
    ([repo, b]) => `${repo} ${b.branch} @${b.base.slice(0, 12)}`,
  );
  if (branches.length > 0) io.out(`  branches: ${branches.join(" · ")}`);
  const forge = readOrCorrupt(() => loadForgeState(root, run.id));
  if (forge.value !== undefined) printForgePrs(io, forge.value);
  else if (forge.corrupt !== undefined)
    io.out(`forge ${run.id} — unreadable: ${forge.corrupt.message}\n  ${forge.corrupt.fix}`);
  if (run.reviewRound > 0)
    io.out(
      `  review round: ${run.reviewRound}${run.reReview.length > 0 ? ` (${run.reReview.join(", ")} queued for another pass)` : ""}`,
    );
  const merged = run.tasks.filter((t) => t.status === "merged").length;
  if (run.mergeSeq > 0) {
    const lag = run.mergeSeq - run.graphSeq;
    io.out(
      `  graph: covers ${run.graphSeq} of ${run.mergeSeq} merges${lag > 0 ? ` (${lag} pending)` : ""}`,
    );
  }
  if (run.tasks.length > 0) {
    io.out(`  tasks: ${merged}/${run.tasks.length} merged (merge seq ${run.mergeSeq})`);
    const byStep = summarizeUsage(root, run.id).byStep;
    const taskTokens = new Map(Object.entries(byStep).map(([step, u]) => [step, totalTokens(u)]));
    const idWidth = Math.max(...run.tasks.map((t) => t.id.length));
    const repoWidth = Math.max(...run.tasks.map((t) => t.repo.length));
    for (const t of run.tasks) {
      const tokens = taskTokens.get(t.id);
      const taskBudget = budget?.tasks[t.id];
      const budgetPart =
        taskBudget !== undefined && hasCap(taskBudget) ? ` · budget ${budgetText(taskBudget)}` : "";
      io.out(
        `    ${ICON[t.status]} ${t.id.padEnd(idWidth)} ${t.repo.padEnd(repoWidth)} ${t.title} — ${taskDetail(run, t)}${tokens ? ` · ${formatTokens(tokens)} tok` : ""}${budgetPart}`,
      );
      if (t.status !== "merged" && t.lastGateOutput) {
        for (const line of t.lastGateOutput.split("\n").slice(0, 5)) io.out(`        ${line}`);
      }
    }
  }
  // Later phases' results (audit G4).
  const suite = Object.entries(run.fullSuite);
  if (suite.length > 0)
    io.out(
      `  full suite: ${suite.map(([repo, r]) => `${repo} ${r.passed ? "✓" : "✗"}`).join(", ")}`,
    );
  for (const [key, r] of Object.entries(run.contractResults))
    io.out(`  contracts: ${key} ${r.passed ? "✓" : `✗ (${r.summary})`}`);
  if (run.pointerCommit !== undefined)
    io.out(
      `  pointers: ${run.pointerCommit.slice(0, 12)} (provisional${run.pointers.length > 0 ? `; ${run.pointers.join(", ")}` : ""})`,
    );
  const worktrees = worktreesOf(root, run.id);
  if (worktrees.length > 0) io.out(`  worktrees: ${worktrees.join(", ")}`);
  const usage = summarizeUsage(root, run.id);
  if (usage.sessions > 0) {
    io.out(`  usage: ${usageLine(usage.total)} in ${usage.sessions} sessions`);
    const agents = Object.entries(usage.byAgent)
      .sort((a, b) => totalTokens(b[1]) - totalTokens(a[1]))
      .map(([agent, u]) => `${agent} ${formatTokens(totalTokens(u))}`);
    io.out(`    by agent: ${agents.join(", ")}`);
    io.out(
      `    retry overhead: ${formatTokens(totalTokens(usage.retryOverhead))} · wasted re-reads: ${usage.wastedReads}`,
    );
  }
}

/** Reads `key` from an untyped handoff as a list of strings; anything else is empty. */
function handoffList(handoff: unknown, key: string): string[] {
  if (typeof handoff !== "object" || handoff === null) return [];
  const value: unknown = Reflect.get(handoff, key);
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

/** `status <id> --task <n>`: one task, every field, nothing truncated. */
function printTaskDetail(io: Io, root: string, run: RunState, task: TaskState): void {
  const block = (label: string, text: string): void => {
    io.out(`${label}:`);
    for (const line of text.split("\n")) io.out(`  ${line}`);
  };
  const list = (label: string, items: readonly string[]): void => {
    io.out(`${label}: ${items.length === 0 ? "none" : ""}`.trimEnd());
    for (const item of items) io.out(`  - ${item}`);
  };
  let budget: number | undefined;
  try {
    budget = loadConfig(root).config.gates.maxRetries + 1;
  } catch {
    // An unreadable config only costs the "of N" part of the failure count.
  }
  const computed = `.factory/worktrees/${run.id}/${task.repo}/${task.id}`;
  const worktree =
    task.worktree !== undefined
      ? relative(root, task.worktree)
      : existsSync(join(root, computed))
        ? computed
        : undefined;
  const handoff = run.handoffs[task.id];
  io.out(`task ${task.id} — ${task.title}`);
  io.out(`repo: ${task.repo}`);
  io.out(`kind: ${task.kind}`);
  io.out(`status: ${task.status}`);
  io.out(`failures: ${budget === undefined ? task.failures : `${task.failures} of ${budget}`}`);
  if (task.lastError !== undefined) block("last error", task.lastError);
  if (task.lastGateOutput) block("last gate output", task.lastGateOutput);
  list("risks", handoffList(handoff, "risks"));
  list("open questions", handoffList(handoff, "openQuestions"));
  list("touches", task.touches);
  list("deps", task.deps);
  if (worktree !== undefined) io.out(`worktree: ${worktree}`);
  if (task.branch !== undefined) io.out(`branch: ${task.branch}`);
  if (task.base !== undefined) io.out(`base: ${task.base}`);
  list("answers", task.answers);
  list(
    "history",
    task.history
      .slice(-5)
      .map((h) => `${h.at} ${h.event}${h.detail === undefined ? "" : ` ${h.detail}`}`),
  );
}

const STATUS_OPTIONS = {
  json: { type: "boolean", default: false, description: "Print the state as JSON" },
  watch: { type: "boolean", default: false, description: "Reprint the view until Ctrl-C" },
  interval: { type: "string", description: "Heartbeat seconds with --watch (default 2)" },
  task: { type: "string", complete: "task", description: "Print one task's full detail" },
} satisfies CommandOptions;

export const statusCommand: Command = {
  name: "status",
  summary: "Show the active change, the queue, task states and branches",
  options: STATUS_OPTIONS,
  positionals: [{ name: "change-id", optional: true, complete: "change" }],
  help: `Usage: loomwright status [<change-id>] [--json] [--watch [--interval <seconds>]] [--task <id>]

Without an id: the active change (if any), the queue and every known change.
With an id: that change's phase, branches, task DAG with states, retries and worktrees.

  --task <id>        Print one task's full detail (needs a change id; not with --json or
                     --watch): status, failures, the whole last error, handoff risks and
                     open questions, touches, deps, worktree, branch, base, operator
                     answers and the last five history entries
  --watch            Reprint the same view after each event, at least once per interval,
                     until Ctrl-C (a second terminal is the easiest way to watch a long run)
  --interval <s>     Heartbeat seconds with --watch (default 2) and the fallback poll period;
                     it never delays a frame that an event triggers`,
  async run(args, io) {
    const { values, positionals } = parseCommandArgs("status", args, STATUS_OPTIONS, true);
    if (values.watch && values.json)
      throw new UsageError("status: --watch and --json exclude each other");
    if (values.task !== undefined) {
      if (positionals.length === 0) throw new UsageError("status: --task needs a <change-id>");
      if (values.watch || values.json)
        throw new UsageError("status: --task cannot be combined with --watch or --json");
    }
    const root = await workspace(io);
    const id = positionals.length > 0 ? changeId("status", positionals) : undefined;
    if (values.task !== undefined && id !== undefined) {
      const run = requireRun(root, id);
      const task = run.tasks.find((t) => t.id === values.task);
      if (task === undefined) throw new UsageError(`status: ${id} has no task ${values.task}`);
      printTaskDetail(io, root, run, task);
      return ExitCode.Ok;
    }
    if (values.watch) {
      const seconds = values.interval === undefined ? 2 : Number(values.interval);
      if (!Number.isFinite(seconds) || seconds <= 0)
        throw new UsageError("status: --interval must be a positive number of seconds");
      await watchStatus(io, root, positionals, Math.max(10, Math.round(seconds * 1000)));
      return ExitCode.Ok;
    }
    if (!values.json) {
      renderStatus(io, root, positionals);
      return ExitCode.Ok;
    }
    // One document, one implementation: `Factory.status` serialises exactly what `--json` prints.
    const factory = await openReadOnlyFactory(io);
    const doc = id === undefined ? await factory.status() : await factory.status(id);
    io.out(JSON.stringify(doc, null, 2));
    return ExitCode.Ok;
  },
};

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted === true) {
      resolve();
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    function done(): void {
      if (timer !== undefined) clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
}

/** The shortest gap between frames, so an event burst cannot flood the terminal. */
const MIN_FRAME_MS = 10;

/** One watch frame: clear on a terminal, separate when piped, then the unchanged view. */
function watchFrame(io: Io, root: string, positionals: readonly string[], first: boolean): void {
  const lines: string[] = [];
  renderStatus({ ...io, out: (line) => lines.push(line) }, root, positionals);
  if (io.tty === true) io.out("\x1b[2J\x1b[H");
  else if (!first) io.out("");
  io.out(`updated ${new Date().toLocaleTimeString()} · Ctrl-C to stop`);
  for (const line of lines) io.out(line);
}

/** The fallback (and no-id) driver: one frame per interval, exactly as before the event log. */
async function pollStatus(
  io: Io,
  root: string,
  positionals: readonly string[],
  intervalMs: number,
): Promise<void> {
  let first = true;
  while (io.signal?.aborted !== true) {
    watchFrame(io, root, positionals, first);
    first = false;
    await sleep(intervalMs, io.signal);
  }
}

/**
 * `status --watch`: follows the change's event stream and re-renders after each event, with a
 * heartbeat at least once per interval. A change with no event log keeps the interval poll.
 */
async function watchStatus(
  io: Io,
  root: string,
  positionals: readonly string[],
  intervalMs: number,
): Promise<void> {
  const id = positionals[0];
  if (id === undefined) {
    await pollStatus(io, root, positionals, intervalMs);
    return;
  }
  const log = eventLogPath(root, id);
  if (!existsSync(log)) {
    await pollStatus(io, root, positionals, intervalMs);
    return;
  }

  const controller = new AbortController();
  const onAbort = (): void => controller.abort();
  io.signal?.addEventListener("abort", onAbort, { once: true });
  if (io.signal?.aborted === true) controller.abort();
  let first = true;
  let last = 0;
  let pending: ReturnType<typeof setTimeout> | undefined;
  let failure: unknown;
  const frame = (): void => {
    if (pending !== undefined) {
      clearTimeout(pending);
      pending = undefined;
    }
    last = Date.now();
    try {
      watchFrame(io, root, positionals, first);
      first = false;
    } catch (err: unknown) {
      // A timer-driven frame has no awaiting caller (a landed change removes the run file), so
      // stop the watch here and rethrow from the awaited scope for the usual clean report.
      failure = err;
      controller.abort();
    }
  };
  // Bursts are coalesced, but the trailing event still gets a frame instead of waiting for the
  // heartbeat: that is what makes a new event render "without waiting for the interval".
  const scheduleFrame = (): void => {
    const delay = MIN_FRAME_MS - (Date.now() - last);
    if (delay <= 0) {
      frame();
      return;
    }
    pending ??= setTimeout(() => {
      pending = undefined;
      frame();
    }, delay);
  };
  frame();
  const timer = setInterval(frame, intervalMs);
  try {
    const factory = await openReadOnlyFactory(io);
    for await (const item of factory.events(id, {
      fromSeq: lastCompleteSeq(log) + 1,
      follow: true,
      signal: controller.signal,
    })) {
      // Any yielded line means the view may have changed.
      if (item.line !== "") scheduleFrame();
    }
  } finally {
    if (pending !== undefined) clearTimeout(pending);
    clearInterval(timer);
    controller.abort();
    io.signal?.removeEventListener("abort", onAbort);
  }
  if (failure !== undefined) throw failure;
}

export const abortCommand: Command = {
  name: "abort",
  summary: "Stop a change safely; keep branches and worktrees",
  options: {},
  positionals: [{ name: "change-id", complete: "change" }],
  help: `Usage: loomwright abort <change-id>

Marks the change aborted and removes it from the queue. A process driving it stops at its
next safe point in any phase (it interrupts running agents) and then frees the workspace;
if nothing drives it, the active-change lock is released at once. Branches and worktrees
are kept for inspection. The next queued change is not started automatically; \`resume\`
the aborted change (or another one) when you are ready.`,
  async run(args, io) {
    const { positionals } = parseCommandArgs("abort", args, {}, true);
    const id = changeId("abort", positionals);
    const factory = await openReadOnlyFactory(io);
    await factory.abort(id);
    return ExitCode.Ok;
  },
};

const RETRY_OPTIONS = {
  task: { type: "string", complete: "task", description: "The failed task id to requeue" },
  "add-touch": {
    type: "string",
    multiple: true,
    description: "Add a glob to the task's touches (repeatable; must stay inside the repo)",
  },
  answer: { type: "string", description: "Operator answer shown to the next attempt" },
  "answer-file": {
    type: "string",
    complete: "file",
    description: "Read the operator answer from a file (trimmed)",
  },
} satisfies CommandOptions;

export const retryCommand: Command = {
  name: "retry",
  summary: "Reset a failed task's retry budget after a human fix",
  options: RETRY_OPTIONS,
  positionals: [{ name: "change-id", complete: "change" }],
  help: `Usage: loomwright retry <change-id> --task <id> [--add-touch <glob>]... [--answer <text> | --answer-file <path>]

Puts a failed task back in the queue with a fresh retry budget and un-cancels the tasks
that were cancelled because of it. Continue the change with \`loomwright resume <id>\`.

  --add-touch <glob>      Append a glob to the task's touches (repeatable; no absolute
                          paths, backslashes or \`..\` segments)
  --answer <text>         Operator answer, shown to the next attempt
  --answer-file <path>    Like --answer, read from a file (relative to the current directory)

Only after \`approve\`: before that, openspec/changes/<id>/tasks.md is the task plan.`,
  async run(args, io) {
    const { values, positionals } = parseCommandArgs("retry", args, RETRY_OPTIONS, true);
    const id = changeId("retry", positionals);
    if (values.task === undefined) throw new UsageError("retry: --task <id> is required");
    if (values.answer !== undefined && values["answer-file"] !== undefined)
      throw new UsageError("retry: use either --answer or --answer-file, not both");
    const addTouches = values["add-touch"] ?? [];
    for (const glob of addTouches) {
      if (glob.startsWith("/") || glob.includes("\\") || glob.split("/").includes(".."))
        throw new UsageError(`retry: --add-touch "${glob}" must stay inside the repo`);
    }
    const answerFile = values["answer-file"];
    const answer =
      answerFile === undefined
        ? values.answer
        : (
            await readFile(resolve(io.cwd, answerFile), "utf8").catch(() => {
              throw new UsageError(`retry: cannot read --answer-file "${answerFile}"`);
            })
          ).trim();
    const factory = await openReadOnlyFactory(io);
    await factory.retry(id, values.task, {
      addTouches,
      ...(answer === undefined ? {} : { answer }),
    });
    return ExitCode.Ok;
  },
};
