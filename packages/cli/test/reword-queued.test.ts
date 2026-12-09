import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readCommands } from "@loomwright/core/events/inbox";
import { ExitCode } from "@loomwright/core/exit-codes";
import { queueReword } from "@loomwright/core/pipeline/reword";
import { updateRun } from "@loomwright/core/state/run";
import { createSingleRepoFixture, type Fixture } from "../../../test/fixtures/workspaces.ts";
import { cli } from "../../../test/helpers.ts";
import { configureGates, ID, queuedHelpers } from "./reword-shared.ts";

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

  const {
    pausedWithFindings,
    pausedWithoutFindings,
    closedRuntime,
    pipeline,
    liveDriver,
    specText,
    approvalHash,
  } = queuedHelpers(() => fx);

  test("a live driver accepts a queued reword", async () => {
    await pausedWithFindings();
    await updateRun(fx.root, ID, (d) => {
      d.rewords = true;
    });
    const beforeSpec = specText();
    const beforeHash = approvalHash();
    const runtime = closedRuntime();
    const driver = liveDriver();
    try {
      const queued = await queueReword(pipeline(runtime), ID, {
        prompt: "tighten the impact wording",
      });
      expect(queued).toEqual({ pid: driver.pid });

      const commands = readCommands(fx.root, ID);
      expect(commands).toHaveLength(1);
      expect(commands[0]?.command).toEqual({
        command: "reword",
        runId: ID,
        prompt: "tighten the impact wording",
      });
      expect(runtime.calls).toHaveLength(0);
      expect(specText()).toBe(beforeSpec);
      expect(approvalHash()).toBe(beforeHash);
    } finally {
      driver.kill();
      await driver.exited;
    }
  });

  test("finding selection is carried with the queued request", async () => {
    await pausedWithFindings();
    await updateRun(fx.root, ID, (d) => {
      d.rewords = true;
    });
    const driver = liveDriver();
    try {
      await queueReword(pipeline(closedRuntime()), ID, { finding: [1, 3] });
      const commands = readCommands(fx.root, ID);
      expect(commands).toHaveLength(1);
      expect(commands[0]?.command).toEqual({
        command: "reword",
        runId: ID,
        finding: [1, 3],
      });
    } finally {
      driver.kill();
      await driver.exited;
    }
  });

  test("another change still blocks the reword", async () => {
    await pausedWithFindings();
    await updateRun(fx.root, ID, (d) => {
      d.rewords = true;
    });
    const driver = liveDriver("other-change");
    try {
      await expect(
        queueReword(pipeline(closedRuntime()), ID, { prompt: "tighten the impact wording" }),
      ).rejects.toThrow(
        `other-change is the active change; finish or abort it before rewording ${ID}`,
      );
      expect(readCommands(fx.root, ID)).toHaveLength(0);
    } finally {
      driver.kill();
      await driver.exited;
    }
  });

  test("without the mode the live driver still blocks", async () => {
    await pausedWithFindings();
    const driver = liveDriver();
    try {
      await expect(
        queueReword(pipeline(closedRuntime()), ID, { prompt: "tighten the impact wording" }),
      ).rejects.toThrow(`is being driven by pid ${driver.pid}; stop it first`);
      expect(readCommands(fx.root, ID)).toHaveLength(0);
    } finally {
      driver.kill();
      await driver.exited;
    }
  });

  test("queueReword returns undefined when no driver is alive", async () => {
    await pausedWithFindings();
    await updateRun(fx.root, ID, (d) => {
      d.rewords = true;
    });
    const queued = await queueReword(pipeline(closedRuntime()), ID, {
      prompt: "tighten the impact wording",
    });
    expect(queued).toBeUndefined();
    expect(readCommands(fx.root, ID)).toHaveLength(0);
  });

  test("queueReword refuses an empty request when no findings are recorded", async () => {
    await pausedWithoutFindings();
    const driver = liveDriver();
    try {
      await expect(queueReword(pipeline(closedRuntime()), ID, {})).rejects.toThrow(
        `${ID} has no spec findings to reword`,
      );
      expect(readCommands(fx.root, ID)).toHaveLength(0);
    } finally {
      driver.kill();
      await driver.exited;
    }
  });

  test("a prompt alone still queues when no findings are recorded", async () => {
    await pausedWithoutFindings();
    const driver = liveDriver();
    try {
      const queued = await queueReword(pipeline(closedRuntime()), ID, {
        prompt: "tighten the proposal wording",
      });
      expect(queued).toEqual({ pid: driver.pid });
      const commands = readCommands(fx.root, ID);
      expect(commands).toHaveLength(1);
      expect(commands[0]?.command).toEqual({
        command: "reword",
        runId: ID,
        prompt: "tighten the proposal wording",
      });
    } finally {
      driver.kill();
      await driver.exited;
    }
  });
});
