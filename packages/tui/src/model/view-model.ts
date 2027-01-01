/**
 * The pure view-model every TUI view renders from. `buildViewModel` is a function of the read
 * API (status/listRuns), the reduced snapshot and the event facts; it reads no files, starts no
 * clock and imports no engine module as a value.
 */
import type { BudgetFigures, RunBudgetStatus } from "@loomwright/core/budget/accounting";
import type { StatusDocument } from "@loomwright/core/factory";
import type { RunState, TaskState } from "@loomwright/core/state/run";
import { totalTokens } from "@loomwright/core/usage/usage";
import type { Phase, RunSnapshot, TaskStatus } from "@loomwright/protocol";
import { emptyWorkspace, keyHint, replayNotice, rewordsLabel } from "../strings.ts";
import { linesInScope, type ScopeTask } from "./activity-scope.ts";
import type { EventFacts } from "./facts.ts";
import { flat } from "./format.ts";
import { nextOffset, type Window, window as windowOf } from "./viewport.ts";

export type Source = "live" | "replay";
export type Screen = "list" | "run";

export type RunRole =
  | { readonly kind: "active"; readonly pid: number }
  | { readonly kind: "queued"; readonly position: number }
  | { readonly kind: "idle" };

export interface KeyHint {
  readonly key: string;
  readonly label: string;
  readonly enabled: boolean;
  /** The CLI's message; only a disabled hint whose key the CLI refuses carries one. */
  readonly reason?: string;
}

export interface RunListItem {
  readonly id: string;
  readonly summary: string;
  readonly phase: Phase;
  readonly role: RunRole;
  readonly tokens: number;
  readonly cost: number;
  readonly elapsedMs: number;
  /** Recorded spec findings; the row shows the count only when it is above zero. */
  readonly findings: number;
  /** Budget figures from `Factory.status()`; null for a bare run-state fallback. */
  readonly budget: RunBudgetStatus | null;
  readonly selected: boolean;
}

export interface SpecFindingRow {
  readonly severity: "must" | "should" | "nice";
  readonly file: string | null;
  readonly line: number | null;
  readonly what: string;
  readonly problem: string;
  readonly fix: string;
  readonly impact: string;
}

export interface TaskRow {
  readonly id: string;
  readonly title: string;
  readonly repo: string;
  readonly status: TaskStatus;
  readonly attempt: number;
  readonly failures: number;
  readonly deps: readonly string[];
  readonly selected: boolean;
}

export interface GateRow {
  readonly step: string;
  readonly name: string;
  readonly type: string;
  readonly status: string;
  readonly durationMs: number;
}

export interface AgentFact {
  readonly role: string;
  readonly model: string;
  readonly durationMs: number | null;
}

export interface ForgeRow {
  readonly repo: string;
  readonly number: number;
  readonly state: "open" | "merged" | "closed";
  readonly url: string;
}

export interface ActivityLine {
  readonly seq: number;
  readonly step: string;
  readonly kind: string;
  readonly text: string;
  readonly logRef?: string;
}

export interface QuestionRow {
  readonly step: string;
  /** Flattened for display and the recorded-answer key. */
  readonly question: string;
  /** The stored text, newlines intact, so `Factory.answer` can match the clarification. */
  readonly rawQuestion: string;
  readonly status: "pending" | "answered" | "skipped" | "unanswered";
  readonly answer?: string;
  readonly questionsFile: string;
}

export interface ApprovalView {
  readonly changeId: string;
  readonly summary: string;
  readonly changeDir: string | null;
  readonly specHash: string | null;
  readonly specCommit: string | null;
  readonly approver: string | null;
}

export type RewordState = "available" | "inert" | "absent";

export interface RewordAvailability {
  readonly state: RewordState;
  /** The CLI's message, present only when `state === "inert"`. */
  readonly reason: string | null;
}

export interface TaskDetail {
  readonly task: TaskRow;
  readonly agent: AgentFact | null;
  readonly retries: number;
  readonly budget: BudgetFigures | null;
  readonly gates: readonly GateRow[];
  readonly activity: readonly ActivityLine[];
}

export interface RunDetail {
  readonly id: string;
  readonly summary: string;
  readonly phase: Phase;
  readonly elapsedMs: number;
  readonly tokens: number;
  readonly cost: number;
  readonly budget: RunBudgetStatus | null;
  readonly lock: RunRole;
  readonly tasks: readonly TaskRow[];
  readonly selectedTaskId: string | null;
  readonly detail: TaskDetail | null;
  readonly activity: readonly ActivityLine[];
  readonly questions: readonly QuestionRow[];
  readonly approval: ApprovalView | null;
  readonly specFindings: readonly SpecFindingRow[];
  /** Stored pull request state per repo from the status document; empty when never published. */
  readonly forge: readonly ForgeRow[];
  readonly pausedReason: string | null;
  readonly replayed: boolean;
  /** The run's `rewords` mode; a live driver only blocks `w` when this is off. */
  readonly rewords: boolean;
  readonly reword: RewordAvailability;
}

/** A panel is built by its owning module (intake, approval, questions, confirm, help, activity, reword). */
export interface PanelView {
  readonly kind:
    | "intake"
    | "approval"
    | "questions"
    | "confirm"
    | "help"
    | "activity"
    | "reword"
    | "diff";
  readonly title: string;
  readonly lines: readonly string[];
  readonly keys: readonly KeyHint[];
  readonly notice: string | null;
}

export interface ViewModel {
  readonly source: Source;
  readonly screen: Screen;
  readonly columns: number;
  readonly rows: number;
  readonly twoPane: boolean;
  readonly list: readonly RunListItem[];
  readonly selectedRunId: string | null;
  readonly run: RunDetail | null;
  readonly panel: PanelView | null;
  readonly footer: readonly KeyHint[];
  readonly notice: string | null;
  readonly listWindow: Window;
  readonly taskWindow: Window;
}

export interface ViewModelInput {
  readonly source: Source;
  readonly screen: Screen;
  readonly columns: number;
  readonly rows: number;
  /** Injected clock; `buildViewModel` never calls `Date.now()`. */
  readonly now: number;
  /** `null` when the run has no event log (it is still listed from run state). */
  readonly snapshot: RunSnapshot | null;
  readonly facts: EventFacts;
  readonly status: StatusDocument;
  readonly runs: readonly RunState[];
  readonly selectedRunId: string | null;
  readonly selectedTaskId: string | null;
  readonly panel?: PanelView | null;
  readonly notice?: string | null;
  readonly listOffset?: number;
  readonly taskOffset?: number;
}

interface RunEntry {
  readonly run: RunState;
  readonly tokens: number;
  readonly cost: number;
  readonly budget: RunBudgetStatus | null;
}

function elapsedSince(createdAt: string, now: number): number {
  const created = Date.parse(createdAt);
  return Number.isNaN(created) ? 0 : Math.max(0, now - created);
}

function roleOf(id: string, status: StatusDocument): RunRole {
  // A lock left by a crashed driver is stale: only status()'s liveness makes it active.
  if (status.driverAlive && status.active?.changeId === id)
    return { kind: "active", pid: status.active.pid ?? 0 };
  const index = status.queue.indexOf(id);
  if (index !== -1) return { kind: "queued", position: index + 1 };
  return { kind: "idle" };
}

/** The run list's text label for a role; `active` carries the driver pid. */
export function roleLabel(role: RunRole): string {
  switch (role.kind) {
    case "active":
      return `active (pid ${role.pid})`;
    case "queued":
      return `queued #${role.position}`;
    case "idle":
      return "idle";
    default: {
      const unhandled: never = role;
      throw new Error(`unknown run role: ${String(unhandled)}`);
    }
  }
}

/** `status.runs` is authoritative and carries usage; `runs` is the fallback for a bare list. */
function runEntries(input: ViewModelInput): RunEntry[] {
  if (input.status.runs.length > 0)
    return input.status.runs.map((run) => ({
      run,
      tokens: totalTokens(run.usage.total),
      cost: run.usage.total.cost,
      budget: run.budget ?? null,
    }));
  return input.runs.map((run) => ({ run, tokens: 0, cost: 0, budget: null }));
}

function taskRow(
  task: TaskState,
  snapshot: RunSnapshot | null,
  selectedTaskId: string | null,
): TaskRow {
  const seen = snapshot?.tasks[task.id];
  const id = flat(task.id);
  return {
    id,
    title: flat(task.title),
    repo: flat(task.repo),
    status: seen?.status ?? task.status,
    attempt: seen?.attempt ?? 0,
    failures: task.failures,
    deps: task.deps,
    selected: id === selectedTaskId,
  };
}

interface QuestionRecord {
  readonly step: string;
  readonly question: string;
  readonly status: "pending" | "answered" | "skipped" | "unanswered";
  readonly answer?: string | undefined;
}

function questionKey(step: string, question: string): string {
  return `${step}\u0000${question}`;
}

/**
 * Unions the snapshot rows and the run-state records by step+question. The snapshot is fresher
 * for `question.answered`, but a status poll can settle an idle answer before the event tail
 * folds it: an answered run-state record then wins over a snapshot row still marked unanswered.
 */
function mergeQuestions(
  snapshotRows: readonly QuestionRecord[],
  runRows: readonly QuestionRecord[],
): QuestionRecord[] {
  const runByKey = new Map(runRows.map((row) => [questionKey(row.step, row.question), row]));
  const merged = snapshotRows.map((row) => {
    const key = questionKey(row.step, row.question);
    const runRow = runByKey.get(key);
    if (runRow === undefined) return row;
    runByKey.delete(key);
    if (runRow.status === "answered" && row.status !== "answered") return runRow;
    // A re-asked question is persisted pending before its new event reaches the snapshot tail.
    if (runRow.status === "pending" && row.status === "unanswered") return runRow;
    // A settled run-state row wins over a stale pending snapshot row.
    if (row.status === "pending" && runRow.status !== "pending") return runRow;
    return row;
  });
  // A record the event tail has not seen yet still comes from run state.
  for (const row of runRows) {
    if (runByKey.delete(questionKey(row.step, row.question))) merged.push(row);
  }
  return merged;
}

function questionRows(run: RunState, snapshot: RunSnapshot | null): QuestionRow[] {
  const questionsFile =
    run.draft === undefined
      ? `openspec/changes/${run.id}/questions.md`
      : `${run.draft}/openspec/changes/${run.id}/questions.md`;
  // The snapshot carries `question.answered`, so rows flip without waiting for the next status poll.
  const records = mergeQuestions(snapshot?.questions ?? [], run.clarifications);
  return records.map((question) => ({
    step: flat(question.step),
    question: flat(question.question),
    rawQuestion: question.question,
    status: question.status,
    ...(question.answer === undefined ? {} : { answer: flat(question.answer) }),
    questionsFile,
  }));
}

function approvalView(run: RunState, snapshot: RunSnapshot | null): ApprovalView | null {
  const pending = snapshot?.pendingApproval ?? null;
  const granted = snapshot?.approval ?? null;
  if (pending === null && granted === null && run.phase !== "awaiting-approval") return null;
  const specHash = pending?.specHash ?? granted?.specHash ?? null;
  const specCommit = granted !== null && granted.approver !== "" ? granted.specCommit : null;
  const approver = granted !== null && granted.approver !== "" ? granted.approver : null;
  return {
    changeId: run.id,
    summary: flat(run.summary),
    changeDir: pending === null ? null : flat(pending.changeDir),
    specHash: specHash === null ? null : flat(specHash),
    // `approval.requested` sets `approver: ""`; only `approval.granted` names a commit and person.
    specCommit: specCommit === null ? null : flat(specCommit),
    approver: approver === null ? null : flat(approver),
  };
}

function forgeRows(run: RunState, status: StatusDocument): ForgeRow[] {
  const forge = status.runs.find((entry) => entry.id === run.id)?.forge;
  if (forge === undefined) return [];
  return forge.repos.map((pr) => ({
    repo: flat(pr.repo),
    number: pr.number,
    state: pr.state,
    url: flat(pr.url),
  }));
}

function findingRows(run: RunState): SpecFindingRow[] {
  // Run-state order is the 1-based order `reword --finding <n>` uses; never sort it.
  return run.specFindings.map((finding) => ({
    severity: finding.severity,
    file: finding.file === undefined ? null : flat(finding.file),
    line: finding.line === undefined ? null : finding.line,
    what: flat(finding.what),
    problem: flat(finding.problem),
    fix: flat(finding.fix),
    impact: flat(finding.impact),
  }));
}

function taskDetail(
  row: TaskRow,
  facts: EventFacts,
  tasks: readonly ScopeTask[],
  budget: RunBudgetStatus | null,
): TaskDetail {
  return {
    task: row,
    agent: facts.agents[row.id] ?? null,
    retries: facts.retries[row.id] ?? 0,
    budget: budget?.tasks[row.id] ?? null,
    gates: facts.gates[row.id] ?? [],
    activity: linesInScope(tasks, facts.activity, { kind: "task", taskId: row.id }),
  };
}

/** The CLI's `CHANGE_PHASES`: the phases `reword` accepts once a run is approved. */
const REWORD_PHASES: ReadonlySet<Phase> = new Set<Phase>([
  "queued",
  "implementing",
  "reviewing",
  "contracts",
  "full-suite",
  "closing",
  "paused",
  "aborted",
]);

/** The CLI's preconditions as far as the read API can see them; the approval file is not read. */
function rewordAvailability(run: RunState, input: ViewModelInput): RewordAvailability {
  if (input.source === "replay" || !REWORD_PHASES.has(run.phase))
    return { state: "absent", reason: null };
  // Another change holding the lock blocks the workspace in every mode, dead pid or not:
  // `claimActive` reports busy for any other holder, so a dead lock still makes the CLI refuse.
  const active = input.status.active;
  if (active !== null && active.changeId !== run.id)
    return {
      state: "inert",
      reason: `${active.changeId} is the active change; finish or abort it before rewording ${run.id}`,
    };
  // `roleOf` already treats a lock with a dead driver as idle, so liveness lives in one place.
  const role = roleOf(run.id, input.status);
  if (role.kind === "active" && run.rewords !== true)
    return {
      state: "inert",
      reason: `${run.id} is being driven by pid ${role.pid}; stop it first`,
    };
  return { state: "available", reason: null };
}

function runDetail(entry: RunEntry, input: ViewModelInput): RunDetail {
  const { run } = entry;
  const tasks = run.tasks.map((task) => taskRow(task, input.snapshot, input.selectedTaskId));
  const scopeTasks: ScopeTask[] = tasks.map(({ id, repo }) => ({ id, repo }));
  const selected = tasks.find((task) => task.id === input.selectedTaskId) ?? null;
  return {
    id: run.id,
    summary: flat(run.summary),
    phase: run.phase,
    elapsedMs: elapsedSince(run.createdAt, input.now),
    tokens: entry.tokens,
    cost: entry.cost,
    budget: entry.budget,
    lock: roleOf(run.id, input.status),
    tasks,
    selectedTaskId: input.selectedTaskId,
    detail: selected === null ? null : taskDetail(selected, input.facts, scopeTasks, entry.budget),
    activity: input.facts.activity,
    questions: questionRows(run, input.snapshot),
    approval: approvalView(run, input.snapshot),
    specFindings: findingRows(run),
    forge: forgeRows(run, input.status),
    pausedReason: run.pausedReason === undefined ? null : flat(run.pausedReason),
    replayed: input.source === "replay",
    rewords: run.rewords ?? false,
    reword: rewordAvailability(run, input),
  };
}

/** Paused, aborted and queued runs resume; the footer and `resumeFor` share this predicate. */
export function canResume(phase: Phase): boolean {
  return phase === "paused" || phase === "aborted" || phase === "queued";
}

/** Only a done run lands; the footer and `landFor` share this predicate. */
export function canLand(phase: Phase): boolean {
  return phase === "done";
}

function listFooter(input: ViewModelInput): KeyHint[] {
  return [
    keyHint("n", "new change"),
    keyHint("?", "help"),
    keyHint("q", "quit"),
    ...(input.selectedRunId === null ? [] : [keyHint("Enter", "open run")]),
  ];
}

// The approval overlay owns a/A/R: its panel keys replace this footer while it is open.
function runFooter(input: ViewModelInput, run: RunDetail | null): KeyHint[] {
  if (run === null) return [keyHint("q", "quit"), keyHint("?", "help")];
  // Replay intercepts every write key (see `REPLAY_WRITE_KEYS` in the entry); the log pane still opens.
  if (input.source === "replay")
    return [keyHint("L", "log"), keyHint("?", "help"), keyHint("q", "quit")];
  const hints: KeyHint[] = [];
  if (canResume(run.phase)) hints.push(keyHint("r", "resume"));
  if (canLand(run.phase)) hints.push(keyHint("d", "diff"));
  if (canLand(run.phase)) hints.push(keyHint("l", "land"));
  if (canLand(run.phase)) hints.push(keyHint("p", "publish"));
  hints.push(...rewordHints(run.reword));
  if (run.phase !== "done") hints.push(keyHint("M", rewordsLabel(run.rewords)));
  if (run.phase !== "done" && run.phase !== "aborted") hints.push(keyHint("x", "abort"));
  if (run.detail?.task.status === "failed") hints.push(keyHint("t", "retry task"));
  if (run.questions.length > 0) hints.push(keyHint("Q", "questions"));
  hints.push(keyHint("L", "log"), keyHint("?", "help"), keyHint("q", "quit"));
  return hints;
}

/** One hint at most: an inert key keeps the CLI's reason for the footer that learns to print it. */
function rewordHints(reword: RewordAvailability): KeyHint[] {
  switch (reword.state) {
    case "available":
      return [keyHint("w", "reword")];
    case "inert":
      return [
        {
          key: "w",
          label: "reword",
          enabled: false,
          ...(reword.reason === null ? {} : { reason: reword.reason }),
        },
      ];
    case "absent":
      return [];
    default: {
      const unhandled: never = reword.state;
      throw new Error(`unknown reword state: ${String(unhandled)}`);
    }
  }
}

function footerFor(input: ViewModelInput, run: RunDetail | null): readonly KeyHint[] {
  if (input.panel !== undefined && input.panel !== null) return input.panel.keys;
  return input.screen === "list" ? listFooter(input) : runFooter(input, run);
}

/** The overview's compact tail never drops below four rows; a shorter terminal scrolls the graph. */
export const TAIL_FLOOR = 4;

/** True when the run is paused because a budget cap was exceeded. */
export function isBudgetPaused(run: RunDetail): boolean {
  return (
    run.phase === "paused" &&
    (run.pausedReason === "budget" || run.budget?.change.pausedReason === "budget")
  );
}

/** Header rows: the phase line, the approving or paused banner and the forge rows when they render. */
function headerRows(run: RunDetail | null): number {
  if (run === null) return 1;
  const forge = run.forge.length;
  if (run.phase === "awaiting-approval") return 2 + forge;
  if (run.phase === "paused") {
    let rows = 1;
    if (run.specFindings.length > 0) rows += 1;
    if (isBudgetPaused(run)) rows += 1;
    return rows + forge;
  }
  return 1 + forge;
}

/**
 * A notice keeps the exit code and log path (its first two rows) and the newest tail rows. A
 * failure notice can be twelve rows and would otherwise leave no room for a task detail.
 */
function capNotice(notice: string, maxRows: number): string | null {
  const lines = notice.split("\n");
  if (lines.length <= maxRows) return notice;
  if (maxRows <= 0) return null;
  const head = lines.slice(0, Math.min(2, maxRows));
  const tailRows = maxRows - head.length;
  return [...head, ...(tailRows === 0 ? [] : lines.slice(-tailRows))].join("\n");
}

/** Rows a detail's notice may take before it pushes the always-rendered detail rows off screen. */
function detailNoticeRows(rows: number, header: number): number {
  return Math.max(0, rows - header - 1 - DETAIL_MIN_ROWS);
}

/** Rows left for the tail in one pane: header, notice, graph title and rows, footer. */
export function singlePaneTailRows(viewModel: ViewModel): number {
  const run = viewModel.run;
  if (run === null) return 0;
  const noticeRows = viewModel.notice === null ? 0 : viewModel.notice.split("\n").length;
  const graphRows = 1 + Math.min(run.tasks.length, viewModel.taskWindow.size);
  return Math.max(0, viewModel.rows - headerRows(run) - noticeRows - graphRows - 1);
}

/** Rows left for the two-pane run tail: header, notice, footer. */
export function twoPaneTailRows(viewModel: ViewModel): number {
  const run = viewModel.run;
  if (run === null) return 0;
  const noticeRows = viewModel.notice === null ? 0 : viewModel.notice.split("\n").length;
  return Math.max(0, viewModel.rows - headerRows(run) - noticeRows - 1);
}

/** The detail rows never windowed: eight facts plus the `Gates` and `Activity` titles; a budget fact adds one. */
const DETAIL_FIXED_ROWS = 10;

/** The detail's minimum: the fixed rows plus the `no gate results` row an empty gate list renders. */
const DETAIL_MIN_ROWS = DETAIL_FIXED_ROWS + 1;

/** The detail tail keeps this many rows; the gate list may only grow into the ones above. */
const DETAIL_TAIL_FLOOR = 4;

/** Rows left for the detail body: header, notice and footer removed. */
function detailBodyRows(viewModel: ViewModel, run: RunDetail): number {
  const noticeRows = viewModel.notice === null ? 0 : viewModel.notice.split("\n").length;
  return Math.max(0, viewModel.rows - headerRows(run) - noticeRows - 1);
}

/** Fixed rows plus the empty states an empty gate list or activity tail still renders. */
function detailFixedRows(detail: TaskDetail): number {
  return (
    DETAIL_FIXED_ROWS +
    (detail.budget === null ? 0 : 1) +
    (detail.gates.length === 0 ? 1 : 0) +
    (detail.activity.length === 0 ? 1 : 0)
  );
}

/** Rows the gate list may render, the last one counting the hidden gates; the tail keeps its floor. */
export function taskDetailGateRows(viewModel: ViewModel): number {
  const run = viewModel.run;
  if (run === null || run.detail === null) return 0;
  return Math.max(
    0,
    detailBodyRows(viewModel, run) - detailFixedRows(run.detail) - DETAIL_TAIL_FLOOR,
  );
}

/** Rows left for the detail tail: the body minus the fixed rows and the gates that fit. */
export function taskDetailTailRows(viewModel: ViewModel): number {
  const run = viewModel.run;
  if (run === null || run.detail === null) return 0;
  const gates = run.detail.gates.length;
  // An empty gate list still renders its `no gate results` row.
  const gateRows = gates === 0 ? 1 : Math.min(gates, taskDetailGateRows(viewModel));
  return Math.max(0, detailBodyRows(viewModel, run) - detailFixedRows(run.detail) - gateRows);
}

export function buildViewModel(input: ViewModelInput): ViewModel {
  const ordered = runEntries(input).sort(
    (a, b) => Date.parse(b.run.createdAt) - Date.parse(a.run.createdAt),
  );
  const list: RunListItem[] = ordered.map(({ run, tokens, cost, budget }) => ({
    id: run.id,
    summary: flat(run.summary),
    phase: run.phase,
    role: roleOf(run.id, input.status),
    tokens,
    cost,
    budget,
    elapsedMs: elapsedSince(run.createdAt, input.now),
    findings: run.specFindings.length,
    selected: run.id === input.selectedRunId,
  }));

  const entry = ordered.find((candidate) => candidate.run.id === input.selectedRunId);
  const run = entry === undefined ? null : runDetail(entry, input);
  const header = headerRows(run);
  const rawNotice =
    input.notice ??
    (input.source === "replay" ? replayNotice : null) ??
    (list.length === 0 ? emptyWorkspace : null);
  // A detail always needs its fixed rows; a long notice is windowed so it cannot push them away.
  const notice =
    rawNotice === null || run === null || run.detail === null
      ? rawNotice
      : capNotice(rawNotice, detailNoticeRows(input.rows, header));

  // Every growing region gets a budget; the footer and a one-row title are never spent on rows.
  const noticeRows = notice === null ? 0 : notice.split("\n").length;
  const footerRows = 1;
  const listSize = Math.max(0, input.rows - 1 - footerRows - noticeRows);
  const graphSize = Math.min(
    run?.tasks.length ?? 0,
    Math.max(0, input.rows - header - noticeRows - 2 - TAIL_FLOOR),
  );

  const listIndex = list.findIndex((item) => item.id === input.selectedRunId);
  const taskIndex = run?.tasks.findIndex((task) => task.id === input.selectedTaskId) ?? -1;
  const listOffset = nextOffset(input.listOffset ?? 0, listIndex, list.length, listSize);
  const taskOffset = nextOffset(
    input.taskOffset ?? 0,
    taskIndex,
    run?.tasks.length ?? 0,
    graphSize,
  );

  return {
    source: input.source,
    screen: input.screen,
    columns: input.columns,
    rows: input.rows,
    twoPane: input.columns >= 100,
    list,
    selectedRunId: input.selectedRunId,
    run,
    panel: input.panel ?? null,
    footer: footerFor(input, run),
    notice,
    listWindow: windowOf(listOffset, list.length, listSize),
    taskWindow: windowOf(taskOffset, run?.tasks.length ?? 0, graphSize),
  };
}
