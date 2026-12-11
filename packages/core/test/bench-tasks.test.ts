import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { BENCH_CONFIG_FILE, parseBenchConfigText } from "../src/bench/config.ts";
import {
  loadAllTasks,
  loadTask,
  selectTasks,
  TASK_SCHEMA_VERSION,
  tasksDir,
} from "../src/bench/tasks.ts";
import { ConfigError, UsageError } from "../src/errors.ts";

let bench: string;
beforeEach(() => {
  bench = mkdtempSync(join(tmpdir(), "bench-tasks-"));
});
afterEach(() => {
  rmSync(bench, { recursive: true, force: true });
});

const baseTask = {
  schemaVersion: TASK_SCHEMA_VERSION,
  id: "ts-a",
  fixture: "single-ts",
  request: "do it",
  difficulty: "easy",
  repos: ["app"],
  expectedTasks: 1,
  timeoutSeconds: 600,
};

function put(rel: string, content: string): void {
  const file = join(bench, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

function makeTask(id: string, over: Record<string, unknown> = {}): string {
  put(`tasks/${id}/task.json`, JSON.stringify({ ...baseTask, id, ...over }));
  put(`tasks/${id}/accept/run.sh`, "#!/bin/sh\nexit 0\n");
  return join(bench, "tasks", id);
}

function config(suites: Record<string, string[]>) {
  const role = "p/m";
  return parseBenchConfigText(
    JSON.stringify({
      schemaVersion: 1,
      models: {
        orchestrator: role,
        architect: role,
        reviewer: role,
        implementer: role,
        tester: role,
        explorer: role,
      },
      estimate: {
        baseTokens: 1,
        tokensPerTask: 1,
        roleShare: { implementer: 1 },
        outputRatio: 0.2,
      },
      suites,
    }),
    BENCH_CONFIG_FILE,
  );
}

function fails<E extends Error>(fn: () => unknown, type: new (...a: never[]) => E): E {
  try {
    fn();
  } catch (e) {
    if (e instanceof type) return e;
    throw e;
  }
  throw new Error("expected failure");
}

const text = (e: ConfigError | UsageError): string => [e.message, ...e.details].join("\n");

describe("loadTask", () => {
  test("a well-formed task loads and maps the payload", () => {
    const dir = makeTask("ts-a");
    put("tasks/ts-a/accept/files/src/page.bench-accept.test.ts.txt", "test body");
    put("tasks/ts-a/accept/files/a.txt", "x");
    const task = loadTask(dir);
    expect(task.id).toBe("ts-a");
    expect(task.acceptScript).toBe(join(dir, "accept", "run.sh"));
    expect(task.payload.map((p) => p.target)).toEqual(["a", "src/page.bench-accept.test.ts"]);
    expect(task.payload[1]?.source).toBe(
      join(dir, "accept", "files", "src", "page.bench-accept.test.ts.txt"),
    );
  });

  test("defaults apply for expect, requires and acceptTimeoutSeconds", () => {
    const task = loadTask(makeTask("ts-a"));
    expect(task.expect).toBe("done");
    expect(task.requires).toEqual([]);
    expect(task.acceptTimeoutSeconds).toBe(300);
    expect(task.payload).toEqual([]);
  });

  test("a mismatched id is rejected naming both ids and the path", () => {
    put("tasks/ts-a/task.json", JSON.stringify({ ...baseTask, id: "ts-b" }));
    put("tasks/ts-a/accept/run.sh", "");
    const err = fails(() => loadTask(join(bench, "tasks", "ts-a")), ConfigError);
    expect(err.message).toContain("ts-b");
    expect(err.message).toContain("ts-a");
    expect(err.message).toContain(join(bench, "tasks", "ts-a", "task.json"));
  });

  test("an invalid difficulty is rejected naming the file and path", () => {
    const err = fails(() => loadTask(makeTask("ts-a", { difficulty: "trivial" })), ConfigError);
    expect(err.message).toContain("task.json");
    expect(err.details.join("\n")).toContain("difficulty:");
  });

  test("an unknown key and invalid JSON are rejected", () => {
    expect(() => loadTask(makeTask("ts-a", { extra: 1 }))).toThrow(ConfigError);
    put("tasks/ts-b/task.json", "{nope");
    expect(() => loadTask(join(bench, "tasks", "ts-b"))).toThrow(ConfigError);
  });

  test("repos must exist in the fixture", () => {
    const err = fails(() => loadTask(makeTask("ts-a", { repos: ["backend"] })), ConfigError);
    expect(text(err)).toContain('"backend" is not a repo of single-ts');
  });

  test("a task on ai-submodules accepts its fixture repos", () => {
    const task = loadTask(
      makeTask("ts-a", { fixture: "ai-submodules", repos: ["backend", "frontend"] }),
    );
    expect(task.repos).toEqual(["backend", "frontend"]);
  });

  test("a missing forbidden.json gives an empty forbidden list", () => {
    expect(loadTask(makeTask("ts-a")).forbidden).toEqual([]);
  });

  test("forbidden.json paths load and an invalid one is rejected", () => {
    const dir = makeTask("ts-a");
    put("tasks/ts-a/forbidden.json", JSON.stringify({ paths: ["docs/**"] }));
    expect(loadTask(dir).forbidden).toEqual(["docs/**"]);
    put("tasks/ts-a/forbidden.json", JSON.stringify({ paths: "docs/**" }));
    expect(() => loadTask(dir)).toThrow(ConfigError);
  });

  test("a missing accept/run.sh is rejected", () => {
    put("tasks/ts-a/task.json", JSON.stringify(baseTask));
    expect(() => loadTask(join(bench, "tasks", "ts-a"))).toThrow(ConfigError);
  });

  test("a payload file without .txt is rejected", () => {
    const dir = makeTask("ts-a");
    put("tasks/ts-a/accept/files/src/x.test.ts", "body");
    const err = fails(() => loadTask(dir), ConfigError);
    expect(err.message).toContain("x.test.ts");
  });

  test("an extra file in accept/ is rejected", () => {
    const dir = makeTask("ts-a");
    put("tasks/ts-a/accept/notes.md", "hi");
    expect(() => loadTask(dir)).toThrow(ConfigError);
  });
});

describe("loadAllTasks", () => {
  test("returns every task sorted by id, or none without tasks/", () => {
    expect(loadAllTasks(bench)).toEqual([]);
    makeTask("b-task");
    makeTask("a-task");
    expect(tasksDir(bench)).toBe(join(bench, "tasks"));
    expect(loadAllTasks(bench).map((t) => t.id)).toEqual(["a-task", "b-task"]);
  });
});

describe("selectTasks", () => {
  beforeEach(() => {
    makeTask("one");
    makeTask("two");
    makeTask("three");
  });
  const cfg = () => config({ golden: ["two", "one", "three"] });

  test("a suite resolves in suite order", () => {
    const got = selectTasks(bench, cfg(), { suite: "golden" });
    expect(got.map((t) => t.id)).toEqual(["two", "one", "three"]);
  });

  test("taskIds filter the suite, keep suite order and collapse duplicates", () => {
    const got = selectTasks(bench, cfg(), { suite: "golden", taskIds: ["three", "two", "three"] });
    expect(got.map((t) => t.id)).toEqual(["two", "three"]);
  });

  test("an unknown task id is a usage error listing the known ids", () => {
    const err = fails(
      () => selectTasks(bench, cfg(), { suite: "golden", taskIds: ["nope"] }),
      UsageError,
    );
    expect(err.exitCode).toBe(2);
    expect(text(err)).toContain('unknown task "nope"');
    expect(text(err)).toContain("two, one, three");
  });

  test("an unknown suite is a usage error listing the known suites", () => {
    const err = fails(() => selectTasks(bench, cfg(), { suite: "x" }), UsageError);
    expect(err.exitCode).toBe(2);
    expect(text(err)).toContain('unknown suite "x"');
    expect(text(err)).toContain("known suites: golden");
  });

  test("the ponytail suite points to bench ponytail", () => {
    const err = fails(() => selectTasks(bench, cfg(), { suite: "ponytail" }), UsageError);
    expect(err.exitCode).toBe(2);
    expect(err.message).toContain("loomwright bench ponytail");
  });

  test("a suite entry without a task dir is a config error naming the config and id", () => {
    const err = fails(
      () => selectTasks(bench, config({ golden: ["ghost"] }), { suite: "golden" }),
      ConfigError,
    );
    expect(err.message).toContain(BENCH_CONFIG_FILE);
    expect(err.message).toContain("ghost");
  });
});
