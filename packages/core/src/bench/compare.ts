import { existsSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { UsageError } from "../errors.ts";
import type { BenchConfig } from "./config.ts";
import {
  type Aggregate,
  aggregate as aggregateTasks,
  type ResultDocument,
  type TaskSummary,
} from "./result.ts";

export type Thresholds = BenchConfig["thresholds"];

export const COMPARED_METRICS = [
  "finalPassRate",
  "acceptPassRate",
  "specQualityRate",
  "firstAttemptPassRate",
  "tokens",
  "costUsd",
  "wallTimeSeconds",
  "forbiddenTouches",
] as const;
export type ComparedMetric = (typeof COMPARED_METRICS)[number];

export interface CompareRow {
  readonly metric: ComparedMetric;
  readonly a: number;
  readonly b: number;
  readonly delta: number;
  /** `delta / a`; null when `a` is 0. */
  readonly relative: number | null;
  /** e.g. `+100 (+50%)`. */
  readonly display: string;
  readonly regression: boolean;
}

export interface TaskComparison {
  readonly id: string;
  readonly rows: readonly CompareRow[];
}

export interface CompareSide {
  readonly label: string;
  readonly file: string;
  /** Suite, start time and Loomwright version and sha, for the table header. */
  readonly info: string;
}

export interface Comparison {
  readonly a: CompareSide;
  readonly b: CompareSide;
  /** Tasks in both runs, in A's order. */
  readonly tasks: readonly TaskComparison[];
  readonly aggregate: readonly CompareRow[];
  readonly onlyInA: readonly string[];
  readonly onlyInB: readonly string[];
  readonly warnings: readonly string[];
  /** Rows marked as regressions, tasks and aggregate. */
  readonly regressions: number;
}

const EPSILON = 1e-9;

function isFile(path: string): boolean {
  return existsSync(path) && statSync(path).isFile();
}

/** A result file by path (relative to `cwd`) or by stem inside `benchResultsDir`. */
export function resolveResultPath(arg: string, cwd: string, benchResultsDir: string): string {
  const direct = resolve(cwd, arg);
  if (isFile(direct)) return direct;
  const byStem = join(benchResultsDir, arg.endsWith(".json") ? arg : `${arg}.json`);
  if (isFile(byStem)) return byStem;
  throw new UsageError(`bench compare: no result "${arg}"`, [`looked in ${benchResultsDir}`]);
}

const fmt = (n: number): string => (Number.isInteger(n) ? String(n) : String(Number(n.toFixed(3))));

function display(a: number, delta: number): string {
  const num = fmt(delta);
  if (num === "0" || num === "-0") return "0";
  const sign = delta > 0 ? "+" : "";
  if (a === 0) return `${sign}${num}`;
  const pct = Math.round((delta / a) * 100);
  return `${sign}${num} (${pct > 0 || (pct === 0 && delta > 0) ? "+" : ""}${pct}%)`;
}

function isRegression(metric: ComparedMetric, a: number, b: number, t: Thresholds): boolean {
  switch (metric) {
    case "finalPassRate":
    case "acceptPassRate":
    case "specQualityRate":
    case "firstAttemptPassRate":
      return a - b > t[metric] + EPSILON;
    case "tokens":
    case "costUsd":
    case "wallTimeSeconds":
      // A zero baseline has no relative change: any growth counts as a regression.
      return a > 0 ? (b - a) / a > t[metric] + EPSILON : b > 0;
    case "forbiddenTouches":
      return b > a;
    default: {
      const unhandled: never = metric;
      throw new Error(`unhandled metric: ${String(unhandled)}`);
    }
  }
}

type Values = Pick<TaskSummary, ComparedMetric> | Pick<Aggregate, ComparedMetric>;

function rowsFor(a: Values, b: Values, t: Thresholds): CompareRow[] {
  return COMPARED_METRICS.map((metric) => {
    const delta = b[metric] - a[metric];
    return {
      metric,
      a: a[metric],
      b: b[metric],
      delta,
      relative: a[metric] === 0 ? null : delta / a[metric],
      display: display(a[metric], delta),
      regression: isRegression(metric, a[metric], b[metric], t),
    };
  });
}

function warningsFor(a: ResultDocument, b: ResultDocument): string[] {
  const warnings: string[] = [];
  const am = a.environment.models;
  const bm = b.environment.models;
  for (const role of [...new Set([...Object.keys(am), ...Object.keys(bm)])].sort()) {
    const x = am[role] ?? "(unset)";
    const y = bm[role] ?? "(unset)";
    if (x !== y) warnings.push(`warning: models differ for ${role}: ${x} (A) vs ${y} (B)`);
  }
  if (a.environment.repeat !== b.environment.repeat) {
    warnings.push(
      `warning: repeat differs: ${a.environment.repeat} (A) vs ${b.environment.repeat} (B)`,
    );
  }
  if (a.suite !== b.suite) {
    warnings.push(`warning: suites differ: ${a.suite} (A) vs ${b.suite} (B)`);
  }
  return warnings;
}

export function compareResults(
  a: ResultDocument,
  b: ResultDocument,
  thresholds: Thresholds,
  labels: { a: string; b: string; aFile?: string; bFile?: string } = { a: "A", b: "B" },
): Comparison {
  const bById = new Map(b.tasks.map((t) => [t.id, t]));
  const aIds = new Set(a.tasks.map((t) => t.id));
  const tasks: TaskComparison[] = [];
  const onlyInA: string[] = [];
  for (const ta of a.tasks) {
    const tb = bById.get(ta.id);
    if (tb === undefined) onlyInA.push(ta.id);
    else tasks.push({ id: ta.id, rows: rowsFor(ta.summary, tb.summary, thresholds) });
  }
  const onlyInB = b.tasks.map((t) => t.id).filter((id) => !aIds.has(id));
  // Totals of unequal task sets are not comparable: aggregate over the shared tasks only.
  const shared = onlyInA.length > 0 || onlyInB.length > 0;
  const sharedIds = new Set(tasks.map((t) => t.id));
  const side = (r: ResultDocument): Aggregate =>
    shared ? aggregateTasks(r.tasks.filter((t) => sharedIds.has(t.id))) : r.aggregate;
  const aggregate = rowsFor(side(a), side(b), thresholds);
  const regressions = [...tasks.flatMap((t) => t.rows), ...aggregate].filter(
    (r) => r.regression,
  ).length;
  return {
    a: { label: labels.a, file: labels.aFile ?? "", info: describe(a) },
    b: { label: labels.b, file: labels.bFile ?? "", info: describe(b) },
    tasks,
    aggregate,
    onlyInA,
    onlyInB,
    warnings: warningsFor(a, b),
    regressions,
  };
}

function describe(run: ResultDocument): string {
  const env = run.environment.loomwright;
  const sha = env.gitSha === "unknown" ? "unknown" : env.gitSha.slice(0, 7);
  return `${run.suite} · ${run.startedAt} · Loomwright ${env.version} (${sha})`;
}

function table(rows: readonly CompareRow[]): string[] {
  return [
    "| Metric | A | B | Delta | |",
    "|---|---|---|---|---|",
    ...rows.map(
      (r) =>
        `| ${r.metric} | ${fmt(r.a)} | ${fmt(r.b)} | ${r.display} | ${r.regression ? "REGRESSION" : ""} |`,
    ),
  ];
}

/** Stdout lines. */
export function compareTable(c: Comparison): string[] {
  const side = (s: string, r: CompareSide): string =>
    `${s}: ${r.label}${r.file === "" ? "" : ` (${r.file})`} · ${r.info}`;
  const lines = [side("A", c.a), side("B", c.b), ...c.warnings, ""];
  for (const t of c.tasks) lines.push(`## ${t.id}`, ...table(t.rows), "");
  lines.push("## aggregate", ...table(c.aggregate), "");
  if (c.onlyInA.length > 0) lines.push(`Tasks only in A: ${c.onlyInA.join(", ")}`);
  if (c.onlyInB.length > 0) lines.push(`Tasks only in B: ${c.onlyInB.join(", ")}`);
  lines.push(c.regressions > 0 ? `${c.regressions} regression(s)` : "no regressions");
  return lines;
}
