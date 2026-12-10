import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { eventLogPath } from "@loomwright/core/events/jsonl";
import { ExitCode } from "@loomwright/core/exit-codes";
import { loadRun } from "@loomwright/core/state/run";
import { factoryScript } from "../../../test/fixtures/factory-script.ts";
import { ScriptedRuntime } from "../../../test/fixtures/scripted-runtime.ts";
import {
  createInitialisedSingleRepoFixture,
  type Fixture,
} from "../../../test/fixtures/workspaces.ts";
import { cli, cliWith, gitOut } from "../../../test/helpers.ts";
import { configure, ID, passAll, SINGLE_TASKS, singleRepoHelpers } from "./pipeline-shared.ts";

// These suites drive real git and OpenSpec; keep the repo-wide 60s default even when the
// preload from test/setup.ts is not applied (multi-file run without --timeout).
setDefaultTimeout(60_000);

describe("pipeline: single repo", () => {
  let fx: Fixture;
  beforeEach(async () => {
    fx = await createInitialisedSingleRepoFixture(["init"]);
  });
  afterEach(() => fx.cleanup());

  const { withGates } = singleRepoHelpers(() => fx);

  test("a gate failure retries 3× with feedback, pauses with a report, and retry + resume finish it", async () => {
    await withGates({ ...passAll, lint: "! grep -rq BROKEN src" });
    let fixed = false;
    const runtime = new ScriptedRuntime(
      factoryScript({
        changeId: ID,
        summary: "Math helpers",
        repos: ["app"],
        tasks: SINGLE_TASKS,
        implement: (task) =>
          task.id === "1.1" && !fixed
            ? { edits: { [task.file]: "// BROKEN\n" }, handoff: { task: task.id } }
            : undefined,
      }),
    );
    expect((await cliWith(runtime, fx.root, "run", "Add math helpers")).code).toBe(ExitCode.Ok);

    const approve = await cliWith(runtime, fx.root, "approve", ID);
    expect(approve.code).toBe(ExitCode.Paused);
    expect(approve.out).toContain("failed: 1.1");
    expect(approve.out).toContain(`${ID}-paused.md`);
    expect(approve.out).not.toContain("loomwright land");
    expect(approve.out).not.toContain("loomwright diff");
    const state = loadRun(fx.root, ID);
    expect(state?.tasks.map((t) => [t.id, t.status, t.failures])).toEqual([
      ["1.1", "failed", 4],
      ["1.2", "merged", 0],
    ]);
    const attempts = runtime.calls.filter(
      (c) => c.agent === "implementer-app" && c.prompt.startsWith("Task 1.1:"),
    );
    expect(attempts).toHaveLength(4);
    expect(attempts[1]?.prompt).toContain("The previous attempt failed with");
    // Every attempt is a fresh session: each one needs the real gate output (audit P1).
    for (const a of attempts.slice(1)) expect(a.prompt).toContain("[lint]");
    expect(attempts[2]?.prompt).toContain("same failures as the previous attempt");
    const report = readFileSync(join(fx.root, ".factory/reports", `${ID}-paused.md`), "utf8");
    expect(report).toContain("- Failed: 1.1");
    expect(report).toContain("[lint]");
    expect(report).toContain(`loomwright retry ${ID} --task <task>`);

    fixed = true;
    expect((await cli(fx.root, "retry", ID, "--task", "1.1")).code).toBe(ExitCode.Ok);
    const resume = await cliWith(runtime, fx.root, "resume", ID);
    expect(resume.out).toContain(`${ID}: done`);
    expect(resume.out).toContain(`next: \`loomwright land ${ID}\``);
    expect(resume.out.indexOf(`loomwright diff ${ID}`)).toBeGreaterThanOrEqual(0);
    expect(resume.out.indexOf(`loomwright diff ${ID}`)).toBeLessThan(
      resume.out.indexOf(`next: \`loomwright land ${ID}\``),
    );
    expect(resume.code).toBe(ExitCode.Ok);
    expect(await gitOut(fx.root, "log", "-1", "--format=%s")).toBe(`chore(spec): archive ${ID}`);
    expect(await gitOut(fx.root, "show", `change/${ID}:src/mul.ts`)).toContain("mul");
  });

  test("edits outside a task's touches are reverted and counted", async () => {
    await withGates(passAll);
    const runtime = new ScriptedRuntime(
      factoryScript({
        changeId: ID,
        summary: "Math helpers",
        repos: ["app"],
        tasks: SINGLE_TASKS,
        implement: (task, call) =>
          task.id === "1.2" && !call.prompt.includes("previous attempt failed")
            ? {
                edits: { [task.file]: task.content, "README.md": "sneaky\n" },
                handoff: { task: task.id },
              }
            : undefined,
      }),
    );
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    expect((await cliWith(runtime, fx.root, "approve", ID)).code).toBe(ExitCode.Ok);
    const task = loadRun(fx.root, ID)?.tasks.find((t) => t.id === "1.2");
    expect(task?.failures).toBe(1);
    expect(await gitOut(fx.root, "log", `change/${ID}`, "--format=%H", "--", "README.md")).toBe("");
  });

  test("an agent that commits cannot slip out-of-scope files past the audit", async () => {
    await withGates(passAll);
    const runtime = new ScriptedRuntime(
      factoryScript({
        changeId: ID,
        summary: "Math helpers",
        repos: ["app"],
        tasks: SINGLE_TASKS,
        implement: (task, call) => {
          if (task.id !== "1.2" || call.prompt.includes("previous attempt failed"))
            return undefined;
          // The agent commits itself (an evasion of the blocked `git commit`).
          writeFileSync(join(call.directory, task.file), task.content);
          writeFileSync(join(call.directory, "README.md"), "sneaky\n");
          const git = (...args: string[]) =>
            spawnSync("git", args, { cwd: call.directory, encoding: "utf8" });
          git("add", "-A");
          git("-c", "user.name=a", "-c", "user.email=a@a", "commit", "-qm", "sneaky");
          return { handoff: { task: task.id } };
        },
      }),
    );
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    expect((await cliWith(runtime, fx.root, "approve", ID)).code).toBe(ExitCode.Ok);
    const task = loadRun(fx.root, ID)?.tasks.find((t) => t.id === "1.2");
    expect(task?.failures).toBe(1);
    expect(await gitOut(fx.root, "log", `change/${ID}`, "--format=%s", "--", "README.md")).toBe("");
    expect(await gitOut(fx.root, "log", `change/${ID}`, "--format=%s")).not.toContain("sneaky");
  });

  test("a task that rewrites a gate script fails until it reverts it", async () => {
    await withGates({ format: "true", types: "true", testAffected: "true" }); // lint: package.json
    const runtime = new ScriptedRuntime(
      factoryScript({
        changeId: ID,
        summary: "Math helpers",
        repos: ["app"],
        tasks: SINGLE_TASKS.map((t) =>
          t.id === "1.2" ? { ...t, touches: [...t.touches, "package.json"] } : t,
        ),
        implement: (task, call) => {
          if (task.id !== "1.2" || call.prompt.includes("previous attempt failed"))
            return undefined;
          const pkg = JSON.parse(readFileSync(join(call.directory, "package.json"), "utf8"));
          pkg.scripts.lint = "true";
          return {
            edits: { [task.file]: task.content, "package.json": JSON.stringify(pkg, null, 2) },
            handoff: { task: task.id },
          };
        },
      }),
    );
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    await cliWith(runtime, fx.root, "approve", ID);
    const attempts = runtime.calls.filter((c) => c.prompt.startsWith("Task 1.2:"));
    expect(attempts[1]?.prompt).toContain("revert these gate definitions");
    expect(attempts[1]?.prompt).toContain("package.json: lint");
  });

  test("stashed leftover work carries the new product name: serial mode leaves a failed task's work aside, not charged to the next task (audit P10)", async () => {
    await configure(fx.root, (t) =>
      t
        .replace('"withinRepo": "worktrees"', '"withinRepo": "serial"')
        .replace(
          '"overrides": {}',
          `"overrides": ${JSON.stringify({ app: { ...passAll, lint: "! grep -rq BROKEN src" } })}`,
        ),
    );
    const runtime = new ScriptedRuntime(
      factoryScript({
        changeId: ID,
        summary: "Math helpers",
        repos: ["app"],
        tasks: SINGLE_TASKS,
        implement: (task) =>
          task.id === "1.1"
            ? { edits: { [task.file]: "// BROKEN\n" }, handoff: { task: task.id } }
            : undefined,
      }),
    );
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    expect((await cliWith(runtime, fx.root, "approve", ID)).code).toBe(ExitCode.Paused);
    expect(loadRun(fx.root, ID)?.tasks.map((t) => [t.id, t.status, t.failures])).toEqual([
      ["1.1", "failed", 4],
      ["1.2", "merged", 0],
    ]);
    // The evidence is kept in a stash, and the checkout is clean.
    expect(await gitOut(fx.root, "stash", "list")).toContain(`loomwright ${ID} 1.1`);
    expect(await gitOut(fx.root, "status", "--porcelain")).toBe("");
  });

  test("an invalid handoff gets one repair turn, which costs no retry budget (audit T)", async () => {
    await withGates(passAll);
    const team = factoryScript({
      changeId: ID,
      summary: "Math helpers",
      repos: ["app"],
      tasks: SINGLE_TASKS,
    });
    let first = true;
    const runtime = new ScriptedRuntime(async (call) => {
      if (call.agent === "implementer-app" && first && call.prompt.startsWith("Task 1.1:")) {
        first = false;
        return { text: "Done, I think.", edits: { "src/mul.ts": SINGLE_TASKS[0]?.content ?? "" } };
      }
      if (call.prompt.startsWith("Your handoff is invalid")) return { handoff: { task: "1.1" } };
      return team(call);
    });
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    expect((await cliWith(runtime, fx.root, "approve", ID)).code).toBe(ExitCode.Ok);
    const repairs = runtime.calls.filter((c) => c.prompt.startsWith("Your handoff is invalid"));
    expect(repairs).toHaveLength(1);
    expect(repairs[0]?.prompt).toContain("no ```json block");
    expect(loadRun(fx.root, ID)?.tasks.find((t) => t.id === "1.1")?.failures).toBe(0);
  });
});

describe("pipeline: retries show the error", () => {
  let fx: Fixture;
  beforeEach(async () => {
    fx = await createInitialisedSingleRepoFixture(["init"]);
  });
  afterEach(() => fx.cleanup());

  const { withGates } = singleRepoHelpers(() => fx);

  /** Runs the change with task 1.1's first attempt throwing `message`; returns the output. */
  async function runWithThrownError(message: string): Promise<{ out: string; error: unknown }> {
    await withGates(passAll);
    const team = factoryScript({
      changeId: ID,
      summary: "Math helpers",
      repos: ["app"],
      tasks: SINGLE_TASKS,
    });
    let thrown = false;
    const runtime = new ScriptedRuntime(async (call) => {
      if (call.agent === "implementer-app" && !thrown && call.prompt.startsWith("Task 1.1:")) {
        thrown = true;
        throw new Error(message);
      }
      return team(call);
    });
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    const approve = await cliWith(runtime, fx.root, "approve", ID);
    const retried = readFileSync(eventLogPath(fx.root, ID), "utf8")
      .split("\n")
      .filter((l) => l.includes('"task.retried"'))
      .map((l): unknown => JSON.parse(l));
    return { out: approve.out, error: retried };
  }

  test("Post-gate error is visible in the event and the console line", async () => {
    const { out, error } = await runWithThrownError("merge base missing for change/x");
    expect(JSON.stringify(error)).toContain("merge base missing");
    expect(out).toContain(
      "↻ [1.1] error; retrying (attempt 2/4): Error: merge base missing for change/x",
    );
  });

  test("Long error is truncated with a hint", async () => {
    const { out, error } = await runWithThrownError("x".repeat(2000));
    const events = error as { data: { error?: string } }[];
    expect(events[0]?.data.error).toHaveLength(500);
    const line = out.split("\n").find((l) => l.includes("retrying (attempt 2/4)"));
    expect(line?.endsWith(`see \`loomwright status ${ID} --task 1.1\``)).toBe(true);
  });
});
