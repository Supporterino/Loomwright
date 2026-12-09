import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readCommands, writeCommand } from "@loomwright/core/events/inbox";
import { ExitCode } from "@loomwright/core/exit-codes";
import type { Finding } from "@loomwright/core/handoff/schema";
import { loadRun } from "@loomwright/core/state/run";
import { factoryScript } from "../../../test/fixtures/factory-script.ts";
import { ScriptedRuntime } from "../../../test/fixtures/scripted-runtime.ts";
import { createSingleRepoFixture, type Fixture } from "../../../test/fixtures/workspaces.ts";
import { cli, cliWith } from "../../../test/helpers.ts";
import { configureGates, ID, queuedHelpers, SPEC, specFinding, TASKS } from "./reword-shared.ts";

// These suites drive real git and OpenSpec; keep the repo-wide 60s default even when the
// preload from test/setup.ts is not applied.
setDefaultTimeout(60_000);

describe("queued rewords while a driver is alive", () => {
  let fx: Fixture;
  beforeEach(async () => {
    fx = await createSingleRepoFixture();
    expect((await cli(fx.root, "init")).code).toBe(ExitCode.Ok);
    await configureGates(fx.root);
  });
  afterEach(() => fx.cleanup());

  const { pausedWithScenarioFinding, repairingRuntime, approvalHash } = queuedHelpers(() => fx);

  test("a reword queued while implementing is applied before the pause on findings", async () => {
    // A code finding whose fix belongs to the spec: the fix task blocks and implementing pauses.
    const codeFinding: Finding = {
      ...specFinding,
      file: "app/src/health.ts",
      problem: "The handler cannot follow the spec's response body.",
    };
    const specFixed = (directory: string): Record<string, string> => ({
      [SPEC]: readFileSync(join(directory, SPEC), "utf8").replace(
        "returning 200 with status ok.",
        "returning 200 with a body that carries `status`.",
      ),
    });
    let queued = false;
    const team = factoryScript({
      changeId: ID,
      summary: "Math helpers",
      repos: ["app"],
      tasks: TASKS,
      findings: { app: [codeFinding] },
      reword: (call) => ({ edits: specFixed(call.directory), handoff: { task: "reword" } }),
    });
    // The fix task blocks because the real fix is in the spec: implementing then pauses on it.
    const runtime = new ScriptedRuntime(async (call) => {
      const fix = /^Task (fix-[^:]+):/.exec(call.prompt);
      if (fix === null) return team(call);
      if (!queued) {
        queued = true;
        writeCommand(fx.root, {
          command: "reword",
          runId: ID,
          prompt: "tighten the impact wording",
        });
      }
      return {
        handoff: {
          status: "blocked",
          task: fix[1] ?? "",
          openQuestions: [],
          risks: ["the openspec change must be reworded first"],
        },
      };
    });
    await cliWith(runtime, fx.root, "run", "Add math helpers", "--rewords");
    expect((await cliWith(runtime, fx.root, "approve", ID, "--no-continue")).code).toBe(
      ExitCode.Ok,
    );
    const beforeHash = approvalHash();

    const resumed = await cliWith(runtime, fx.root, "resume", ID);

    // Without consuming the queued reword after the step, the run would stop paused on the finding.
    expect(resumed.code).not.toBe(ExitCode.Paused);
    expect(queued).toBe(true);
    expect(readCommands(fx.root, ID)).toHaveLength(0);
    expect(loadRun(fx.root, ID)?.phase).not.toBe("paused");
    expect(approvalHash()).not.toBe(beforeHash);
  });

  test("a queued reword gets the same rounds", async () => {
    await pausedWithScenarioFinding();
    const beforeHash = approvalHash();
    const runtime = repairingRuntime();
    writeCommand(fx.root, { command: "reword", runId: ID, prompt: "tighten the wording" });

    const resumed = await cliWith(runtime, fx.root, "resume", ID);
    expect(resumed.code).toBe(ExitCode.Ok);
    expect(readCommands(fx.root, ID)).toHaveLength(0);
    expect(approvalHash()).not.toBe(beforeHash);
    expect(
      runtime.calls.filter((c) => c.prompt.startsWith("The reword does not validate yet")),
    ).toHaveLength(1);
  });

  test("a failed queued reword still removes the command file and leaves the run unchanged", async () => {
    await pausedWithScenarioFinding();
    const beforeHash = approvalHash();
    const beforeFindings = loadRun(fx.root, ID)?.specFindings.length;
    const runtime = repairingRuntime(true);
    writeCommand(fx.root, { command: "reword", runId: ID });

    const resumed = await cliWith(runtime, fx.root, "resume", ID);
    expect(resumed.code).toBe(ExitCode.Paused);
    expect(readCommands(fx.root, ID)).toHaveLength(0);
    expect(approvalHash()).toBe(beforeHash);
    expect(loadRun(fx.root, ID)?.specFindings).toHaveLength(beforeFindings ?? 0);
  });
});
