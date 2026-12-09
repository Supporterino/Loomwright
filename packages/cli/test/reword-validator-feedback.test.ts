import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ExitCode } from "@loomwright/core/exit-codes";
import { loadRun } from "@loomwright/core/state/run";
import {
  createSingleRepoFixture,
  type Fixture,
  fixtureGit,
} from "../../../test/fixtures/workspaces.ts";
import { cli, cliWith, gitOut } from "../../../test/helpers.ts";
import {
  configureGates,
  ID,
  isRewordPrompt,
  REWORDED_SPEC,
  rewordHelpers,
  SPEC,
  seedHealthSpec,
  snapshotFolder,
  TASKS_MD,
  WITHOUT_SCENARIO,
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

  const { approval, team, rewritten, modifiedTeam } = rewordHelpers(() => fx);

  test("a deleted scenario is restored from validator feedback", async () => {
    await seedHealthSpec(fx.root);
    // Turn 2 must start from the file turn 1 left on disk: earlier edits are never rolled back
    // between repair rounds.
    let earlierEditsSurvived = false;
    const runtime = modifiedTeam((call) => {
      if (call.turn === 2) {
        earlierEditsSurvived =
          readFileSync(join(call.directory, SPEC), "utf8") === WITHOUT_SCENARIO;
      }
      return {
        edits: { [SPEC]: call.turn === 1 ? WITHOUT_SCENARIO : REWORDED_SPEC },
        handoff: { task: "reword" },
      };
    });
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    expect((await cliWith(runtime, fx.root, "approve", ID)).code).toBe(ExitCode.Paused);
    const before = approval();

    const reword = await cliWith(runtime, fx.root, "reword", ID);
    expect(reword.err).toBe("");
    expect(reword.code).toBe(ExitCode.Ok);
    expect(reword.out).toContain(`reworded ${ID}`);

    const turns = runtime.calls.filter(isRewordPrompt);
    expect(turns).toHaveLength(2);
    expect(turns[0]?.sessionId).toBe(turns[1]?.sessionId ?? "");
    expect(turns[0]?.turn).toBe(1);
    expect(turns[1]?.turn).toBe(2);
    expect(turns[1]?.prompt).toContain("omits scenario(s)");
    expect(turns[1]?.prompt).toContain("Health endpoint");
    expect(turns[1]?.prompt).toContain("Healthy service");
    expect(earlierEditsSurvived).toBe(true);

    const restored = readFileSync(join(fx.root, SPEC), "utf8");
    expect(restored).toContain("### Requirement: Health endpoint");
    expect(restored).toContain("#### Scenario: Healthy service");
    expect(await gitOut(fx.root, "log", "-1", "--format=%s")).toBe(`docs(spec): reword ${ID}`);
    const after = approval();
    expect(after.hash).not.toBe(before.hash);
    expect(after.history?.[0]?.hash).toBe(before.hash);
    expect(loadRun(fx.root, ID)?.specFindings).toHaveLength(0);
  });

  test("a valid first turn gets no follow-up", async () => {
    const runtime = team(rewritten);
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    expect((await cliWith(runtime, fx.root, "approve", ID)).code).toBe(ExitCode.Paused);
    const before = approval();

    const reword = await cliWith(runtime, fx.root, "reword", ID);
    expect(reword.code).toBe(ExitCode.Ok);

    expect(runtime.calls.filter(isRewordPrompt)).toHaveLength(1);
    expect(runtime.calls.some((c) => c.prompt.startsWith("The reword does not validate yet"))).toBe(
      false,
    );
    expect(await gitOut(fx.root, "log", "-1", "--format=%s")).toBe(`docs(spec): reword ${ID}`);
    expect(approval().hash).not.toBe(before.hash);
  });

  test("a non-scenario issue is fed back too", async () => {
    await seedHealthSpec(fx.root);
    let proposal = "";
    const runtime = modifiedTeam((call) => {
      const file = join(call.directory, `openspec/changes/${ID}/proposal.md`);
      if (call.turn === 1) {
        proposal = readFileSync(file, "utf8");
        return {
          edits: {
            [SPEC]: REWORDED_SPEC,
            [`openspec/changes/${ID}/proposal.md`]: proposal.replace("## Why", ""),
          },
          handoff: { task: "reword" },
        };
      }
      return {
        edits: { [`openspec/changes/${ID}/proposal.md`]: proposal },
        handoff: { task: "reword" },
      };
    });
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    expect((await cliWith(runtime, fx.root, "approve", ID)).code).toBe(ExitCode.Paused);

    const reword = await cliWith(runtime, fx.root, "reword", ID);
    expect(reword.code).toBe(ExitCode.Ok);

    const turns = runtime.calls.filter(isRewordPrompt);
    expect(turns).toHaveLength(2);
    expect(turns[1]?.prompt).toContain('proposal.md lacks a "## Why" section');
    expect(turns[1]?.prompt).not.toContain("must be retained");
    expect(turns[1]?.prompt).not.toContain("scenario heading");
  });

  test("the round cap rolls back byte-for-byte", async () => {
    await seedHealthSpec(fx.root);
    const config = join(fx.root, "factory.config.jsonc");
    writeFileSync(
      config,
      readFileSync(config, "utf8").replace('"maxRetries": 3', '"maxRetries": 2'),
    );
    await fixtureGit(fx.root, "commit", "-q", "-am", "chore: lower the repair budget");

    const runtime = modifiedTeam(() => ({
      edits: { [SPEC]: WITHOUT_SCENARIO },
      handoff: { task: "reword" },
    }));
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    expect((await cliWith(runtime, fx.root, "approve", ID)).code).toBe(ExitCode.Paused);

    const folder = join(fx.root, `openspec/changes/${ID}`);
    const beforeFolder = snapshotFolder(folder);
    const before = approval();
    const head = await gitOut(fx.root, "rev-parse", "HEAD");

    const reword = await cliWith(runtime, fx.root, "reword", ID);
    expect(reword.code).toBe(ExitCode.Precondition);
    expect(reword.err).toContain("does not validate");
    expect(reword.err).toContain("omits scenario(s)");

    const repairPrompts = runtime.calls.filter((c) =>
      c.prompt.startsWith("The reword does not validate yet"),
    );
    expect(repairPrompts).toHaveLength(2);
    expect(snapshotFolder(folder)).toEqual(beforeFolder);
    expect(await gitOut(fx.root, "rev-parse", "HEAD")).toBe(head);
    expect(approval().hash).toBe(before.hash);
    expect(loadRun(fx.root, ID)?.specFindings).toHaveLength(1);
  });

  test("a repaired attempt still cannot change the task DAG", async () => {
    await seedHealthSpec(fx.root);
    const runtime = modifiedTeam((call) => {
      if (call.turn === 1) {
        return { edits: { [SPEC]: WITHOUT_SCENARIO }, handoff: { task: "reword" } };
      }
      return {
        edits: {
          [SPEC]: REWORDED_SPEC,
          [TASKS_MD]: readFileSync(join(call.directory, TASKS_MD), "utf8").replace(
            "touches: src/mul.ts",
            "touches: src/mul.ts, src/extra.ts",
          ),
        },
        handoff: { task: "reword" },
      };
    });
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    expect((await cliWith(runtime, fx.root, "approve", ID)).code).toBe(ExitCode.Paused);

    const folder = join(fx.root, `openspec/changes/${ID}`);
    const beforeFolder = snapshotFolder(folder);
    const before = approval();

    const reword = await cliWith(runtime, fx.root, "reword", ID);
    expect(reword.code).toBe(ExitCode.Precondition);
    expect(reword.err).toContain("changed the approved task DAG");
    // Turn 1 was repaired, so turn 2 validated; only the task-DAG check can reject it now.
    expect(
      runtime.calls.filter((c) => c.prompt.startsWith("The reword does not validate yet")),
    ).toHaveLength(1);
    expect(snapshotFolder(folder)).toEqual(beforeFolder);
    expect(approval().hash).toBe(before.hash);
    expect(loadRun(fx.root, ID)?.specFindings).toHaveLength(1);
  });

  test("dry run repairs and then restores", async () => {
    await seedHealthSpec(fx.root);
    const runtime = modifiedTeam((call) => ({
      edits: { [SPEC]: call.turn === 1 ? WITHOUT_SCENARIO : REWORDED_SPEC },
      handoff: { task: "reword" },
    }));
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    expect((await cliWith(runtime, fx.root, "approve", ID)).code).toBe(ExitCode.Paused);

    const folder = join(fx.root, `openspec/changes/${ID}`);
    const beforeFolder = snapshotFolder(folder);
    const before = approval();
    const head = await gitOut(fx.root, "rev-parse", "HEAD");

    const reword = await cliWith(runtime, fx.root, "reword", ID, "--dry-run");
    expect(reword.code).toBe(ExitCode.Ok);
    expect(reword.out).toContain("dry run");
    expect(reword.out).toContain("Healthy service");

    expect(snapshotFolder(folder)).toEqual(beforeFolder);
    expect(await gitOut(fx.root, "rev-parse", "HEAD")).toBe(head);
    expect(approval().hash).toBe(before.hash);
    expect(loadRun(fx.root, ID)?.specFindings).toHaveLength(1);
  });
});
