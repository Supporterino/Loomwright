import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { CommitTimeoutError, ExecError } from "../errors.ts";
import { git, gitOk } from "../exec.ts";
import { commitTimeoutMs, SIGNING_KEYS } from "./signing.ts";

/**
 * Commits made by the CLI. Messages are Conventional Commits with trailers that `repoint`
 * and humans can search for. They skip the repo's commit hooks (`--no-verify`): the gates
 * already checked the content, and hooks that rewrite files would bypass the check-only
 * guard (ADR-0016).
 */

const TYPE_BY_VERB: ReadonlyArray<readonly [RegExp, string]> = [
  [/^(fix|correct|repair|resolve|handle)\b/i, "fix"],
  [/^(test|cover|verify)\b/i, "test"],
  [/^(refactor|rename|move|extract|simplify|restructure|split|inline)\b/i, "refactor"],
  [/^(document|docs?)\b/i, "docs"],
  [/^(bump|upgrade|pin)\b/i, "chore"],
  [/^(speed up|optimi[sz]e|cache)\b/i, "perf"],
];

const GITMOJI: Readonly<Record<string, string>> = {
  feat: "✨",
  fix: "🐛",
  test: "✅",
  refactor: "♻️",
  docs: "📝",
  chore: "🔧",
  perf: "⚡️",
  ci: "👷",
  build: "🔧",
};

export interface CommitStyle {
  readonly style?: "conventional" | "gitmoji";
  readonly scope?: string;
}

/** "Add health endpoint" → "feat: add health endpoint". `type` overrides the verb mapping. */
export function conventionalSubject(
  title: string,
  type?: string,
  options: CommitStyle = {},
): string {
  const clean = title.trim().replace(/\s+/g, " ").replace(/\.$/, "");
  const kind = type ?? TYPE_BY_VERB.find(([re]) => re.test(clean))?.[1] ?? "feat";
  const lowered = clean.charAt(0).toLowerCase() + clean.slice(1);
  const scope = options.scope === undefined ? "" : `(${options.scope})`;
  const emoji = options.style === "gitmoji" ? `${GITMOJI[kind] ?? "🔧"} ` : "";
  return `${kind}${scope}: ${emoji}${lowered}`;
}

export interface Trailers {
  readonly [key: string]: string;
}

function message(subject: string, trailers: Trailers): string[] {
  const block = Object.entries(trailers).map(([k, v]) => `${k}: ${v}`);
  return block.length > 0 ? ["-m", subject, "-m", block.join("\n")] : ["-m", subject];
}

const PENDING_MARKER = "loomwright-pending-commit";

async function gitPath(dir: string, name: string): Promise<string> {
  return resolve(dir, await gitOk(["rev-parse", "--git-path", name], { cwd: dir }));
}

export interface PendingCommit {
  readonly subject: string;
  readonly trailers: Trailers;
}

/** The commit a timed-out `commitAll` left to replay, or undefined. */
export async function readPendingCommit(dir: string): Promise<PendingCommit | undefined> {
  const file = await gitPath(dir, PENDING_MARKER);
  if (!existsSync(file)) return undefined;
  try {
    const raw: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (typeof raw === "object" && raw !== null && "subject" in raw && "trailers" in raw) {
      const { subject, trailers } = raw;
      if (typeof subject === "string" && typeof trailers === "object" && trailers !== null)
        return {
          subject,
          trailers: Object.fromEntries(Object.entries(trailers).map(([k, v]) => [k, String(v)])),
        };
    }
  } catch {
    // A corrupt marker is dropped; the staged work is committed by the caller's next attempt.
  }
  rmSync(file, { force: true });
  return undefined;
}

export async function clearPendingCommit(dir: string): Promise<void> {
  rmSync(await gitPath(dir, PENDING_MARKER), { force: true });
}

/** Reads the effective signing settings and clears the lock a killed `git` left behind. */
export async function describeCommitTimeout(dir: string): Promise<CommitTimeoutError> {
  const settings: Record<string, string> = {};
  for (const key of SIGNING_KEYS) {
    const res = await git(["config", "--get", key], { cwd: dir });
    settings[key] = res.code === 0 ? res.stdout.trim() : "(unset)";
  }
  rmSync(await gitPath(dir, "index.lock"), { force: true });
  return new CommitTimeoutError(repoLabel(dir), settings);
}

/** The repo name: for a task worktree `.factory/worktrees/<id>/<repo>/<task>` the parent folder. */
function repoLabel(dir: string): string {
  const inTaskWorktree = dir.includes(`${sep}.factory${sep}worktrees${sep}`);
  return basename(inTaskWorktree ? dirname(dir) : dir);
}

/** Runs `git commit`; a timeout (a hanging signer) becomes a `CommitTimeoutError`. */
async function runCommit(dir: string, args: readonly string[], pending?: PendingCommit) {
  const res = await git(args, { cwd: dir, timeoutMs: commitTimeoutMs() });
  if (res.code === 0) return;
  if (!res.timedOut) throw new ExecError(`\`git ${args.join(" ")}\` exited with ${res.code}`, res);
  const error = await describeCommitTimeout(dir);
  if (pending) writeFileSync(await gitPath(dir, PENDING_MARKER), JSON.stringify(pending), "utf8");
  throw error;
}

/**
 * Stages everything in a worktree and commits it. Returns the commit, or undefined when
 * there was nothing to commit.
 */
export async function commitAll(
  dir: string,
  subject: string,
  trailers: Trailers = {},
): Promise<string | undefined> {
  await gitOk(["add", "-A"], { cwd: dir });
  if ((await git(["diff", "--cached", "--quiet"], { cwd: dir })).code === 0) return undefined;
  await runCommit(dir, ["commit", "-q", "--no-verify", ...message(subject, trailers)], {
    subject,
    trailers,
  });
  return gitOk(["rev-parse", "HEAD"], { cwd: dir });
}

/**
 * Commits only `paths` (other staged work is left alone). Paths that neither exist nor are
 * tracked are skipped (git rejects pathspecs that match nothing).
 */
export async function commitPaths(
  dir: string,
  paths: readonly string[],
  subject: string,
  trailers: Trailers = {},
): Promise<string | undefined> {
  const usable: string[] = [];
  for (const p of paths) {
    if (
      existsSync(join(dir, p)) ||
      (await git(["ls-files", "--error-unmatch", "--", p], { cwd: dir })).code === 0
    )
      usable.push(p);
  }
  if (usable.length === 0) return undefined;
  await gitOk(["add", "-A", "--", ...usable], { cwd: dir });
  if ((await git(["diff", "--cached", "--quiet", "--", ...usable], { cwd: dir })).code === 0)
    return undefined;
  await runCommit(dir, [
    "commit",
    "-q",
    "--no-verify",
    ...message(subject, trailers),
    "--",
    ...usable,
  ]);
  return gitOk(["rev-parse", "HEAD"], { cwd: dir });
}

/** The task commit: subject from the task title plus `Change-Id` and `Task` trailers. */
export function commitTask(
  worktree: string,
  id: string,
  task: string,
  title: string,
  type?: string,
  style: CommitStyle = {},
): Promise<string | undefined> {
  return commitAll(worktree, conventionalSubject(title, type, style), {
    "Change-Id": id,
    Task: task,
  });
}
