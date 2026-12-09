import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ExitCode } from "@loomwright/core/exit-codes";
import { readActive } from "@loomwright/core/state/active";
import { loadRun } from "@loomwright/core/state/run";
import { factoryScript, specFiles } from "../../../test/fixtures/factory-script.ts";
import { ScriptedRuntime } from "../../../test/fixtures/scripted-runtime.ts";
import { createSubmoduleFixture, type Fixture } from "../../../test/fixtures/workspaces.ts";
import { cli, cliWith, cliWithAsk, gitOut } from "../../../test/helpers.ts";
import { configure, ID, passAll, SUB_TASKS } from "./pipeline-shared.ts";

// These suites drive real git and OpenSpec; keep the repo-wide 60s default even when the
// preload from test/setup.ts is not applied (multi-file run without --timeout).
setDefaultTimeout(60_000);

describe("pipeline: AI repo with submodules", () => {
  let fx: Fixture;
  beforeEach(async () => {
    fx = await createSubmoduleFixture();
    expect((await cli(fx.root, "init")).code).toBe(ExitCode.Ok);
    await configure(fx.root, (t) =>
      t.replace(
        '"overrides": {}',
        `"overrides": ${JSON.stringify({ backend: passAll, frontend: passAll })}`,
      ),
    );
  });
  afterEach(() => fx.cleanup());

  test("one failing explorer does not sink the design (audit P20)", async () => {
    const team = factoryScript({
      changeId: ID,
      summary: "Add a health endpoint and show it in the UI",
      repos: ["backend", "frontend"],
      tasks: SUB_TASKS,
    });
    const runtime = new ScriptedRuntime(async (call) => {
      if (call.agent === "explorer" && call.directory.endsWith("repos/backend"))
        throw new Error("explorer crashed");
      return team(call);
    });
    const run = await cliWith(runtime, fx.root, "run", "Add a health endpoint");
    expect(run.err).toBe("");
    expect(loadRun(fx.root, ID)?.phase).toBe("awaiting-approval");
    const design = runtime.calls.find(
      (c) => c.agent === "architect" && c.prompt.includes("explor"),
    );
    expect(design?.prompt).toContain("(explorer failed: explorer crashed)");
  });

  test("asks intake and architect questions and records the answers", async () => {
    const team = factoryScript({
      changeId: ID,
      summary: "Add a health endpoint and show it in the UI",
      repos: ["backend", "frontend"],
      tasks: SUB_TASKS,
    });
    let intakeTurns = 0;
    let designTurns = 0;
    const runtime = new ScriptedRuntime(async (call) => {
      if (call.agent === "orchestrator") {
        intakeTurns++;
        if (intakeTurns === 1) {
          return {
            handoff: {
              task: "intake",
              decisions: [
                `change-id: ${ID}`,
                "summary: Add a health endpoint and show it in the UI",
                "repos: backend, frontend",
              ],
              openQuestions: ["Which repos should this touch?"],
            },
          };
        }
        return team(call);
      }
      if (call.agent === "architect") {
        designTurns++;
        return {
          edits: specFiles(ID, SUB_TASKS),
          handoff: {
            task: "design",
            ...(designTurns === 1
              ? { openQuestions: ["Must the OpenAPI change stay backward compatible?"] }
              : {}),
          },
        };
      }
      return team(call);
    });
    const answers = ["backend, frontend", "Yes, keep it backward compatible"];
    let asked = 0;
    const run = await cliWithAsk(
      runtime,
      fx.root,
      async () => answers[asked++],
      "run",
      "Add a health endpoint and show it in the UI",
    );

    expect(run.code).toBe(ExitCode.Ok);
    expect(run.out).toContain("clarify");
    expect(run.out).toContain(`questions: openspec/changes/${ID}/questions.md`);
    expect(intakeTurns).toBe(2);
    expect(designTurns).toBe(2);
    const orchestrator = runtime.calls.filter((c) => c.agent === "orchestrator");
    expect(orchestrator[1]?.prompt).toContain("Which repos should this touch?");
    expect(orchestrator[1]?.prompt).toContain("backend, frontend");
    const architect = runtime.calls.filter((c) => c.agent === "architect");
    expect(architect[1]?.prompt).toContain("Must the OpenAPI change stay backward compatible?");
    expect(architect[1]?.prompt).toContain("Yes, keep it backward compatible");
    expect(loadRun(fx.root, ID)?.clarifications.map((c) => [c.step, c.status, c.answer])).toEqual([
      ["intake", "answered", "backend, frontend"],
      ["design", "answered", "Yes, keep it backward compatible"],
    ]);
    const questions = readFileSync(
      join(fx.root, "openspec", "changes", ID, "questions.md"),
      "utf8",
    );
    expect(questions).toContain("Which repos should this touch?");
    expect(questions).toContain("Must the OpenAPI change stay backward compatible?");
    expect(existsSync(join(fx.root, ".factory", "clarifications", `${ID}.md`))).toBe(true);
  });

  test("--no-interactive records questions without asking", async () => {
    const team = factoryScript({
      changeId: ID,
      summary: "Add a health endpoint and show it in the UI",
      repos: ["backend", "frontend"],
      tasks: SUB_TASKS,
    });
    const runtime = new ScriptedRuntime(async (call) => {
      if (call.agent === "orchestrator") {
        return {
          handoff: {
            task: "intake",
            decisions: [
              `change-id: ${ID}`,
              "summary: Add a health endpoint and show it in the UI",
              "repos: backend, frontend",
            ],
            openQuestions: ["Which repos should this touch?"],
          },
        };
      }
      return team(call);
    });
    let asked = 0;
    const run = await cliWithAsk(
      runtime,
      fx.root,
      async () => {
        asked++;
        return "should not be used";
      },
      "run",
      "--no-interactive",
      "Add a health endpoint and show it in the UI",
    );

    expect(run.code).toBe(ExitCode.Ok);
    expect(asked).toBe(0);
    expect(loadRun(fx.root, ID)?.clarifications[0]?.status).toBe("unanswered");
    expect(
      readFileSync(join(fx.root, "openspec", "changes", ID, "questions.md"), "utf8"),
    ).toContain("_(not answered yet)_");
  });

  test("asks up to workflow.clarifyRounds rounds", async () => {
    const team = factoryScript({
      changeId: ID,
      summary: "Add a health endpoint and show it in the UI",
      repos: ["backend", "frontend"],
      tasks: SUB_TASKS,
    });
    let designTurns = 0;
    const runtime = new ScriptedRuntime(async (call) => {
      if (call.agent === "architect") {
        designTurns++;
        const specs = specFiles(ID, SUB_TASKS);
        if (designTurns === 1)
          return { edits: specs, handoff: { task: "design", openQuestions: ["First question?"] } };
        if (designTurns === 2)
          return { edits: specs, handoff: { task: "design", openQuestions: ["Second question?"] } };
        return { edits: specs, handoff: { task: "design" } };
      }
      return team(call);
    });
    const answers = ["First answer", "Second answer"];
    let asked = 0;
    const run = await cliWithAsk(
      runtime,
      fx.root,
      async () => answers[asked++],
      "run",
      "Add a health endpoint and show it in the UI",
    );

    expect(run.code).toBe(ExitCode.Ok);
    expect(designTurns).toBe(3);
    expect(asked).toBe(2);
    expect(loadRun(fx.root, ID)?.clarifications.map((c) => [c.question, c.status])).toEqual([
      ["First question?", "answered"],
      ["Second question?", "answered"],
    ]);
  });

  test("run → approve → three repos, parallel tasks, ordered commits, provisional pointers, no push", async () => {
    let aiBranchAtDesign = "";
    const runtime = new ScriptedRuntime(
      factoryScript({
        changeId: ID,
        summary: "Add a health endpoint and show it in the UI",
        repos: ["backend", "frontend"],
        tasks: SUB_TASKS,
        delayMs: 150,
        testFiles: {
          backend: "internal/http/health_test.go",
          frontend: "src/components/HealthBadge.test.tsx",
        },
        onCall: (call) => {
          if (call.agent === "architect" && aiBranchAtDesign === "") {
            aiBranchAtDesign = spawnSync("git", ["branch", "--show-current"], { cwd: fx.root })
              .stdout.toString()
              .trim();
          }
        },
      }),
    );

    const run = await cliWith(
      runtime,
      fx.root,
      "run",
      "Add a health endpoint and show it in the UI",
    );
    expect(run.err).toBe("");
    expect(run.code).toBe(ExitCode.Ok);
    expect(run.out).toContain(`${ID}: awaiting approval`);
    expect(run.out).not.toContain("loomwright diff");
    // §7 step 1: the AI repo branched before design.
    expect(aiBranchAtDesign).toBe(`change/${ID}`);
    expect(loadRun(fx.root, ID)?.phase).toBe("awaiting-approval");
    const remotesBefore = await Promise.all(
      ["backend", "frontend", "deploy"].map((r) =>
        gitOut(fx.base, "ls-remote", join(fx.base, `remotes/${r}.git`)),
      ),
    );

    const approve = await cliWith(runtime, fx.root, "approve", ID);
    expect(approve.err).toBe("");
    expect(approve.out).toContain(`${ID}: done`);
    expect(approve.out).toContain(`next: \`loomwright land ${ID}\``);
    expect(approve.out.indexOf(`loomwright diff ${ID}`)).toBeGreaterThanOrEqual(0);
    expect(approve.out.indexOf(`loomwright diff ${ID}`)).toBeLessThan(
      approve.out.indexOf(`next: \`loomwright land ${ID}\``),
    );
    expect(approve.code).toBe(ExitCode.Ok);

    // 1.2, 1.3 (backend) and 2.1 (frontend) ran at the same time, within maxAgents (4).
    expect(runtime.maxByAgent.get("implementer")).toBe(3);
    expect(runtime.maxRunning).toBeLessThanOrEqual(4);

    // change/<id> in the AI repo and both touched submodules; deploy untouched.
    for (const repo of ["repos/backend", "repos/frontend"]) {
      expect(await gitOut(join(fx.root, repo), "branch", "--show-current")).toBe(`change/${ID}`);
    }
    expect(await gitOut(join(fx.root, "repos/deploy"), "branch", "--list", `change/${ID}`)).toBe(
      "",
    );
    const backendLog = (
      await gitOut(
        join(fx.root, "repos/backend"),
        "log",
        "--format=%s|%(trailers:key=Change-Id,valueonly,separator=)",
        `main..change/${ID}`,
      )
    ).split("\n");
    expect(backendLog).toContain(`feat: add the health handler|${ID}`);
    expect(backendLog).toContain(`test: ensure every scenario of backend has a test|${ID}`);

    // AI repo commit order: spec, provisional pointers, archive.
    expect((await gitOut(fx.root, "log", "--format=%s", "-3")).split("\n")).toEqual([
      `chore(spec): archive ${ID}`,
      `chore(submodules): bump for ${ID} [provisional]`,
      `docs(spec): ${ID}`,
    ]);
    expect(await gitOut(fx.root, "rev-parse", "HEAD:repos/backend")).toBe(
      await gitOut(join(fx.root, "repos/backend"), "rev-parse", `change/${ID}`),
    );
    expect(await gitOut(fx.root, "status", "--porcelain")).toBe("");

    // Archived spec, merged main spec, report, no worktrees left, lock released, nothing pushed.
    expect(readdirSync(join(fx.root, "openspec/changes/archive")).some((d) => d.endsWith(ID))).toBe(
      true,
    );
    expect(existsSync(join(fx.root, "openspec/specs/health/spec.md"))).toBe(true);
    const report = readFileSync(join(fx.root, ".factory/reports", `${ID}.md`), "utf8");
    expect(report).toContain(`loomwright repoint ${ID}`);
    expect(report).toContain("nothing was pushed");
    expect(existsSync(join(fx.root, ".factory/worktrees", ID))).toBe(false);
    const logDir = join(fx.root, ".factory/logs", ID);
    const log = readdirSync(logDir)
      .map((f) => readFileSync(join(logDir, f), "utf8"))
      .join("");
    expect(log).toContain('"kind":"gates","repo":"backend","mode":"full","passed":true');
    expect(readActive(fx.root)).toBeUndefined();
    // Acceptance (audit T): the contract gate ran and passed, the graph covers every merge,
    // and both code repos passed their full suites.
    const done = loadRun(fx.root, ID);
    expect(Object.keys(done?.contractResults ?? {}).length).toBeGreaterThan(0);
    expect(Object.values(done?.contractResults ?? {}).every((r) => r.passed)).toBe(true);
    expect(done?.mergeSeq).toBeGreaterThan(0);
    expect(done?.graphSeq).toBe(done?.mergeSeq);
    expect(done?.fullSuite).toMatchObject({
      backend: { passed: true },
      frontend: { passed: true },
    });
    const remotesAfter = await Promise.all(
      ["backend", "frontend", "deploy"].map((r) =>
        gitOut(fx.base, "ls-remote", join(fx.base, `remotes/${r}.git`)),
      ),
    );
    expect(remotesAfter).toEqual(remotesBefore);
    expect(runtime.closed).toBe(true);

    // The state survives until land, so resuming a done change points at the next step.
    const again = await cliWith(
      new ScriptedRuntime(() => ({ handoff: { task: "unused" } })),
      fx.root,
      "resume",
      ID,
    );
    expect(again.code).toBe(ExitCode.Ok);
    expect(again.out).toContain(`${ID} is already done`);
    expect(again.out).toContain(`next: \`loomwright land ${ID}\``);
    expect(again.out.indexOf(`loomwright diff ${ID}`)).toBeGreaterThanOrEqual(0);
    expect(again.out.indexOf(`loomwright diff ${ID}`)).toBeLessThan(
      again.out.indexOf(`next: \`loomwright land ${ID}\``),
    );
    // Bun's preload default is lost for later files in a multi-file run; this test runs ~6s.
  }, 120_000);
});
