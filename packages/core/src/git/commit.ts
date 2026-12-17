import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { CommitTimeoutError, ExecError } from "../errors.ts";
import { git, gitOk } from "../exec.ts";
import type { Finding } from "../handoff/schema.ts";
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

const KNOWN_TYPES = new Set(Object.keys(GITMOJI));
const TYPE_PREFIX = /^([a-z]+)(?:\(([^)\s]+)\))?:\s*(.*)$/i;
const AREA_PREFIX = /^([A-Za-z0-9_][A-Za-z0-9_./-]*):\s+(.+)$/;
const DEFAULT_SUBJECT_MAX_LENGTH = 72;

export interface CommitStyle {
  readonly style?: "conventional" | "gitmoji";
  readonly scope?: string;
  readonly subjectMaxLength?: number;
}

export interface TaskCommit {
  readonly subject: string;
  readonly body?: string;
}

function subjectPrefix(
  kind: string,
  scope: string | undefined,
  style: CommitStyle["style"],
): string {
  const scopePart = scope === undefined ? "" : `(${scope})`;
  const emoji = style === "gitmoji" ? `${GITMOJI[kind] ?? "🔧"} ` : "";
  return `${kind}${scopePart}: ${emoji}`;
}

function capSubject(
  prefix: string,
  text: string,
  maxLength: number,
): { readonly subject: string; readonly cut: boolean } {
  const full = `${prefix}${text}`;
  if (full.length <= maxLength) return { subject: full, cut: false };
  const available = maxLength - prefix.length;
  if (available <= 0) return { subject: prefix.slice(0, maxLength).trimEnd(), cut: true };
  const slice = text.slice(0, available);
  if (text.charAt(available) === " ") return { subject: `${prefix}${slice}`, cut: true };
  const lastSpace = slice.lastIndexOf(" ");
  const clipped = lastSpace > 0 ? slice.slice(0, lastSpace) : slice;
  return { subject: `${prefix}${clipped}`.trimEnd(), cut: true };
}

/**
 * Builds a capped task commit from a title: strips a leading Conventional Commit type/scope and
 * an area prefix, resolves type/scope/emoji, and returns the full trimmed title as `body` when
 * the subject had to be cut.
 */
export function conventionalCommit(
  title: string,
  type?: string,
  options: CommitStyle = {},
): TaskCommit {
  const clean = title.trim().replace(/\s+/g, " ").replace(/\.$/, "");
  let text = clean;
  let prefixType: string | undefined;
  let prefixScope: string | undefined;
  const typeMatch = TYPE_PREFIX.exec(clean);
  const rawType = typeMatch?.[1]?.toLowerCase();
  const rest = typeMatch?.[3];
  if (rawType !== undefined && KNOWN_TYPES.has(rawType) && rest !== undefined) {
    prefixType = rawType;
    prefixScope = typeMatch?.[2];
    text = rest;
  }

  let resolvedScope: string | undefined;
  if (options.scope !== undefined) {
    resolvedScope = options.scope;
  } else if (prefixScope !== undefined) {
    resolvedScope = prefixScope;
  } else {
    const areaMatch = AREA_PREFIX.exec(text);
    const area = areaMatch?.[1];
    const areaRest = areaMatch?.[2];
    if (area !== undefined && areaRest !== undefined && !KNOWN_TYPES.has(area.toLowerCase())) {
      resolvedScope = area;
      text = areaRest;
    }
  }

  const kind = type ?? prefixType ?? TYPE_BY_VERB.find(([re]) => re.test(text))?.[1] ?? "feat";
  const lowered = text.charAt(0).toLowerCase() + text.slice(1);
  const prefix = subjectPrefix(kind, resolvedScope, options.style);
  const capped = capSubject(
    prefix,
    lowered,
    options.subjectMaxLength ?? DEFAULT_SUBJECT_MAX_LENGTH,
  );
  return capped.cut ? { subject: capped.subject, body: title.trim() } : { subject: capped.subject };
}

/** "Add health endpoint" → "feat: add health endpoint". `type` overrides the verb and title type. */
export function conventionalSubject(
  title: string,
  type?: string,
  options: CommitStyle = {},
): string {
  return conventionalCommit(title, type, options).subject;
}

/** The first sentence of the first line of a finding's problem, lowercased and without periods. */
function findingClause(problem: string): string {
  const firstLine = problem.split("\n")[0] ?? "";
  const dot = firstLine.indexOf(". ");
  const sentence = dot === -1 ? firstLine : firstLine.slice(0, dot);
  const trimmed = sentence.trim().replace(/\.+$/, "");
  return trimmed.charAt(0).toLowerCase() + trimmed.slice(1);
}

/**
 * A review-fix commit subject: `fix(<finding.file>): <first clause>` (configured scope wins, a
 * missing or empty file omits the scope), capped like any task subject.
 */
export function reviewFixSubject(finding: Finding, options: CommitStyle = {}): string {
  const scope = options.scope ?? (finding.file ? finding.file : undefined);
  const prefix = subjectPrefix("fix", scope, options.style);
  return capSubject(
    prefix,
    findingClause(finding.problem),
    options.subjectMaxLength ?? DEFAULT_SUBJECT_MAX_LENGTH,
  ).subject;
}

export interface Trailers {
  readonly [key: string]: string;
}

function message(subject: string, trailers: Trailers, body?: string): string[] {
  const block = Object.entries(trailers).map(([k, v]) => `${k}: ${v}`);
  const bodyArgs = body !== undefined && body !== "" ? ["-m", body] : [];
  return block.length > 0
    ? ["-m", subject, ...bodyArgs, "-m", block.join("\n")]
    : ["-m", subject, ...bodyArgs];
}

const PENDING_MARKER = "loomwright-pending-commit";

async function gitPath(dir: string, name: string): Promise<string> {
  return resolve(dir, await gitOk(["rev-parse", "--git-path", name], { cwd: dir }));
}

export interface PendingCommit {
  readonly subject: string;
  readonly trailers: Trailers;
  readonly body?: string;
}

/** The commit a timed-out `commitAll` left to replay, or undefined. */
export async function readPendingCommit(dir: string): Promise<PendingCommit | undefined> {
  const file = await gitPath(dir, PENDING_MARKER);
  if (!existsSync(file)) return undefined;
  try {
    const raw: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (typeof raw === "object" && raw !== null && "subject" in raw && "trailers" in raw) {
      const { subject, trailers } = raw;
      const body = "body" in raw ? raw.body : undefined;
      if (typeof subject === "string" && typeof trailers === "object" && trailers !== null)
        return {
          subject,
          trailers: Object.fromEntries(Object.entries(trailers).map(([k, v]) => [k, String(v)])),
          ...(typeof body === "string" ? { body } : {}),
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
  body?: string,
): Promise<string | undefined> {
  await gitOk(["add", "-A"], { cwd: dir });
  if ((await git(["diff", "--cached", "--quiet"], { cwd: dir })).code === 0) return undefined;
  await runCommit(dir, ["commit", "-q", "--no-verify", ...message(subject, trailers, body)], {
    subject,
    trailers,
    ...(body === undefined ? {} : { body }),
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
  body?: string,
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
    ...message(subject, trailers, body),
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
  body?: string,
): Promise<string | undefined> {
  const commit = conventionalCommit(title, type, style);
  return commitAll(
    worktree,
    commit.subject,
    {
      "Change-Id": id,
      Task: task,
    },
    body ?? commit.body,
  );
}
