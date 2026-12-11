import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { approvalFile, readApproval } from "../approval/approval.ts";
import type { FactoryConfig, RepoConfig } from "../config/schema.ts";
import { PreconditionError } from "../errors.ts";
import { git, gitOk } from "../exec.ts";
import { baseBranch } from "../git/change-repos.ts";
import { changeBranch, currentBranch } from "../git/repo.ts";
import { driverAlive, readActive, releaseActive, removeFromQueue } from "../state/active.ts";
import { factoryDir } from "../state/files.ts";
import { loadRun, PHASES, type Phase, type RunState } from "../state/run.ts";
import { specDirFor } from "./clarify.ts";

export interface DiscardOutcome {
  readonly id: string;
  /** Workspace-relative archive directory. */
  readonly archive: string;
  readonly removed: string[];
  readonly deletedBranches: string[];
}

export interface DiscardOptions {
  readonly force?: boolean;
  readonly now?: () => Date;
}

const UNAPPROVED: readonly Phase[] = PHASES.slice(0, PHASES.indexOf("awaiting-approval") + 1);

const isApproved = (root: string, id: string, run: RunState | undefined): boolean =>
  readApproval(root, id) !== undefined || (run !== undefined && !UNAPPROVED.includes(run.phase));

/** Copies `from` to `to` when it exists. */
function copyIfExists(from: string, to: string): void {
  if (existsSync(from)) cpSync(from, to, { recursive: true });
}

function archiveChange(root: string, id: string, run: RunState | undefined, at: Date): string {
  const rel = join(".factory", "discarded", `${id}-${at.toISOString().replace(/[:.]/g, "-")}`);
  const dest = join(root, rel);
  mkdirSync(dest, { recursive: true });
  const f = (...parts: string[]): string => factoryDir(root, ...parts);
  copyIfExists(f("runs", `${id}.json`), join(dest, `${id}.json`));
  copyIfExists(f("runs", id), join(dest, "run"));
  copyIfExists(f("events", `${id}.jsonl`), join(dest, `${id}.jsonl`));
  copyIfExists(f("context", id), join(dest, "context"));
  copyIfExists(approvalFile(root, id), join(dest, "approval.json"));
  copyIfExists(
    join(specDirFor(root, run?.draft), "openspec", "changes", id),
    join(dest, "openspec-change"),
  );
  return rel;
}

/** Removes `path` (relative to the root) and records it when something was there. */
function removePath(root: string, path: string, removed: string[]): void {
  const abs = join(root, path);
  if (!existsSync(abs)) return;
  rmSync(abs, { recursive: true, force: true });
  removed.push(path);
}

/** Directories of the worktrees under `.factory/worktrees/<id>/<repo>/<task>`, by repo name. */
function taskWorktrees(root: string, id: string): { repo: string; path: string }[] {
  const base = factoryDir(root, "worktrees", id);
  if (!existsSync(base)) return [];
  const found: { repo: string; path: string }[] = [];
  for (const repo of readdirSync(base)) {
    if (repo === ".opencode") continue;
    let tasks: string[] = [];
    try {
      tasks = readdirSync(join(base, repo));
    } catch {
      // Not a directory: no tasks to remove.
    }
    for (const task of tasks) found.push({ repo, path: join(base, repo, task) });
  }
  return found;
}

async function removeWorktrees(
  root: string,
  id: string,
  repos: readonly RepoConfig[],
  configured: boolean,
): Promise<void> {
  for (const entry of taskWorktrees(root, id)) {
    // Without a readable config every worktree is removed through the root's own list.
    const repo = repos.find((candidate) => candidate.name === entry.repo);
    const dir = repo === undefined ? (configured ? undefined : root) : join(root, repo.path);
    if (dir !== undefined) await git(["worktree", "remove", "--force", entry.path], { cwd: dir });
  }
  const dirs = new Set([root, ...repos.map((repo) => join(root, repo.path))]);
  for (const dir of dirs) if (existsSync(dir)) await git(["worktree", "prune"], { cwd: dir });
}

/** Moves a checkout off `change/<id>` so the branch can be deleted. */
async function moveOff(dir: string, id: string, args: readonly string[]): Promise<void> {
  const switched = await git(["switch", "-q", ...args], { cwd: dir });
  if (switched.code !== 0)
    throw new PreconditionError(`cannot leave ${changeBranch(id)} in ${dir}`, [
      switched.stderr.trim(),
      "commit or stash the changes there, then run discard again",
    ]);
}

async function deleteBranches(
  dir: string,
  id: string,
  label: string,
  deleted: string[],
): Promise<void> {
  const out = await gitOk(
    ["for-each-ref", "--format=%(refname:short)", `refs/heads/${changeBranch(id)}--*`],
    { cwd: dir },
  );
  const branches = [...out.split("\n").filter(Boolean), changeBranch(id)];
  for (const branch of branches) {
    const exists = await git(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], {
      cwd: dir,
    });
    if (exists.code !== 0) continue;
    if ((await git(["branch", "-D", branch], { cwd: dir })).code === 0)
      deleted.push(`${label}:${branch}`);
  }
}

/**
 * Removes an unapproved change (or an approved one with `force`) after archiving its state under
 * `.factory/discarded/<id>-<timestamp>/`. Every check runs before anything changes. The run
 * state goes last, so a failure part-way leaves the change discardable again.
 */
export async function discardChange(
  root: string,
  config: FactoryConfig | undefined,
  id: string,
  options: DiscardOptions = {},
): Promise<DiscardOutcome> {
  const run = loadRun(root, id);
  if (run === undefined && !existsSync(join(root, "openspec", "changes", id)))
    throw new PreconditionError(`no change ${id} in this workspace`);
  const active = readActive(root);
  if (active?.changeId === id && active.pid !== process.pid && driverAlive(active))
    throw new PreconditionError(`${id} is being driven by pid ${active.pid}; stop it first`);
  if (options.force !== true && isApproved(root, id, run))
    throw new PreconditionError(`${id} is approved; pass --force to discard it anyway`);

  const archive = archiveChange(root, id, run, (options.now ?? (() => new Date()))());
  const removed: string[] = [];
  const deletedBranches: string[] = [];
  const repos = config?.repos ?? [];

  await removeWorktrees(root, id, repos, config !== undefined);
  removePath(root, `.factory/worktrees/${id}`, removed);
  if (run?.draft !== undefined) {
    await git(["worktree", "remove", "--force", join(root, run.draft)], { cwd: root });
    await git(["worktree", "prune"], { cwd: root });
  }
  removePath(root, `.factory/drafts/${id}`, removed);

  // The change folder goes first: on the change branch it is tracked, and would block the switch.
  removePath(root, join("openspec", "changes", id), removed);

  const targets: readonly { name: string; repo?: RepoConfig }[] =
    repos.length > 0 ? repos.map((repo) => ({ name: repo.name, repo })) : [{ name: "." }];
  for (const { name, repo } of targets) {
    const dir = join(root, repo?.path ?? ".");
    if (!existsSync(dir)) continue;
    if ((await currentBranch(dir)) === changeBranch(id)) {
      const base = repo === undefined ? "main" : await baseBranch(root, repo);
      const submoduleBase = repo?.path === "." ? undefined : run?.branches[name]?.base;
      await moveOff(dir, id, submoduleBase === undefined ? [base] : ["--detach", submoduleBase]);
    }
    await deleteBranches(dir, id, name, deletedBranches);
  }

  for (const path of [
    `.factory/runs/${id}`,
    `.factory/context/${id}`,
    `.factory/approvals/${id}.json`,
    // Archived above; removing it stops a later change with this id continuing the old sequence.
    `.factory/events/${id}.jsonl`,
    `.factory/runs/${id}.json`,
  ])
    removePath(root, path, removed);
  await removeFromQueue(root, id);
  await releaseActive(root, id);
  return { id, archive, removed, deletedBranches };
}
