import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_THRESHOLDS, loadBenchConfig } from "../src/bench/config.ts";
import { BENCH_FIXTURES, buildFixture } from "../src/bench/fixtures.ts";
import { loadAllTasks, selectTasks, tasksDir } from "../src/bench/tasks.ts";
import { exec } from "../src/exec.ts";

setDefaultTimeout(60_000);

const benchDir = join(import.meta.dir, "bench");
const { config } = loadBenchConfig(benchDir);
const tasks = loadAllTasks(benchDir);

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? filesUnder(join(dir, e.name)) : [join(dir, e.name)],
  );
}

describe("bench catalogue", () => {
  test("every task is valid and listed in the golden suite exactly once", () => {
    expect(config.thresholds).toEqual(DEFAULT_THRESHOLDS);
    const golden = config.suites.golden ?? [];
    expect(new Set(golden).size).toBe(golden.length);
    expect([...golden].sort()).toEqual(tasks.map((t) => t.id).sort());
    expect(selectTasks(benchDir, config, { suite: "golden" })).toHaveLength(10);
  });

  test("coverage holds", () => {
    expect(tasks).toHaveLength(10);
    const only = (repo: string) => tasks.filter((t) => t.repos.length === 1 && t.repos[0] === repo);
    expect(tasks.filter((t) => t.fixture === "single-ts").length).toBeGreaterThanOrEqual(3);
    expect(only("backend")).toHaveLength(2);
    expect(only("frontend")).toHaveLength(2);
    expect(only("deploy")).toHaveLength(1);

    const multi = tasks.filter((t) => t.repos.length > 1);
    expect(multi).toHaveLength(2);
    const api = multi.find((t) => t.repos.includes("backend") && t.repos.includes("frontend"));
    const chart = multi.find((t) => t.repos.includes("deploy"));
    expect(api).toBeDefined();
    expect(chart).toBeDefined();
    expect(readFileSync(api?.acceptScript ?? "", "utf8")).toContain(
      "repos/backend/api/openapi.yaml",
    );
    expect(readFileSync(chart?.acceptScript ?? "", "utf8")).toContain(
      "repos/deploy/charts/app/values.schema.json",
    );
    expect(tasks.some((t) => t.expect === "paused")).toBe(true);
  });

  test("no discoverable file in the catalogue", () => {
    for (const file of filesUnder(tasksDir(benchDir))) {
      if (file.endsWith(".txt")) continue;
      expect(file).not.toMatch(/\.(test|spec)\./);
      expect(file).not.toMatch(/_(test|spec)\./);
      expect(file).not.toMatch(/\.(ts|tsx|js|jsx)$/);
    }
    for (const t of tasks) {
      const entries = readdirSync(join(t.dir, "accept")).filter((e) => e !== "run.sh");
      expect(entries.every((e) => e === "files")).toBe(true);
    }
  });

  test("a done run fails the pause task, a paused run with untouched files passes", async () => {
    const task = tasks.find((t) => t.id === "ts-contradictory-sum");
    if (task === undefined) throw new Error("ts-contradictory-sum is missing");
    const ws = await buildFixture(BENCH_FIXTURES["single-ts"], { install: false });
    try {
      const run = (phase: string) =>
        exec(["sh", task.acceptScript], {
          cwd: ws.root,
          env: { BENCH_PHASE: phase, BENCH_CHANGE_ID: "x", BENCH_TASK_DIR: task.dir },
        });
      expect((await run("paused")).code).toBe(0);
      expect((await run("done")).code).not.toBe(0);
    } finally {
      ws.cleanup();
    }
  });
});
