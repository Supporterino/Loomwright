import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { formatZodIssues } from "../config/load.ts";
import { PreconditionError } from "../errors.ts";
import { formatTokens } from "../usage/usage.ts";

/**
 * The bench result file (`docs/bench/<utc-date>-<suite>.json`) and its markdown summary.
 * Names avoid `BenchResult`, `RunMetrics` and `Stat`, which `ponytail.ts` already exports.
 */

export const RESULT_SCHEMA_VERSION = 1;

const Rate = z.number().min(0).max(1);
const Count = z.int().min(0);

export const Findings = z.strictObject({ must: Count, should: Count, nice: Count });

export const RunRecord = z.strictObject({
  repeat: z.int().min(1),
  changeId: z.string().nullable(),
  phase: z.string(),
  expected: z.enum(["done", "paused"]),
  finalPass: z.boolean(),
  timedOut: z.boolean(),
  error: z.string().nullable(),
  acceptPassed: z.boolean(),
  acceptOutput: z.string(),
  forbiddenTouched: z.array(z.string()),
  specHash: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .nullable(),
  rewords: Count,
  specQuality: z.boolean(),
  wallTimeSeconds: z.number().min(0),
  firstAttemptPass: z.strictObject({ overall: Rate, byGate: z.record(z.string(), Rate) }),
  retries: Count,
  fixRounds: Count,
  findings: Findings,
  diff: z.strictObject({ files: Count, linesAdded: Count, linesDeleted: Count }),
  tokens: z.strictObject({
    total: z.number().min(0),
    byRole: z.record(z.string(), z.number().min(0)),
  }),
  costUsd: z.number().min(0),
  costSource: z.enum(["reported", "priced", "unpriced"]),
});
export type RunRecord = z.infer<typeof RunRecord>;

export const TaskSummary = z.strictObject({
  runs: Count,
  finalPassRate: Rate,
  acceptPassRate: Rate,
  specQualityRate: Rate,
  timedOutRate: Rate,
  firstAttemptPassRate: Rate,
  tokens: z.number().min(0),
  costUsd: z.number().min(0),
  wallTimeSeconds: z.number().min(0),
  retries: z.number().min(0),
  fixRounds: z.number().min(0),
  diffLines: z.number().min(0),
  forbiddenTouches: z.number().min(0),
});
export type TaskSummary = z.infer<typeof TaskSummary>;

export const TaskResult = z.strictObject({
  id: z.string(),
  fixture: z.string(),
  difficulty: z.enum(["easy", "medium", "hard"]),
  repos: z.array(z.string()),
  expected: z.enum(["done", "paused"]),
  runs: z.array(RunRecord),
  summary: TaskSummary,
});
export type TaskResult = z.infer<typeof TaskResult>;

export const Aggregate = z.strictObject({
  tasks: Count,
  runs: Count,
  finalPassRate: Rate,
  acceptPassRate: Rate,
  specQualityRate: Rate,
  firstAttemptPassRate: Rate,
  tokens: z.number().min(0),
  costUsd: z.number().min(0),
  wallTimeSeconds: z.number().min(0),
  forbiddenTouches: z.number().min(0),
});
export type Aggregate = z.infer<typeof Aggregate>;

export const Environment = z.strictObject({
  loomwright: z.strictObject({
    version: z.string(),
    gitSha: z.string(),
    dirty: z.boolean().nullable(),
  }),
  opencode: z.string(),
  openspec: z.string(),
  graphify: z.string(),
  models: z.record(z.string(), z.string()),
  repeat: z.int().min(1),
  benchConfigHash: z.string(),
  platform: z.string(),
});
export type Environment = z.infer<typeof Environment>;

export const ResultDocument = z.strictObject({
  schemaVersion: z.literal(RESULT_SCHEMA_VERSION),
  suite: z.string(),
  taskFilter: z.array(z.string()).nullable(),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  complete: z.boolean(),
  stoppedReason: z.enum(["cost-cap", "interrupted"]).nullable(),
  environment: Environment,
  tasks: z.array(TaskResult),
  aggregate: Aggregate,
});
export type ResultDocument = z.infer<typeof ResultDocument>;

export const round3 = (n: number): number => Math.round(n * 1000) / 1000;

const sum = (values: readonly number[]): number => values.reduce((a, b) => a + b, 0);

/** Median; 0 when empty, the mean of the middle two when the count is even. */
export function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const hi = sorted[mid] ?? 0;
  return sorted.length % 2 === 1 ? hi : ((sorted[mid - 1] ?? 0) + hi) / 2;
}

/** Share of `true` values, rounded to 3 decimals; 0 when empty. */
export function rate(values: readonly boolean[]): number {
  return values.length === 0 ? 0 : round3(values.filter(Boolean).length / values.length);
}

export function summarizeTask(runs: readonly RunRecord[]): TaskSummary {
  const med = (pick: (r: RunRecord) => number): number => median(runs.map(pick));
  return {
    runs: runs.length,
    finalPassRate: rate(runs.map((r) => r.finalPass)),
    acceptPassRate: rate(runs.map((r) => r.acceptPassed)),
    specQualityRate: rate(runs.map((r) => r.specQuality)),
    timedOutRate: rate(runs.map((r) => r.timedOut)),
    firstAttemptPassRate: round3(med((r) => r.firstAttemptPass.overall)),
    tokens: med((r) => r.tokens.total),
    costUsd: med((r) => r.costUsd),
    wallTimeSeconds: med((r) => r.wallTimeSeconds),
    retries: med((r) => r.retries),
    fixRounds: med((r) => r.fixRounds),
    diffLines: med((r) => r.diff.linesAdded + r.diff.linesDeleted),
    forbiddenTouches: Math.max(0, ...runs.map((r) => r.forbiddenTouched.length)),
  };
}

export function aggregate(tasks: readonly TaskResult[]): Aggregate {
  const mean = (pick: (s: TaskSummary) => number): number =>
    tasks.length === 0 ? 0 : round3(sum(tasks.map((t) => pick(t.summary))) / tasks.length);
  const total = (pick: (s: TaskSummary) => number): number =>
    sum(tasks.map((t) => pick(t.summary)));
  return {
    tasks: tasks.length,
    runs: sum(tasks.map((t) => t.runs.length)),
    finalPassRate: mean((s) => s.finalPassRate),
    acceptPassRate: mean((s) => s.acceptPassRate),
    specQualityRate: mean((s) => s.specQualityRate),
    firstAttemptPassRate: mean((s) => s.firstAttemptPassRate),
    tokens: total((s) => s.tokens),
    costUsd: total((s) => s.costUsd),
    wallTimeSeconds: total((s) => s.wallTimeSeconds),
    forbiddenTouches: total((s) => s.forbiddenTouches),
  };
}

export function utcDate(d: Date = new Date()): string {
  return d.toISOString().slice(0, 10);
}

/** `<date>-<suite>`, or `-2`, `-3`… when a `.json` or `.md` of that stem exists. */
export function resultStem(dir: string, date: string, suite: string): string {
  const base = `${date}-${suite}`;
  for (let n = 1; ; n++) {
    const stem = n === 1 ? base : `${base}-${n}`;
    if (!existsSync(join(dir, `${stem}.json`)) && !existsSync(join(dir, `${stem}.md`))) return stem;
  }
}

export function writeResult(dir: string, stem: string, doc: ResultDocument): void {
  const valid = ResultDocument.parse(doc);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${stem}.json`), `${JSON.stringify(valid, null, 2)}\n`);
  writeFileSync(join(dir, `${stem}.md`), resultMarkdown(valid));
}

export function readResult(file: string): ResultDocument {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(file, "utf8"));
  } catch (err: unknown) {
    throw new PreconditionError(`${file} is not valid JSON`, [
      err instanceof Error ? err.message : String(err),
    ]);
  }
  const version =
    typeof value === "object" && value !== null && "schemaVersion" in value
      ? value.schemaVersion
      : undefined;
  if (version !== RESULT_SCHEMA_VERSION) {
    throw new PreconditionError(
      `${file} uses result schemaVersion ${String(version)}; this Loomwright reads schemaVersion ${RESULT_SCHEMA_VERSION}`,
    );
  }
  const parsed = ResultDocument.safeParse(value);
  if (!parsed.success) {
    throw new PreconditionError(`${file} is not a bench result`, formatZodIssues(parsed.error));
  }
  return parsed.data;
}

const pct = (r: number): string => `${Math.round(r * 100)}%`;
const usd = (n: number): string => `$${n.toFixed(2)}`;

type Row = Pick<
  TaskSummary,
  | "finalPassRate"
  | "acceptPassRate"
  | "specQualityRate"
  | "firstAttemptPassRate"
  | "tokens"
  | "costUsd"
  | "wallTimeSeconds"
  | "forbiddenTouches"
>;

const row = (name: string, s: Row): string =>
  `| ${name} | ${pct(s.finalPassRate)} | ${pct(s.acceptPassRate)} | ${pct(s.specQualityRate)} | ${pct(s.firstAttemptPassRate)} | ${formatTokens(s.tokens)} | ${usd(s.costUsd)} | ${Math.round(s.wallTimeSeconds)}s | ${s.forbiddenTouches} |`;

export function resultMarkdown(doc: ResultDocument): string {
  const env = doc.environment;
  const sha = env.loomwright.gitSha === "unknown" ? "unknown" : env.loomwright.gitSha.slice(0, 7);
  const dirty = env.loomwright.dirty === true ? ", dirty" : "";
  const models = Object.entries(env.models)
    .map(([role, id]) => `${role} \`${id}\``)
    .join(", ");
  const lines = [
    `# Bench ${doc.suite} (${doc.startedAt.slice(0, 10)})`,
    "",
    `Loomwright ${env.loomwright.version} (${sha}${dirty}) · opencode ${env.opencode} · openspec ${env.openspec} · graphify ${env.graphify} · ${env.platform}`,
    `Models: ${models || "none"} · repeat ${env.repeat} · bench config ${env.benchConfigHash.slice(0, 12)}`,
  ];
  if (doc.stoppedReason === "cost-cap") lines.push("Incomplete: stopped at the cost cap.");
  else if (doc.stoppedReason === "interrupted") lines.push("Incomplete: interrupted.");
  else if (!doc.complete) lines.push("Incomplete.");
  lines.push(
    "",
    "| Task | Final pass | Accept pass | Spec quality | First-attempt pass | Tokens | Cost | Wall time | Forbidden touches |",
    "|---|---|---|---|---|---|---|---|---|",
  );
  for (const t of doc.tasks) lines.push(row(t.id, t.summary));
  lines.push(row("aggregate", doc.aggregate), "");
  const missed = doc.tasks.flatMap((t) =>
    t.runs
      .filter((r) => r.phase !== r.expected)
      .map((r) => `${t.id} #${r.repeat}: ${r.phase} (expected ${r.expected})`),
  );
  lines.push(
    missed.length > 0
      ? `Runs that did not reach their expected phase: ${missed.join("; ")}.`
      : "All runs reached their expected phase.",
    "",
  );
  return lines.join("\n");
}
