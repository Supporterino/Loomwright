import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  aggregate,
  RESULT_SCHEMA_VERSION,
  type ResultDocument,
  type TaskResult,
  type TaskSummary,
} from "@loomwright/core/bench/result";
import { ExitCode } from "@loomwright/core/exit-codes";
import {
  createSingleRepoFixture,
  type Fixture,
  writeFiles,
} from "../../../test/fixtures/workspaces.ts";
import { cli } from "../../../test/helpers.ts";

let fx: Fixture;
beforeEach(async () => {
  fx = await createSingleRepoFixture();
});
afterEach(() => fx.cleanup());

interface TaskSpec {
  readonly id: string;
  readonly tokens?: number;
  readonly accept?: number;
}

function task({ id, tokens = 100, accept = 0.9 }: TaskSpec): TaskResult {
  const summary: TaskSummary = {
    runs: 1,
    finalPassRate: 1,
    acceptPassRate: accept,
    specQualityRate: 1,
    timedOutRate: 0,
    firstAttemptPassRate: 1,
    tokens,
    costUsd: 1,
    wallTimeSeconds: 60,
    retries: 0,
    fixRounds: 0,
    diffLines: 10,
    forbiddenTouches: 0,
  };
  return {
    id,
    fixture: "single-ts",
    difficulty: "easy",
    repos: ["app"],
    expected: "done",
    runs: [],
    summary,
  };
}

function doc(tasks: TaskSpec[], opts: { model?: string; startedAt?: string } = {}): ResultDocument {
  const results = tasks.map(task);
  const model = opts.model ?? "x/model-a";
  return {
    schemaVersion: RESULT_SCHEMA_VERSION,
    suite: "golden",
    taskFilter: null,
    startedAt: opts.startedAt ?? "2026-12-10T10:00:00.000Z",
    finishedAt: opts.startedAt ?? "2026-12-10T11:00:00.000Z",
    complete: true,
    stoppedReason: null,
    environment: {
      loomwright: { version: "1.0.0", gitSha: "abcdef1234", dirty: false },
      opencode: "1",
      openspec: "1",
      graphify: "1",
      models: { implementer: model },
      repeat: 1,
      benchConfigHash: "0".repeat(64),
      platform: "test",
    },
    tasks: results,
    aggregate: aggregate(results),
  };
}

function put(stem: string, d: ResultDocument): void {
  writeFiles(join(fx.root, "docs", "bench"), { [`${stem}.json`]: JSON.stringify(d) });
}

const A = "2026-12-10-golden";
const B = "2026-12-11-golden";

describe("bench compare", () => {
  test("scenario: deltas are printed", async () => {
    put(A, doc([{ id: "ts-paginate-fix", tokens: 200 }]));
    put(B, doc([{ id: "ts-paginate-fix", tokens: 300 }]));
    const run = await cli(fx.root, "bench", "compare", A, B);
    const row = run.out.split("\n").find((l) => l.startsWith("| tokens"));
    expect(row).toContain("200");
    expect(row).toContain("300");
    expect(row).toContain("+100 (+50%)");
  });

  test("scenario: a task in one run only is listed without a delta", async () => {
    put(A, doc([{ id: "ts-paginate-fix" }]));
    put(B, doc([{ id: "ts-paginate-fix" }, { id: "go-health-method" }]));
    const run = await cli(fx.root, "bench", "compare", A, B);
    expect(run.out).toContain("Tasks only in B: go-health-method");
    expect(run.out).not.toContain("## go-health-method");
  });

  test("scenario: an unknown run exits 2 and names the argument", async () => {
    put(B, doc([{ id: "ts-paginate-fix" }]));
    const run = await cli(fx.root, "bench", "compare", "no-such-run", B);
    expect(run.code).toBe(2);
    expect(run.err).toContain("no-such-run");
  });

  test("scenario: an accept-rate drop past the threshold is a REGRESSION and exits 1", async () => {
    put(A, doc([{ id: "ts-paginate-fix", accept: 0.9 }]));
    put(B, doc([{ id: "ts-paginate-fix", accept: 0.7 }]));
    const run = await cli(fx.root, "bench", "compare", A, B);
    expect(run.out).toContain("REGRESSION");
    expect(run.code).toBe(ExitCode.Failure);
  });

  test("scenario: a change within the threshold is not marked and exits 0", async () => {
    put(A, doc([{ id: "ts-paginate-fix", tokens: 100 }]));
    put(B, doc([{ id: "ts-paginate-fix", tokens: 120 }]));
    const run = await cli(fx.root, "bench", "compare", A, B);
    expect(run.out).not.toContain("REGRESSION");
    expect(run.code).toBe(ExitCode.Ok);
  });

  test("scenario: differing models print a warning naming both and still compare", async () => {
    put(A, doc([{ id: "ts-paginate-fix" }], { model: "x/model-a" }));
    put(B, doc([{ id: "ts-paginate-fix" }], { model: "x/model-b" }));
    const run = await cli(fx.root, "bench", "compare", A, B);
    expect(run.out).toContain("x/model-a");
    expect(run.out).toContain("x/model-b");
    expect(run.out).toContain("## aggregate");
  });

  test("a path argument works instead of a stem", async () => {
    put(A, doc([{ id: "ts-paginate-fix" }]));
    put(B, doc([{ id: "ts-paginate-fix" }]));
    const run = await cli(fx.root, "bench", "compare", `docs/bench/${A}.json`, B);
    expect(run.code).toBe(ExitCode.Ok);
    expect(run.out).toContain("no regressions");
  });

  test("--json prints the comparison with the regression count", async () => {
    put(A, doc([{ id: "ts-paginate-fix", accept: 0.9 }]));
    put(B, doc([{ id: "ts-paginate-fix", accept: 0.7 }]));
    const run = await cli(fx.root, "bench", "compare", A, B, "--json");
    expect(run.code).toBe(ExitCode.Failure);
    const parsed: unknown = JSON.parse(run.out);
    expect(parsed).toMatchObject({ regressions: expect.any(Number) });
  });

  test("a missing second argument is a usage error", async () => {
    const run = await cli(fx.root, "bench", "compare", A);
    expect(run.code).toBe(2);
    expect(run.err).toContain("<runA> <runB>");
  });
});
