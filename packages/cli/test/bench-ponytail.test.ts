import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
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
} from "@loomwright/core/bench/ponytail";
import { FactoryConfig } from "@loomwright/core/config/schema";
import { factoryScript } from "../../../test/fixtures/factory-script.ts";
import { type Script, ScriptedRuntime } from "../../../test/fixtures/scripted-runtime.ts";
import {
  createInitialisedSingleRepoFixture,
  type Fixture,
} from "../../../test/fixtures/workspaces.ts";
import { runCli } from "../src/main.ts";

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

describe("bench ponytail: the shared workspace builder", () => {
  setDefaultTimeout(60_000);
  let fx: Fixture;
  let tmp: string;
  let savedTmpdir: string | undefined;
  beforeEach(async () => {
    fx = await createInitialisedSingleRepoFixture(["init", "--no-graph"]);
    tmp = mkdtempSync(join(tmpdir(), "bench-ponytail-test-"));
    savedTmpdir = process.env.TMPDIR;
  });
  afterEach(() => {
    if (savedTmpdir === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = savedTmpdir;
    fx.cleanup();
    rmSync(tmp, { recursive: true, force: true });
  });

  test("the ponytail suite uses the runner", async () => {
    const team = factoryScript({
      changeId: "add-slugify",
      summary: "Slugify",
      repos: ["app"],
      tasks: [
        {
          id: "1.1",
          title: "Add slugify",
          repo: "app",
          deps: [],
          touches: ["src/**"],
          file: "src/slug.ts",
          content: "export const slugify = (t: string) => t.toLowerCase();\n",
        },
      ],
    });
    // Design and approval succeed, then the implementer fails: enough to build the workspaces.
    const workspaces = new Set<string>();
    const script: Script = (call) => {
      workspaces.add(call.spec.context.workspace);
      if (call.agent.startsWith("implementer")) throw new Error("boom");
      return team(call);
    };
    mkdirSync(join(tmp, "tmpdir"), { recursive: true });
    process.env.TMPDIR = join(tmp, "tmpdir");
    const code = await runCli(["bench", "ponytail", "--runs", "1", "--case", "slugify", "--yes"], {
      cwd: fx.root,
      out: () => {},
      err: () => {},
      runtime: () => new ScriptedRuntime(script),
    });
    expect(code).toBe(0);
    // One workspace per variant, both named by the generic runner's `prepareWorkspace`.
    expect(workspaces.size).toBe(2);
    for (const ws of workspaces) {
      expect(ws.split(sep).some((part) => part.startsWith("loomwright-bench-"))).toBe(true);
      expect(existsSync(ws)).toBe(false);
    }
    const dir = join(fx.root, "docs", "bench");
    const md = readdirSync(dir).find((f) => f.startsWith("ponytail-") && f.endsWith(".md"));
    expect(md).toBeDefined();
    expect(readFileSync(join(dir, md ?? ""), "utf8")).toContain(
      "| Metric | With Ponytail | Without |",
    );
  });
});
