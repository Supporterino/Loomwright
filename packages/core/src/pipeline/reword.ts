import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
  type Approval,
  type ApprovalHistoryEntry,
  readApproval,
  specHash,
  writeApproval,
} from "../approval/approval.ts";
import { PreconditionError } from "../errors.ts";
import { writeCommand } from "../events/inbox.ts";
import { git, gitOk } from "../exec.ts";
import { branchSubmodule } from "../git/branching.ts";
import { commitPaths } from "../git/commit.ts";
import { changeBranch, currentBranch } from "../git/repo.ts";
import { taskBranch, worktreePath } from "../git/worktrees.ts";
import type { Finding } from "../handoff/schema.ts";
import { appendLog } from "../logs/log.ts";
import { checkDesign } from "../openspec/cli.ts";
import { auditChanges, type SessionContext } from "../policy/scope.ts";
import { type ActiveLock, claimActive } from "../state/active.ts";
import { loadRun, now, type RunState, type TaskState } from "../state/run.ts";
import type { DagTask } from "../tasks/dag.ts";
import { type ParsedTask, parseTasks } from "../tasks/parse.ts";
import { checkTool } from "../tools.ts";
import { capText } from "../util/cap.ts";
import type { AgentResult, Pipeline } from "./context.ts";
import { specDir } from "./design.ts";
import { packPath } from "./implement.ts";
import { rewordPrompt, rewordRepairPrompt } from "./prompts.ts";
import { type Replan, replanTasks } from "./replan.ts";

/**
 * `reword` and `reapprove`: the only ways past an approval hash after implementation started.
 * Both commit the change folder on `change/<id>` and re-stamp `.factory/approvals/<id>.json`
 * without reloading the run's tasks (which `approve` would do). `reword` runs the architect
 * over review findings; `reapprove` accepts a hand edit.
 */

const CHANGE_PHASES: ReadonlySet<string> = new Set([
  "queued",
  "implementing",
  "reviewing",
  "contracts",
  "full-suite",
  "closing",
  "paused",
  "aborted",
]);

const MAX_HISTORY = 20;

export interface RewordOptions {
  /** Findings to apply; defaults to the run's recorded `specFindings`. */
  readonly findings?: readonly Finding[];
  /** Free-form instruction for the architect (with or without findings). */
  readonly request?: string;
  /** Run the architect, show the result, then restore the spec and keep the findings. */
  readonly dryRun?: boolean;
}

export interface RewordResult {
  readonly changed: boolean;
  readonly approval: Approval;
  readonly specCommit: string;
  /** Findings still unresolved (empty after a successful reword). */
  readonly findings: readonly Finding[];
}

export interface ReapproveResult {
  readonly changed: boolean;
  readonly approval: Approval;
  readonly specCommit: string;
}

const specPath = (id: string): string => `openspec/changes/${id}`;

/** Stable identity for a finding across a `structuredClone` of the run state. */
const findingKey = (f: Finding): string =>
  JSON.stringify([f.severity, f.file ?? "", f.line ?? 0, f.what, f.problem, f.fix, f.impact]);

/** Phase and approval checks shared by every command that works on an approved spec. */
function loadRewordable(p: Pipeline, id: string): RunState {
  const run = loadRun(p.root, id);
  if (run === undefined) {
    throw new PreconditionError(`${id} has no run state`, [
      `run \`loomwright run "..."\` or \`loomwright adopt ${id}\` first`,
    ]);
  }
  if (run.phase === "done")
    throw new PreconditionError(`${id} is closed; its spec has been archived`);
  if (!CHANGE_PHASES.has(run.phase)) {
    throw new PreconditionError(`${id} is not approved yet (phase ${run.phase})`, [
      `run \`loomwright approve ${id}\` first`,
    ]);
  }
  if (readApproval(p.root, id) === undefined) {
    throw new PreconditionError(`${id} is not approved`, [
      `run \`loomwright approve ${id}\` first`,
    ]);
  }
  return run;
}

/** The change folder exists and its checkout is on the change branch. */
async function assertSpecCheckout(p: Pipeline, run: RunState, id: string): Promise<string> {
  const dir = specDir(p, run.draft);
  if (!existsSync(join(dir, "openspec", "changes", id))) {
    throw new PreconditionError(`${id}'s spec folder is gone`, [
      "the change was archived or removed; there is nothing left to reword",
    ]);
  }
  const branch = await currentBranch(dir);
  if (branch !== changeBranch(id)) {
    throw new PreconditionError(
      `the spec of ${id} must be on ${changeBranch(id)}, but ${dir} is on ${branch ?? "a detached HEAD"}`,
      [`switch ${dir} to ${changeBranch(id)} before retrying`],
    );
  }
  return dir;
}

const busyError = (id: string, holder: ActiveLock): PreconditionError =>
  new PreconditionError(
    `${holder.changeId} is the active change; finish or abort it before rewording ${id}`,
  );

const stopFirstError = (id: string, pid: number | null): PreconditionError =>
  new PreconditionError(`${id} is being driven by pid ${pid}; stop it first`, [
    "wait for it to pause, or run `loomwright abort <id>`",
  ]);

/** Phase, lock, approval and branch checks shared by both commands. */
async function assertRewordable(p: Pipeline, id: string): Promise<{ run: RunState; dir: string }> {
  const run = loadRewordable(p, id);
  // Claim the workspace for the duration of the command: a live driver means a resume is
  // running, and another change would put the AI repo on the wrong branch.
  const claim = await claimActive(p.root, id);
  if (claim.status === "busy") throw busyError(id, claim.holder);
  if (claim.status === "running") throw stopFirstError(id, claim.holder.pid);
  const dir = await assertSpecCheckout(p, run, id);
  return { run, dir };
}

/** Reads the change's spec files the way `implement.specText` does, from any spec dir. */
function readSpec(dir: string, id: string): string {
  const base = join(dir, "openspec", "changes", id, "specs");
  if (!existsSync(base)) return "";
  const out: string[] = [];
  const walk = (d: string, rel: string): void => {
    for (const name of readdirSync(d).sort()) {
      const abs = join(d, name);
      if (statSync(abs).isDirectory()) walk(abs, `${rel}${name}/`);
      else if (name.endsWith(".md"))
        out.push(`### specs/${rel}${name}\n${readFileSync(abs, "utf8").trim()}`);
    }
  };
  walk(base, "");
  return out.join("\n\n");
}

/** Every file under the change folder, so a failed session can be rolled back byte-for-byte. */
function snapshotSpec(dir: string, id: string): Map<string, Buffer> {
  const base = join(dir, "openspec", "changes", id);
  const files = new Map<string, Buffer>();
  const walk = (d: string, rel: string): void => {
    if (!existsSync(d)) return;
    for (const name of readdirSync(d)) {
      const abs = join(d, name);
      const next = rel === "" ? name : `${rel}/${name}`;
      if (statSync(abs).isDirectory()) walk(abs, next);
      else files.set(next, readFileSync(abs));
    }
  };
  walk(base, "");
  return files;
}

function restoreSpec(dir: string, id: string, snapshot: Map<string, Buffer>): void {
  const base = join(dir, "openspec", "changes", id);
  const current = new Set<string>();
  const walk = (d: string, rel: string): void => {
    if (!existsSync(d)) return;
    for (const name of readdirSync(d)) {
      const abs = join(d, name);
      const next = rel === "" ? name : `${rel}/${name}`;
      if (statSync(abs).isDirectory()) walk(abs, next);
      else current.add(next);
    }
  };
  walk(base, "");
  for (const rel of current) {
    if (!snapshot.has(rel)) rmSync(join(base, rel), { force: true });
  }
  for (const [rel, content] of snapshot) {
    const abs = join(base, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }
}

/** Path → content hash of every file git reports as changed or untracked. */
async function fingerprint(dir: string): Promise<Map<string, string>> {
  const split = (text: string): string[] => text.split("\0").filter((x) => x !== "");
  const tracked = split(await gitOk(["diff", "--name-only", "-z", "HEAD", "--"], { cwd: dir }));
  const untracked = split(
    await gitOk(["ls-files", "--others", "--exclude-standard", "-z"], { cwd: dir }),
  );
  const out = new Map<string, string>();
  for (const rel of new Set([...tracked, ...untracked])) {
    const abs = join(dir, rel);
    out.set(
      rel,
      existsSync(abs) && statSync(abs).isFile()
        ? createHash("sha1").update(readFileSync(abs)).digest("hex")
        : "missing",
    );
  }
  return out;
}

function touchedSince(before: Map<string, string>, after: Map<string, string>): string[] {
  const paths = new Set([...before.keys(), ...after.keys()]);
  return [...paths].filter((path) => before.get(path) !== after.get(path));
}

async function revert(dir: string, path: string): Promise<void> {
  const inHead = (await git(["cat-file", "-e", `HEAD:${path}`], { cwd: dir })).code === 0;
  if (inHead) await gitOk(["checkout", "-q", "HEAD", "--", path], { cwd: dir });
  else {
    await git(["rm", "-q", "--cached", "--ignore-unmatch", "--", path], { cwd: dir });
    rmSync(join(dir, path), { force: true, recursive: true });
  }
}

/** Rolls a failed attempt back: the change folder from the snapshot, everything else to HEAD. */
async function rollback(
  dir: string,
  id: string,
  snapshot: Map<string, Buffer>,
  before: Map<string, string>,
): Promise<void> {
  restoreSpec(dir, id, snapshot);
  for (const path of touchedSince(before, await fingerprint(dir))) await revert(dir, path);
}

function dag(dir: string, id: string): ParsedTask[] {
  const file = join(dir, "openspec", "changes", id, "tasks.md");
  if (!existsSync(file)) return [];
  return parseTasks(readFileSync(file, "utf8")).tasks;
}

/** The task plan at an approved commit, when that file exists there. */
async function approvedDag(dir: string, id: string, commit: string): Promise<string | undefined> {
  const res = await git(["show", `${commit}:openspec/changes/${id}/tasks.md`], { cwd: dir });
  if (res.code !== 0) return undefined;
  return dagSignature(parseTasks(res.stdout).tasks);
}

/** What `reword` must not change: ids, repos, deps and touches (titles are wording). */
function dagSignature(tasks: readonly ParsedTask[]): string {
  return tasks
    .map((t) =>
      [t.id, t.repo ?? "", (t.deps ?? []).join(","), (t.touches ?? []).join(",")].join("\t"),
    )
    .join("\n");
}

async function diff(
  p: Pipeline,
  dir: string,
  id: string,
  range: string | undefined,
): Promise<void> {
  const args = ["diff", "--no-color", ...(range === undefined ? [] : [range]), "--", specPath(id)];
  const out = (await git(args, { cwd: dir })).stdout.trimEnd();
  if (out === "") return;
  p.out(capText(out, 400, `(diff truncated; run git ${args.join(" ")} in ${dir})`));
}

async function restamp(
  p: Pipeline,
  id: string,
  dir: string,
  specCommit: string,
  reason: string,
): Promise<Approval> {
  const prior = readApproval(p.root, id);
  if (prior === undefined) throw new PreconditionError(`${id} is not approved`);
  const entry: ApprovalHistoryEntry = {
    hash: prior.hash,
    specCommit: prior.specCommit,
    at: prior.approvedAt,
    reason,
  };
  const approval: Approval = {
    changeId: id,
    approver: prior.approver,
    specCommit,
    hash: specHash(dir, id),
    approvedAt: now(),
    history: [...(prior.history ?? []), entry].slice(-MAX_HISTORY),
  };
  writeApproval(p.root, approval);
  return approval;
}

/** Validates the change as `approve` would; throws when it no longer holds. */
async function validate(p: Pipeline, dir: string, id: string): Promise<DagTask[]> {
  const check = await checkDesign(
    p.root,
    dir,
    id,
    p.codeRepos().map((r) => r.name),
    p.config.contracts,
    { nonBlockingWarnings: p.config.openspec.nonBlockingWarnings },
  );
  for (const w of check.warnings) p.out(`⚠ openspec warning (non-blocking): ${w}`);
  if (check.issues.length > 0) throw new PreconditionError(`${id} does not validate`, check.issues);
  return check.tasks;
}

const taskRef = (task: TaskState): { id: string; repo: string; title: string } => ({
  id: task.id,
  repo: task.repo,
  title: task.title,
});

/** Branches the repos a new plan adds, as `activate` does; resumes an existing branch. */
async function branchNewRepos(
  p: Pipeline,
  id: string,
  repos: readonly string[],
): Promise<Record<string, { branch: string; base: string }>> {
  const out: Record<string, { branch: string; base: string }> = {};
  for (const name of repos) {
    const repo = p.repo(name);
    if (repo.path === ".") {
      out[name] = {
        branch: changeBranch(id),
        base: await gitOk(["rev-parse", "HEAD"], { cwd: p.root }),
      };
    } else {
      const b = await branchSubmodule(p.root, repo, id);
      out[name] = { branch: b.branch, base: b.base };
    }
  }
  return out;
}

/**
 * Drops a replaced or removed task's worktree and branch; both may already be gone. Commits and
 * uncommitted work are first saved to `.factory/runs/<id>/stale/<task>-replanned.patch`.
 */
async function dropTaskWork(p: Pipeline, id: string, task: TaskState): Promise<void> {
  const repo = p.repo(task.repo);
  const repoDir = p.repoDir(repo);
  const path = worktreePath(p.root, id, repo.name, task.id);
  if (existsSync(path)) {
    // Raw stdout (not `gitOk`): trimming would eat the last line of a patch.
    const commits = await git(["format-patch", "--stdout", `${changeBranch(id)}..HEAD`], {
      cwd: path,
    });
    await git(["add", "-A"], { cwd: path });
    const pending = await git(["diff", "--cached", "--binary", "HEAD"], { cwd: path });
    const saved = `${commits.code === 0 ? commits.stdout : ""}${pending.code === 0 ? pending.stdout : ""}`;
    if (saved !== "") {
      const file = join(p.root, ".factory/runs", id, "stale", `${task.id}-replanned.patch`);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, saved);
      p.out(`  ↺ [${task.id}] work of the replaced task saved to ${file}`);
    }
    await git(["worktree", "remove", "--force", path], { cwd: repoDir });
  }
  await git(["worktree", "prune"], { cwd: repoDir });
  await git(["branch", "-q", "-D", taskBranch(id, task.id)], { cwd: repoDir });
}

/** Swaps the run's unmerged tasks for the re-planned ones and emits what replay needs. */
async function applyReplan(
  p: Pipeline,
  id: string,
  run: RunState,
  plan: Extract<Replan, { ok: true }>,
  branches: Record<string, { branch: string; base: string }>,
): Promise<void> {
  const dropped = new Set([...plan.replaced, ...plan.removed]);
  for (const task of run.tasks) if (dropped.has(task.id)) await dropTaskWork(p, id, task);
  // A stale pack would describe the old task; ensureContextPacks regenerates missing ones.
  for (const taskId of dropped) rmSync(packPath(p.root, id, taskId), { force: true });
  const updated = await p.update(id, (d) => {
    d.tasks = plan.tasks;
    Object.assign(d.branches, branches);
  });
  p.bindRun(id);
  for (const task of run.tasks) {
    if (plan.removed.includes(task.id))
      p.emit("task.removed", { task: taskRef(task), reason: "removed by a re-plan" });
  }
  for (const task of updated.tasks) {
    if (plan.added.includes(task.id) || plan.replaced.includes(task.id))
      p.emit("task.queued", { task: taskRef(task), attempt: task.failures + 1 });
  }
  if (Object.keys(branches).length > 0) p.emit("run.branches", { branches: updated.branches });
  p.out(
    `✓ re-planned ${id}: ${plan.added.length} added, ${plan.replaced.length} replaced, ${plan.removed.length} removed; merged tasks kept`,
  );
}

/**
 * Accepts the spec as it is on disk: validates it, commits the change folder and re-stamps the
 * approval. The run's tasks are left untouched. `--dry-run` validates and shows the diff only.
 */
export async function reapprove(
  p: Pipeline,
  id: string,
  options: { readonly dryRun?: boolean; readonly allowPlanChange?: boolean } = {},
): Promise<ReapproveResult> {
  const { run, dir } = await assertRewordable(p, id);
  const prior = readApproval(p.root, id);
  if (prior === undefined) throw new PreconditionError(`${id} is not approved`);
  // Before validation, so the warning shows even when validation fails.
  const approvedWith = run.toolVersions.openspec;
  const openspec = await checkTool("openspec", p.root);
  if (approvedWith !== undefined && openspec.ok && openspec.version !== approvedWith) {
    p.out(`⚠ OpenSpec changed from ${approvedWith} to ${openspec.version} since approval`);
  }
  const planned = await validate(p, dir, id);
  const approved = await approvedDag(dir, id, prior.specCommit);
  let plan: Extract<Replan, { ok: true }> | undefined;
  if (approved !== undefined && approved !== dagSignature(dag(dir, id))) {
    if (options.allowPlanChange !== true) {
      throw new PreconditionError(`reapprove cannot change the task plan of ${id}`, [
        "the approved task ids, repos, deps and touches must stay the same; start a new change for a new plan",
        "use --allow-plan-change to re-plan the unmerged tasks (merged tasks must stay in tasks.md with the same repo)",
      ]);
    }
    const replan = replanTasks(run, planned);
    if (!replan.ok)
      throw new PreconditionError(`reapprove cannot re-plan ${id}`, [
        ...replan.problems,
        "merged tasks must stay in tasks.md with the same repo",
      ]);
    plan = replan;
  }

  if (options.dryRun) {
    p.out(`▶ reapprove ${id} (dry run)`);
    await diff(p, dir, id, prior.specCommit);
    if (plan !== undefined)
      p.out(
        `${id}: the plan would add ${plan.added.length}, replace ${plan.replaced.length} and remove ${plan.removed.length} task${plan.added.length + plan.replaced.length + plan.removed.length === 1 ? "" : "s"}`,
      );
    p.out(`${id}: nothing was committed or re-stamped`);
    return { changed: false, approval: prior, specCommit: prior.specCommit };
  }

  // Before the approval moves: a repo that cannot be branched must leave the run re-approvable.
  const branches = plan === undefined ? {} : await branchNewRepos(p, id, plan.newRepos);
  const commit = await commitPaths(dir, [specPath(id)], `docs(spec): reword ${id}`, {
    "Change-Id": id,
  });
  const specCommit =
    commit ?? (await gitOk(["log", "-1", "--format=%H", "--", specPath(id)], { cwd: dir })).trim();
  if (specCommit === "") throw new PreconditionError(`nothing committed for ${specPath(id)}`);
  const hash = specHash(dir, id);
  if (hash === prior.hash) {
    // The human explicitly accepts the spec as it is; any recorded findings are resolved.
    if (run.specFindings.length > 0) {
      await p.update(id, (d) => {
        d.specFindings = [];
      });
      p.out(
        `✓ ${id}: the spec is unchanged; cleared ${run.specFindings.length} spec finding${run.specFindings.length === 1 ? "" : "s"}`,
      );
      p.out(`next: \`loomwright resume ${id}\``);
    } else {
      p.out(`✓ ${id}: the spec is unchanged; the approval is still valid`);
    }
    return { changed: false, approval: prior, specCommit: prior.specCommit };
  }
  // Before the re-stamp: if this stops midway the approval still differs, so a retry re-plans.
  if (plan !== undefined) await applyReplan(p, id, run, plan, branches);
  const approval = await restamp(p, id, dir, specCommit, "manual re-approval");
  await p.update(id, (d) => {
    d.specFindings = [];
  });
  appendLog(p.root, id, {
    kind: "reapprove",
    approver: approval.approver,
    specCommit,
    hash: approval.hash,
    previous: prior.hash,
  });
  p.out(`▶ spec changes accepted:`);
  await diff(p, dir, id, `${prior.specCommit}..HEAD`);
  p.out(
    `✓ re-approved ${id} (spec ${specCommit.slice(0, 12)}, hash ${approval.hash.slice(0, 12)})`,
  );
  p.out(`next: \`loomwright resume ${id}\``);
  return { changed: true, approval, specCommit };
}

/** The live driver that now owns a queued reword. */
export interface RewordQueued {
  readonly pid: number;
}

/**
 * Queues a reword for this run's own live driver to apply at a safe point. Returns the driver
 * pid when the command was written, or undefined when the workspace is free for this process to
 * reword directly. Does not start an architect session or touch the spec.
 */
export async function queueReword(
  p: Pipeline,
  id: string,
  options: { readonly prompt?: string; readonly finding?: readonly number[] },
): Promise<RewordQueued | undefined> {
  const run = loadRewordable(p, id);
  const claim = await claimActive(p.root, id);
  if (claim.status === "busy") throw busyError(id, claim.holder);
  if (claim.status === "acquired") return undefined;
  if (run.rewords !== true) throw stopFirstError(id, claim.holder.pid);
  const pid = claim.holder.pid;
  // `running` implies a live pid (`driverAlive` rejects a null one); keep the types honest.
  if (pid === null) return undefined;
  await assertSpecCheckout(p, run, id);
  // Mirror `reword`: a queued request with nothing to apply can never succeed.
  const selected =
    options.finding === undefined || options.finding.length === 0
      ? run.specFindings.length
      : options.finding.length;
  if (selected === 0 && (options.prompt ?? "").trim() === "") {
    throw new PreconditionError(`${id} has no spec findings to reword`, [
      `pass an instruction: \`loomwright reword ${id} --prompt "..."\``,
    ]);
  }
  writeCommand(p.root, {
    command: "reword",
    runId: id,
    ...(options.prompt === undefined || options.prompt === "" ? {} : { prompt: options.prompt }),
    ...(options.finding === undefined || options.finding.length === 0
      ? {}
      : { finding: [...options.finding] }),
  });
  return { pid };
}

/**
 * Lets the architect revise the change's wording from review findings (or a prompt). The task
 * DAG must not change, the result must validate, and the approval is re-stamped. On any
 * failure the spec is restored and the findings stay recorded.
 */
export async function reword(
  p: Pipeline,
  id: string,
  options: RewordOptions = {},
): Promise<RewordResult> {
  const { run, dir } = await assertRewordable(p, id);
  const prior = readApproval(p.root, id);
  if (prior === undefined) throw new PreconditionError(`${id} is not approved`);

  const findings = options.findings ?? run.specFindings;
  const request = options.request?.trim() ?? "";
  if (findings.length === 0 && request === "") {
    throw new PreconditionError(`${id} has no spec findings to reword`, [
      `pass an instruction: \`loomwright reword ${id} --prompt "..."\``,
    ]);
  }
  // `questions.md` is machine-written by the answer paths and is outside the approval hash.
  const dirty = (
    await git(
      ["status", "--porcelain", "--", specPath(id), `:(exclude)${specPath(id)}/questions.md`],
      { cwd: dir },
    )
  ).stdout;
  if (dirty.trim() !== "") {
    throw new PreconditionError(`the spec of ${id} has uncommitted edits`, [
      `commit them, or run \`loomwright reapprove ${id}\` to accept them`,
    ]);
  }

  const beforeDag = dagSignature(dag(dir, id));
  const snapshot = snapshotSpec(dir, id);
  const before = await fingerprint(dir);
  p.out(
    `▶ reword: ${findings.length} finding${findings.length === 1 ? "" : "s"}${request === "" ? "" : " + instruction"}`,
  );

  let res: AgentResult;
  try {
    res = await p.call({
      changeId: id,
      agent: "architect",
      role: "architect",
      modelRole: "architect",
      context: { directory: dir, workspace: dir },
      title: `${id} reword`,
      step: "reword",
      prompt: rewordPrompt({
        id,
        spec: readSpec(dir, id),
        findings,
        ...(request === "" ? {} : { request }),
      }),
      retry: async (handoff, attempt) => {
        if (handoff?.status !== "done") return undefined;
        if (attempt > p.config.gates.maxRetries) return undefined;
        const { issues } = await checkDesign(
          p.root,
          dir,
          id,
          p.codeRepos().map((r) => r.name),
          p.config.contracts,
          { nonBlockingWarnings: p.config.openspec.nonBlockingWarnings },
        );
        return issues.length === 0 ? undefined : rewordRepairPrompt(issues);
      },
    });
  } catch (err) {
    await rollback(dir, id, snapshot, before);
    throw err;
  }

  const problem =
    res.handoff === undefined
      ? (res.problem ?? res.outcome)
      : res.handoff.status === "done"
        ? undefined
        : [...res.handoff.openQuestions, ...res.handoff.risks].join("; ") ||
          `the architect reported ${res.handoff.status}`;
  if (problem !== undefined) {
    await rollback(dir, id, snapshot, before);
    throw new PreconditionError(`the architect could not reword ${id}: ${problem}`);
  }

  const violated = touchedSince(before, await fingerprint(dir));
  const context: SessionContext = {
    sessionId: "reword",
    changeId: id,
    role: "architect",
    directory: dir,
    workspace: dir,
  };
  const violations = auditChanges(context, violated, true);
  if (violations.length > 0) {
    await rollback(dir, id, snapshot, before);
    throw new PreconditionError(
      `the architect edited outside the change's spec`,
      violations.map((v) => `${v.path}: ${v.reason}`),
    );
  }

  if (dagSignature(dag(dir, id)) !== beforeDag) {
    await diff(p, dir, id, undefined);
    await rollback(dir, id, snapshot, before);
    throw new PreconditionError(`the reword changed the approved task DAG`, [
      "a reword may only change wording; a new task plan needs a new change",
    ]);
  }

  try {
    await validate(p, dir, id);
  } catch (err) {
    if (options.dryRun) await diff(p, dir, id, undefined);
    await rollback(dir, id, snapshot, before);
    throw err;
  }

  if (options.dryRun) {
    await diff(p, dir, id, undefined);
    await rollback(dir, id, snapshot, before);
    p.out(`✓ ${id}: dry run; the spec was restored and the findings are kept`);
    return { changed: false, approval: prior, specCommit: prior.specCommit, findings };
  }

  if (specHash(dir, id) === prior.hash) {
    await rollback(dir, id, snapshot, before);
    p.out(`✓ ${id}: the architect made no spec changes; the findings are kept`);
    return { changed: false, approval: prior, specCommit: prior.specCommit, findings };
  }

  const commit = await commitPaths(dir, [specPath(id)], `docs(spec): reword ${id}`, {
    "Change-Id": id,
  });
  if (commit === undefined) {
    await rollback(dir, id, snapshot, before);
    throw new PreconditionError(`the reword could not be committed; the spec was restored`);
  }
  const specCommit = commit;
  const approval = await restamp(p, id, dir, specCommit, "reword: review findings applied");
  const applied = new Set(findings.map(findingKey));
  let remaining: Finding[] = [];
  await p.update(id, (d) => {
    remaining = d.specFindings.filter((f) => !applied.has(findingKey(f)));
    d.specFindings = remaining;
  });
  appendLog(p.root, id, {
    kind: "reword",
    specCommit,
    hash: approval.hash,
    previous: prior.hash,
    findings: findings.length,
    remaining: remaining.length,
    files: violated.filter((path) => path.startsWith(`${specPath(id)}/`)),
  });
  p.out("▶ spec changes applied:");
  await diff(p, dir, id, `${prior.specCommit}..HEAD`);
  p.out(
    `✓ reworded ${id} (spec ${specCommit.slice(0, 12)}, hash ${approval.hash.slice(0, 12)}, ${findings.length} finding${findings.length === 1 ? "" : "s"})`,
  );
  if (remaining.length > 0)
    p.out(
      `${remaining.length} finding${remaining.length === 1 ? "" : "s"} remain; run \`loomwright reword ${id}\` again`,
    );
  else p.out(`next: \`loomwright resume ${id}\``);
  return { changed: true, approval, specCommit, findings: remaining };
}
