import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { git, gitOk } from "../exec.ts";
import { abortRebase, MergeQueue, rebaseOnto } from "./merge-queue.ts";
import { changeBranch } from "./repo.ts";

/**
 * Brings a kept task worktree up to the current head of `change/<id>` at attempt start, so a
 * retried task sees what the operator committed meanwhile (the retry command itself is
 * offline). Uncommitted work travels along as a stash; work that cannot be replayed is saved
 * as a patch and the worktree is reset to the head.
 */

export interface TaskRebaseResult {
  readonly outcome: "current" | "rebased" | "reset";
  readonly from: string;
  readonly onto: string;
  /** Absolute path of the saved stale work; only on `reset`. */
  readonly patch?: string;
}

interface RebaseInput {
  readonly worktree: string;
  readonly id: string;
  /** Absolute `.factory/runs/<id>/stale/<task>-<attempt>.patch`. */
  readonly patchFile: string;
}

/** The stash list is shared by all worktrees of a repo: one rebase at a time per repo. */
const stashQueue = new MergeQueue();

export async function rebaseTaskWorktree(input: RebaseInput): Promise<TaskRebaseResult> {
  const common = await gitOk(["rev-parse", "--path-format=absolute", "--git-common-dir"], {
    cwd: input.worktree,
  });
  return stashQueue.run(common, () => rebaseUnlocked(input));
}

async function rebaseUnlocked(input: RebaseInput): Promise<TaskRebaseResult> {
  const { worktree, id, patchFile } = input;
  const cwd = worktree;
  const onto = await gitOk(["rev-parse", `refs/heads/${changeBranch(id)}`], { cwd });
  const from = await gitOk(["rev-parse", "HEAD"], { cwd });
  const contains = await git(["merge-base", "--is-ancestor", onto, "HEAD"], { cwd });
  if (contains.code === 0) return { outcome: "current", from, onto };

  const dirty = (await gitOk(["status", "--porcelain"], { cwd })) !== "";
  if (dirty) {
    await gitOk(["stash", "push", "-u", "-q", "-m", `loomwright ${id} attempt start`], { cwd });
  }

  let replayed = false;
  try {
    const rebase = await rebaseOnto(worktree, onto);
    if (rebase.ok) {
      // A pop that conflicts leaves the stash in place for the patch.
      replayed = !dirty || (await git(["stash", "pop", "-q"], { cwd })).code === 0;
    }
  } catch (err: unknown) {
    // Not a conflict: put the operator's uncommitted work back before failing.
    await abortRebase(worktree);
    if (dirty) await git(["stash", "pop", "-q"], { cwd });
    throw err;
  }
  if (replayed) return { outcome: "rebased", from, onto };

  await abortRebase(worktree);
  const mergeBase = await gitOk(["merge-base", onto, from], { cwd });
  // Raw stdout (not `gitOk`): trimming would eat the last line of a patch.
  const commits = await git(["format-patch", "--stdout", `${mergeBase}..${from}`], { cwd });
  const pending = dirty
    ? await git(["stash", "show", "-p", "--include-untracked", "stash@{0}"], { cwd })
    : undefined;
  mkdirSync(dirname(patchFile), { recursive: true });
  writeFileSync(patchFile, `${commits.stdout}${pending?.stdout ?? ""}`);
  await gitOk(["reset", "-q", "--hard", onto], { cwd });
  await gitOk(["clean", "-fdq"], { cwd });
  if (dirty) await gitOk(["stash", "drop", "-q"], { cwd });
  return { outcome: "reset", from, onto, patch: patchFile };
}
