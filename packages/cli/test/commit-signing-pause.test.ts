import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, copyFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { eventLogPath } from "@loomwright/core/events/jsonl";
import { ExitCode } from "@loomwright/core/exit-codes";
import { setCommitSigning } from "@loomwright/core/git/signing";
import { loadRun } from "@loomwright/core/state/run";
import { factoryScript } from "../../../test/fixtures/factory-script.ts";
import { ScriptedRuntime } from "../../../test/fixtures/scripted-runtime.ts";
import {
  createInitialisedSingleRepoFixture,
  type Fixture,
  fixtureGit,
} from "../../../test/fixtures/workspaces.ts";
import { cliWith, gitOut } from "../../../test/helpers.ts";
import { configure, ID, passAll, SINGLE_TASKS } from "./pipeline-shared.ts";

setDefaultTimeout(60_000);

const BIN = join(import.meta.dir, "../../../test/fixtures/bin");
const ONE_TASK = SINGLE_TASKS.slice(0, 1);

describe("commit signing pause", () => {
  let fx: Fixture;
  let timeoutBefore: string | undefined;
  beforeEach(async () => {
    timeoutBefore = process.env.AI_FACTORY_COMMIT_TIMEOUT_MS;
    process.env.AI_FACTORY_COMMIT_TIMEOUT_MS = "1500";
    fx = await createInitialisedSingleRepoFixture(["init"]);
  });
  afterEach(async () => {
    setCommitSigning("inherit");
    if (timeoutBefore === undefined) delete process.env.AI_FACTORY_COMMIT_TIMEOUT_MS;
    else process.env.AI_FACTORY_COMMIT_TIMEOUT_MS = timeoutBefore;
    await fx.cleanup();
  });

  /** Copies a stub next to the fixture and makes git use it as the signing program. */
  async function useSigner(name: "gpg-hang" | "gpg-sign"): Promise<string> {
    const stub = join(fx.root, "..", name);
    copyFileSync(join(BIN, name), stub);
    chmodSync(stub, 0o755);
    await fixtureGit(fx.root, "config", "commit.gpgsign", "true");
    await fixtureGit(fx.root, "config", "user.signingkey", "STUBKEY");
    await fixtureGit(fx.root, "config", "gpg.program", stub);
    return stub;
  }

  const runtime = () =>
    new ScriptedRuntime(
      factoryScript({ changeId: ID, summary: "Math helpers", repos: ["app"], tasks: ONE_TASK }),
    );
  const implementerCalls = (rt: ScriptedRuntime) =>
    rt.calls.filter((c) => c.agent.startsWith("implementer")).length;

  test("Locked signer during a task commit pauses without spending the budget, and Resume after unlocking skips the agent", async () => {
    await configure(fx.root, (t) =>
      t.replace('"overrides": {}', `"overrides": ${JSON.stringify({ app: passAll })}`),
    );
    const rt = runtime();
    expect((await cliWith(rt, fx.root, "run", "Add math helpers")).code).toBe(ExitCode.Ok);
    expect((await cliWith(rt, fx.root, "approve", ID, "--no-continue")).code).toBe(ExitCode.Ok);
    const hang = await useSigner("gpg-hang");

    expect((await cliWith(rt, fx.root, "resume", ID)).code).toBe(ExitCode.Paused);
    const paused = loadRun(fx.root, ID);
    expect(paused?.phase).toBe("paused");
    expect(paused?.pausedReason).toContain("commit signing timed out");
    expect(paused?.pausedReason).toContain(hang);
    const task = paused?.tasks.find((t) => t.id === "1.1");
    expect(task).toMatchObject({ failures: 0, status: "pending", gatesPassed: true });
    const events = readFileSync(eventLogPath(fx.root, ID), "utf8");
    expect(events).not.toContain("task.retried");
    const calls = implementerCalls(rt);

    const sign = await useSigner("gpg-sign");
    expect(sign).not.toBe(hang);
    expect((await cliWith(rt, fx.root, "resume", ID)).code).toBe(ExitCode.Ok);
    const done = loadRun(fx.root, ID);
    expect(done?.phase).toBe("done");
    expect(done?.tasks.find((t) => t.id === "1.1")?.status).toBe("merged");
    expect(implementerCalls(rt)).toBe(calls);
    expect(await gitOut(fx.root, "cat-file", "commit", `change/${ID}~1`)).toContain(
      "stub-signature",
    );
  });

  test("Serial-mode commit timeout resume commits the pending task work before marking it merged", async () => {
    await configure(fx.root, (t) =>
      t
        .replace('"overrides": {}', `"overrides": ${JSON.stringify({ app: passAll })}`)
        .replace('"withinRepo": "worktrees"', '"withinRepo": "serial"'),
    );
    const rt = runtime();
    expect((await cliWith(rt, fx.root, "run", "Add math helpers")).code).toBe(ExitCode.Ok);
    expect((await cliWith(rt, fx.root, "approve", ID, "--no-continue")).code).toBe(ExitCode.Ok);
    await useSigner("gpg-hang");
    expect((await cliWith(rt, fx.root, "resume", ID)).code).toBe(ExitCode.Paused);
    const calls = implementerCalls(rt);

    await useSigner("gpg-sign");
    expect((await cliWith(rt, fx.root, "resume", ID)).code).toBe(ExitCode.Ok);
    const done = loadRun(fx.root, ID);
    expect(done?.tasks.find((t) => t.id === "1.1")?.status).toBe("merged");
    expect(implementerCalls(rt)).toBe(calls);
    expect(await gitOut(fx.root, "status", "--porcelain")).toBe("");
    expect(await gitOut(fx.root, "log", `change/${ID}`, "--format=%s%n%b")).toContain("Task: 1.1");
  });

  test("Signing disabled with a hanging signer completes with an unsigned task commit", async () => {
    await configure(fx.root, (t) =>
      t
        .replace('"overrides": {}', `"overrides": ${JSON.stringify({ app: passAll })}`)
        .replace('"scopes": false, "sign": "inherit" }', '"scopes": false, "sign": false }'),
    );
    await useSigner("gpg-hang");
    const rt = runtime();
    expect((await cliWith(rt, fx.root, "run", "Add math helpers")).code).toBe(ExitCode.Ok);
    expect((await cliWith(rt, fx.root, "approve", ID)).code).toBe(ExitCode.Ok);
    expect(loadRun(fx.root, ID)?.phase).toBe("done");
    const task = await gitOut(fx.root, "log", `change/${ID}`, "--format=%H %s", "--grep=multiply");
    const sha = task.split(" ")[0] ?? "";
    expect(sha).not.toBe("");
    expect(await gitOut(fx.root, "cat-file", "commit", sha)).not.toContain("gpgsig");
  });
});
