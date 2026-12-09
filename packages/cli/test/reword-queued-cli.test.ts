import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readCommands } from "@loomwright/core/events/inbox";
import { ExitCode } from "@loomwright/core/exit-codes";
import { updateRun } from "@loomwright/core/state/run";
import { createSingleRepoFixture, type Fixture } from "../../../test/fixtures/workspaces.ts";
import { cli, cliWith } from "../../../test/helpers.ts";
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
    liveDriver,
    specText,
    approvalHash,
  } = queuedHelpers(() => fx);

  test("the CLI fails instead of printing queued with no findings and no prompt", async () => {
    await pausedWithoutFindings();
    const driver = liveDriver();
    try {
      const refused = await cliWith(closedRuntime(), fx.root, "reword", ID);
      expect(refused.code).toBe(ExitCode.Precondition);
      expect(refused.err).toContain(`${ID} has no spec findings to reword`);
      expect(refused.out).not.toContain("queued");
      expect(readCommands(fx.root, ID)).toHaveLength(0);
    } finally {
      driver.kill();
      await driver.exited;
    }
  });

  test("a live driver accepts a queued reword through the CLI", async () => {
    await pausedWithFindings();
    await updateRun(fx.root, ID, (d) => {
      d.rewords = true;
    });
    const beforeSpec = specText();
    const runtime = closedRuntime();
    const driver = liveDriver();
    try {
      const queued = await cliWith(
        runtime,
        fx.root,
        "reword",
        ID,
        "--prompt",
        "tighten the impact wording",
      );
      expect(queued.code).toBe(ExitCode.Ok);
      expect(queued.out).toContain("queued");
      expect(queued.out).toContain(`pid ${driver.pid}`);

      const commands = readCommands(fx.root, ID);
      expect(commands).toHaveLength(1);
      expect(commands[0]?.command).toEqual({
        command: "reword",
        runId: ID,
        prompt: "tighten the impact wording",
      });
      expect(runtime.calls).toHaveLength(0);
      expect(specText()).toBe(beforeSpec);
    } finally {
      driver.kill();
      await driver.exited;
    }
  });

  test("--dry-run with a live driver queues nothing and asks to stop it first", async () => {
    await pausedWithFindings();
    await updateRun(fx.root, ID, (d) => {
      d.rewords = true;
    });
    const beforeSpec = specText();
    const beforeHash = approvalHash();
    const driver = liveDriver();
    try {
      const preview = await cliWith(closedRuntime(), fx.root, "reword", ID, "--dry-run");
      expect(preview.code).toBe(ExitCode.Precondition);
      expect(preview.err).toContain(`is being driven by pid ${driver.pid}`);
      expect(preview.err).toContain("stop it first");
      expect(readCommands(fx.root, ID)).toHaveLength(0);
      expect(specText()).toBe(beforeSpec);
      expect(approvalHash()).toBe(beforeHash);
    } finally {
      driver.kill();
      await driver.exited;
    }
  });

  test("reapprove is not covered by the mode: a live driver still blocks it", async () => {
    await pausedWithFindings();
    await updateRun(fx.root, ID, (d) => {
      d.rewords = true;
    });
    const beforeHash = approvalHash();
    const driver = liveDriver();
    try {
      const blocked = await cliWith(closedRuntime(), fx.root, "reapprove", ID);
      expect(blocked.code).toBe(ExitCode.Precondition);
      expect(blocked.err).toContain(`is being driven by pid ${driver.pid}`);
      expect(blocked.err).toContain("stop it first");
      expect(approvalHash()).toBe(beforeHash);
    } finally {
      driver.kill();
      await driver.exited;
    }
  });

  test("finding selection is carried with the queued request from the CLI", async () => {
    await pausedWithFindings();
    await updateRun(fx.root, ID, (d) => {
      d.rewords = true;
    });
    const driver = liveDriver();
    try {
      const queued = await cliWith(closedRuntime(), fx.root, "reword", ID, "--finding", "1,3");
      expect(queued.code).toBe(ExitCode.Ok);
      expect(queued.out).toContain(`pid ${driver.pid}`);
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

  test("another change still blocks the reword through the CLI", async () => {
    await pausedWithFindings();
    await updateRun(fx.root, ID, (d) => {
      d.rewords = true;
    });
    const driver = liveDriver("other-change");
    try {
      const blocked = await cliWith(
        closedRuntime(),
        fx.root,
        "reword",
        ID,
        "--prompt",
        "tighten the impact wording",
      );
      expect(blocked.code).toBe(ExitCode.Precondition);
      expect(blocked.err).toContain(
        `other-change is the active change; finish or abort it before rewording ${ID}`,
      );
      expect(readCommands(fx.root, ID)).toHaveLength(0);
    } finally {
      driver.kill();
      await driver.exited;
    }
  });

  test("without the mode the live driver still blocks through the CLI", async () => {
    await pausedWithFindings();
    const driver = liveDriver();
    try {
      const blocked = await cliWith(
        closedRuntime(),
        fx.root,
        "reword",
        ID,
        "--prompt",
        "tighten the impact wording",
      );
      expect(blocked.code).toBe(ExitCode.Precondition);
      expect(blocked.err).toContain(`is being driven by pid ${driver.pid}`);
      expect(blocked.err).toContain("stop it first");
      expect(readCommands(fx.root, ID)).toHaveLength(0);
    } finally {
      driver.kill();
      await driver.exited;
    }
  });
});
