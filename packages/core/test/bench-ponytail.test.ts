import { describe, expect, test } from "bun:test";
import {
  BENCH_CASES,
  type BenchResult,
  benchMarkdown,
  benchVariants,
  type RunMetrics,
  runBench,
  SESSIONS_PER_RUN,
  stat,
  summarizeVariant,
  TOKENS_PER_RUN_ESTIMATE,
} from "../src/bench/ponytail.ts";
import { FactoryConfig } from "../src/config/schema.ts";

const models = FactoryConfig.parse({
  schemaVersion: 2,
  layout: "single",
  repos: [{ name: "app", path: ".", languages: ["typescript"] }],
  models: {
    orchestrator: "a/orch",
    architect: "a/arch",
    reviewer: "a/rev",
    implementer: "a/impl",
    tester: "a/test",
    explorer: "a/exp",
  },
}).models;

const run = (
  variant: string,
  n: number,
  phase: string,
  extra: Partial<RunMetrics>,
): RunMetrics => ({
  variant,
  run: n,
  phase,
  tokens: 100_000,
  linesChanged: 20,
  firstPassRate: 1,
  retries: 0,
  scenarioCoverage: 1,
  reviewFindings: 1,
  ...extra,
});

function result(
  id: string,
  levels: Parameters<typeof benchVariants>[0],
  runs: RunMetrics[],
): BenchResult {
  const variants = benchVariants(levels);
  return {
    case: id,
    variants,
    runs,
    summary: Object.fromEntries(
      variants.map((v) => [v.name, summarizeVariant(runs.filter((r) => r.variant === v.name))]),
    ),
  };
}

const RESULTS: BenchResult[] = [
  result(
    "slugify",
    ["full"],
    [
      run("with", 1, "done", { tokens: 210_400, linesChanged: 31, retries: 1, firstPassRate: 0.5 }),
      run("with", 2, "done", { tokens: 180_000, linesChanged: 25, scenarioCoverage: 0.75 }),
      run("without", 1, "done", { tokens: 320_000, linesChanged: 64, reviewFindings: 3 }),
      run("without", 2, "paused", { tokens: 150_000, linesChanged: 0, scenarioCoverage: 0 }),
    ],
  ),
  result(
    "paginate-fix",
    ["lite", "full"],
    [
      run("with-lite", 1, "done", { tokens: 90_000, linesChanged: 8 }),
      run("with-full", 1, "done", { tokens: 70_500, linesChanged: 6, reviewFindings: 0 }),
      run("without", 1, "done", {
        tokens: 120_000,
        linesChanged: 12,
        retries: 2,
        firstPassRate: 2 / 3,
      }),
    ],
  ),
];

// The output of the implementation before `bench ponytail` moved onto the generic runner.
const EXPECTED = [
  "# Ponytail bench (2026-12-11)",
  "",
  "Models: implementer `a/impl`, reviewer `a/rev`, architect `a/arch`.",
  "Medians with min–max. Tokens count every run; the other metrics only runs that finished. Lower is better for tokens, lines and retries; higher for pass rate and coverage.",
  "",
  "## slugify (2 runs per variant)",
  "",
  "| Metric | With Ponytail | Without |",
  "|---|---|---|",
  "| finished | 2/2 | 1/2 |",
  "| tokens | 195k (180k–210k) | 235k (150k–320k) |",
  "| linesChanged | 28 (25–31) | 64 (64–64) |",
  "| firstPassRate | 75% (50%–100%) | 100% (100%–100%) |",
  "| retries | 0.5 (0–1) | 0 (0–0) |",
  "| scenarioCoverage | 88% (75%–100%) | 100% (100%–100%) |",
  "| reviewFindings | 1 (1–1) | 3 (3–3) |",
  "",
  "Runs that did not finish: without #2: paused.",
  "",
  "## paginate-fix (1 run per variant)",
  "",
  "| Metric | Ponytail lite | Ponytail full | Without |",
  "|---|---|---|---|",
  "| finished | 1/1 | 1/1 | 1/1 |",
  "| tokens | 90k (90k–90k) | 71k (71k–71k) | 120k (120k–120k) |",
  "| linesChanged | 8 (8–8) | 6 (6–6) | 12 (12–12) |",
  "| firstPassRate | 100% (100%–100%) | 100% (100%–100%) | 67% (67%–67%) |",
  "| retries | 0 (0–0) | 0 (0–0) | 2 (2–2) |",
  "| scenarioCoverage | 100% (100%–100%) | 100% (100%–100%) | 100% (100%–100%) |",
  "| reviewFindings | 1 (1–1) | 0 (0–0) | 1 (1–1) |",
  "",
  "All runs finished.",
  "",
].join("\n");

describe("bench ponytail on the generic runner", () => {
  test("scenario: markdown structure is unchanged", () => {
    expect(benchMarkdown(RESULTS, models, "2026-12-11")).toBe(EXPECTED);
  });

  test("every export of ponytail.ts is still there", () => {
    expect(BENCH_CASES.map((c) => c.id)).toEqual(["slugify", "paginate-fix"]);
    expect(typeof benchVariants).toBe("function");
    expect(typeof runBench).toBe("function");
    expect(typeof summarizeVariant).toBe("function");
    expect(typeof stat).toBe("function");
    expect(typeof benchMarkdown).toBe("function");
    expect(SESSIONS_PER_RUN).toBe(10);
    expect(TOKENS_PER_RUN_ESTIMATE).toBe(250_000);
  });
});
