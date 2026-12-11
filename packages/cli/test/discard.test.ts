import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { ExitCode } from "@loomwright/core/exit-codes";
import { factoryScript } from "../../../test/fixtures/factory-script.ts";
import { ScriptedRuntime } from "../../../test/fixtures/scripted-runtime.ts";
import {
  createInitialisedSingleRepoFixture,
  type Fixture,
} from "../../../test/fixtures/workspaces.ts";
import { cli, cliWith, gitOut } from "../../../test/helpers.ts";
import { ID, SINGLE_TASKS } from "./pipeline-shared.ts";

setDefaultTimeout(60_000);

describe("discard", () => {
  let fx: Fixture;
  beforeEach(async () => {
    fx = await createInitialisedSingleRepoFixture(["init"]);
    const runtime = new ScriptedRuntime(
      factoryScript({ changeId: ID, summary: "Math helpers", repos: ["app"], tasks: SINGLE_TASKS }),
    );
    expect((await cliWith(runtime, fx.root, "run", "Add math helpers")).code).toBe(ExitCode.Ok);
    // Context packs are written after approval; plant one so every discard removes it.
    mkdirSync(join(fx.root, ".factory/context", ID), { recursive: true });
    writeFileSync(join(fx.root, ".factory/context", ID, "1.1.md"), "context\n");
  });
  afterEach(() => fx.cleanup());

  const paths = (): string[] => [
    join(fx.root, "openspec/changes", ID),
    join(fx.root, ".factory/runs", `${ID}.json`),
    join(fx.root, ".factory/context", ID),
  ];
  const archives = (): string[] =>
    readdirSync(join(fx.root, ".factory/discarded")).filter((n) => n.startsWith(`${ID}-`));

  test("Discard an unapproved change removes it and archives a copy", async () => {
    expect(paths().every(existsSync)).toBe(true);
    const res = await cli(fx.root, "discard", ID);
    expect(res.code).toBe(ExitCode.Ok);
    expect(res.out).toContain(`discarded ${ID}`);
    for (const path of paths()) expect(existsSync(path)).toBe(false);
    expect(await gitOut(fx.root, "branch", "--list", `change/${ID}*`)).toBe("");

    const [archive] = archives();
    expect(archives()).toHaveLength(1);
    const dir = join(fx.root, ".factory/discarded", archive ?? "");
    expect(existsSync(join(dir, `${ID}.json`))).toBe(true);
    expect(existsSync(join(dir, `${ID}.jsonl`))).toBe(true);
    expect(existsSync(join(dir, "openspec-change", "proposal.md"))).toBe(true);
    expect((await cli(fx.root, "status")).out).not.toContain(ID);
  });

  test("Approved change without force exits 4 and removes nothing", async () => {
    expect((await cli(fx.root, "approve", ID, "--no-continue")).code).toBe(ExitCode.Ok);
    const res = await cli(fx.root, "discard", ID);
    expect(res.code).toBe(ExitCode.Precondition);
    expect(res.err).toContain("--force");
    for (const path of paths()) expect(existsSync(path)).toBe(true);
    expect(await gitOut(fx.root, "branch", "--list", `change/${ID}`)).toContain(`change/${ID}`);
    expect(existsSync(join(fx.root, ".factory/discarded"))).toBe(false);

    expect((await cli(fx.root, "discard", ID, "--force")).code).toBe(ExitCode.Ok);
    for (const path of paths()) expect(existsSync(path)).toBe(false);
  });

  test("Change being driven: a live driver makes discard --force exit 4", async () => {
    const child: ChildProcess = spawn("sleep", ["30"], { stdio: "ignore" });
    try {
      writeFileSync(
        join(fx.root, ".factory/active.lock"),
        JSON.stringify({
          changeId: ID,
          pid: child.pid ?? null,
          host: hostname(),
          since: new Date().toISOString(),
        }),
      );
      const res = await cli(fx.root, "discard", ID, "--force");
      expect(res.code).toBe(ExitCode.Precondition);
      expect(res.err).toContain("being driven");
      for (const path of paths()) expect(existsSync(path)).toBe(true);
      expect(existsSync(join(fx.root, ".factory/discarded"))).toBe(false);
    } finally {
      child.kill();
    }
  });
});
