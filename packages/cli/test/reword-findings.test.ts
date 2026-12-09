import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isChangeSpecPath, isSpecPath } from "@loomwright/core/approval/approval";
import { ExitCode } from "@loomwright/core/exit-codes";
import { open } from "@loomwright/core/factory";
import { loadRun } from "@loomwright/core/state/run";
import { factoryScript } from "../../../test/fixtures/factory-script.ts";
import { ScriptedRuntime } from "../../../test/fixtures/scripted-runtime.ts";
import {
  BACKEND_FILES,
  createSingleRepoFixture,
  createSubmoduleFixture,
  type Fixture,
  fixtureGit,
} from "../../../test/fixtures/workspaces.ts";
import { cli, cliWith, gitOut } from "../../../test/helpers.ts";
import {
  configureGates,
  ID,
  isRewordPrompt,
  passAll,
  rewordHelpers,
  SPEC,
  snapshotFolder,
  specFinding,
  TASKS,
  TASKS_MD,
} from "./reword-shared.ts";

// These suites drive real git and OpenSpec; keep the repo-wide 60s default even when the
// preload from test/setup.ts is not applied.
setDefaultTimeout(60_000);

describe("approval path helpers", () => {
  test("recognise the change's spec in relative, dotted, absolute and Windows paths", () => {
    expect(isChangeSpecPath(ID, `openspec/changes/${ID}/proposal.md`)).toBe(true);
    expect(isChangeSpecPath(ID, `./openspec/changes/${ID}/specs/x/spec.md`)).toBe(true);
    expect(isChangeSpecPath(ID, `/tmp/ws/openspec/changes/${ID}/design.md`)).toBe(true);
    expect(isChangeSpecPath(ID, `openspec\\changes\\${ID}\\tasks.md`)).toBe(true);
    expect(isChangeSpecPath(ID, `openspec/changes/other/spec.md`)).toBe(false);
    expect(isChangeSpecPath(ID, `src/openspec/changes/${ID}/x.md`)).toBe(false);
    expect(isSpecPath(`openspec/specs/health/spec.md`)).toBe(true);
    expect(isSpecPath(`src/health.ts`)).toBe(false);
    expect(isSpecPath(undefined)).toBe(false);
  });
});

describe("spec findings, reword and reapprove", () => {
  let fx: Fixture;
  beforeEach(async () => {
    fx = await createSingleRepoFixture();
    expect((await cli(fx.root, "init")).code).toBe(ExitCode.Ok);
    await configureGates(fx.root);
  });
  afterEach(() => fx.cleanup());

  const { approval, team, rewritten } = rewordHelpers(() => fx);

  test("a change paused on spec findings points at loomwright reword instead of creating an implementer task, and reword applies it", async () => {
    const runtime = team(rewritten);
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    expect((await cliWith(runtime, fx.root, "approve", ID)).code).toBe(ExitCode.Paused);

    const paused = loadRun(fx.root, ID);
    expect(paused?.phase).toBe("paused");
    expect(paused?.specFindings).toHaveLength(1);
    expect(paused?.tasks.some((t) => t.kind === "review-fix")).toBe(false);
    expect(paused?.pausedReason).toContain(`loomwright reword ${ID}`);

    const status = await cliWith(runtime, fx.root, "status", ID);
    expect(status.out).toContain("spec findings (1)");
    expect(status.out).toContain(`loomwright reword ${ID}`);

    // Resuming without resolving the findings stays paused (repos are already reviewed).
    const blocked = await cliWith(runtime, fx.root, "resume", ID);
    expect(blocked.code).toBe(ExitCode.Paused);
    expect(loadRun(fx.root, ID)?.phase).toBe("paused");

    const before = approval();
    const reword = await cliWith(runtime, fx.root, "reword", ID);
    expect(reword.err).toBe("");
    expect(reword.code).toBe(ExitCode.Ok);
    expect(reword.out).toContain(`reworded ${ID}`);

    const after = approval();
    expect(after.hash).not.toBe(before.hash);
    expect(after.history?.[0]?.hash).toBe(before.hash);
    expect(loadRun(fx.root, ID)?.specFindings).toHaveLength(0);
    expect(await gitOut(fx.root, "log", "-1", "--format=%s")).toBe(`docs(spec): reword ${ID}`);
    expect(readFileSync(join(fx.root, SPEC), "utf8")).toContain("carries `status`");

    const done = await cliWith(runtime, fx.root, "resume", ID);
    expect(done.code).toBe(ExitCode.Ok);
    expect(loadRun(fx.root, ID)?.phase).toBe("done");
  });

  test("a paused run rewords after an answer rewrote its questions.md", async () => {
    const script = factoryScript({
      changeId: ID,
      summary: "Math helpers",
      repos: ["app"],
      tasks: TASKS,
      findings: { app: [specFinding] },
      reword: (call) => ({ edits: rewritten(call.directory), handoff: { task: "reword" } }),
    });
    const runtime = new ScriptedRuntime(async (call) => {
      const step = await script(call);
      if (call.agent === "architect" && call.prompt.startsWith("Write the OpenSpec change")) {
        return {
          ...step,
          handoff: { task: "design", openQuestions: ["What does the body carry?"] },
        };
      }
      return step;
    });

    await cliWith(runtime, fx.root, "run", "--no-interactive", "Add math helpers");
    expect((await cliWith(runtime, fx.root, "approve", ID)).code).toBe(ExitCode.Paused);
    expect(loadRun(fx.root, ID)?.clarifications.some((c) => c.status === "unanswered")).toBe(true);

    // The direct answer path rewrites questions.md, which is outside the approval hash.
    const factory = await open(fx.root);
    await factory.answer(ID, "a status field", "What does the body carry?");
    const questions = `openspec/changes/${ID}/questions.md`;
    expect(await gitOut(fx.root, "status", "--porcelain", "--", questions)).not.toBe("");
    expect(readFileSync(join(fx.root, questions), "utf8")).toContain("a status field");

    const reword = await cliWith(runtime, fx.root, "reword", ID);
    expect(reword.err).toBe("");
    expect(reword.code).toBe(ExitCode.Ok);
    expect(reword.out).toContain(`reworded ${ID}`);
    expect(readFileSync(join(fx.root, SPEC), "utf8")).toContain("carries `status`");
  });

  test("reword refuses a task-DAG change and restores the spec", async () => {
    const runtime = team((directory) => ({
      ...rewritten(directory),
      [TASKS_MD]: `${readFileSync(join(directory, TASKS_MD), "utf8")}\n- [ ] 9.9 Sneak in a task\n  - repo: app\n  - deps: none\n  - touches: src/sneak.ts\n`,
    }));
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    expect((await cliWith(runtime, fx.root, "approve", ID)).code).toBe(ExitCode.Paused);

    const before = approval();
    const beforeTasks = readFileSync(join(fx.root, TASKS_MD), "utf8");
    const reword = await cliWith(runtime, fx.root, "reword", ID);
    expect(reword.code).toBe(ExitCode.Precondition);
    expect(reword.err).toContain("task DAG");
    expect(readFileSync(join(fx.root, TASKS_MD), "utf8")).toBe(beforeTasks);
    expect(approval().hash).toBe(before.hash);
    expect(loadRun(fx.root, ID)?.specFindings).toHaveLength(1);
  });

  test("a blocked handoff ends the loop: the spec is restored and the findings kept", async () => {
    const runtime = new ScriptedRuntime(
      factoryScript({
        changeId: ID,
        summary: "Math helpers",
        repos: ["app"],
        tasks: TASKS,
        findings: { app: [specFinding] },
        reword: () => ({
          edits: { [SPEC]: "not a spec\n" },
          handoff: { status: "blocked", openQuestions: ["the requirement is ambiguous"] },
        }),
      }),
    );
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    expect((await cliWith(runtime, fx.root, "approve", ID)).code).toBe(ExitCode.Paused);
    const folder = join(fx.root, `openspec/changes/${ID}`);
    const beforeFolder = snapshotFolder(folder);
    const before = readFileSync(join(fx.root, SPEC), "utf8");
    const hash = approval().hash;

    const reword = await cliWith(runtime, fx.root, "reword", ID);
    expect(reword.code).toBe(ExitCode.Precondition);
    expect(reword.err).toContain("could not reword");
    expect(reword.err).toContain("the requirement is ambiguous");
    expect(runtime.calls.filter(isRewordPrompt)).toHaveLength(1);
    expect(runtime.calls.some((c) => c.prompt.startsWith("The reword does not validate yet"))).toBe(
      false,
    );
    expect(snapshotFolder(folder)).toEqual(beforeFolder);
    expect(readFileSync(join(fx.root, SPEC), "utf8")).toBe(before);
    expect(approval().hash).toBe(hash);
    expect(loadRun(fx.root, ID)?.specFindings).toHaveLength(1);
  });

  test("a failed handoff ends the loop: no commit, the spec is restored and the findings kept", async () => {
    const runtime = new ScriptedRuntime(
      factoryScript({
        changeId: ID,
        summary: "Math helpers",
        repos: ["app"],
        tasks: TASKS,
        findings: { app: [specFinding] },
        reword: () => ({
          edits: { [SPEC]: "not a spec\n" },
          handoff: { status: "failed" },
        }),
      }),
    );
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    expect((await cliWith(runtime, fx.root, "approve", ID)).code).toBe(ExitCode.Paused);
    const before = readFileSync(join(fx.root, SPEC), "utf8");
    const hash = approval().hash;
    const head = await gitOut(fx.root, "rev-parse", "HEAD");

    const reword = await cliWith(runtime, fx.root, "reword", ID);
    expect(reword.code).toBe(ExitCode.Precondition);
    expect(reword.err).toContain("could not reword");
    expect(reword.err).toContain("the architect reported failed");
    expect(runtime.calls.filter(isRewordPrompt)).toHaveLength(1);
    expect(runtime.calls.some((c) => c.prompt.startsWith("The reword does not validate yet"))).toBe(
      false,
    );
    expect(readFileSync(join(fx.root, SPEC), "utf8")).toBe(before);
    expect(await gitOut(fx.root, "rev-parse", "HEAD")).toBe(head);
    expect(approval().hash).toBe(hash);
    expect(loadRun(fx.root, ID)?.specFindings).toHaveLength(1);
  });

  test("a reword that changes nothing keeps the findings", async () => {
    const runtime = team();
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    expect((await cliWith(runtime, fx.root, "approve", ID)).code).toBe(ExitCode.Paused);
    const reword = await cliWith(runtime, fx.root, "reword", ID);
    expect(reword.code).toBe(ExitCode.Ok);
    expect(reword.out).toContain("no spec changes");
    expect(loadRun(fx.root, ID)?.specFindings).toHaveLength(1);
  });
});

describe("contract-review spec findings", () => {
  let fx: Fixture;
  beforeEach(async () => {
    fx = await createSubmoduleFixture();
    expect((await cli(fx.root, "init")).code).toBe(ExitCode.Ok);
    const file = join(fx.root, "factory.config.jsonc");
    const text = readFileSync(file, "utf8").replace(
      '"overrides": {}',
      `"overrides": ${JSON.stringify({ backend: passAll })}`,
    );
    writeFileSync(file, text);
    await fixtureGit(fx.root, "commit", "-q", "-am", "chore: configure the factory");
  });
  afterEach(() => fx.cleanup());

  test("a contract finding about the spec pauses without a contract-fix task", async () => {
    const runtime = new ScriptedRuntime(
      factoryScript({
        changeId: ID,
        summary: "Bump the API version",
        repos: ["backend"],
        tasks: [
          {
            id: "1.1",
            title: "Bump the OpenAPI version",
            repo: "backend",
            deps: [],
            touches: ["api/openapi.yaml"],
            file: "api/openapi.yaml",
            content: (BACKEND_FILES["api/openapi.yaml"] ?? "").replace(
              "version: 1.0.0",
              "version: 1.1.0",
            ),
          },
        ],
        contractFindings: [
          {
            ...specFinding,
            file: `openspec/changes/${ID}/proposal.md`,
          },
        ],
      }),
    );
    await cliWith(runtime, fx.root, "run", "Bump the API version");
    expect((await cliWith(runtime, fx.root, "approve", ID)).code).toBe(ExitCode.Paused);

    const paused = loadRun(fx.root, ID);
    expect(paused?.phase).toBe("paused");
    expect(paused?.specFindings).toHaveLength(1);
    expect(paused?.tasks.some((t) => t.kind === "contract-fix")).toBe(false);
    expect(paused?.pausedReason).toContain(`loomwright reword ${ID}`);
  });
});
