import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ExitCode } from "@loomwright/core/exit-codes";
import { loadRun } from "@loomwright/core/state/run";
import { factoryScript } from "../../../test/fixtures/factory-script.ts";
import { ScriptedRuntime } from "../../../test/fixtures/scripted-runtime.ts";
import {
  createInitialisedSingleRepoFixture,
  type Fixture,
} from "../../../test/fixtures/workspaces.ts";
import { cli, cliWith } from "../../../test/helpers.ts";
import { ID, passAll, SINGLE_TASKS, singleRepoHelpers } from "./pipeline-shared.ts";

setDefaultTimeout(60_000);

describe("retry amendments", () => {
  let fx: Fixture;
  beforeEach(async () => {
    fx = await createInitialisedSingleRepoFixture(["init"]);
  });
  afterEach(() => fx.cleanup());

  const { withGates } = singleRepoHelpers(() => fx);
  const runFile = () => join(fx.root, ".factory/runs", `${ID}.json`);

  function runtimeFor(): ScriptedRuntime {
    return new ScriptedRuntime(
      factoryScript({
        changeId: ID,
        summary: "Math helpers",
        repos: ["app"],
        tasks: SINGLE_TASKS,
        // Task 1.1 writes a lint-breaking file until an operator answer reaches its prompt.
        implement: (task, call) =>
          task.id === "1.1" && !call.prompt.includes("Operator answers")
            ? { edits: { [task.file]: "// BROKEN\n" }, handoff: { task: task.id } }
            : undefined,
      }),
    );
  }

  /** A change paused with task 1.1 failed. */
  async function failedChange(): Promise<ScriptedRuntime> {
    await withGates({ ...passAll, lint: "! grep -rq BROKEN src" });
    const runtime = runtimeFor();
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    expect((await cliWith(runtime, fx.root, "approve", ID)).code).toBe(ExitCode.Paused);
    return runtime;
  }

  test("widen touches and answer: both reach the run state, the event and the next prompt", async () => {
    const runtime = await failedChange();
    const retry = await cli(
      fx.root,
      "retry",
      ID,
      "--task",
      "1.1",
      "--add-touch",
      "src/sim.ts",
      "--answer",
      "Use the v2 schema",
    );
    expect(retry.code).toBe(ExitCode.Ok);
    const task = loadRun(fx.root, ID)?.tasks.find((t) => t.id === "1.1");
    expect(task?.touches).toEqual(["src/mul.ts", "src/sim.ts"]);
    expect(task?.answers).toEqual(["Use the v2 schema"]);
    const events = readFileSync(join(fx.root, ".factory/events", `${ID}.jsonl`), "utf8")
      .split("\n")
      .filter((l) => l.includes('"task.amended"'));
    expect(events).toHaveLength(1);
    expect(events[0]).toContain("src/sim.ts");
    expect(events[0]).toContain("Use the v2 schema");

    const resume = await cliWith(runtime, fx.root, "resume", ID);
    expect(resume.code).toBe(ExitCode.Ok);
    const prompt = runtime.calls
      .filter((c) => c.agent === "implementer-app" && c.prompt.startsWith("Task 1.1:"))
      .at(-1)?.prompt;
    expect(prompt).toContain("Operator answers");
    expect(prompt).toContain("Use the v2 schema");
    expect(prompt).toContain("Operator-added touches: src/sim.ts");
  });

  test("answer from a file is stored trimmed", async () => {
    await failedChange();
    writeFileSync(join(fx.root, "answer.md"), "\nUse the v2 schema.\nKeep it small.\n\n");
    const retry = await cli(fx.root, "retry", ID, "--task", "1.1", "--answer-file", "answer.md");
    expect(retry.code).toBe(ExitCode.Ok);
    expect(loadRun(fx.root, ID)?.tasks.find((t) => t.id === "1.1")?.answers).toEqual([
      "Use the v2 schema.\nKeep it small.",
    ]);
  });

  test("both answer flags exit 2 and leave the run state unchanged", async () => {
    await failedChange();
    writeFileSync(join(fx.root, "answer.md"), "x\n");
    const before = readFileSync(runFile());
    const r = await cli(
      fx.root,
      "retry",
      ID,
      "--task",
      "1.1",
      "--answer",
      "a",
      "--answer-file",
      "answer.md",
    );
    expect(r.code).toBe(ExitCode.Usage);
    expect(readFileSync(runFile()).equals(before)).toBe(true);
  });

  test.each(["../other/**", "/abs/**"])(
    "unsafe glob %s exits 2 and names the glob",
    async (glob) => {
      await failedChange();
      const before = readFileSync(runFile());
      const r = await cli(fx.root, "retry", ID, "--task", "1.1", "--add-touch", glob);
      expect(r.code).toBe(ExitCode.Usage);
      expect(r.err).toContain(glob);
      expect(readFileSync(runFile()).equals(before)).toBe(true);
    },
  );

  test("a duplicate add-touch is not appended twice", async () => {
    await failedChange();
    const r = await cli(
      fx.root,
      "retry",
      ID,
      "--task",
      "1.1",
      "--add-touch",
      "src/mul.ts",
      "--add-touch",
      "src/sim.ts",
      "--add-touch",
      "src/sim.ts",
    );
    expect(r.code).toBe(ExitCode.Ok);
    expect(loadRun(fx.root, ID)?.tasks.find((t) => t.id === "1.1")?.touches).toEqual([
      "src/mul.ts",
      "src/sim.ts",
    ]);
  });

  test("retry before approval exits 4 and names tasks.md", async () => {
    const runtime = runtimeFor();
    expect((await cliWith(runtime, fx.root, "run", "Add math helpers")).code).toBe(ExitCode.Ok);
    const r = await cli(fx.root, "retry", ID, "--task", "1.1", "--add-touch", "src/a.ts");
    expect(r.code).toBe(ExitCode.Precondition);
    expect(r.err).toContain(`openspec/changes/${ID}/tasks.md`);
  });
});
