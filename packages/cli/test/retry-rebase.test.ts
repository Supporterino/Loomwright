import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readEventLines } from "@loomwright/core/events/reader";
import { ExitCode } from "@loomwright/core/exit-codes";
import { loadRun } from "@loomwright/core/state/run";
import { factoryScript } from "../../../test/fixtures/factory-script.ts";
import { ScriptedRuntime } from "../../../test/fixtures/scripted-runtime.ts";
import {
  createInitialisedSingleRepoFixture,
  type Fixture,
  fixtureGit,
} from "../../../test/fixtures/workspaces.ts";
import { cli, cliWith } from "../../../test/helpers.ts";
import { ID, passAll, SINGLE_TASKS, singleRepoHelpers } from "./pipeline-shared.ts";

setDefaultTimeout(60_000);

// One task, so no sibling merge moves the change branch while 1.1 is failing.
const TASKS = SINGLE_TASKS.slice(0, 1);

describe("retry: attempts start on the current change-branch head", () => {
  let fx: Fixture;
  beforeEach(async () => {
    fx = await createInitialisedSingleRepoFixture(["init"]);
  });
  afterEach(() => fx.cleanup());

  const { withGates } = singleRepoHelpers(() => fx);
  const events = () =>
    readEventLines(fx.root, ID).lines.flatMap((line) => (line.event ? [line.event] : []));
  const git = (cwd: string, ...args: string[]) => spawnSync("git", args, { cwd, encoding: "utf8" });

  /** Runs the change until task 1.1 has spent its budget and the run pauses. */
  async function pausedRun(seen: (dir: string) => void): Promise<ScriptedRuntime> {
    await withGates({ ...passAll, lint: "! grep -rq BROKEN src" });
    let broken = true;
    const runtime = new ScriptedRuntime(
      factoryScript({
        changeId: ID,
        summary: "Math helpers",
        repos: ["app"],
        tasks: TASKS,
        implement: (task, call) => {
          if (!broken) {
            seen(call.directory);
            return undefined;
          }
          return { edits: { [task.file]: "// BROKEN\n" }, handoff: { task: task.id } };
        },
      }),
    );
    expect((await cliWith(runtime, fx.root, "run", "Add math helpers")).code).toBe(ExitCode.Ok);
    expect((await cliWith(runtime, fx.root, "approve", ID)).code).toBe(ExitCode.Paused);
    broken = false;
    return runtime;
  }

  const started = () =>
    events().flatMap((e) =>
      e.type === "task.started" && e.data.task.id === "1.1" ? [e.data] : [],
    );
  const rebased = () =>
    events().flatMap((e) =>
      e.type === "task.rebased" && e.data.task.id === "1.1" ? [e.data] : [],
    );

  test("Retried task sees the operator's fix", async () => {
    let inspected: { fixInHead: boolean; wip: string } | undefined;
    let fix = "";
    const runtime = await pausedRun((dir) => {
      inspected ??= {
        fixInHead: git(dir, "merge-base", "--is-ancestor", fix, "HEAD").status === 0,
        wip: readFileSync(join(dir, "src/mul.ts"), "utf8"),
      };
    });
    const dir = join(fx.root, ".factory/worktrees", ID, "app/1.1");
    expect(existsSync(dir)).toBe(true);
    writeFileSync(join(dir, "src/mul.ts"), "// operator wip\n");
    writeFileSync(join(fx.root, "FIX.md"), "the fix\n");
    await fixtureGit(fx.root, "add", "FIX.md");
    await fixtureGit(fx.root, "commit", "-q", "-m", "fix: operator fix");
    fix = await fixtureGit(fx.root, "rev-parse", `change/${ID}`);

    expect((await cli(fx.root, "retry", ID, "--task", "1.1")).code).toBe(ExitCode.Ok);
    const resume = await cliWith(runtime, fx.root, "resume", ID);
    expect(resume.code).toBe(ExitCode.Ok);

    expect(inspected).toEqual({ fixInHead: true, wip: "// operator wip\n" });
    expect(started().at(-1)).toMatchObject({ base: fix });
    expect(rebased()).toHaveLength(1);
    expect(rebased()[0]).toMatchObject({ onto: fix, outcome: "rebased" });
    expect(loadRun(fx.root, ID)?.tasks.find((t) => t.id === "1.1")?.history).toContainEqual(
      expect.objectContaining({ event: "base", detail: fix }),
    );
  });

  test("Conflicting stale work is saved and reset: task.rebased reports outcome reset and the patch", async () => {
    const runtime = await pausedRun(() => {});
    const dir = join(fx.root, ".factory/worktrees", ID, "app/1.1");
    expect(readFileSync(join(dir, "src/mul.ts"), "utf8")).toContain("BROKEN");
    // The operator commits a different version of the file the stale attempt left uncommitted.
    writeFileSync(join(fx.root, "src/mul.ts"), "export const operatorMul = 1;\n");
    await fixtureGit(fx.root, "add", "src/mul.ts");
    await fixtureGit(fx.root, "commit", "-q", "-m", "fix: operator mul");
    const fix = await fixtureGit(fx.root, "rev-parse", `change/${ID}`);

    expect((await cli(fx.root, "retry", ID, "--task", "1.1")).code).toBe(ExitCode.Ok);
    const resume = await cliWith(runtime, fx.root, "resume", ID);
    expect(resume.code).toBe(ExitCode.Ok);

    const [reset] = rebased();
    expect(rebased()).toHaveLength(1);
    expect(reset).toMatchObject({ onto: fix, outcome: "reset" });
    const patch = reset?.patch ?? "";
    expect(patch).toMatch(/\.factory\/runs\/[^/]+\/stale\/1\.1-\d+\.patch$/);
    expect(patch).toContain(`/runs/${ID}/stale/`);
    expect(readFileSync(patch, "utf8")).toContain("BROKEN");
    expect(resume.out).toContain("stale work saved to");
    expect(started().at(-1)).toMatchObject({ base: fix });
  });

  test("Worktree already current: no rebase runs and no task.rebased is emitted", async () => {
    const runtime = await pausedRun(() => {});
    const head = await fixtureGit(fx.root, "rev-parse", `change/${ID}`);

    expect((await cli(fx.root, "retry", ID, "--task", "1.1")).code).toBe(ExitCode.Ok);
    expect((await cliWith(runtime, fx.root, "resume", ID)).code).toBe(ExitCode.Ok);

    expect(rebased()).toHaveLength(0);
    expect(started().at(-1)).toMatchObject({ base: head });
  });
});
