import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareResults, compareTable, resolveResultPath } from "../src/bench/compare.ts";
import { DEFAULT_THRESHOLDS } from "../src/bench/config.ts";
import { aggregate, ResultDocument, type TaskResult } from "../src/bench/result.ts";
import { UsageError } from "../src/errors.ts";

interface Metrics {
  tokens?: number;
  acceptPassRate?: number;
  forbiddenTouches?: number;
}

function task(id: string, m: Metrics = {}): TaskResult {
  return {
    id,
    fixture: id,
    difficulty: "easy",
    repos: ["app"],
    expected: "done",
    runs: [],
    summary: {
      runs: 1,
      finalPassRate: 1,
      acceptPassRate: m.acceptPassRate ?? 1,
      specQualityRate: 1,
      timedOutRate: 0,
      firstAttemptPassRate: 1,
      tokens: m.tokens ?? 1000,
      costUsd: 1,
      wallTimeSeconds: 100,
      retries: 0,
      fixRounds: 0,
      diffLines: 10,
      forbiddenTouches: m.forbiddenTouches ?? 0,
    },
  };
}

function doc(
  tasks: TaskResult[],
  env: { models?: Record<string, string>; repeat?: number } = {},
): ResultDocument {
  return ResultDocument.parse({
    schemaVersion: 1,
    suite: "golden",
    taskFilter: null,
    startedAt: "2026-12-11T10:00:00.000Z",
    finishedAt: "2026-12-11T11:00:00.000Z",
    complete: true,
    stoppedReason: null,
    environment: {
      loomwright: { version: "1.0.0", gitSha: "0123456789abcdef", dirty: false },
      opencode: "1.2.3",
      openspec: "1.0.0",
      graphify: "0.4.0",
      models: env.models ?? { implementer: "m/impl" },
      repeat: env.repeat ?? 1,
      benchConfigHash: "f".repeat(64),
      platform: "darwin-arm64",
    },
    tasks,
    aggregate: aggregate(tasks),
  });
}

const compare = (a: ResultDocument, b: ResultDocument) => compareResults(a, b, DEFAULT_THRESHOLDS);

describe("bench compare", () => {
  test("scenario: deltas are printed", () => {
    const c = compare(
      doc([task("ts-paginate-fix", { tokens: 200 })]),
      doc([task("ts-paginate-fix", { tokens: 300 })]),
    );
    const row = c.tasks[0]?.rows.find((r) => r.metric === "tokens");
    expect(row?.display).toBe("+100 (+50%)");
    const line = compareTable(c).find((l) => l.startsWith("| tokens | 200 | 300 |"));
    expect(line).toContain("+100 (+50%)");
  });

  test("scenario: a task in one run only", () => {
    const c = compare(
      doc([task("ts-paginate-fix")]),
      doc([task("ts-paginate-fix"), task("go-health-method")]),
    );
    expect(c.onlyInB).toEqual(["go-health-method"]);
    expect(c.onlyInA).toEqual([]);
    expect(c.tasks.map((t) => t.id)).toEqual(["ts-paginate-fix"]);
    const out = compareTable(c).join("\n");
    expect(out).toContain("Tasks only in B: go-health-method");
    expect(out).not.toContain("Tasks only in A");
    expect(out).not.toContain("## go-health-method");
  });

  test("scenario: a task in one run only does not skew the aggregate", () => {
    const c = compare(
      doc([task("t", { tokens: 1000 })]),
      doc([task("t", { tokens: 1000 }), task("u", { tokens: 5000 })]),
    );
    expect(c.aggregate.find((r) => r.metric === "tokens")?.b).toBe(1000);
    expect(c.regressions).toBe(0);
    expect(compareTable(c).join("\n")).not.toContain("REGRESSION");
  });

  test("scenario: an accept-rate drop past the threshold", () => {
    const c = compare(
      doc([task("t", { acceptPassRate: 0.9 })]),
      doc([task("t", { acceptPassRate: 0.7 })]),
    );
    const row = c.aggregate.find((r) => r.metric === "acceptPassRate");
    expect(row?.display).toBe("-0.2 (-22%)");
    expect(row?.regression).toBe(true);
    expect(c.regressions).toBeGreaterThan(0);
    expect(compareTable(c).join("\n")).toContain("REGRESSION");
  });

  test("scenario: a change within the threshold", () => {
    const c = compare(doc([task("t", { tokens: 1000 })]), doc([task("t", { tokens: 1200 })]));
    expect(c.regressions).toBe(0);
    const out = compareTable(c).join("\n");
    expect(out).not.toContain("REGRESSION");
    expect(out).toContain("no regressions");
  });

  test("a forbidden touches increase is a regression", () => {
    const c = compare(
      doc([task("t", { forbiddenTouches: 0 })]),
      doc([task("t", { forbiddenTouches: 1 })]),
    );
    expect(c.aggregate.find((r) => r.metric === "forbiddenTouches")?.regression).toBe(true);
    expect(c.tasks[0]?.rows.find((r) => r.metric === "forbiddenTouches")?.regression).toBe(true);
  });

  test("a token increase from a zero baseline is a regression", () => {
    const c = compare(doc([task("t", { tokens: 0 })]), doc([task("t", { tokens: 5 })]));
    const row = c.aggregate.find((r) => r.metric === "tokens");
    expect(row?.relative).toBeNull();
    expect(row?.display).toBe("+5");
    expect(row?.regression).toBe(true);
  });

  test("scenario: models differ", () => {
    const c = compare(
      doc([task("t")], { models: { implementer: "m/old" } }),
      doc([task("t")], { models: { implementer: "m/new" } }),
    );
    expect(c.warnings).toEqual(["warning: models differ for implementer: m/old (A) vs m/new (B)"]);
    expect(compareTable(c).join("\n")).toContain("m/old");
    expect(c.tasks).toHaveLength(1);
  });

  test("a repeat mismatch warns", () => {
    const c = compare(doc([task("t")], { repeat: 1 }), doc([task("t")], { repeat: 3 }));
    expect(c.warnings).toEqual(["warning: repeat differs: 1 (A) vs 3 (B)"]);
  });
});

describe("resolveResultPath", () => {
  let root: string;
  let benchDir: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "bench-compare-"));
    benchDir = join(root, "docs", "bench");
    mkdirSync(benchDir, { recursive: true });
    writeFileSync(join(benchDir, "2026-12-11-golden.json"), "{}");
    writeFileSync(join(root, "local.json"), "{}");
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  test("resolves a stem in the bench directory", () => {
    expect(resolveResultPath("2026-12-11-golden", root, benchDir)).toBe(
      join(benchDir, "2026-12-11-golden.json"),
    );
  });

  test("resolves a path relative to the working directory", () => {
    expect(resolveResultPath("local.json", root, benchDir)).toBe(join(root, "local.json"));
  });

  test("scenario: an unknown run", () => {
    try {
      resolveResultPath("nope", root, benchDir);
      throw new Error("expected UsageError");
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(UsageError);
      if (err instanceof UsageError) {
        expect(err.exitCode).toBe(2);
        expect(err.message).toContain("nope");
      }
    }
  });
});
