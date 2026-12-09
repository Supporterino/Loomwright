import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { loadConfig } from "@loomwright/core/config/load";
import { ExitCode } from "@loomwright/core/exit-codes";
import { approve } from "@loomwright/core/pipeline/approve";
import { Pipeline } from "@loomwright/core/pipeline/context";
import { readQueue } from "@loomwright/core/state/active";
import { loadRun, updateRun } from "@loomwright/core/state/run";
import { factoryScript, type ScriptedTask } from "../../../test/fixtures/factory-script.ts";
import { ScriptedRuntime } from "../../../test/fixtures/scripted-runtime.ts";
import {
  createSingleRepoFixture,
  type Fixture,
  fixtureGit,
} from "../../../test/fixtures/workspaces.ts";
import { cli, cliWith, gitOut } from "../../../test/helpers.ts";
import { ID, passAll, SINGLE_TASKS, singleRepoHelpers } from "./pipeline-shared.ts";

// These suites drive real git and OpenSpec; keep the repo-wide 60s default even when the
// preload from test/setup.ts is not applied (multi-file run without --timeout).
setDefaultTimeout(60_000);

describe("pipeline: single repo", () => {
  let fx: Fixture;
  beforeEach(async () => {
    fx = await createSingleRepoFixture();
    expect((await cli(fx.root, "init")).code).toBe(ExitCode.Ok);
  });
  afterEach(() => fx.cleanup());

  const { withGates } = singleRepoHelpers(() => fx);

  test("a queued change resumed by hand leaves the queue (audit P11)", async () => {
    await withGates(passAll);
    const queued: string[][] = [];
    const runtime = new ScriptedRuntime(
      factoryScript({
        changeId: ID,
        summary: "Math helpers",
        repos: ["app"],
        tasks: SINGLE_TASKS,
        onCall: (call) => {
          if (call.agent === "implementer-app")
            queued.push(readQueue(fx.root).entries.map((e) => e.changeId));
        },
      }),
    );
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    // Another change holds the workspace: the approved change waits in the queue.
    writeFileSync(
      join(fx.root, ".factory/active.lock"),
      JSON.stringify({ changeId: "other", pid: null, host: hostname(), since: "now" }),
    );
    expect((await cliWith(runtime, fx.root, "approve", ID)).out).toContain("queued behind other");
    expect(readQueue(fx.root).entries.map((e) => e.changeId)).toEqual([ID]);
    // The change's definitions are fixed at approval, not when it becomes active (audit P18).
    expect(existsSync(join(fx.root, ".factory/runs", ID, "snapshot/gates.json"))).toBe(true);
    expect(existsSync(join(fx.root, ".factory/worktrees", ID, ".opencode/agents"))).toBe(true);
    rmSync(join(fx.root, ".factory/active.lock"));
    const resumed = await cliWith(runtime, fx.root, "resume", ID);
    expect(resumed.code).toBe(ExitCode.Ok);
    expect(resumed.out).not.toContain("starting queued change");
    expect(queued.every((q) => !q.includes(ID))).toBe(true);
    expect(readQueue(fx.root).entries).toEqual([]);
  });

  test("an approved spec commit missing from the change branch stops the change (audit T)", async () => {
    await withGates(passAll);
    const team = factoryScript({
      changeId: ID,
      summary: "Math helpers",
      repos: ["app"],
      tasks: SINGLE_TASKS,
    });
    let broken = true;
    const runtime = new ScriptedRuntime(async (call) =>
      call.agent === "reviewer" && broken ? { text: "I ran out of time." } : team(call),
    );
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    expect((await cliWith(runtime, fx.root, "approve", ID)).code).toBe(ExitCode.Paused);
    broken = false;
    // The approval names a commit the change branch does not contain.
    const tree = await gitOut(fx.root, "rev-parse", "HEAD^{tree}");
    const stray = await gitOut(fx.root, "commit-tree", tree, "-m", "stray");
    const file = join(fx.root, ".factory/approvals", `${ID}.json`);
    const approval = JSON.parse(readFileSync(file, "utf8")) as { specCommit: string };
    writeFileSync(file, JSON.stringify({ ...approval, specCommit: stray }));
    await updateRun(fx.root, ID, (d) => {
      d.phase = "reviewing";
    });
    const resumed = await cliWith(runtime, fx.root, "resume", ID);
    expect(resumed.code).toBe(ExitCode.Precondition);
    expect(resumed.err).toContain(`is not on change/${ID}`);
  });

  test("a second driver cannot enter review, contracts or closing (audit P14)", async () => {
    await withGates(passAll);
    const team = factoryScript({
      changeId: ID,
      summary: "Math helpers",
      repos: ["app"],
      tasks: SINGLE_TASKS,
    });
    let broken = true;
    const runtime = new ScriptedRuntime(async (call) =>
      call.agent === "reviewer" && broken ? { text: "I ran out of time." } : team(call),
    );
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    expect((await cliWith(runtime, fx.root, "approve", ID)).code).toBe(ExitCode.Paused);
    broken = false;

    // Another live process drives the change through its review.
    const other = Bun.spawn(["sleep", "60"]);
    try {
      writeFileSync(
        join(fx.root, ".factory/active.lock"),
        JSON.stringify({ changeId: ID, pid: other.pid, host: hostname(), since: "now" }),
      );
      for (const phase of ["reviewing", "contracts", "full-suite", "closing"] as const) {
        await updateRun(fx.root, ID, (d) => {
          d.phase = phase;
        });
        const calls = runtime.calls.length;
        const second = await cliWith(runtime, fx.root, "resume", ID);
        expect(second.code).toBe(ExitCode.Precondition);
        expect(second.err).toContain(`already being driven by pid ${other.pid}`);
        expect(runtime.calls.length).toBe(calls);
        expect(loadRun(fx.root, ID)?.phase).toBe(phase);
      }
    } finally {
      other.kill();
    }
  });

  test("approve re-checks the phase under the run lock (audit P14)", async () => {
    const runtime = new ScriptedRuntime(
      factoryScript({ changeId: ID, summary: "Math helpers", repos: ["app"], tasks: SINGLE_TASKS }),
    );
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    const p = new Pipeline(fx.root, loadConfig(fx.root).config, {
      runtime,
      out: () => {},
      signal: new AbortController().signal,
    });
    // A concurrent approve + resume got there first, after this approve read the phase.
    const update = p.update.bind(p);
    p.update = async (id, mutate) => {
      await updateRun(fx.root, id, (d) => {
        d.phase = "implementing";
      });
      return update(id, mutate);
    };
    await expect(approve(p, ID)).rejects.toThrow("is past approval (phase implementing)");
    const run = loadRun(fx.root, ID);
    expect(run?.phase).toBe("implementing");
    expect(run?.tasks).toEqual([]);
  });

  test("the approval is voided by a spec edit and survives checkbox ticks", async () => {
    await withGates(passAll);
    const runtime = new ScriptedRuntime(
      factoryScript({ changeId: ID, summary: "Math", repos: ["app"], tasks: SINGLE_TASKS }),
    );
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    expect((await cliWith(runtime, fx.root, "approve", ID, "--no-continue")).code).toBe(
      ExitCode.Ok,
    );

    const tasksFile = join(fx.root, "openspec/changes", ID, "tasks.md");
    writeFileSync(tasksFile, readFileSync(tasksFile, "utf8").replace("- [ ] 1.1", "- [x] 1.1"));
    await fixtureGit(fx.root, "commit", "-q", "-am", "chore: tick");
    const proposal = join(fx.root, "openspec/changes", ID, "proposal.md");
    writeFileSync(proposal, `${readFileSync(proposal, "utf8")}\n- also delete the database\n`);
    await fixtureGit(fx.root, "commit", "-q", "-am", "docs: sneaky spec edit");

    const resume = await cliWith(runtime, fx.root, "resume", ID);
    expect(resume.code).toBe(ExitCode.Precondition);
    expect(resume.err).toContain("changed after approval");

    writeFileSync(
      proposal,
      readFileSync(proposal, "utf8").replace("\n- also delete the database\n", ""),
    );
    await fixtureGit(fx.root, "commit", "-q", "-am", "docs: revert");
    expect((await cliWith(runtime, fx.root, "resume", ID)).code).toBe(ExitCode.Ok);
  });

  test("a second approved change queues behind the active one and starts after it closes", async () => {
    await withGates(passAll);
    const second = "add-mod";
    const secondTasks: ScriptedTask[] = [
      {
        id: "1.1",
        title: "Add a modulo helper",
        repo: "app",
        deps: [],
        touches: ["src/mod.ts"],
        file: "src/mod.ts",
        content: "export const mod = (a: number, b: number) => a % b;\n",
      },
    ];
    let queuedOutput = "";
    const scripts = {
      first: factoryScript({
        changeId: ID,
        summary: "Math",
        repos: ["app"],
        tasks: SINGLE_TASKS,
        onCall: async (call) => {
          // While the first change implements, the second one gets approved.
          if (call.agent === "implementer-app" && queuedOutput === "") {
            queuedOutput = "pending";
            const res = await cliWith(
              new ScriptedRuntime(scripts.second),
              fx.root,
              "approve",
              second,
            );
            queuedOutput = res.out;
          }
        },
      }),
      second: factoryScript({
        changeId: second,
        summary: "Modulo",
        repos: ["app"],
        tasks: secondTasks,
      }),
    };
    const firstRuntime = new ScriptedRuntime(scripts.first);
    expect((await cliWith(firstRuntime, fx.root, "run", "Add math helpers")).code).toBe(
      ExitCode.Ok,
    );
    const secondRun = await cliWith(
      new ScriptedRuntime(scripts.second),
      fx.root,
      "run",
      "Add modulo",
    );
    expect(secondRun.out).toContain(`change ${second} (drafted in .factory/drafts/${second}`);

    // The first approval drives both: the second change is queued, then starts after close.
    const approve = await cliWith(
      new ScriptedRuntime(async (c) =>
        c.agent === "implementer-app" && c.prompt.includes("modulo")
          ? scripts.second(c)
          : scripts.first(c),
      ),
      fx.root,
      "approve",
      ID,
    );
    expect(queuedOutput).toContain(`${second} is queued behind ${ID}`);
    expect(approve.out).toContain(`▶ starting queued change ${second}`);
    expect(approve.out).toContain(`${second}: done`);
    expect(loadRun(fx.root, ID)?.phase).toBe("done");
    expect(loadRun(fx.root, second)?.phase).toBe("done");
    expect(await gitOut(fx.root, "branch", "--show-current")).toBe(`change/${second}`);
    expect(existsSync(join(fx.root, ".factory/drafts", second))).toBe(false);
  }, 60_000);
});
