import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { FactoryConfig } from "../config/schema.ts";
import { exec, git, gitOk } from "../exec.ts";
import { cacheEnv, QUIET_ENV } from "../gates/install.ts";
import { commitAll } from "../git/commit.ts";
import {
  abortRebase,
  fastForward,
  MergeQueue,
  rebaseOnto,
  repoMergeQueue,
} from "../git/merge-queue.ts";
import { changeBranch, currentBranch, refExists, revParse } from "../git/repo.ts";
import { addTaskWorktree, taskBranch, worktreePath } from "../git/worktrees.ts";
import { agentProcessEnv } from "../runtime/credentials.ts";
import { now, type RunState, recordTask } from "../state/run.ts";
import { opencodeGlobRegExp } from "../tasks/glob.ts";
import type { SyncStep } from "./steps.ts";

/**
 * The cross-repo sync engine (library only). `build` and `after` are orchestrator steps: they
 * run with the curated env of `installDeps`, never in an agent session or under the sandbox.
 */

export interface ConsumerSync {
  readonly repo: string;
  readonly changed: boolean;
  /** The consumer's `change/<id>` head after the sync (unchanged when `changed` is false). */
  readonly head: string;
  readonly commit?: string;
  /** Paths the sync commit touched, consumer-relative. */
  readonly paths: string[];
}

export type StepResult =
  | { status: "skipped"; key: string; providerHead: string }
  | {
      status: "synced";
      key: string;
      name: string;
      provider: string;
      providerHead: string;
      changed: boolean;
      consumers: ConsumerSync[];
    }
  | {
      status: "failed";
      key: string;
      name: string;
      provider: string;
      /** The failing command; empty when the failure was not a command. */
      command: string;
      exitCode: number | null;
      output: string;
      /** Consumers whose change branch already moved before the failure (step 3 only). */
      moved?: ConsumerSync[];
    };

export interface SyncInput {
  readonly root: string;
  readonly config: FactoryConfig;
  readonly id: string;
  readonly step: SyncStep;
  /** A getter reads the run after the queue wait, so a sync that finished meanwhile counts. */
  readonly run: RunState | (() => RunState);
  /** Sync even when the provider head matches the last sync (drift check). */
  readonly force?: boolean;
  /** Limit per `build` or `after` command. */
  readonly timeoutMs?: number;
}

const tail = (text: string): string => text.trim().slice(-4000);
const slug = (key: string): string =>
  key
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

/** Regular files below `dir` (relative POSIX paths), skipping `.git` and `node_modules`. */
function walk(dir: string, rel = ""): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(join(dir, rel), { withFileTypes: true })) {
    if (entry.name === ".git" || entry.name === "node_modules") continue;
    const path = rel === "" ? entry.name : `${rel}/${entry.name}`;
    if (entry.isDirectory()) out.push(...walk(dir, path));
    else if (entry.isFile()) out.push(path);
  }
  return out;
}

/** Best-effort removal of a task worktree and its branch, whatever state they are in. */
async function dropWorktree(repoDir: string, path: string, branch: string): Promise<void> {
  await git(["worktree", "remove", "--force", path], { cwd: repoDir });
  rmSync(path, { recursive: true, force: true });
  await git(["worktree", "prune"], { cwd: repoDir });
  await git(["branch", "-q", "-D", branch], { cwd: repoDir });
}

interface Prepared {
  readonly repo: string;
  readonly dir: string;
  readonly path: string;
  readonly branch: string;
  readonly commit?: string;
}

/** One sync of a step at a time: its scratch worktrees have fixed paths. */
const stepQueue = new MergeQueue();

export function syncStep(input: SyncInput): Promise<StepResult> {
  return stepQueue.run(`${input.root}\0${input.id}\0${input.step.key}`, () => runSync(input));
}

async function runSync(input: SyncInput): Promise<StepResult> {
  const { root, config, id, step } = input;
  const timeoutMs = input.timeoutMs ?? 15 * 60_000;
  const branch = changeBranch(id);
  const failed = (
    output: string,
    command = "",
    exitCode: number | null = null,
    moved: ConsumerSync[] = [],
  ): StepResult => ({
    status: "failed",
    key: step.key,
    name: step.name,
    provider: step.provider,
    command,
    exitCode,
    output: tail(output),
    ...(moved.some((c) => c.changed) ? { moved } : {}),
  });
  const repoDir = (name: string): string | undefined => {
    const repo = config.repos.find((r) => r.name === name);
    return repo === undefined ? undefined : join(root, repo.path);
  };

  const providerDir = repoDir(step.provider);
  if (providerDir === undefined) return failed(`unknown provider repo "${step.provider}"`);
  if (!(await refExists(providerDir, `refs/heads/${branch}`))) {
    return { status: "skipped", key: step.key, providerHead: "" };
  }
  const providerHead = await revParse(providerDir, `refs/heads/${branch}`);
  const run = typeof input.run === "function" ? input.run() : input.run;
  if (input.force !== true && run.artifacts[step.key]?.providerHead === providerHead) {
    return { status: "skipped", key: step.key, providerHead };
  }

  // Check every consumer up front so nothing is built for a sync that cannot land.
  const targets: { consumer: SyncStep["consumers"][number]; dir: string }[] = [];
  for (const consumer of step.consumers) {
    const dir = repoDir(consumer.repo);
    if (dir === undefined) return failed(`unknown consumer repo "${consumer.repo}"`);
    if (!(await refExists(dir, `refs/heads/${branch}`))) {
      return failed(`${consumer.repo} has no ${branch} branch; branch it before syncing`);
    }
    if ((await currentBranch(dir)) !== branch) {
      return failed(`${consumer.repo} is not on ${branch}`);
    }
    targets.push({ consumer, dir });
  }

  const scratch = mkdtempSync(join(tmpdir(), "loomwright-artifact-"));
  const providerWt = join(scratch, "provider");
  const task = `artifact-${slug(step.key)}`;
  const made: { dir: string; path: string; branch: string }[] = [];
  try {
    // 1. Collect the outputs.
    const files: string[] = [];
    if (step.kind === "artifact") {
      if (step.build === undefined) return failed("artifact has no build command");
      const add = await git(["worktree", "add", "-q", "--detach", providerWt, providerHead], {
        cwd: providerDir,
      });
      if (add.code !== 0) return failed(add.stderr, `git worktree add ${providerHead}`, add.code);
      const build = await exec(["sh", "-c", step.build], {
        cwd: providerWt,
        env: { ...agentProcessEnv(), ...cacheEnv(root, step.provider), ...QUIET_ENV },
        replaceEnv: true,
        timeoutMs,
      });
      if (build.code !== 0) {
        const why = build.timedOut ? `timed out after ${timeoutMs}ms\n` : "";
        return failed(`${why}${build.stdout}\n${build.stderr}`, step.build, build.code);
      }
      const re = opencodeGlobRegExp(step.output);
      for (const path of walk(providerWt)) if (re.test(path)) files.push(join(providerWt, path));
      if (files.length === 0) {
        return failed(`output glob matched nothing: ${step.output}`, step.build, build.code);
      }
    } else {
      const spec = `${providerHead}:${step.output}`;
      const type = await git(["cat-file", "-t", spec], { cwd: providerDir });
      if (type.stdout.trim() !== "blob") {
        return failed(
          `${step.output} is not a file at ${providerHead}`,
          `git cat-file -t ${spec}`,
          type.code,
        );
      }
      const src = join(scratch, "pin", basename(step.output));
      mkdirSync(dirname(src), { recursive: true });
      // A shell redirect keeps the blob byte-exact; `exec` decodes stdout as UTF-8.
      const cat = await exec(["sh", "-c", 'git cat-file blob "$1" > "$2"', "sh", spec, src], {
        cwd: providerDir,
      });
      if (cat.code !== 0) return failed(cat.stderr, `git cat-file blob ${spec}`, cat.code);
      files.push(src);
    }

    // 2. Commit onto a task branch per consumer. Nothing moves until all of them succeeded.
    const prepared: Prepared[] = [];
    for (const { consumer, dir } of targets) {
      const entry = {
        dir,
        path: worktreePath(root, id, consumer.repo, task),
        branch: taskBranch(id, task),
      };
      made.push(entry);
      // A leftover from a crashed sync would otherwise be reused with its stale content.
      await dropWorktree(entry.dir, entry.path, entry.branch);
      const wt = await addTaskWorktree(root, dir, consumer.repo, id, task);
      for (const file of files) {
        const dest =
          step.kind === "pin"
            ? join(wt.path, consumer.to)
            : join(wt.path, consumer.to, basename(file));
        mkdirSync(dirname(dest), { recursive: true });
        copyFileSync(file, dest);
      }
      if (consumer.after !== undefined) {
        const after = await exec(["sh", "-c", consumer.after], {
          cwd: wt.path,
          env: { ...agentProcessEnv(), ...cacheEnv(root, consumer.repo), ...QUIET_ENV },
          replaceEnv: true,
          timeoutMs,
        });
        if (after.code !== 0) {
          const why = after.timedOut ? `timed out after ${timeoutMs}ms\n` : "";
          return failed(`${why}${after.stdout}\n${after.stderr}`, consumer.after, after.code);
        }
      }
      const commit = await commitAll(
        wt.path,
        `chore(artifacts): sync ${step.name} from ${step.provider}`,
        { "Change-Id": id, Artifact: step.name },
      );
      prepared.push({
        repo: consumer.repo,
        dir,
        path: wt.path,
        branch: wt.branch,
        ...(commit === undefined ? {} : { commit }),
      });
    }

    // 3. Fast-forward the change branches, the same way task merges do.
    const consumers: ConsumerSync[] = [];
    for (const p of prepared) {
      if (p.commit === undefined) {
        const head = await revParse(p.dir, `refs/heads/${branch}`);
        consumers.push({ repo: p.repo, changed: false, head, paths: [] });
        continue;
      }
      try {
        // Through the consumer's merge queue: a task merge may have moved the change branch
        // since this commit was made, so catch up before the fast-forward.
        consumers.push(
          await repoMergeQueue.run(p.repo, async () => {
            const rebased = await rebaseOnto(p.path, branch);
            if (!rebased.ok) {
              await abortRebase(p.path);
              throw new Error(`rebase onto ${branch} conflicts in ${rebased.conflicts.join(", ")}`);
            }
            const before = await revParse(p.dir, `refs/heads/${branch}`);
            const head = await fastForward(p.dir, id, p.branch);
            const diff = await gitOk(["diff", "--name-only", before, head], { cwd: p.dir });
            return {
              repo: p.repo,
              changed: true,
              head,
              commit: head,
              paths: diff.split("\n").filter((l) => l !== ""),
            };
          }),
        );
      } catch (err: unknown) {
        // Earlier consumers already moved: report them so the caller can clear their results.
        return failed(
          err instanceof Error ? err.message : String(err),
          `git merge --ff-only ${p.branch}`,
          null,
          consumers,
        );
      }
    }
    return {
      status: "synced",
      key: step.key,
      name: step.name,
      provider: step.provider,
      providerHead,
      changed: consumers.some((c) => c.changed),
      consumers,
    };
  } finally {
    for (const wt of made) await dropWorktree(wt.dir, wt.path, wt.branch);
    await git(["worktree", "remove", "--force", providerWt], { cwd: providerDir });
    rmSync(scratch, { recursive: true, force: true });
    await git(["worktree", "prune"], { cwd: providerDir });
  }
}

/**
 * Records a synced step in the run (pure; call inside `update`). A consumer that got a new
 * commit loses the gate results of its unmerged tasks and its full-suite result. Returns the
 * ids of the tasks whose `gatesPassed` was cleared.
 */
export function applySync(
  draft: RunState,
  result: Extract<StepResult, { status: "synced" }>,
): string[] {
  draft.artifacts[result.key] = {
    providerHead: result.providerHead,
    syncedAt: now(),
    consumers: Object.fromEntries(result.consumers.map((c) => [c.repo, c.head])),
  };
  return applyMoved(draft, result.key, result.consumers);
}

/**
 * Clears the gate and full-suite results of consumers that got a new commit, without recording
 * the step as synced (a failed sync stays stale and is retried). Pure; call inside `update`.
 */
export function applyMoved(
  draft: RunState,
  key: string,
  consumers: readonly ConsumerSync[],
): string[] {
  const cleared: string[] = [];
  for (const consumer of consumers) {
    if (!consumer.changed) continue;
    for (const t of draft.tasks) {
      if (t.repo !== consumer.repo || t.status === "merged" || !t.gatesPassed) continue;
      t.gatesPassed = false;
      recordTask(t, "artifact re-sync", key);
      cleared.push(t.id);
    }
    delete draft.fullSuite[consumer.repo];
  }
  return cleared;
}
