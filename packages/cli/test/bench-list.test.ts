import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { aggregate, RESULT_SCHEMA_VERSION } from "@loomwright/core/bench/result";
import { ExitCode } from "@loomwright/core/exit-codes";
import {
  createSingleRepoFixture,
  type Fixture,
  writeFiles,
} from "../../../test/fixtures/workspaces.ts";
import { cli } from "../../../test/helpers.ts";

const GOLDEN_IDS = [
  "ts-paginate-fix",
  "ts-lru-cache",
  "ts-contradictory-sum",
  "go-health-method",
  "go-request-id",
  "react-counter",
  "react-status-badge",
  "helm-resources",
  "contract-health-version",
  "contract-service-port",
];

let fx: Fixture;
beforeEach(async () => {
  fx = await createSingleRepoFixture();
  writeFiles(join(fx.root, "docs", "bench"), {
    "2026-12-11-golden.json": JSON.stringify({
      schemaVersion: RESULT_SCHEMA_VERSION,
      suite: "golden",
      taskFilter: null,
      startedAt: "2026-12-11T10:00:00.000Z",
      finishedAt: "2026-12-11T11:00:00.000Z",
      complete: true,
      stoppedReason: null,
      environment: {
        loomwright: { version: "1.0.0", gitSha: "unknown", dirty: null },
        opencode: "1",
        openspec: "1",
        graphify: "1",
        models: {},
        repeat: 1,
        benchConfigHash: "0".repeat(64),
        platform: "test",
      },
      tasks: [],
      aggregate: aggregate([]),
    }),
    // A different shape, as `bench ponytail` writes; must be skipped silently.
    "ponytail-2026-12-11.json": JSON.stringify({ date: "2026-12-11", complete: true }),
  });
});
afterEach(() => fx.cleanup());

describe("bench list", () => {
  test("scenario: listing suites, tasks and runs", async () => {
    const run = await cli(fx.root, "bench", "list");
    expect(run.code).toBe(ExitCode.Ok);
    expect(run.out).toContain("golden");
    expect(run.out).toContain("ponytail");
    for (const id of GOLDEN_IDS) expect(run.out).toContain(id);
    expect(run.out).toContain("2026-12-11-golden");
    expect(run.out).not.toContain("ponytail-2026-12-11");
  });

  test("scenario: no bench directory exits 4 and points at --dir", async () => {
    const run = await cli(fx.root, "bench", "list", "--dir", "/nonexistent-bench-dir");
    expect(run.code).toBe(ExitCode.Precondition);
    expect(run.err).toContain("--dir");
  });

  test("--json prints one document with suites, tasks and results", async () => {
    const run = await cli(fx.root, "bench", "list", "--json");
    expect(run.code).toBe(ExitCode.Ok);
    const parsed: unknown = JSON.parse(run.out);
    expect(parsed).toMatchObject({
      suites: { ponytail: ["slugify", "paginate-fix"] },
      results: [{ stem: "2026-12-11-golden", suite: "golden", date: "2026-12-11", complete: true }],
    });
  });
});
