import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { type ChildProcess, spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { ExitCode } from "@loomwright/core/exit-codes";
import { factoryScript } from "../../../test/fixtures/factory-script.ts";
import { ScriptedRuntime } from "../../../test/fixtures/scripted-runtime.ts";
import {
  createInitialisedSingleRepoFixture,
  type Fixture,
} from "../../../test/fixtures/workspaces.ts";
import { cli, cliWith } from "../../../test/helpers.ts";
import { configure, ID, passAll, SINGLE_TASKS, singleRepoHelpers } from "./pipeline-shared.ts";

setDefaultTimeout(60_000);

const OLD_LINT = "! grep -rq BROKEN src";
const NEW_LINT = "sh -c 'echo NEWGATE'";

describe("gates refresh", () => {
  let fx: Fixture;
  beforeEach(async () => {
    fx = await createInitialisedSingleRepoFixture(["init"]);
  });
  afterEach(() => fx.cleanup());

  const { withGates } = singleRepoHelpers(() => fx);
  const snapshotFile = (): string => join(fx.root, ".factory/runs", ID, "snapshot/gates.json");
  const snapshot = (): string => readFileSync(snapshotFile(), "utf8");
  const events = (): { type: string; data: Record<string, unknown> }[] =>
    readFileSync(join(fx.root, ".factory/events", `${ID}.jsonl`), "utf8")
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => JSON.parse(line));

  const runtime = (fixed: () => boolean): ScriptedRuntime =>
    new ScriptedRuntime(
      factoryScript({
        changeId: ID,
        summary: "Math helpers",
        repos: ["app"],
        tasks: SINGLE_TASKS,
        implement: (task) =>
          task.id === "1.1" && !fixed()
            ? { edits: { [task.file]: "// BROKEN\n" }, handoff: { task: task.id } }
            : undefined,
      }),
    );

  /** A change that paused on a failing lint gate. */
  async function pause(): Promise<ScriptedRuntime> {
    await withGates({ ...passAll, lint: OLD_LINT });
    let fixed = false;
    const rt = runtime(() => fixed);
    expect((await cliWith(rt, fx.root, "run", "Add math helpers")).code).toBe(ExitCode.Ok);
    expect((await cliWith(rt, fx.root, "approve", ID)).code).toBe(ExitCode.Paused);
    fixed = true;
    return rt;
  }

  test("Fixed gate command takes effect", async () => {
    const rt = await pause();
    await configure(fx.root, (t) => t.replace(JSON.stringify(OLD_LINT), JSON.stringify(NEW_LINT)));

    const res = await cli(fx.root, "gates", "refresh", ID);
    expect(res.code).toBe(ExitCode.Ok);
    expect(res.out).toContain(`refreshed gate snapshot of ${ID}`);
    expect(res.out).toContain("  ~ gates.overrides.app.lint");
    expect(JSON.parse(snapshot()).gates.overrides.app.lint).toBe(NEW_LINT);
    const refreshed = events().filter((e) => e.type === "gates.refreshed");
    expect(refreshed).toHaveLength(1);
    expect(refreshed[0]?.data.oldHash).not.toBe(refreshed[0]?.data.newHash);
    expect(refreshed[0]?.data.changed).toContain("gates.overrides.app.lint");

    expect((await cli(fx.root, "retry", ID, "--task", "1.1")).code).toBe(ExitCode.Ok);
    expect((await cliWith(rt, fx.root, "resume", ID)).code).toBe(ExitCode.Ok);
    const lastLint = events()
      .filter((e) => e.type === "gate.started" && e.data.name === "lint")
      .at(-1);
    expect(String(lastLint?.data.command)).toContain("NEWGATE");
  });

  test("Refresh without changes says so", async () => {
    await pause();
    const res = await cli(fx.root, "gates", "refresh", ID);
    expect(res.code).toBe(ExitCode.Ok);
    expect(res.out).toContain("no changes");
  });

  test("Refresh while driven exits 4 and leaves the snapshot unchanged", async () => {
    await pause();
    await configure(fx.root, (t) => t.replace(JSON.stringify(OLD_LINT), JSON.stringify(NEW_LINT)));
    const before = snapshot();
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
      const res = await cli(fx.root, "gates", "refresh", ID);
      expect(res.code).toBe(ExitCode.Precondition);
      expect(res.err).toContain("being driven");
      expect(snapshot()).toBe(before);
    } finally {
      child.kill();
    }
  });

  test("Refresh of an unapproved change exits 4", async () => {
    const rt = runtime(() => true);
    expect((await cliWith(rt, fx.root, "run", "Add math helpers")).code).toBe(ExitCode.Ok);
    const res = await cli(fx.root, "gates", "refresh", ID);
    expect(res.code).toBe(ExitCode.Precondition);
    expect(res.err).toContain("not approved");
  });

  test("Refresh of a done change exits 4", async () => {
    await withGates(passAll);
    const rt = runtime(() => true);
    expect((await cliWith(rt, fx.root, "run", "Add math helpers")).code).toBe(ExitCode.Ok);
    expect((await cliWith(rt, fx.root, "approve", ID)).code).toBe(ExitCode.Ok);
    const res = await cli(fx.root, "gates", "refresh", ID);
    expect(res.code).toBe(ExitCode.Precondition);
    expect(res.err).toContain("is done");
  });

  test("Refresh needs the refresh subcommand and a change id", async () => {
    expect((await cli(fx.root, "gates", "nope", ID)).code).toBe(ExitCode.Usage);
    expect((await cli(fx.root, "gates", "refresh")).code).toBe(ExitCode.Usage);
  });
});

describe("resume gate drift", () => {
  let fx: Fixture;
  beforeEach(async () => {
    fx = await createInitialisedSingleRepoFixture(["init"]);
    await configure(fx.root, (t) =>
      t.replace('"overrides": {}', `"overrides": ${JSON.stringify({ app: passAll })}`),
    );
  });
  afterEach(() => fx.cleanup());

  const approved = async (): Promise<ScriptedRuntime> => {
    const rt = new ScriptedRuntime(
      factoryScript({ changeId: ID, summary: "Math helpers", repos: ["app"], tasks: SINGLE_TASKS }),
    );
    expect((await cliWith(rt, fx.root, "run", "Add math helpers")).code).toBe(ExitCode.Ok);
    expect((await cliWith(rt, fx.root, "approve", ID, "--no-continue")).code).toBe(ExitCode.Ok);
    return rt;
  };
  const snapshot = (): string =>
    readFileSync(join(fx.root, ".factory/runs", ID, "snapshot/gates.json"), "utf8");

  test("Config edited after approval warns on resume and keeps the snapshot", async () => {
    const rt = await approved();
    const before = snapshot();
    await configure(fx.root, (t) => t.replace('"maxRetries": 3', '"maxRetries": 5'));
    const res = await cliWith(rt, fx.root, "resume", ID);
    expect(res.out).toContain("gate settings differ from the snapshot");
    expect(res.out).toContain(`loomwright gates refresh ${ID}`);
    expect(snapshot()).toBe(before);
  });

  test("No drift prints no warning", async () => {
    const rt = await approved();
    const res = await cliWith(rt, fx.root, "resume", ID);
    expect(res.out).not.toContain("gate settings differ");
  });
});
