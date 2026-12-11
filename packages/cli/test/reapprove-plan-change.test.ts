import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ExitCode } from "@loomwright/core/exit-codes";
import { replanTasks } from "@loomwright/core/pipeline/replan";
import { loadRun, TaskState } from "@loomwright/core/state/run";
import {
  factoryScript,
  type ScriptedTask,
  tasksMd,
} from "../../../test/fixtures/factory-script.ts";
import { ScriptedRuntime } from "../../../test/fixtures/scripted-runtime.ts";
import {
  createInitialisedSubmoduleFixture,
  type Fixture,
  fixtureGit,
} from "../../../test/fixtures/workspaces.ts";
import { cli, cliWith } from "../../../test/helpers.ts";
import { configure, ID, passAll } from "./pipeline-shared.ts";

setDefaultTimeout(60_000);

// "server" is the repo `backend`, "engine" the repo `frontend` of the submodule fixture.
const SERVER = "backend";
const ENGINE = "frontend";

const T11: ScriptedTask = {
  id: "1.1",
  title: "Add the health handler",
  repo: SERVER,
  deps: [],
  touches: ["internal/http/**"],
  file: "internal/http/health.go",
  content: "package http\n",
};
const T12: ScriptedTask = {
  id: "1.2",
  title: "Add a readiness metric",
  repo: SERVER,
  deps: ["1.1"],
  touches: ["internal/metrics/**"],
  file: "internal/metrics/ready.go",
  content: "// BROKEN\n",
};
const T21: ScriptedTask = {
  id: "2.1",
  title: "Show the health badge",
  repo: ENGINE,
  deps: [],
  touches: ["src/components/**"],
  file: "src/components/HealthBadge.tsx",
  content: "export const HealthBadge = () => null;\n",
};

describe("reapprove --allow-plan-change", () => {
  let fx: Fixture;
  beforeEach(async () => {
    fx = await createInitialisedSubmoduleFixture(["init"]);
    await configure(fx.root, (t) =>
      t.replace(
        '"overrides": {}',
        `"overrides": ${JSON.stringify({
          backend: { ...passAll, lint: "! grep -rq BROKEN internal" },
          frontend: passAll,
        })}`,
      ),
    );
  });
  afterEach(() => fx.cleanup());

  /** 1.1 merges, 1.2 breaks the lint gate, so the run pauses. */
  const pausedChange = async (): Promise<void> => {
    const runtime = new ScriptedRuntime(
      factoryScript({
        changeId: ID,
        summary: "Health endpoint",
        repos: [SERVER],
        tasks: [T11, T12],
      }),
    );
    await cliWith(runtime, fx.root, "run", "Add a health endpoint");
    const approved = await cliWith(runtime, fx.root, "approve", ID);
    expect(approved.code).toBe(ExitCode.Paused);
    expect(loadRun(fx.root, ID)?.tasks.find((t) => t.id === "1.1")?.status).toBe("merged");
  };

  const writePlan = (tasks: readonly ScriptedTask[]): void =>
    writeFileSync(join(fx.root, `openspec/changes/${ID}/tasks.md`), tasksMd(tasks));

  const runFile = (): string => join(fx.root, `.factory/runs/${ID}.json`);
  const approvalFile = (): string => join(fx.root, `.factory/approvals/${ID}.json`);
  const task = (id: string) => loadRun(fx.root, ID)?.tasks.find((t) => t.id === id);

  test("Add a repo after approval: merged tasks stay, the rest is re-planned and the new repo is branched", async () => {
    await pausedChange();
    const merged = task("1.1");
    const before = JSON.parse(readFileSync(approvalFile(), "utf8")).specCommit;
    const newTouches = ["internal/metrics/**", "internal/extra/**"];
    writePlan([T11, T21, { ...T12, touches: newTouches }]);

    const res = await cli(fx.root, "reapprove", ID, "--allow-plan-change");
    expect(res.err).toBe("");
    expect(res.code).toBe(ExitCode.Ok);
    expect(JSON.parse(readFileSync(approvalFile(), "utf8")).specCommit).not.toBe(before);
    expect(task("1.1")).toEqual(merged);
    expect(task("1.1")?.status).toBe("merged");
    expect(task("2.1")?.status).toBe("pending");
    expect(task("1.2")?.status).toBe("pending");
    expect(task("1.2")?.touches).toEqual(newTouches);
    expect(loadRun(fx.root, ID)?.tasks.map((t) => t.id)).toEqual(["1.1", "1.2", "2.1"]);
    expect(loadRun(fx.root, ID)?.branches[ENGINE]?.branch).toBe(`change/${ID}`);
    const ref = await fixtureGit(
      join(fx.root, "repos", ENGINE),
      "rev-parse",
      "--verify",
      `refs/heads/change/${ID}`,
    );
    expect(ref).not.toBe("");
    const events = readFileSync(join(fx.root, `.factory/events/${ID}.jsonl`), "utf8");
    expect(events).toContain('"task.queued"');
    expect(events).toContain('"id":"2.1"');
  });

  test("Replaced task: its old worktree and branch are dropped and its work saved as a patch", async () => {
    await pausedChange();
    const backend = join(fx.root, "repos", SERVER);
    const wt = join(fx.root, ".factory", "worktrees", ID, SERVER, "1.2");
    const branch = `change/${ID}--1.2`;
    expect(existsSync(wt)).toBe(true);
    writePlan([T11, { ...T12, touches: ["internal/other/**"] }]);

    const res = await cli(fx.root, "reapprove", ID, "--allow-plan-change");
    expect(res.code).toBe(ExitCode.Ok);
    expect(existsSync(wt)).toBe(false);
    expect(await fixtureGit(backend, "branch", "--list", branch)).toBe("");
    const patch = join(fx.root, ".factory/runs", ID, "stale", "1.2-replanned.patch");
    expect(readFileSync(patch, "utf8")).toContain("BROKEN");
  });

  test("Replaced and removed tasks: their stale context packs are deleted, kept packs stay", async () => {
    await pausedChange();
    const pack = (taskId: string): string => join(fx.root, ".factory/context", ID, `${taskId}.md`);
    expect(existsSync(pack("1.1"))).toBe(true);
    expect(existsSync(pack("1.2"))).toBe(true);
    writePlan([T11, { ...T12, touches: ["internal/other/**"] }]);

    const res = await cli(fx.root, "reapprove", ID, "--allow-plan-change");
    expect(res.code).toBe(ExitCode.Ok);
    expect(existsSync(pack("1.2"))).toBe(false);
    expect(existsSync(pack("1.1"))).toBe(true);
  });

  test("Interrupted re-plan: the approval is not re-stamped, so a retry re-plans", async () => {
    await pausedChange();
    const approvalBytes = readFileSync(approvalFile());
    writePlan([T11, { ...T12, touches: ["internal/other/**"] }]);
    // A file where the stale-patch directory belongs makes dropTaskWork fail midway.
    const stale = join(fx.root, ".factory/runs", ID, "stale");
    mkdirSync(dirname(stale), { recursive: true });
    writeFileSync(stale, "blocked");

    const failed = await cli(fx.root, "reapprove", ID, "--allow-plan-change");
    expect(failed.code).not.toBe(ExitCode.Ok);
    expect(readFileSync(approvalFile()).equals(approvalBytes)).toBe(true);

    rmSync(stale);
    const retry = await cli(fx.root, "reapprove", ID, "--allow-plan-change");
    expect(retry.code).toBe(ExitCode.Ok);
    expect(task("1.2")?.touches).toEqual(["internal/other/**"]);
    expect(readFileSync(approvalFile()).equals(approvalBytes)).toBe(false);
  });

  test("Merged task removed: exit 4, names the task and changes nothing", async () => {
    await pausedChange();
    const runBytes = readFileSync(runFile());
    const approvalBytes = readFileSync(approvalFile());
    const head = await fixtureGit(fx.root, "rev-parse", "HEAD");
    writePlan([{ ...T12, deps: [] }]);

    const res = await cli(fx.root, "reapprove", ID, "--allow-plan-change");
    expect(res.code).toBe(ExitCode.Precondition);
    expect(res.err).toContain("1.1");
    expect(readFileSync(runFile()).equals(runBytes)).toBe(true);
    expect(readFileSync(approvalFile()).equals(approvalBytes)).toBe(true);
    expect(await fixtureGit(fx.root, "rev-parse", "HEAD")).toBe(head);
  });

  test("Without the flag: a changed plan exits 4 and the message mentions --allow-plan-change", async () => {
    await pausedChange();
    const runBytes = readFileSync(runFile());
    writePlan([T11, T21, T12]);

    const res = await cli(fx.root, "reapprove", ID);
    expect(res.code).toBe(ExitCode.Precondition);
    expect(res.err).toContain("--allow-plan-change");
    expect(readFileSync(runFile()).equals(runBytes)).toBe(true);
  });

  test("replanTasks keeps merged tasks, replaces the rest and reports new repos", async () => {
    await pausedChange();
    const run = loadRun(fx.root, ID);
    if (run === undefined) throw new Error("no run");
    const plan = (ids: readonly ScriptedTask[]) =>
      ids.map((t) => ({
        id: t.id,
        title: t.title,
        repo: t.repo,
        deps: t.deps,
        touches: t.touches,
      }));

    const ok = replanTasks(run, plan([T11, T21, T12]));
    expect(ok.ok).toBe(true);
    if (!ok.ok) return;
    expect(ok.tasks.map((t) => t.id)).toEqual(["1.1", "2.1", "1.2"]);
    expect(ok.added).toEqual(["2.1"]);
    expect(ok.replaced).toEqual(["1.2"]);
    expect(ok.removed).toEqual([]);
    expect(ok.newRepos).toEqual([ENGINE]);
    expect(ok.tasks[2]?.failures).toBe(0);

    const dropped = replanTasks(run, plan([T21]));
    expect(dropped).toEqual({ ok: false, problems: ["merged task 1.1 is missing from tasks.md"] });

    const moved = replanTasks(run, plan([{ ...T11, repo: ENGINE }, T12]));
    expect(moved.ok).toBe(false);
    if (!moved.ok) expect(moved.problems[0]).toContain("merged task 1.1 changed repo");

    const removed = replanTasks(run, plan([T11]));
    expect(removed.ok && removed.removed).toEqual(["1.2"]);
  });

  test("replanTasks drops removed task ids from kept follow-up tasks' deps", async () => {
    await pausedChange();
    const run = loadRun(fx.root, ID);
    if (run === undefined) throw new Error("no run");
    const followUp = TaskState.parse({
      id: "1.2-test",
      title: "Test 1.2",
      repo: SERVER,
      deps: ["1.1", "1.2"],
      touches: [],
      kind: "test",
      status: "pending",
    });
    const withFollowUp = { ...run, tasks: [...run.tasks, followUp] };
    const res = replanTasks(withFollowUp, [
      { id: T11.id, title: T11.title, repo: T11.repo, deps: [], touches: T11.touches },
    ]);
    expect(res.ok && res.removed).toEqual(["1.2"]);
    if (!res.ok) return;
    expect(res.tasks.find((t) => t.id === "1.2-test")?.deps).toEqual(["1.1"]);
  });
});
