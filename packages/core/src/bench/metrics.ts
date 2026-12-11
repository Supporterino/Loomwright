import { join } from "node:path";
import { loadConfig } from "../config/load.ts";
import type { RunEvent } from "../events/protocol.ts";
import { readEvents } from "../events/reader.ts";
import { git } from "../exec.ts";
import type { Finding } from "../handoff/schema.ts";
import type { Usage } from "../runtime/types.ts";
import { loadRun, type RunState } from "../state/run.ts";
import { loadUsage, summarizeUsage, totalTokens, type UsageLedger } from "../usage/usage.ts";
import type { BenchConfig } from "./config.ts";
import { actualCost } from "./cost.ts";
import { type RunRecord, round3 } from "./result.ts";

/** Metrics of one finished bench run, read from the throwaway workspace it ran in. */

/** A repo of the throwaway workspace, from its `factory.config.jsonc`. */
export interface RepoRef {
  readonly name: string;
  readonly path: string;
}

const FAILING_GATE: ReadonlySet<string> = new Set(["fail", "missing", "not-check-only", "timeout"]);

/** `implementer-app` → `implementer`; a config role keeps its name; a custom agent stays as is. */
export function roleOf(agent: string): string {
  if (agent.startsWith("implementer-")) return "implementer";
  if (agent === "contract-reviewer") return "contractReviewer";
  return agent;
}

export function tokensByRole(byAgent: Readonly<Record<string, Usage>>): {
  total: number;
  byRole: Record<string, number>;
} {
  let total = 0;
  const byRole: Record<string, number> = {};
  for (const [agent, usage] of Object.entries(byAgent)) {
    const tokens = totalTokens(usage);
    const role = roleOf(agent);
    total += tokens;
    byRole[role] = (byRole[role] ?? 0) + tokens;
  }
  return { total, byRole };
}

/** Ledger entries of kind or step `reword` (the pipeline records the step). */
export function countRewords(ledger: UsageLedger): number {
  return ledger.entries.filter((e) => {
    const kind: string = e.kind;
    return e.step === "reword" || kind === "reword";
  }).length;
}

/**
 * Share of spec tasks whose first `gate.report` passed, overall and per gate name. A task
 * without a report counts when it is merged with `failures === 0`; without any report `byGate` is empty.
 */
export function firstAttemptPass(
  state: RunState | undefined,
  events: readonly RunEvent[],
): RunRecord["firstAttemptPass"] {
  const specTasks = state?.tasks.filter((t) => t.kind === "task") ?? [];
  if (specTasks.length === 0) return { overall: 0, byGate: {} };
  let passedTasks = 0;
  const seen: Record<string, { pass: number; total: number }> = {};
  for (const task of specTasks) {
    let first: Extract<RunEvent, { type: "gate.report" }> | undefined;
    for (const event of events) {
      if (event.type === "gate.report" && event.data.step === task.id) {
        first = event;
        break;
      }
    }
    if (first === undefined) {
      // Only a merged task can pass without a report; pending or running ones never finished.
      if (task.status === "merged" && task.failures === 0) passedTasks += 1;
      continue;
    }
    if (first.data.passed) passedTasks += 1;
    for (const result of first.data.results) {
      if (result.status === "skipped") continue;
      const tally = seen[result.name] ?? { pass: 0, total: 0 };
      tally.total += 1;
      if (!FAILING_GATE.has(result.status)) tally.pass += 1;
      seen[result.name] = tally;
    }
  }
  const byGate: Record<string, number> = {};
  for (const [name, tally] of Object.entries(seen)) byGate[name] = round3(tally.pass / tally.total);
  return { overall: round3(passedTasks / specTasks.length), byGate };
}

export function fixRounds(state: RunState | undefined): number {
  if (state === undefined) return 0;
  return Math.max(0, state.reviewRound - 1) + state.suiteRounds + state.contractRounds;
}

function isFinding(value: unknown): value is Pick<Finding, "severity"> {
  if (typeof value !== "object" || value === null || !("severity" in value)) return false;
  return value.severity === "must" || value.severity === "should" || value.severity === "nice";
}

/** Counts the findings of every `review:*` handoff. */
export function findingsBySeverity(state: RunState | undefined): RunRecord["findings"] {
  const counts = { must: 0, should: 0, nice: 0 };
  for (const [key, handoff] of Object.entries(state?.handoffs ?? {})) {
    if (!key.startsWith("review:")) continue;
    if (typeof handoff !== "object" || handoff === null || !("findings" in handoff)) continue;
    if (!Array.isArray(handoff.findings)) continue;
    for (const finding of handoff.findings) {
      if (isFinding(finding)) counts[finding.severity] += 1;
    }
  }
  return counts;
}

interface RepoDiff {
  /** Workspace-relative prefix of the repo's paths: "" for the root, else `<path>/`. */
  readonly prefix: string;
  readonly stdout: string;
}

/** Runs `git diff <mode> base..branch` in every repo of the run; repos or branches that are missing are skipped. */
async function repoDiffs(
  root: string,
  state: RunState,
  repos: readonly RepoRef[],
  mode: "--numstat" | "--name-only",
): Promise<RepoDiff[]> {
  const subPaths = repos.filter((r) => r.path !== ".").map((r) => r.path);
  const out: RepoDiff[] = [];
  for (const [key, { branch, base }] of Object.entries(state.branches)) {
    const isRoot = key === ".";
    const repo = isRoot ? undefined : repos.find((r) => r.name === key);
    // A single-repo workspace names its repo too (path "."): the "." key already covers it.
    if (!isRoot && (repo === undefined || repo.path === ".")) continue;
    // Submodule pointer bumps in the root diff are not code; the repo's own diff counts them.
    const exclude = ["openspec", ...(isRoot ? subPaths : [])].map((p) => `:(exclude)${p}`);
    const result = await git(
      [
        "-c",
        "core.quotePath=false",
        "diff",
        mode,
        "--no-renames",
        `${base}..${branch}`,
        "--",
        ".",
        ...exclude,
      ],
      { cwd: repo === undefined ? root : join(root, repo.path) },
    );
    if (result.code !== 0) continue;
    out.push({ prefix: repo === undefined ? "" : `${repo.path}/`, stdout: result.stdout });
  }
  return out;
}

/** Workspace-relative paths changed between each repo's base and its change branch (no openspec/, no gitlinks). */
export async function changedPaths(
  root: string,
  state: RunState,
  repos: readonly RepoRef[],
): Promise<string[]> {
  const diffs = await repoDiffs(root, state, repos, "--name-only");
  return diffs.flatMap((d) =>
    d.stdout
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => `${d.prefix}${line}`),
  );
}

export async function diffStats(
  root: string,
  state: RunState | undefined,
  repos: readonly RepoRef[],
): Promise<RunRecord["diff"]> {
  const stats = { files: 0, linesAdded: 0, linesDeleted: 0 };
  if (state === undefined) return stats;
  for (const d of await repoDiffs(root, state, repos, "--numstat")) {
    for (const line of d.stdout.split("\n")) {
      if (line === "") continue;
      const [added, deleted] = line.split("\t");
      stats.files += 1;
      // Binary files show `-`: counted as a file with no lines.
      stats.linesAdded += Number(added) || 0;
      stats.linesDeleted += Number(deleted) || 0;
    }
  }
  return stats;
}

export interface CollectInput {
  readonly root: string;
  readonly changeId: string | null;
  readonly repeat: number;
  readonly expected: "done" | "paused";
  readonly timedOut: boolean;
  readonly error: string | null;
  readonly accept: { readonly passed: boolean; readonly output: string };
  readonly forbiddenTouched: readonly string[];
  readonly specHash: string | null;
  readonly wallTimeSeconds: number;
  readonly prices: BenchConfig["prices"];
  /** Phase to record when it is known better than the run file (e.g. before an abort). */
  readonly phase?: string;
}

/** The throwaway's repos; a missing or broken config reads as one repo at the root. */
export function workspaceRepos(root: string): RepoRef[] {
  try {
    return loadConfig(root).config.repos.map((r) => ({ name: r.name, path: r.path }));
  } catch {
    // No readable config: a bench run must still record its outcome.
    return [{ name: ".", path: "." }];
  }
}

export async function collectRunRecord(input: CollectInput): Promise<RunRecord> {
  const { root, changeId, expected, accept } = input;
  const state = changeId === null ? undefined : loadRun(root, changeId);
  const events = changeId === null ? [] : readEvents(root, changeId).events;
  const ledger = changeId === null ? undefined : loadUsage(root, changeId);
  const summary = changeId === null ? undefined : summarizeUsage(root, changeId);
  const rewords = ledger === undefined ? 0 : countRewords(ledger);
  const phase = input.phase ?? state?.phase ?? "unknown";
  const cost = actualCost(summary?.byModel ?? {}, input.prices);
  return {
    repeat: input.repeat,
    changeId,
    phase,
    expected,
    finalPass: phase === expected,
    timedOut: input.timedOut,
    error: input.error,
    acceptPassed: accept.passed,
    acceptOutput: accept.output,
    forbiddenTouched: [...input.forbiddenTouched],
    specHash: input.specHash,
    rewords,
    specQuality: accept.passed && rewords === 0,
    wallTimeSeconds: input.wallTimeSeconds,
    firstAttemptPass: firstAttemptPass(state, events),
    retries: state?.tasks.reduce((n, t) => n + t.failures, 0) ?? 0,
    fixRounds: fixRounds(state),
    findings: findingsBySeverity(state),
    diff: await diffStats(root, state, workspaceRepos(root)),
    tokens: tokensByRole(summary?.byAgent ?? {}),
    costUsd: cost.costUsd,
    costSource: cost.costSource,
  };
}
