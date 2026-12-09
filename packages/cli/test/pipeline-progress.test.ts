import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ExitCode } from "@loomwright/core/exit-codes";
import { loadRun, newRun, saveRun } from "@loomwright/core/state/run";
import { factoryScript } from "../../../test/fixtures/factory-script.ts";
import { ScriptedRuntime } from "../../../test/fixtures/scripted-runtime.ts";
import { createSingleRepoFixture, type Fixture } from "../../../test/fixtures/workspaces.ts";
import { cli, cliWith, gitOut } from "../../../test/helpers.ts";
import { configure, ID, passAll, SINGLE_TASKS, singleRepoHelpers } from "./pipeline-shared.ts";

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

  const { withGates, progressRuntime } = singleRepoHelpers(() => fx);

  test("close records the report, approval and usage when artifacts.mode is git", async () => {
    await configure(fx.root, (t) =>
      t
        .replace('"overrides": {}', `"overrides": ${JSON.stringify({ app: passAll })}`)
        .replace('"mode": "local"', '"mode": "git"'),
    );
    const runtime = progressRuntime();
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    const approve = await cliWith(runtime, fx.root, "approve", ID);
    expect(approve.code).toBe(ExitCode.Ok);

    for (const rel of [
      `factory-records/reports/${ID}.md`,
      `factory-records/approvals/${ID}.json`,
      `factory-records/usage/${ID}.json`,
    ])
      expect(existsSync(join(fx.root, rel))).toBe(true);
    expect(readFileSync(join(fx.root, `factory-records/reports/${ID}.md`), "utf8")).toContain(
      `# ${ID}: done`,
    );
    expect(await gitOut(fx.root, "log", "--format=%s", "--max-count=5")).toContain(
      `docs(factory): record ${ID}`,
    );
  });

  test("implementation prints task, gate, merge and summary progress", async () => {
    await withGates(passAll);
    const runtime = progressRuntime();
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    const approve = await cliWith(runtime, fx.root, "approve", ID);
    expect(approve.code).toBe(ExitCode.Ok);
    expect(approve.out).toContain("  ▶ [1.1] Add a multiply helper · implementer-app");
    expect(approve.out).toContain("  ⚙ [1.1] gates:");
    expect(approve.out).toContain("  ✓ [1.1] gates passed in");
    expect(approve.out).toContain("  ✓ 1.1 merged (app)");
    // A failed tool call is shown even without --verbose; a successful one is not.
    expect(approve.out).toContain("  ✗ [1.1] bash failed: exit 1");
    expect(approve.out).not.toContain("· [1.1] bash: bun test");
    expect(approve.out).toContain("implement: 2/2 merged in");
  });

  test("--verbose streams tool calls", async () => {
    await withGates(passAll);
    const runtime = progressRuntime();
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    const approve = await cliWith(runtime, fx.root, "approve", ID, "--verbose");
    expect(approve.code).toBe(ExitCode.Ok);
    expect(approve.out).toContain("  · [1.1] bash: bun test");
  });

  test("--quiet drops the play-by-play but keeps merges and the summary", async () => {
    await withGates(passAll);
    const runtime = progressRuntime();
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    const approve = await cliWith(runtime, fx.root, "approve", ID, "--quiet");
    expect(approve.code).toBe(ExitCode.Ok);
    expect(approve.out).not.toContain("▶ [1.1]");
    expect(approve.out).not.toContain("⚙ [1.1]");
    expect(approve.out).toContain("  ✓ 1.1 merged (app)");
    expect(approve.out).toContain("implement: 2/2 merged in");
  });

  test("the per-invocation flag wins", async () => {
    const runtime = progressRuntime();
    const run = await cliWith(runtime, fx.root, "run", "Add math helpers", "--rewords");
    expect(run.code).toBe(ExitCode.Ok);
    expect(loadRun(fx.root, ID)?.rewords).toBe(true);
  });

  test("resume can turn the mode on", async () => {
    const runtime = progressRuntime();
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    expect(loadRun(fx.root, ID)?.rewords).toBe(false);
    const resumed = await cliWith(runtime, fx.root, "resume", ID, "--rewords");
    expect(resumed.code).toBe(ExitCode.Ok);
    expect(loadRun(fx.root, ID)?.rewords).toBe(true);
    await cliWith(runtime, fx.root, "resume", ID);
    expect(loadRun(fx.root, ID)?.rewords).toBe(true);
  });

  test("`gate <id>` checks with the change's snapshot, not today's config (audit G9)", async () => {
    await withGates(passAll);
    const runtime = new ScriptedRuntime(
      factoryScript({ changeId: ID, summary: "Math helpers", repos: ["app"], tasks: SINGLE_TASKS }),
    );
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    expect((await cliWith(runtime, fx.root, "approve", ID)).code).toBe(ExitCode.Ok);
    await configure(fx.root, (t) => t.replace('"lint":"true"', '"lint":"exit 7"'));
    const gate = await cli(fx.root, "gate", ID, "--repo", "app");
    expect(gate.out).not.toContain("exit 7");
    expect(gate.code).toBe(ExitCode.Ok);
  });
});

describe("next-step hint", () => {
  let fx: Fixture;
  beforeEach(async () => {
    fx = await createSingleRepoFixture();
    expect((await cli(fx.root, "init", "--no-graph")).code).toBe(ExitCode.Ok);
  });
  afterEach(() => fx.cleanup());

  test("the done hint names the diff first", async () => {
    saveRun(fx.root, newRun(ID, "Finished", "done"));
    const run = await cli(fx.root, "resume", ID);
    expect(run.code).toBe(ExitCode.Ok);
    const diffAt = run.out.indexOf(`loomwright diff ${ID}`);
    const landAt = run.out.indexOf(`next: \`loomwright land ${ID}\``);
    expect(diffAt).toBeGreaterThanOrEqual(0);
    expect(landAt).toBeGreaterThan(diffAt);
  });

  test("a running change has no diff hint", async () => {
    // A spec finding stops the paused run before any agent runs, so this needs no runtime.
    saveRun(fx.root, {
      ...newRun(ID, "Still running", "paused"),
      specFindings: [
        {
          severity: "should",
          what: "the spec names one repo",
          problem: "the change touches two",
          fix: "list both repos",
          impact: "the second repo is never touched",
        },
      ],
    });
    const run = await cli(fx.root, "resume", ID);
    expect(run.out).toContain(`${ID}: paused`);
    expect(run.out).not.toContain("loomwright diff");
  });
});
