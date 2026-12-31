import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { checkApprovalHash, isSpecPath } from "../approval/approval.ts";
import {
  BudgetExceededError,
  checkTaskBudget,
  taskBudgetReason,
  withTaskBudget,
} from "../budget/enforce.ts";
import { instructionPaths } from "../config/instructions.ts";
import { type FactoryConfig, repoLanguages } from "../config/schema.ts";
import { reportStepResult } from "../crossrepo/report.ts";
import { artifactSteps, type SyncStep, triggeredSteps } from "../crossrepo/steps.ts";
import { syncStep } from "../crossrepo/sync.ts";
import { CommitTimeoutError, PreconditionError } from "../errors.ts";
import type { EventType, TruncationRef } from "../events/protocol.ts";
import { readEventLines } from "../events/reader.ts";
import { git, gitOk } from "../exec.ts";
import { changedFiles } from "../gates/affected.ts";
import { changedGateDefinitions } from "../gates/definitions.ts";
import { resolveGates } from "../gates/resolve.ts";
import { type GateEvent, type GateInfo, type GateReport, runGates } from "../gates/run.ts";
import { worktreeFiles } from "../gates/targets.ts";
import { branchSubmodule } from "../git/branching.ts";
import {
  type CommitStyle,
  clearPendingCommit,
  commitAll,
  commitTask,
  readPendingCommit,
  reviewFixSubject,
} from "../git/commit.ts";
import { abortRebase, mergeTask } from "../git/merge-queue.ts";
import { changeBranch, currentBranch, ensureClean, refExists, revParse } from "../git/repo.ts";
import { rebaseTaskWorktree } from "../git/task-rebase.ts";
import { addTaskWorktree, taskBranch, worktreePath } from "../git/worktrees.ts";
import { updateGraph } from "../graph/graph.ts";
import { GraphUpdater } from "../graph/updater.ts";
import type { Finding } from "../handoff/schema.ts";
import { appendLog } from "../logs/log.ts";
import { auditChanges, type SessionContext } from "../policy/scope.ts";
import { profilesFor } from "../profiles/index.ts";
import {
  type AttemptContext,
  type AttemptResult,
  type MergeResult,
  type RunSummary,
  Scheduler,
  type TaskEvent,
  type TaskRunner,
} from "../scheduler/scheduler.ts";
import { claimActive, enqueue, removeFromQueue } from "../state/active.ts";
import { loadRun, recordTask, TaskState } from "../state/run.ts";
import { opencodeGlobRegExp } from "../tasks/glob.ts";
import { agentForTask } from "../tasks/routing.ts";
import { type GateSnapshot, loadGateSnapshot, snapshotDefinitions } from "../update/snapshot.ts";
import { loadUsage } from "../usage/usage.ts";
import { capText } from "../util/cap.ts";
import { fence } from "../util/fence.ts";
import { verifyApproval } from "./approve.ts";
import type { AgentResult, Pipeline } from "./context.ts";
import { installFor } from "./install.ts";
import type { TaskCounts } from "./progress.ts";
import {
  conflictPrompt,
  findingPack,
  findingTaskTitle,
  findingTouches,
  packsPrompt,
  taskPrompt,
  testerPrompt,
} from "./prompts.ts";

/** Characters of a retry's failure message an event carries. */
const RETRY_ERROR_MAX = 500;

const taskRef = (task: TaskState): { id: string; repo: string; title: string } => ({
  id: task.id,
  repo: task.repo,
  title: task.title,
});

/** The `task.*` event family for one scheduler transition. */
export function taskEventPayload(event: TaskEvent): {
  readonly type: EventType;
  readonly data: Record<string, unknown>;
} {
  switch (event.type) {
    case "started":
      return {
        type: "task.started",
        data: {
          task: taskRef(event.task),
          attempt: event.attempt,
          ...(event.task.base === undefined ? {} : { base: event.task.base }),
        },
      };
    case "retry":
      return {
        type: "task.retried",
        data: {
          task: taskRef(event.task),
          attempt: event.attempt,
          reason: event.reason,
          ...(event.error === undefined ? {} : { error: event.error.slice(0, RETRY_ERROR_MAX) }),
        },
      };
    case "failed":
      return {
        type: "task.failed",
        data: { task: taskRef(event.task), reason: event.reason, attempt: event.task.failures + 1 },
      };
    case "merging":
      return { type: "task.merging", data: { task: taskRef(event.task) } };
    case "merged":
      return {
        type: "task.merged",
        data: { task: taskRef(event.task), commit: event.commit },
      };
    case "conflict":
      return {
        type: "task.conflict",
        data: { task: taskRef(event.task), files: event.files },
      };
    case "requeued":
      return {
        type: "task.requeued",
        data: { task: taskRef(event.task), reason: event.reason },
      };
    case "transient":
      return {
        type: "task.transient",
        data: { task: taskRef(event.task), reason: event.reason },
      };
    case "interrupted":
      return { type: "task.interrupted", data: { task: taskRef(event.task) } };
    case "waiting":
      return { type: "task.waiting", data: { tasks: event.tasks } };
    default: {
      const unhandled: never = event;
      throw new Error(`unhandled task event: ${String(unhandled)}`);
    }
  }
}

/** Maps scheduler transitions to `task.*` events once bound; before that it prints directly. */
export function emitTaskEvent(p: Pipeline, event: TaskEvent): void {
  if (!p.bound) {
    p.progress.task(event);
    return;
  }
  const mapped = taskEventPayload(event);
  p.events.emit(mapped.type, mapped.data);
}

/** Free-form progress: `progress.line` once bound, the direct renderer before the run exists. */
export function progressLine(
  p: Pipeline,
  level: "always" | "normal" | "verbose",
  text: string,
): void {
  if (p.bound) {
    p.events.emit("progress.line", { level, text });
    return;
  }
  if (level === "verbose") {
    if (p.progress.verbosity === "verbose") p.progress.line(text);
    return;
  }
  if (level === "normal") p.progress.note(text);
  else p.progress.line(text);
}

const gateRef = (gate: GateInfo): { name: string; type: GateInfo["type"]; command: string } => ({
  name: gate.name ?? gate.type,
  type: gate.type,
  command: gate.command,
});

/** The `gate.*` event family for one live gate transition. */
export function gateEventPayload(
  event: GateEvent,
  stage?: string,
): {
  readonly type: EventType;
  readonly data: Record<string, unknown>;
} {
  switch (event.phase) {
    case "plan":
      return {
        type: "gate.planned",
        data: {
          gates: event.gates.map(gateRef),
          ...(stage === undefined ? {} : { stage }),
        },
      };
    case "start":
      return { type: "gate.started", data: gateRef(event.gate) };
    case "end":
      return {
        type: "gate.finished",
        data: {
          name: event.gate.name ?? event.gate.type,
          type: event.gate.type,
          status: event.status,
          durationMs: event.durationMs,
        },
      };
    default: {
      const unhandled: never = event;
      throw new Error(`unhandled gate event: ${String(unhandled)}`);
    }
  }
}

/** Writes one gate's compacted output to the log and returns the exact byte reference. */
function gateOutputRef(
  p: Pipeline,
  id: string,
  event: Extract<GateEvent, { phase: "end" }>,
  entry: { readonly task?: string; readonly repo?: string },
): TruncationRef {
  const at = new Date();
  const date = at.toISOString().slice(0, 10);
  const dir = join(p.root, ".factory", "logs", id);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${date}.jsonl`);
  const offset = existsSync(file) ? statSync(file).size : 0;
  const line = JSON.stringify({
    at: at.toISOString(),
    kind: "gate",
    ...entry,
    type: event.gate.type,
    ...(event.gate.name === undefined ? {} : { name: event.gate.name }),
    status: event.status,
    durationMs: event.durationMs,
    output: event.output ?? "",
  });
  appendFileSync(file, `${line}\n`);
  return {
    path: join(".factory", "logs", id, `${date}.jsonl`),
    offset,
    bytes: Buffer.byteLength(line),
  };
}

/** Emits one live gate event; `gate.finished` carries a log reference, never the output. */
export function emitGateEvent(
  p: Pipeline,
  id: string,
  step: string,
  event: GateEvent,
  entry: { readonly task?: string; readonly repo?: string },
  stage?: string,
): void {
  const mapped = gateEventPayload(event, stage);
  if (event.phase === "end") {
    const outputRef = gateOutputRef(p, id, event, entry);
    p.events.emit(mapped.type, { ...mapped.data, step, outputRef });
    return;
  }
  p.events.emit(mapped.type, { ...mapped.data, step });
}

/** Emits the per-run gate summary the terminal renders through `Progress.gatesDone`. */
export function emitGateReport(
  p: Pipeline,
  step: string,
  report: GateReport,
  durationMs: number,
  stage?: string,
): void {
  p.events.emit("gate.report", {
    passed: report.passed,
    results: report.results.map((result) => ({
      name: result.name ?? result.type,
      type: result.type,
      status: result.status,
      durationMs: result.durationMs,
    })),
    durationMs,
    step,
    ...(stage === undefined ? {} : { stage }),
  });
}

/** `addons.ponytail.shortcutComments: "forbid"` turns new `shortcut:` comments into a lint failure. */
export const forbidShortcuts = (p: Pipeline): boolean =>
  p.config.addons.ponytail.enabled && p.config.addons.ponytail.shortcutComments === "forbid";

/** Gate config and tables for a change: its activation snapshot when there is one. */
export function gateDefinitions(
  p: Pipeline,
  id: string,
): { config: FactoryConfig; gateTables?: GateSnapshot["tables"] } {
  const snapshot = loadGateSnapshot(p.root, id);
  if (snapshot === undefined) return { config: p.config };
  return { config: { ...p.config, gates: snapshot.gates }, gateTables: snapshot.tables };
}

export const packPath = (root: string, id: string, task: string): string =>
  join(root, ".factory", "context", id, `${task}.md`);

export type Activation =
  | { status: "active" }
  | { status: "queued" }
  | { status: "running"; pid: number | null };

/**
 * Makes the change the workspace's active one (§11): claims the lock, moves the AI repo
 * checkout to `change/<id>` (dropping a draft worktree), re-verifies the approval and branches
 * every touched submodule. Busy → the change waits in the queue.
 */
export async function activate(p: Pipeline, id: string): Promise<Activation> {
  const claim = await claimActive(p.root, id);
  if (claim.status === "busy") {
    await enqueue(p.root, id);
    await p.update(id, (d) => {
      d.phase = "queued";
    });
    p.out(`⧗ ${id} is queued behind ${claim.holder.changeId}`);
    return { status: "queued" };
  }
  if (claim.status === "running") return { status: "running", pid: claim.holder.pid };
  // Active now, also when resumed by hand while queued: it must not be started again (P11).
  await removeFromQueue(p.root, id);

  const run = p.run(id);
  const branch = changeBranch(id);
  if (run.draft !== undefined) {
    await gitOk(["worktree", "remove", join(p.root, run.draft)], { cwd: p.root });
    await p.update(id, (d) => {
      delete d.draft;
    });
  }
  if ((await currentBranch(p.root)) !== branch) {
    await ensureClean(p.root, "the AI repo");
    await gitOk(["switch", "-q", branch], { cwd: p.root });
  }
  await verifyApproval(p, id, p.root);
  // The change runs on the definitions it started with, even across `update --force`.
  snapshotDefinitions(p.root, id, p.config, p.run(id).factoryVersion);

  const repos = [...new Set(p.run(id).tasks.map((t) => t.repo))];
  const branches: Record<string, { branch: string; base: string }> = {};
  for (const name of repos) {
    const repo = p.repo(name);
    if (repo.path === ".") {
      const base =
        p.run(id).branches["."]?.base ?? (await gitOk(["rev-parse", "HEAD"], { cwd: p.root }));
      branches[name] = { branch, base };
    } else {
      const b = await branchSubmodule(p.root, repo, id);
      branches[name] = { branch: b.branch, base: b.base };
    }
  }
  const before = p.run(id);
  const updated = await p.update(id, (d) => {
    Object.assign(d.branches, branches);
    if (d.phase === "queued" || d.phase === "awaiting-approval") d.phase = "implementing";
    d.abortRequested = false;
  });
  if (updated.phase !== before.phase)
    p.emit("phase.changed", { from: before.phase, to: updated.phase });
  p.emit("run.branches", { branches: updated.branches });
  return { status: "active" };
}

export function specText(p: Pipeline, id: string): string {
  const dir = join(p.root, "openspec", "changes", id, "specs");
  if (!existsSync(dir)) return "";
  const out: string[] = [];
  const walk = (d: string, rel: string): void => {
    for (const name of readdirSync(d).sort()) {
      const abs = join(d, name);
      if (statSync(abs).isDirectory()) walk(abs, `${rel}${name}/`);
      else if (name.endsWith(".md"))
        out.push(`### specs/${rel}${name}\n${readFileSync(abs, "utf8").trim()}`);
    }
  };
  walk(dir, "");
  return out.join("\n\n");
}

function fallbackPack(p: Pipeline, id: string, task: TaskState, maxTokens: number): string {
  const text = `## Task ${task.id}: ${task.title}
Repo: ${task.repo}; touches: ${task.touches.join(", ")}; deps: ${task.deps.join(", ") || "none"}.

## Spec
${specText(p, id)}`;
  return capPack(text, maxTokens);
}

function capPack(text: string, maxTokens: number): string {
  return capText(
    text,
    maxTokens,
    `(context pack truncated to ${maxTokens} tokens; query the graph for the rest)`,
  );
}

/** The change's spec for review and test prompts, capped like a pack (audit P20). */
export function cappedSpec(p: Pipeline, id: string): string {
  const cap = p.config.tokens.contextPackMaxTokens;
  return capText(
    specText(p, id),
    cap,
    `(spec truncated to ${cap} tokens; read openspec/changes/${id}/specs/ for the rest)`,
  );
}

/**
 * §7 step 5: the architect writes one context pack per task after approval. Missing packs
 * get a deterministic fallback; oversized ones are truncated to `contextPackMaxTokens`.
 */
export async function ensureContextPacks(p: Pipeline, id: string): Promise<void> {
  const cap = p.config.tokens.contextPackMaxTokens;
  const tasks = p.run(id).tasks.filter((t) => t.kind === "task" && t.status === "pending");
  const missing = tasks.filter((t) => !existsSync(packPath(p.root, id, t.id)));
  if (missing.length > 0) {
    p.out(`▶ context packs (${missing.length})`);
    mkdirSync(join(p.root, ".factory", "context", id), { recursive: true });
    const res = await p.call({
      changeId: id,
      agent: "architect",
      role: "architect",
      modelRole: "architect",
      context: { directory: p.root, workspace: p.root },
      title: `context packs ${id}`,
      step: "context-packs",
      prompt: packsPrompt(id, missing, cap),
    });
    if (res.handoff) {
      await p.update(id, (d) => {
        d.handoffs["context-packs"] = res.handoff;
      });
    }
  }
  for (const t of tasks) {
    const file = packPath(p.root, id, t.id);
    const text = existsSync(file)
      ? capPack(readFileSync(file, "utf8"), cap)
      : fallbackPack(p, id, t, cap);
    writeFileSync(file, text);
  }
}

function gateCommands(p: Pipeline, task: TaskState, worktree: string): string[] {
  const plan = resolveGates({
    config: p.config,
    repo: p.repo(task.repo),
    worktree,
    mode: "full",
    base: "HEAD",
    changed: [],
    files: worktreeFiles(worktree),
  });
  return plan.gates.map((g) => (g.cwd === "." ? g.command : `(in ${g.cwd}) ${g.command}`));
}

/** The real task runner: worktree, agent session, scope audit, gates, commit, merge. */
const REPEAT_NOTE = "(same failures as the previous attempt: your last change did not fix them)";

/** Whether a failed attempt reproduced the previous attempt's gate output. */
const isRepeat = (previous: string | undefined, output: string): boolean =>
  previous !== undefined && previous.replace(`${REPEAT_NOTE}\n`, "") === output;

export class PipelineTaskRunner implements TaskRunner {
  readonly #lastRegate = new Map<string, GateReport>();
  /** Steps a merge triggered, synced by `syncAfterMerge` once the merge left its repo's queue. */
  readonly #pendingSync = new Map<string, readonly SyncStep[]>();

  constructor(
    readonly p: Pipeline,
    readonly id: string,
    readonly graph: GraphUpdater,
  ) {}

  /** `withinRepo: "serial"`: tasks run in the repo checkout itself, no worktrees. */
  get #serial(): boolean {
    return this.p.config.parallel.withinRepo === "serial";
  }

  /** The directory the task works in: its worktree, or the repo checkout in serial mode. */
  async #workdir(task: TaskState): Promise<{ dir: string; created: boolean }> {
    const repo = this.p.repo(task.repo);
    const repoDir = this.p.repoDir(repo);
    if (this.#serial) return { dir: repoDir, created: false };
    const wt = await addTaskWorktree(this.p.root, repoDir, repo.name, this.id, task.id);
    if (wt.created) {
      await this.p.update(this.id, (d) => {
        const t = d.tasks.find((x) => x.id === task.id);
        if (t) {
          t.worktree = wt.path;
          t.branch = wt.branch;
        }
      });
    }
    return { dir: wt.path, created: wt.created };
  }

  /**
   * Serial mode shares the repo checkout: work left by another task (one that failed or was
   * interrupted) is stashed with its name before this task starts, so this task's audit does
   * not revert it, charge it, and lose the evidence (audit P10).
   */
  async #claimCheckout(task: TaskState, dir: string): Promise<void> {
    const owner = this.p.run(this.id).serialOwner[task.repo];
    if (owner !== undefined && owner !== task.id) {
      const dirty = (await gitOk(["status", "--porcelain"], { cwd: dir })) !== "";
      if (dirty) {
        const message = `loomwright ${this.id} ${owner}: work left by the task`;
        await gitOk(["stash", "push", "-q", "--include-untracked", "-m", message], { cwd: dir });
        appendLog(this.p.root, this.id, { kind: "stashed", task: owner, note: message });
        this.p.out(`  ! ${owner} left work in ${task.repo}; kept as \`git stash\`: ${message}`);
      }
    }
    await this.p.update(this.id, (d) => {
      d.serialOwner[task.repo] = task.id;
    });
  }

  async #base(dir: string): Promise<string> {
    return gitOk(["merge-base", "HEAD", changeBranch(this.id)], { cwd: dir });
  }

  async #gates(task: TaskState, dir: string, stage = "gates"): Promise<GateReport> {
    const repo = this.p.repo(task.repo);
    const base = await this.#base(dir);
    const streamed = this.p.bound;
    // The default stage is implied; only a named run carries it into the event payload.
    const eventStage = stage === "gates" ? undefined : stage;
    const report = await this.p.gates.run(async () => {
      const started = this.p.progress.now();
      const report = await runGates({
        root: this.p.root,
        ...gateDefinitions(this.p, this.id),
        repo,
        worktree: dir,
        mode: "task",
        base,
        graph: { root: this.p.root, repoPath: repo.path },
        forbidShortcuts: forbidShortcuts(this.p),
        onGate: (event) => {
          if (!streamed) {
            this.p.progress.gate(task.id, event, stage);
            return;
          }
          emitGateEvent(this.p, this.id, task.id, event, { task: task.id }, eventStage);
        },
      });
      if (streamed)
        emitGateReport(this.p, task.id, report, this.p.progress.now() - started, eventStage);
      else this.p.progress.gatesDone(task.id, report, this.p.progress.now() - started, stage);
      return report;
    });
    appendLog(this.p.root, this.id, {
      kind: "gates",
      task: task.id,
      passed: report.passed,
      results: report.results.map((r) => ({ type: r.type, status: r.status, command: r.command })),
    });
    return report;
  }

  #context(task: TaskState, dir: string): Omit<SessionContext, "sessionId" | "changeId" | "role"> {
    const repo = this.p.repo(task.repo);
    if (task.kind === "test") {
      return {
        directory: dir,
        workspace: this.p.root,
        repo: repo.name,
        task: task.id,
        testGlobs: profilesFor(repoLanguages(repo)).flatMap((pr) => [...pr.testGlobs]),
      };
    }
    return {
      directory: dir,
      workspace: this.p.root,
      repo: repo.name,
      task: task.id,
      touches: [...task.touches],
      testGlobs: profilesFor(repoLanguages(repo)).flatMap((pr) => [...pr.testGlobs]),
    };
  }

  /**
   * Agents may not commit (the factory does), but if HEAD moved anyway, its commits are undone
   * into the working tree so the audit and the task commit see every change.
   */
  async #foldAgentCommits(task: TaskState, dir: string, headBefore: string): Promise<void> {
    const head = (await gitOk(["rev-parse", "HEAD"], { cwd: dir })).trim();
    if (head === headBefore) return;
    await gitOk(["reset", "-q", "--soft", headBefore], { cwd: dir });
    appendLog(this.p.root, this.id, {
      kind: "agent-commit",
      task: task.id,
      note: `HEAD moved during the session (${headBefore.slice(0, 12)} → ${head.slice(0, 12)}); folded back for the audit`,
    });
  }

  /** Reverts files an agent changed outside its scope (shell writes bypass the plugin). */
  async #audit(task: TaskState, dir: string): Promise<string[]> {
    const changed = await changedFiles(dir, "HEAD");
    const ctx: SessionContext = {
      sessionId: "audit",
      changeId: this.id,
      role: task.kind === "test" ? "tester" : "implementer",
      ...this.#context(task, dir),
    };
    const violations = auditChanges(ctx, changed, checkApprovalHash(this.p.root, this.id).valid);
    for (const v of violations) {
      // Restore what HEAD has; a file HEAD lacks (new, possibly staged) is removed.
      const inHead = (await git(["cat-file", "-e", `HEAD:${v.path}`], { cwd: dir })).code === 0;
      if (inHead) await gitOk(["checkout", "-q", "HEAD", "--", v.path], { cwd: dir });
      else {
        await git(["rm", "-q", "--cached", "--ignore-unmatch", "--", v.path], { cwd: dir });
        rmSync(join(dir, v.path), { force: true, recursive: true });
      }
    }
    return violations.map((v) => `${v.path}: ${v.reason}`);
  }

  /** Branches a consumer repo no task touched, so a sync has a `change/<id>` to commit to. */
  async #branchConsumers(step: SyncStep): Promise<void> {
    const missing = step.consumers.filter(
      (c) => this.p.run(this.id).branches[c.repo] === undefined,
    );
    if (missing.length === 0) return;
    const branches: Record<string, { branch: string; base: string }> = {};
    for (const { repo: name } of missing) {
      const repo = this.p.repo(name);
      if (repo.path === ".") {
        const base = await gitOk(["rev-parse", "HEAD"], { cwd: this.p.root });
        branches[name] = { branch: changeBranch(this.id), base };
      } else {
        const b = await branchSubmodule(this.p.root, repo, this.id);
        branches[name] = { branch: b.branch, base: b.base };
      }
    }
    const updated = await this.p.update(this.id, (d) => {
      Object.assign(d.branches, branches);
    });
    this.p.emit("run.branches", { branches: updated.branches });
  }

  /**
   * Syncs each step, records it in the run and reports it. Returns the first failure's reason
   * (the later steps stay stale in the run and are retried by `#ensureArtifacts`).
   */
  async #syncSteps(steps: readonly SyncStep[]): Promise<string | undefined> {
    for (const step of steps) {
      await this.#branchConsumers(step);
      const result = await syncStep({
        root: this.p.root,
        config: this.p.config,
        id: this.id,
        step,
        run: () => this.p.run(this.id),
      });
      if (result.status === "skipped") continue;
      const report = await reportStepResult(this.p, this.id, result);
      if (report.failure !== undefined) {
        progressLine(this.p, "always", `  ✗ ${report.failure}`);
        return report.failure;
      }
      for (const c of report.changed) {
        progressLine(
          this.p,
          "normal",
          `  ⇉ artifact ${result.name} → ${c.repo} (${c.paths.join(", ")})`,
        );
      }
    }
    return undefined;
  }

  /**
   * Before a consumer task starts: a provider change that its artifacts or pins have not
   * caught up with (the merge-time sync failed, or the run was resumed) is synced now. A
   * failure is transient, so no retry budget is spent and repeats pause the change.
   */
  async #ensureArtifacts(repoName: string): Promise<string | undefined> {
    const stale: SyncStep[] = [];
    for (const step of artifactSteps(this.p.config)) {
      if (!step.consumers.some((c) => c.repo === repoName)) continue;
      const providerDir = this.p.repoDir(this.p.repo(step.provider));
      const branch = changeBranch(this.id);
      const run = this.p.run(this.id);
      if (!(await refExists(providerDir, `refs/heads/${branch}`))) continue;
      const head = await revParse(providerDir, `refs/heads/${branch}`);
      const synced = run.artifacts[step.key]?.providerHead;
      if (synced === head) continue;
      // Without a sync yet, everything the provider did on this change counts.
      const from = synced ?? run.branches[step.provider]?.base;
      if (from === undefined) continue;
      const changed = (
        await gitOk(["diff", "--name-only", `${from}..${branch}`], { cwd: providerDir })
      )
        .split("\n")
        .filter((l) => l !== "");
      if (triggeredSteps([step], step.provider, changed).length > 0) stale.push(step);
    }
    return this.#syncSteps(stale);
  }

  /** Emits `task.started`; the scheduler's own event is skipped once bound (see `implement`). */
  #announceStarted(task: TaskState, ctx: AttemptContext, base?: string): void {
    this.p.emit("task.started", {
      task: taskRef(task),
      attempt: ctx.attempt,
      ...(base === undefined ? {} : { base }),
    });
  }

  /**
   * Everything before the agent runs: waits for the graph, vendors artifacts, finds the
   * worktree, brings a kept one up to the change-branch head and records the base. Every
   * path, also a failure, ends in one `task.started`.
   */
  async #begin(
    task: TaskState,
    ctx: AttemptContext,
  ): Promise<{ readonly dir: string } | { readonly transient: string }> {
    let begun: { readonly dir: string } | { readonly transient: string };
    let base: string | undefined;
    try {
      // ADR-0007: the graph this task queries must already contain its dependencies' merges.
      const run = this.p.run(this.id);
      const needed = Math.max(
        0,
        ...task.deps.map((d) => run.tasks.find((t) => t.id === d)?.mergeSeq ?? 0),
      );
      await this.graph.waitFor(needed);
      // Before the worktree exists, so it starts from a branch that has the vendored files.
      const stale = await this.#ensureArtifacts(task.repo);
      if (stale !== undefined) {
        begun = { transient: stale };
      } else {
        const { dir, created } = await this.#workdir(task);
        if (!created && !this.#serial) await this.#rebaseKept(task, ctx, dir);
        base = await this.#base(dir);
        const recorded = base;
        await this.p.update(this.id, (d) => {
          const t = d.tasks.find((x) => x.id === task.id);
          if (t) {
            t.base = recorded;
            recordTask(t, "base", recorded);
          }
        });
        begun = { dir };
      }
    } catch (err: unknown) {
      this.#announceStarted(task, ctx);
      throw err;
    }
    this.#announceStarted(task, ctx, base);
    return begun;
  }

  /** A kept worktree starts the attempt on the current `change/<id>` head (task-recovery). */
  async #rebaseKept(task: TaskState, ctx: AttemptContext, dir: string): Promise<void> {
    const patchFile = join(
      this.p.root,
      ".factory/runs",
      this.id,
      "stale",
      `${task.id}-${ctx.attempt}.patch`,
    );
    const res = await rebaseTaskWorktree({ worktree: dir, id: this.id, patchFile });
    if (res.outcome === "current") return;
    this.p.emit("task.rebased", {
      task: taskRef(task),
      from: res.from,
      onto: res.onto,
      outcome: res.outcome,
      ...(res.patch === undefined ? {} : { patch: res.patch }),
    });
    const short = res.onto.slice(0, 7);
    this.p.out(
      res.patch === undefined
        ? `  ↺ [${task.id}] rebased onto ${short}`
        : `  ↺ [${task.id}] reset to ${short}; stale work saved to ${res.patch}`,
    );
  }

  /**
   * Must/should findings of a test task about non-test files are implementation gaps: each
   * becomes a `fix-<repo>-gap-<k>` task the test task waits for (at most 2 rounds).
   */
  async #testGaps(
    task: TaskState,
    findings: readonly Finding[],
  ): Promise<AttemptResult | undefined> {
    const globs = profilesFor(repoLanguages(this.p.repo(task.repo))).flatMap((pr) => [
      ...pr.testGlobs,
    ]);
    const gaps = findings.filter(
      (f) =>
        f.severity !== "nice" &&
        f.file !== undefined &&
        !isSpecPath(f.file) &&
        !globs.some((g) => f.file !== undefined && opencodeGlobRegExp(g).test(f.file)),
    );
    if (gaps.length === 0) return undefined;
    if (task.gapRounds >= 2) {
      const list = gaps
        .map((f) => `${f.file}${f.line ? `:${f.line}` : ""} ${f.problem.split("\n")[0]}`)
        .join("; ");
      return {
        status: "blocked",
        reason: `implementation gaps remain after 2 fix rounds: ${list}`,
      };
    }
    const prefix = `fix-${task.repo}-gap-`;
    const added: { id: string; finding: Finding }[] = [];
    await this.p.update(this.id, (d) => {
      let k = Math.max(
        0,
        ...d.tasks.map((t) => (t.id.startsWith(prefix) ? Number(t.id.slice(prefix.length)) : 0)),
      );
      const self = d.tasks.find((t) => t.id === task.id);
      if (self === undefined) return;
      for (const finding of gaps) {
        const state = TaskState.parse({
          id: `${prefix}${++k}`,
          title: findingTaskTitle(finding),
          repo: task.repo,
          deps: [],
          touches: findingTouches([finding]),
          kind: "review-fix",
          finding,
          status: "pending",
        });
        recordTask(state, "added", "review-fix");
        d.tasks.push(state);
        self.deps.push(state.id);
        added.push({ id: state.id, finding });
      }
      self.gapRounds += 1;
    });
    for (const { id, finding } of added) {
      const file = packPath(this.p.root, this.id, id);
      mkdirSync(join(file, ".."), { recursive: true });
      writeFileSync(file, findingPack(finding));
      this.p.emit("task.queued", {
        task: { id, repo: task.repo, title: findingTaskTitle(finding) },
        attempt: 1,
      });
    }
    return {
      status: "requeued",
      reason: `implementation gaps: ${added.map((a) => a.id).join(", ")}`,
    };
  }

  /** The task's budget cap violation, if any, emitting its warn-threshold line once. */
  #taskBudget(taskId: string) {
    const check = checkTaskBudget({
      config: this.p.config,
      run: this.p.run(this.id),
      root: this.p.root,
      id: this.id,
      task: taskId,
    });
    for (const warning of check.warnings ?? []) this.p.warnBudget(warning);
    if (check.exceeded !== undefined) this.p.markBudgetExceeded(check.exceeded);
    return check.exceeded;
  }

  async attempt(task: TaskState, ctx: AttemptContext): Promise<AttemptResult> {
    const begun = await this.#begin(task, ctx);
    if ("transient" in begun) return { status: "transient", reason: begun.transient };
    const { dir } = begun;
    const preBudget = this.#taskBudget(task.id);
    if (preBudget !== undefined) return { status: "budget", reason: preBudget.reason };
    if (this.#serial) await this.#claimCheckout(task, dir);
    else if (!task.installed) {
      // Until it succeeds, also in a kept worktree. A failure (registry down) is not the
      // task's: no budget is spent, and repeats pause the change (audit P12).
      const installed = await installFor(this.p, task.id, this.p.repo(task.repo), dir);
      if (installed.failure !== undefined) {
        const failed = installed.failure;
        return {
          status: "transient",
          reason: `dependency install failed in ${failed.dir}: ${failed.detail ?? ""}`.trim(),
        };
      }
      await this.p.update(this.id, (d) => {
        const t = d.tasks.find((x) => x.id === task.id);
        if (t) t.installed = true;
      });
    }
    const pack = existsSync(packPath(this.p.root, this.id, task.id))
      ? readFileSync(packPath(this.p.root, this.id, task.id), "utf8")
      : "";
    const gates = gateCommands(this.p, task, dir);
    const isTest = task.kind === "test";
    const prompt = isTest
      ? testerPrompt({
          task,
          spec: cappedSpec(this.p, this.id),
          testGlobs: this.#context(task, dir).testGlobs ?? [],
          gates,
          instructions: instructionPaths(this.p.config, task.repo),
        })
      : taskPrompt({
          task,
          pack,
          gates,
          testGlobs: this.#context(task, dir).testGlobs ?? [],
          ...(ctx.feedback === undefined ? {} : { feedback: ctx.feedback }),
        });

    const headBefore = (await gitOk(["rev-parse", "HEAD"], { cwd: dir })).trim();
    const routed = agentForTask(this.p.config, task.repo, task.touches);
    let res: AgentResult;
    try {
      res = await withTaskBudget(task.id, () =>
        this.p.call({
          changeId: this.id,
          agent: isTest ? "tester" : routed.agent,
          role: isTest ? "tester" : "implementer",
          modelRole: isTest ? "tester" : "implementer",
          context: this.#context(task, dir),
          title: `${this.id} ${task.id} attempt ${ctx.attempt}`,
          label: task.title,
          step: task.id,
          kind: "attempt",
          attempt: ctx.attempt,
          prompt:
            isTest && ctx.feedback
              ? `${prompt}\n\nPrevious attempt failed:\n${fence(ctx.feedback)}`
              : prompt,
        }),
      );
    } catch (err: unknown) {
      if (err instanceof BudgetExceededError && err.exceeded.scope === "task") {
        return { status: "budget", reason: taskBudgetReason(task.id, err.exceeded) };
      }
      throw err;
    }
    if (res.handoff) {
      await this.p.update(this.id, (d) => {
        d.handoffs[task.id] = res.handoff;
      });
    }
    const postBudget = this.#taskBudget(task.id);
    if (postBudget !== undefined) return { status: "budget", reason: postBudget.reason };
    if (res.outcome === "interrupted") return { status: "error", reason: "session interrupted" };
    if (res.handoff === undefined) return { status: "error", reason: res.problem ?? "no handoff" };
    if (task.kind === "test") {
      const gap = await this.#testGaps(task, res.handoff.findings ?? []);
      if (gap !== undefined) return gap;
    }
    if (res.handoff.status === "blocked") {
      const why =
        [...res.handoff.openQuestions, ...res.handoff.risks].join("; ") || "agent reported blocked";
      this.p.emit("task.blocked", { task: taskRef(task), reason: why, attempt: ctx.attempt });
      return { status: "blocked", reason: why };
    }

    await this.#foldAgentCommits(task, dir, headBefore);
    const violations = await this.#audit(task, dir);
    if (violations.length > 0) {
      return {
        status: "gate-failed",
        output: `edits outside your scope were reverted:\n${violations.join("\n")}`,
      };
    }
    // The gates check the work as the repo defined them when the change started.
    const changeBase = this.p.run(this.id).branches[task.repo]?.base;
    if (changeBase !== undefined) {
      const names = Object.values(this.p.config.gates.scripts).filter(
        (n): n is string => typeof n === "string",
      );
      const redefined = await changedGateDefinitions(dir, changeBase, names);
      if (redefined.length > 0) {
        return {
          status: "gate-failed",
          output: `you changed how your work is checked; revert these gate definitions:\n${redefined.join("\n")}`,
        };
      }
    }
    const report = await this.#gates(task, dir);
    if (!report.passed) {
      const output = report.results
        .filter((r) => r.status !== "pass" && r.status !== "skipped")
        .map((r) => `[${r.name ?? r.type}] ${r.command ?? ""}\n${r.output}`)
        .join("\n\n");
      return {
        status: "gate-failed",
        // Every attempt is a fresh session: it needs the whole output, not a diff (audit P1).
        output: isRepeat(ctx.feedback, output) ? `${REPEAT_NOTE}\n${output}` : output,
      };
    }
    // Follow-up kinds have a fixed commit type; spec tasks derive it from the title.
    const type = task.kind === "test" ? "test" : task.kind === "task" ? undefined : "fix";
    const style: CommitStyle = {
      style: this.p.config.commits.style,
      ...(this.p.config.commits.scopes ? { scope: task.repo } : {}),
      subjectMaxLength: this.p.config.commits.subjectMaxLength,
    };
    let commit: string | undefined;
    try {
      commit =
        type === "fix" && task.finding !== undefined
          ? await commitAll(
              dir,
              reviewFixSubject(task.finding, style),
              { "Change-Id": this.id, Task: task.id },
              findingPack(task.finding),
            )
          : await commitTask(dir, this.id, task.id, task.title, type, style);
    } catch (err: unknown) {
      // Only a timeout here follows the gates; one in #begin must not mark them passed.
      if (err instanceof CommitTimeoutError) err.afterGates = true;
      throw err;
    }
    this.p.emit("task.passed", {
      task: taskRef(task),
      attempt: ctx.attempt,
      ...(commit ? { commit } : {}),
    });
    return { status: "passed", ...(commit ? { commit } : {}) };
  }

  /** Merges the task (inside its repo's queue); `syncAfterMerge` then syncs what the merge triggered. */
  async merge(task: TaskState): Promise<MergeResult> {
    const repoDir = this.p.repoDir(this.p.repo(task.repo));
    const branch = changeBranch(this.id);
    const before = (await refExists(repoDir, `refs/heads/${branch}`))
      ? await revParse(repoDir, `refs/heads/${branch}`)
      : undefined;
    const result = await this.#merge(task);
    if (result.status !== "merged") return result;
    // Serial tasks commit straight onto the branch, so the task's own commit is the change.
    const range =
      this.#serial && task.commit !== undefined
        ? [`${task.commit}^`, task.commit]
        : before === undefined
          ? undefined
          : [before, await revParse(repoDir, `refs/heads/${branch}`)];
    if (range === undefined || range[0] === range[1]) return result;
    const diff = await git(["diff", "--name-only", ...range], { cwd: repoDir });
    const changed = diff.stdout.split("\n").filter((l) => l !== "");
    const steps = triggeredSteps(artifactSteps(this.p.config), task.repo, changed);
    if (steps.length > 0) this.#pendingSync.set(task.id, steps);
    return result;
  }

  /**
   * Syncs the artifacts and pins the task's merge triggered (it stays merged on failure).
   * Called after the merge left its repo's queue: a sync takes the consumers' queues, so two
   * repos that feed each other would otherwise wait on each other forever.
   */
  async syncAfterMerge(task: TaskState): Promise<string | undefined> {
    const steps = this.#pendingSync.get(task.id);
    if (steps === undefined) return undefined;
    this.#pendingSync.delete(task.id);
    try {
      return await this.#syncSteps(steps);
    } catch (err: unknown) {
      // The merge stands: a locked signer or git failure pauses the run instead of failing the task.
      return err instanceof Error ? err.message : String(err);
    }
  }

  async #merge(task: TaskState): Promise<MergeResult> {
    const repo = this.p.repo(task.repo);
    const repoDir = this.p.repoDir(repo);
    if (this.#serial) {
      // A task commit that timed out on its signer: replay it (a second timeout throws again
      // and keeps the marker) so the work is not left uncommitted for the next task.
      const pending = await readPendingCommit(repoDir);
      if (pending) {
        await commitAll(repoDir, pending.subject, pending.trailers, pending.body);
        await clearPendingCommit(repoDir);
      }
      await this.p.update(this.id, (d) => {
        if (d.serialOwner[task.repo] === task.id) delete d.serialOwner[task.repo];
      });
      return { status: "merged", commit: await gitOk(["rev-parse", "HEAD"], { cwd: repoDir }) };
    }
    const branch = taskBranch(this.id, task.id);
    const path = worktreePath(this.p.root, this.id, repo.name, task.id);
    // Idempotent on resume: a branch already contained in change/<id> (or gone with its worktree).
    if (!existsSync(path)) {
      const merged =
        !(await refExists(repoDir, `refs/heads/${branch}`)) ||
        (
          await git(["merge-base", "--is-ancestor", branch, changeBranch(this.id)], {
            cwd: repoDir,
          })
        ).code === 0;
      if (merged)
        return {
          status: "merged",
          commit: await gitOk(["rev-parse", changeBranch(this.id)], { cwd: repoDir }),
        };
    }
    const outcome = await mergeTask({
      repoDir,
      id: this.id,
      worktree: { path, branch, created: false },
      regate: async (wt) => {
        const report = await this.#gates(task, wt, "gates after rebase");
        this.#lastRegate.set(task.id, report);
        return report.passed;
      },
    });
    if (outcome.status === "merged") return { status: "merged", commit: outcome.head };
    if (outcome.status === "conflict") return { status: "conflict", conflicts: outcome.conflicts };
    const report = this.#lastRegate.get(task.id);
    const output =
      report?.results
        .filter((r) => r.status !== "pass" && r.status !== "skipped")
        .map((r) => `[${r.name ?? r.type}] ${r.output}`)
        .join("\n\n") ?? "gates failed after the rebase";
    return { status: "gates-failed", output };
  }

  async resolveConflict(task: TaskState, conflicts: readonly string[]): Promise<boolean> {
    const path = worktreePath(this.p.root, this.id, task.repo, task.id);
    const routed = agentForTask(this.p.config, task.repo, task.touches);
    const res = await withTaskBudget(task.id, () =>
      this.p.call({
        changeId: this.id,
        agent: routed.agent,
        role: "implementer",
        modelRole: "implementer",
        context: { ...this.#context(task, path), touches: ["**"] },
        title: `${this.id} ${task.id} resolve conflicts`,
        step: task.id,
        kind: "conflict",
        prompt: conflictPrompt(task, conflicts),
      }),
    );
    if (res.handoff?.status !== "done") return false;
    for (const file of conflicts) {
      const abs = join(path, file);
      if (existsSync(abs) && /^(<{7}|={7}|>{7})( |$)/m.test(readFileSync(abs, "utf8")))
        return false;
    }
    return true;
  }

  async reset(task: TaskState): Promise<void> {
    const repo = this.p.repo(task.repo);
    const repoDir = this.p.repoDir(repo);
    const path = worktreePath(this.p.root, this.id, repo.name, task.id);
    if (existsSync(path)) {
      await abortRebase(path);
      await gitOk(["worktree", "remove", "--force", path], { cwd: repoDir });
    }
    await git(["branch", "-q", "-D", taskBranch(this.id, task.id)], { cwd: repoDir });
  }

  async afterMerge(task: TaskState, seq: number): Promise<void> {
    appendLog(this.p.root, this.id, {
      kind: "merged",
      task: task.id,
      repo: task.repo,
      mergeSeq: seq,
    });
    // Incremental, serialised and coalesced; dependents wait for coverage in attempt().
    this.graph.request(seq);
  }
}

const findingKey = (f: Finding): string => `${f.file ?? ""}:${f.line ?? ""}:${f.problem}`;

/**
 * A review-fix task that blocks because the real fix belongs to the spec is not a code
 * failure: the reviewer pointed at a code file but asked for a wording change the implementer
 * may not make. Move its finding to `specFindings`, drop the impossible task (so a later
 * `resume` cannot dead-end on it), and let the caller pause for `reword`/`reapprove`.
 */
async function routeBlockedSpecFixes(
  p: Pipeline,
  id: string,
  runner: PipelineTaskRunner,
): Promise<ReadonlySet<string>> {
  const run = p.run(id);
  const routed = run.tasks.filter(
    (t) =>
      t.status === "failed" &&
      t.kind === "review-fix" &&
      t.finding !== undefined &&
      /\bopenspec\b/i.test(t.lastError ?? ""),
  );
  if (routed.length === 0) return new Set();
  const ids = new Set(routed.map((t) => t.id));
  for (const task of routed) {
    await runner.reset(task);
    appendLog(p.root, id, {
      kind: "spec-routed",
      task: task.id,
      reason: task.lastError ?? "",
      finding: task.finding,
    });
  }
  await p.update(id, (d) => {
    const seen = new Set(d.specFindings.map(findingKey));
    for (const task of routed) {
      const finding = task.finding;
      if (finding === undefined) continue;
      const key = findingKey(finding);
      if (seen.has(key)) continue;
      seen.add(key);
      d.specFindings.push(finding);
    }
    d.tasks = d.tasks.filter((t) => !ids.has(t.id));
  });
  // After the run file drops them, so replay never removes a task the file still keeps.
  for (const task of routed) {
    p.emit("task.removed", { task: taskRef(task), reason: "routed to spec findings" });
  }
  return ids;
}

/**
 * The intake session runs before the run id exists, so it cannot emit through the session
 * choke point. Its ledger entry is replayed once when implementation starts, keeping the
 * stream's aggregated usage equal to the ledger (spec: usage parity).
 */
function backfillIntakeUsage(p: Pipeline, id: string): void {
  if (!p.bound) return;
  const logged = new Set(
    readEventLines(p.root, id).lines.flatMap((line) =>
      line.event?.type === "usage.delta" ? [line.event.data.step] : [],
    ),
  );
  if (logged.has("intake")) return;
  for (const entry of loadUsage(p.root, id).entries) {
    if (entry.step !== "intake") continue;
    p.emit("usage.delta", {
      step: entry.step,
      agent: entry.agent,
      model: entry.model,
      usage: entry.usage,
    });
  }
}

/** §7 step 6–7: run the task DAG until every task merged, or the change pauses. */
export async function implement(p: Pipeline, id: string): Promise<RunSummary> {
  const run = loadRun(p.root, id);
  if (run === undefined) throw new PreconditionError(`no change ${id}`);
  backfillIntakeUsage(p, id);
  const pending = run.tasks.filter((t) => t.status !== "merged").length;
  p.progress.setChangeId(id);
  p.out(
    `▶ implement: ${pending} task${pending === 1 ? "" : "s"} (max ${p.config.parallel.maxAgents} agents)`,
  );
  const started = p.progress.now();
  const graph = new GraphUpdater(
    async () => {
      const result = await updateGraph(p.root, { changeId: id });
      if (!result.ok) p.out(`  ! graph update failed: ${result.error ?? ""}`);
    },
    run.graphSeq,
    async (seq) => {
      await p.update(id, (d) => {
        d.graphSeq = Math.max(d.graphSeq, seq);
      });
    },
  );
  // After a crash, merges the graph has not seen yet are covered first.
  if (run.mergeSeq > run.graphSeq) graph.request(run.mergeSeq);
  const runner = new PipelineTaskRunner(p, id, graph);
  const scheduler = new Scheduler({
    root: p.root,
    id,
    maxAgents: p.config.parallel.maxAgents,
    maxRetries: p.config.gates.maxRetries,
    ...(p.config.parallel.withinRepo === "serial"
      ? { serialRepos: p.codeRepos().map((r) => r.name) }
      : {}),
    runner,
    signal: p.deps.signal,
    // Once bound, `attempt()` emits `task.started` itself, after it knows the base.
    observe: (event) => {
      if (!(p.bound && event.type === "started")) emitTaskEvent(p, event);
    },
    onSkipped: (task, reason) => p.emit("task.skipped", { task: taskRef(task), reason }),
  });
  const summary = await scheduler.run();
  // A task-cap stop that crossed in-turn marked `budgetExceeded`; the scheduler already paused,
  // so drive's budget path sees the pause as done and this keeps the replay event complete.
  if (
    summary.status === "paused" &&
    p.budgetExceeded !== undefined &&
    p.run(id).pausedReason === "budget"
  ) {
    p.emit("run.paused", { reason: "budget" });
  }
  // Reviews and later tasks read the graph; let the last update finish.
  await graph.idle();
  const routed =
    summary.status === "aborted" ? new Set<string>() : await routeBlockedSpecFixes(p, id, runner);
  const remaining = p.run(id).tasks;
  const merged = remaining.filter((t) => t.status === "merged").map((t) => t.id);
  const adjusted: RunSummary =
    summary.status === "aborted"
      ? summary
      : {
          ...summary,
          status: remaining.every((t) => t.status === "merged") ? "complete" : "paused",
          merged,
          failed: summary.failed.filter((taskId) => !routed.has(taskId)),
        };
  // Documented rule for the usage ledger: `usage.delta` is emitted exactly once per recorded
  // entry, at the single session choke point (`Pipeline.#call`); implementation emits none.
  const elapsed = p.progress.now() - started;
  const counts: TaskCounts = {
    merged: adjusted.merged.length,
    failed: adjusted.failed.length,
    cancelled: adjusted.cancelled.length,
    pending: adjusted.pending.length,
    total: remaining.length,
  };
  if (counts.total > 0) progressLine(p, "always", p.progress.implementSummaryText(counts, elapsed));
  return adjusted;
}
