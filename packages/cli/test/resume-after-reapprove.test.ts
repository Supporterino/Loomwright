import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ExitCode } from "@loomwright/core/exit-codes";
import { readActive } from "@loomwright/core/state/active";
import { loadRun } from "@loomwright/core/state/run";
import { factoryScript } from "../../../test/fixtures/factory-script.ts";
import { ScriptedRuntime } from "../../../test/fixtures/scripted-runtime.ts";
import {
  createInitialisedSingleRepoFixture,
  type Fixture,
} from "../../../test/fixtures/workspaces.ts";
import { cli, cliWith } from "../../../test/helpers.ts";
import { configure, ID, passAll, SINGLE_TASKS } from "./pipeline-shared.ts";

setDefaultTimeout(60_000);

const REFUSED = /busy|already being driven|lock|unreachable|is being driven|active change/i;

describe("resume right after reapprove or retry", () => {
  let fx: Fixture;
  beforeEach(async () => {
    fx = await createInitialisedSingleRepoFixture(["init"]);
    await configure(fx.root, (t) =>
      t.replace(
        '"overrides": {}',
        `"overrides": ${JSON.stringify({ app: { ...passAll, lint: "! grep -rq BROKEN src" } })}`,
      ),
    );
  });
  afterEach(() => fx.cleanup());

  /** A team whose task 1.1 breaks the lint gate until `fixed` is set. */
  const team = (state: { fixed: boolean }) =>
    new ScriptedRuntime(
      factoryScript({
        changeId: ID,
        summary: "Math helpers",
        repos: ["app"],
        tasks: SINGLE_TASKS,
        implement: (task) =>
          task.id === "1.1" && !state.fixed
            ? { edits: { [task.file]: "// BROKEN\n" }, handoff: { task: task.id } }
            : undefined,
      }),
    );

  const pausedChange = async (state: { fixed: boolean }): Promise<ScriptedRuntime> => {
    const runtime = team(state);
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    expect((await cliWith(runtime, fx.root, "approve", ID)).code).toBe(ExitCode.Paused);
    return runtime;
  };

  const editProposal = (): void => {
    const proposal = join(fx.root, `openspec/changes/${ID}/proposal.md`);
    writeFileSync(proposal, `${readFileSync(proposal, "utf8")}\n- Also mention the dashboard.\n`);
  };

  const specCommit = (): string =>
    JSON.parse(readFileSync(join(fx.root, `.factory/approvals/${ID}.json`), "utf8")).specCommit;

  const attempts = (runtime: ScriptedRuntime): number =>
    runtime.calls.filter((c) => c.agent === "implementer-app" && c.prompt.startsWith("Task 1.1:"))
      .length;

  test("back-to-back reapprove and resume: the driver lock is free the moment reapprove returns", async () => {
    const state = { fixed: false };
    const runtime = await pausedChange(state);
    state.fixed = true;
    editProposal();

    const re = await cli(fx.root, "reapprove", ID);
    expect(re.code).toBe(ExitCode.Ok);
    // reapprove leaves the change active but undriven, so the next process claims it at once.
    expect(readActive(fx.root)).toMatchObject({ changeId: ID, pid: null });

    const resume = await cliWith(runtime, fx.root, "resume", ID);
    expect(resume.err + resume.out).not.toMatch(REFUSED);
    // 1.1 is still failed (reapprove keeps run state), so the resume pauses again.
    expect(resume.code === ExitCode.Ok || resume.code === ExitCode.Paused).toBe(true);
  });

  test("root cause: a runtime close that throws left the driver lock held by the exited command", async () => {
    const state = { fixed: false };
    const runtime = await pausedChange(state);
    editProposal();
    const failingClose = new ScriptedRuntime(() => ({}));
    failingClose.close = async () => {
      throw new Error("server did not stop");
    };

    const re = await cliWith(failingClose, fx.root, "reapprove", ID);
    expect(re.err).toContain("server did not stop");
    expect(readActive(fx.root)?.pid).toBeNull();
    const resume = await cliWith(runtime, fx.root, "resume", ID);
    expect(resume.err + resume.out).not.toMatch(REFUSED);
  });

  test("back-to-back retry and resume: task 1.1 starts an attempt in that resume", async () => {
    const state = { fixed: false };
    const runtime = await pausedChange(state);
    state.fixed = true;

    expect((await cli(fx.root, "retry", ID, "--task", "1.1")).code).toBe(ExitCode.Ok);
    const before = attempts(runtime);
    const resume = await cliWith(runtime, fx.root, "resume", ID);
    expect(resume.err + resume.out).not.toMatch(REFUSED);
    expect(resume.code).toBe(ExitCode.Ok);
    expect(attempts(runtime)).toBe(before + 1);
    const events = readFileSync(join(fx.root, `.factory/events/${ID}.jsonl`), "utf8");
    const started = events
      .split("\n")
      .filter((l) => l.includes('"task.started"') && l.includes('"id":"1.1"'));
    // Four attempts before the pause, one in the resume.
    expect(started.length).toBe(5);
  });

  test("reapprove with --resume re-stamps the approval and drives the change in the same command", async () => {
    const state = { fixed: false };
    const runtime = await pausedChange(state);
    state.fixed = true;
    editProposal();
    expect((await cli(fx.root, "retry", ID, "--task", "1.1")).code).toBe(ExitCode.Ok);
    const before = specCommit();

    const res = await cliWith(runtime, fx.root, "reapprove", ID, "--resume");
    expect(res.err).toBe("");
    expect(res.out).toContain(`re-approved ${ID}`);
    expect(res.out).toContain(`${ID}: done`);
    expect(res.code).toBe(ExitCode.Ok);
    expect(specCommit()).not.toBe(before);
    expect(loadRun(fx.root, ID)?.phase).toBe("done");
  });

  test("reapprove --resume exits 6 when the change pauses again", async () => {
    const state = { fixed: false };
    const runtime = await pausedChange(state);
    editProposal();
    expect((await cli(fx.root, "retry", ID, "--task", "1.1")).code).toBe(ExitCode.Ok);

    const res = await cliWith(runtime, fx.root, "reapprove", ID, "--resume");
    expect(res.code).toBe(ExitCode.Paused);
    expect(res.out).toContain(`${ID}: paused`);
  });

  test("reapprove --resume refuses --dry-run", async () => {
    const res = await cli(fx.root, "reapprove", ID, "--resume", "--dry-run");
    expect(res.code).toBe(ExitCode.Usage);
    expect(res.err).toContain("--resume");
  });
});
