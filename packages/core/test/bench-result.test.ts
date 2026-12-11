import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  aggregate,
  type Environment,
  median,
  type ResultDocument,
  type RunRecord,
  rate,
  readResult,
  resultMarkdown,
  resultStem,
  summarizeTask,
  type TaskResult,
  utcDate,
  writeResult,
} from "../src/bench/result.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "bench-result-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function run(over: Partial<RunRecord> = {}): RunRecord {
  return {
    repeat: 1,
    changeId: "c1",
    phase: "done",
    expected: "done",
    finalPass: true,
    timedOut: false,
    error: null,
    acceptPassed: true,
    acceptOutput: "ok",
    forbiddenTouched: [],
    specHash: "a".repeat(64),
    rewords: 0,
    specQuality: true,
    wallTimeSeconds: 100,
    firstAttemptPass: { overall: 0.5, byGate: { lint: 1, test: 0 } },
    retries: 1,
    fixRounds: 0,
    findings: { must: 0, should: 1, nice: 2 },
    diff: { files: 2, linesAdded: 10, linesDeleted: 5 },
    tokens: { total: 1000, byRole: { implementer: 1000 } },
    costUsd: 0.5,
    costSource: "reported",
    ...over,
  };
}

function task(id: string, runs: RunRecord[]): TaskResult {
  return {
    id,
    fixture: id,
    difficulty: "easy",
    repos: ["app"],
    expected: "done",
    runs,
    summary: summarizeTask(runs),
  };
}

const environment: Environment = {
  loomwright: { version: "1.0.0", gitSha: "0123456789abcdef", dirty: true },
  opencode: "1.2.3",
  openspec: "unavailable",
  graphify: "0.4.0",
  models: { implementer: "m/impl", reviewer: "m/rev" },
  repeat: 3,
  benchConfigHash: "f".repeat(64),
  platform: "darwin-arm64",
};

function doc(tasks: TaskResult[], over: Partial<ResultDocument> = {}): ResultDocument {
  return {
    schemaVersion: 1,
    suite: "golden",
    taskFilter: null,
    startedAt: "2026-12-11T10:00:00.000Z",
    finishedAt: "2026-12-11T11:00:00.000Z",
    complete: true,
    stoppedReason: null,
    environment,
    tasks,
    aggregate: aggregate(tasks),
    ...over,
  };
}

describe("result schema", () => {
  test("the schema round-trips", () => {
    const d = doc([task("ts-paginate-fix", [run(), run({ repeat: 2 })])]);
    writeResult(dir, "r", d);
    expect(readResult(join(dir, "r.json"))).toEqual(d);
  });

  test("an unsupported schema version is rejected naming the file and version 1", () => {
    const file = join(dir, "v2.json");
    writeFileSync(file, JSON.stringify({ schemaVersion: 2 }));
    expect(() => readResult(file)).toThrow(`${file} uses result schemaVersion 2`);
    expect(() => readResult(file)).toThrow("schemaVersion 1");
  });

  test("invalid JSON and wrong shapes are precondition errors", () => {
    const bad = join(dir, "bad.json");
    writeFileSync(bad, "{nope");
    expect(() => readResult(bad)).toThrow("is not valid JSON");
    writeFileSync(bad, JSON.stringify({ schemaVersion: 1 }));
    expect(() => readResult(bad)).toThrow("is not a bench result");
  });
});

describe("result file naming", () => {
  test("same-day runs do not overwrite", () => {
    const sub = join(dir, "docs", "bench");
    expect(resultStem(sub, "2026-12-11", "golden")).toBe("2026-12-11-golden");
    writeResult(sub, "2026-12-11-golden", doc([]));
    expect(resultStem(sub, "2026-12-11", "golden")).toBe("2026-12-11-golden-2");
    writeResult(sub, "2026-12-11-golden-2", doc([]));
    expect(resultStem(sub, "2026-12-11", "golden")).toBe("2026-12-11-golden-3");
  });

  test("writeResult writes the json and the markdown", () => {
    writeResult(dir, "x", doc([task("t", [run()])]));
    expect(readFileSync(join(dir, "x.json"), "utf8").endsWith("}\n")).toBe(true);
    expect(readFileSync(join(dir, "x.md"), "utf8")).toContain("# Bench golden (2026-12-11)");
  });

  test("utcDate formats in UTC", () => {
    expect(utcDate(new Date("2026-12-11T23:59:59Z"))).toBe("2026-12-11");
  });
});

describe("aggregation", () => {
  test("medians and rates", () => {
    const s = summarizeTask([
      run({ tokens: { total: 100, byRole: {} }, acceptPassed: true }),
      run({ repeat: 2, tokens: { total: 300, byRole: {} }, acceptPassed: false }),
      run({ repeat: 3, tokens: { total: 200, byRole: {} }, acceptPassed: true }),
    ]);
    expect(s.tokens).toBe(200);
    expect(s.acceptPassRate).toBe(0.667);
    expect(s.diffLines).toBe(15);
  });

  test("forbidden touches use the maximum", () => {
    const s = summarizeTask([
      run(),
      run({ repeat: 2, forbiddenTouched: ["x"] }),
      run({ repeat: 3 }),
    ]);
    expect(s.forbiddenTouches).toBe(1);
    expect(summarizeTask([]).forbiddenTouches).toBe(0);
  });

  test("median of an even count is the mean of the middle two, and empty is 0", () => {
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([])).toBe(0);
    expect(rate([])).toBe(0);
  });

  test("aggregate averages rates and sums task medians", () => {
    const a = task("a", [run({ finalPass: true, costUsd: 1 })]);
    const b = task("b", [
      run({ finalPass: false, costUsd: 2, forbiddenTouched: ["x"] }),
      run({ repeat: 2, finalPass: true, costUsd: 4, forbiddenTouched: ["x"] }),
    ]);
    const agg = aggregate([a, b]);
    expect(agg.tasks).toBe(2);
    expect(agg.runs).toBe(3);
    expect(agg.finalPassRate).toBe(0.75);
    expect(agg.costUsd).toBe(4);
    expect(agg.tokens).toBe(2000);
    expect(agg.forbiddenTouches).toBe(1);
    expect(aggregate([]).finalPassRate).toBe(0);
  });
});

describe("markdown summary", () => {
  test("scenario: a summary row per task (a table with a row per task and an aggregate row)", () => {
    const md = resultMarkdown(
      doc([task("ts-paginate-fix", [run()]), task("go-health-method", [run()])]),
    );
    expect(md).toContain("| Task | Final pass | Accept pass | Spec quality | First-attempt pass |");
    expect(md).toContain("| Tokens | Cost | Wall time | Forbidden touches |");
    expect(md).toMatch(/^\| ts-paginate-fix \|/m);
    expect(md).toMatch(/^\| go-health-method \|/m);
    expect(md).toMatch(/^\| aggregate \|/m);
    expect(md).toContain("All runs reached their expected phase.");
    expect(md).toContain("(0123456, dirty)");
  });

  test("lists runs that missed their expected phase and flags incomplete results", () => {
    const md = resultMarkdown(
      doc([task("ts-contradictory-sum", [run({ repeat: 2, phase: "failed" })])], {
        complete: false,
        stoppedReason: "cost-cap",
      }),
    );
    expect(md).toContain("ts-contradictory-sum #2: failed (expected done)");
    expect(md).toContain("Incomplete: stopped at the cost cap.");
  });
});
