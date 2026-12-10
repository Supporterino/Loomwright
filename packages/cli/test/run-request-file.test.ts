import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ExitCode } from "@loomwright/core/exit-codes";
import { loadRun, runFile } from "@loomwright/core/state/run";
import { factoryScript } from "../../../test/fixtures/factory-script.ts";
import { ScriptedRuntime } from "../../../test/fixtures/scripted-runtime.ts";
import {
  createInitialisedSingleRepoFixture,
  type Fixture,
} from "../../../test/fixtures/workspaces.ts";
import { cli, cliWith, gitOut } from "../../../test/helpers.ts";
import { ID, SINGLE_TASKS } from "./pipeline-shared.ts";

setDefaultTimeout(60_000);

describe("run --request-file", () => {
  let fx: Fixture;
  beforeEach(async () => {
    fx = await createInitialisedSingleRepoFixture(["init"]);
    writeFileSync(join(fx.root, "request.md"), "Use `bun add` here\n\n");
    // The AI repo must be clean to branch.
    await gitOut(fx.root, "add", "request.md");
    await gitOut(fx.root, "commit", "-m", "chore: add request");
  });
  afterEach(() => fx.cleanup());

  test("request with backticks is read from the file and trimmed", async () => {
    const runtime = new ScriptedRuntime(
      factoryScript({
        changeId: ID,
        summary: "Math helpers",
        repos: ["app"],
        tasks: SINGLE_TASKS,
      }),
    );
    const result = await cliWith(runtime, fx.root, "run", "--request-file", "request.md");
    expect(result.code).toBe(ExitCode.Ok);
    expect(loadRun(fx.root, ID)?.request).toBe("Use `bun add` here");
  });

  test("both request forms exit 2 and create no run", async () => {
    const result = await cli(fx.root, "run", "Add math", "--request-file", "request.md");
    expect(result.code).toBe(ExitCode.Usage);
    expect(existsSync(runFile(fx.root, ID))).toBe(false);
  });

  test("--request and --request-file together exit 2", async () => {
    const result = await cli(
      fx.root,
      "run",
      "--request",
      "request.md",
      "--request-file",
      "request.md",
    );
    expect(result.code).toBe(ExitCode.Usage);
  });

  test("a missing request file is a precondition failure", async () => {
    const result = await cli(fx.root, "run", "--request-file", "nope.md");
    expect(result.code).toBe(ExitCode.Precondition);
  });

  test("help mentions --request-file", async () => {
    expect((await cli(fx.root, "run", "--help")).out).toContain("--request-file");
  });
});
