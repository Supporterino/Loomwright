import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ExitCode } from "@loomwright/core/exit-codes";
import { loadRun } from "@loomwright/core/state/run";
import { factoryScript } from "../../../test/fixtures/factory-script.ts";
import { ScriptedRuntime } from "../../../test/fixtures/scripted-runtime.ts";
import {
  createSingleRepoFixture,
  type Fixture,
  fixtureGit,
} from "../../../test/fixtures/workspaces.ts";
import { cli, cliWith } from "../../../test/helpers.ts";
import {
  configureGates,
  ID,
  rewordHelpers,
  specFinding,
  TASKS,
  TASKS_MD,
} from "./reword-shared.ts";

// These suites drive real git and OpenSpec; keep the repo-wide 60s default even when the
// preload from test/setup.ts is not applied.
setDefaultTimeout(60_000);

describe("spec findings, reword and reapprove", () => {
  let fx: Fixture;
  beforeEach(async () => {
    fx = await createSingleRepoFixture();
    expect((await cli(fx.root, "init")).code).toBe(ExitCode.Ok);
    await configureGates(fx.root);
  });
  afterEach(() => fx.cleanup());

  const { approval, plainTeam, rewritten } = rewordHelpers(() => fx);

  test("--finding applies one finding and reapprove can accept the rest", async () => {
    const runtime = new ScriptedRuntime(
      factoryScript({
        changeId: ID,
        summary: "Math helpers",
        repos: ["app"],
        tasks: TASKS,
        findings: {
          app: [specFinding, { ...specFinding, problem: "A second spec issue." }],
        },
        reword: (call) => ({ edits: rewritten(call.directory), handoff: { task: "reword" } }),
      }),
    );
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    expect((await cliWith(runtime, fx.root, "approve", ID)).code).toBe(ExitCode.Paused);

    const reword = await cliWith(runtime, fx.root, "reword", ID, "--finding", "1");
    expect(reword.err).toBe("");
    expect(reword.code).toBe(ExitCode.Ok);
    expect(loadRun(fx.root, ID)?.specFindings).toHaveLength(1);
    expect((await cliWith(runtime, fx.root, "resume", ID)).code).toBe(ExitCode.Paused);

    const re = await cliWith(runtime, fx.root, "reapprove", ID);
    expect(re.code).toBe(ExitCode.Ok);
    expect(re.out).toContain("cleared 1 spec finding");
    expect(loadRun(fx.root, ID)?.specFindings).toHaveLength(0);
    expect((await cliWith(runtime, fx.root, "resume", ID)).code).toBe(ExitCode.Ok);
    expect(loadRun(fx.root, ID)?.phase).toBe("done");
  });

  test("a nice spec finding is report-only: no task, no pause", async () => {
    const runtime = new ScriptedRuntime(
      factoryScript({
        changeId: ID,
        summary: "Math helpers",
        repos: ["app"],
        tasks: TASKS,
        findings: { app: [{ ...specFinding, severity: "nice" }] },
      }),
    );
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    expect((await cliWith(runtime, fx.root, "approve", ID)).code).toBe(ExitCode.Ok);
    const done = loadRun(fx.root, ID);
    expect(done?.phase).toBe("done");
    expect(done?.specFindings).toHaveLength(0);
    expect(done?.tasks.some((t) => t.kind === "review-fix")).toBe(false);
  });

  test("reapprove accepts a hand edit and keeps task progress", async () => {
    const runtime = plainTeam();
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    expect((await cliWith(runtime, fx.root, "approve", ID, "--no-continue")).code).toBe(
      ExitCode.Ok,
    );
    const proposal = join(fx.root, `openspec/changes/${ID}/proposal.md`);
    writeFileSync(proposal, `${readFileSync(proposal, "utf8")}\n- Also mention the dashboard.\n`);
    await fixtureGit(fx.root, "commit", "-q", "-am", "docs: manual spec edit");
    expect((await cliWith(runtime, fx.root, "resume", ID)).code).toBe(ExitCode.Precondition);

    const before = approval();
    const re = await cliWith(runtime, fx.root, "reapprove", ID);
    expect(re.err).toBe("");
    expect(re.code).toBe(ExitCode.Ok);
    expect(re.out).toContain(`re-approved ${ID}`);
    const after = approval();
    expect(after.hash).not.toBe(before.hash);
    expect(after.history?.[0]?.hash).toBe(before.hash);

    const done = await cliWith(runtime, fx.root, "resume", ID);
    expect(done.code).toBe(ExitCode.Ok);
    expect(loadRun(fx.root, ID)?.phase).toBe("done");
  });

  test("reapprove refuses a task-plan change", async () => {
    const runtime = plainTeam();
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    expect((await cliWith(runtime, fx.root, "approve", ID, "--no-continue")).code).toBe(
      ExitCode.Ok,
    );
    const tasksFile = join(fx.root, TASKS_MD);
    writeFileSync(
      tasksFile,
      `${readFileSync(tasksFile, "utf8")}\n- [ ] 1.9 Sneak in a task\n  - repo: app\n  - deps: none\n  - touches: src/sneak.ts\n`,
    );
    await fixtureGit(fx.root, "commit", "-q", "-am", "docs: add a task after approval");
    const re = await cliWith(runtime, fx.root, "reapprove", ID);
    expect(re.code).toBe(ExitCode.Precondition);
    expect(re.err).toContain("cannot change the task plan");
  });

  test("reapprove refuses a change that was never approved or is already closed", async () => {
    const runtime = plainTeam();
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    const early = await cliWith(runtime, fx.root, "reapprove", ID);
    expect(early.code).toBe(ExitCode.Precondition);
    expect(early.err).toContain("not approved yet");

    expect((await cliWith(runtime, fx.root, "approve", ID)).code).toBe(ExitCode.Ok);
    const closed = await cliWith(runtime, fx.root, "reapprove", ID);
    expect(closed.code).toBe(ExitCode.Precondition);
    expect(closed.err).toContain("is closed");
  });
});
