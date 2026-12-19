import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ExitCode } from "@loomwright/core/exit-codes";
import { recordPending, writeClarifications } from "@loomwright/core/pipeline/clarify";
import { readActive } from "@loomwright/core/state/active";
import { type Clarification, loadRun, updateRun } from "@loomwright/core/state/run";
import { factoryScript } from "../../../test/fixtures/factory-script.ts";
import { ScriptedRuntime } from "../../../test/fixtures/scripted-runtime.ts";
import {
  createInitialisedSingleRepoFixture,
  type Fixture,
  fixtureGit,
} from "../../../test/fixtures/workspaces.ts";
import { cli, cliWith, cliWithAsk, gitOut } from "../../../test/helpers.ts";
import { ID, passAll, SINGLE_TASKS, singleRepoHelpers } from "./pipeline-shared.ts";

// These suites drive real git and OpenSpec; keep the repo-wide 60s default even when the
// preload from test/setup.ts is not applied (multi-file run without --timeout).
setDefaultTimeout(60_000);

describe("pipeline: single repo", () => {
  let fx: Fixture;
  beforeEach(async () => {
    fx = await createInitialisedSingleRepoFixture(["init"]);
  });
  afterEach(() => fx.cleanup());

  const { withGates } = singleRepoHelpers(() => fx);

  test("if branching fails after intake, resume branches first and the spec never lands on main", async () => {
    await withGates(passAll);
    writeFileSync(join(fx.root, "dirty.txt"), "x\n");
    await fixtureGit(fx.root, "add", "dirty.txt");
    const runtime = new ScriptedRuntime(
      factoryScript({ changeId: ID, summary: "Math helpers", repos: ["app"], tasks: SINGLE_TASKS }),
    );
    expect((await cliWith(runtime, fx.root, "run", "Add math helpers")).code).toBe(
      ExitCode.Precondition,
    );
    await fixtureGit(fx.root, "commit", "-q", "-m", "chore: dirty");
    expect((await cliWith(runtime, fx.root, "resume", ID)).code).toBe(ExitCode.Ok);
    expect(await gitOut(fx.root, "branch", "--show-current")).toBe(`change/${ID}`);
    expect((await cliWith(runtime, fx.root, "approve", ID, "--no-continue")).code).toBe(
      ExitCode.Ok,
    );
    expect(await gitOut(fx.root, "log", "-1", "--format=%s", "main")).toBe("chore: dirty");
    expect(await gitOut(fx.root, "log", "-1", "--format=%s", `change/${ID}`)).toBe(
      `docs(spec): ${ID}`,
    );
  });

  test("abort works outside implementation too, and resume then finishes the change", async () => {
    await withGates(passAll);
    let aborted = false;
    const runtime = new ScriptedRuntime(
      factoryScript({
        changeId: ID,
        summary: "Math helpers",
        repos: ["app"],
        tasks: SINGLE_TASKS,
        onCall: async (call) => {
          if (call.agent === "reviewer" && !aborted) {
            aborted = true;
            expect((await cli(fx.root, "abort", ID)).code).toBe(ExitCode.Ok);
          }
        },
      }),
    );
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    expect((await cliWith(runtime, fx.root, "approve", ID)).code).toBe(ExitCode.Paused);
    expect(loadRun(fx.root, ID)?.phase).toBe("aborted");
    expect(readActive(fx.root)).toBeUndefined();
    expect(await gitOut(fx.root, "log", "-1", "--format=%s", `change/${ID}`)).not.toContain(
      "archive",
    );

    const resume = await cliWith(runtime, fx.root, "resume", ID);
    expect(resume.code).toBe(ExitCode.Ok);
    expect(loadRun(fx.root, ID)).toMatchObject({ phase: "done", abortRequested: false });
  });

  test("a spec edit after approval stops a resumed change (audit P9)", async () => {
    await withGates({ ...passAll, lint: "! grep -rq BROKEN src" });
    let fixed = false;
    const runtime = new ScriptedRuntime(
      factoryScript({
        changeId: ID,
        summary: "Math helpers",
        repos: ["app"],
        tasks: SINGLE_TASKS,
        implement: (task) =>
          task.id === "1.1" && !fixed
            ? { edits: { [task.file]: "// BROKEN\n" }, handoff: { task: task.id } }
            : undefined,
      }),
    );
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    expect((await cliWith(runtime, fx.root, "approve", ID)).code).toBe(ExitCode.Paused);
    const proposal = join(fx.root, "openspec/changes", ID, "proposal.md");
    writeFileSync(proposal, `${readFileSync(proposal, "utf8")}\n- also delete the database\n`);
    await fixtureGit(fx.root, "commit", "-q", "-am", "docs: spec edit after approval");
    fixed = true;
    await cli(fx.root, "retry", ID, "--task", "1.1");
    const resume = await cliWith(runtime, fx.root, "resume", ID);
    expect(resume.code).toBe(ExitCode.Precondition);
    expect(resume.err).toContain("changed after approval");
    expect(resume.err).toContain("git checkout");
    expect(loadRun(fx.root, ID)?.phase).not.toBe("done");
    expect(loadRun(fx.root, ID)?.tasks.find((t) => t.id === "1.1")?.status).not.toBe("merged");
  });

  test("a review without a result pauses the change instead of passing (audit P13)", async () => {
    await withGates(passAll);
    const team = factoryScript({
      changeId: ID,
      summary: "Math helpers",
      repos: ["app"],
      tasks: SINGLE_TASKS,
    });
    let broken = true;
    const runtime = new ScriptedRuntime(async (call) =>
      call.agent === "reviewer" && broken ? { text: "I ran out of time." } : team(call),
    );
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    expect((await cliWith(runtime, fx.root, "approve", ID)).code).toBe(ExitCode.Paused);
    const paused = loadRun(fx.root, ID);
    expect(paused?.phase).toBe("paused");
    expect(paused?.pausedReason).toContain("review of app produced no result");
    expect(paused?.reviewed).not.toContain("app");
    expect(paused?.tasks.some((t) => t.id === "test-app")).toBe(false);

    broken = false;
    expect((await cliWith(runtime, fx.root, "resume", ID)).code).toBe(ExitCode.Ok);
    expect(loadRun(fx.root, ID)?.phase).toBe("done");
  });

  test("a failed dependency install pauses without spending budget and is retried (audit P12)", async () => {
    await withGates(passAll);
    writeFileSync(join(fx.root, "package-lock.json"), "{}\n");
    await fixtureGit(fx.root, "add", "package-lock.json");
    await fixtureGit(fx.root, "commit", "-q", "-m", "chore: lockfile");
    const bin = join(fx.root, "..", "fake-bin");
    mkdirSync(bin, { recursive: true });
    const flag = join(fx.root, "..", "registry-down");
    writeFileSync(flag, "");
    writeFileSync(
      join(bin, "npm"),
      `#!/bin/sh\nif [ -e '${flag}' ]; then echo 'ETIMEDOUT registry' >&2; exit 1; fi\nexit 0\n`,
    );
    chmodSync(join(bin, "npm"), 0o755);
    const path = process.env.PATH;
    process.env.PATH = `${bin}:${path}`;
    try {
      const runtime = new ScriptedRuntime(
        factoryScript({
          changeId: ID,
          summary: "Math helpers",
          repos: ["app"],
          tasks: SINGLE_TASKS,
        }),
      );
      await cliWith(runtime, fx.root, "run", "Add math helpers");
      expect((await cliWith(runtime, fx.root, "approve", ID)).code).toBe(ExitCode.Paused);
      const paused = loadRun(fx.root, ID);
      expect(paused?.pausedReason).toContain("dependency install failed");
      expect(paused?.tasks.map((t) => [t.id, t.status, t.failures])).toEqual([
        ["1.1", "pending", 0],
        ["1.2", "pending", 0],
      ]);
      rmSync(flag);
      // The kept worktrees install again on resume.
      expect((await cliWith(runtime, fx.root, "resume", ID)).code).toBe(ExitCode.Ok);
      expect(loadRun(fx.root, ID)?.phase).toBe("done");
    } finally {
      process.env.PATH = path;
    }
  });

  const pendingQuestion = "Which storage backend?";
  const pendingAt = "2026-01-01T00:00:00.000Z";
  const clarificationFiles = (): string[] => [
    join(fx.root, `openspec/changes/${ID}/questions.md`),
    join(fx.root, `.factory/clarifications/${ID}.md`),
  ];
  const seedStalePending = async (records: readonly Clarification[]): Promise<void> => {
    await updateRun(fx.root, ID, (d) => {
      d.phase = "design";
      d.clarifications = [...records];
    });
    writeClarifications({ root: fx.root, id: ID, specDir: fx.root, records });
  };
  const plainRuntime = () =>
    new ScriptedRuntime(
      factoryScript({ changeId: ID, summary: "Math helpers", repos: ["app"], tasks: SINGLE_TASKS }),
    );
  const runtimeAsking = (question: string) => {
    const base = factoryScript({
      changeId: ID,
      summary: "Math helpers",
      repos: ["app"],
      tasks: SINGLE_TASKS,
    });
    return new ScriptedRuntime(async (call) => {
      const step = await base(call);
      if (call.agent === "architect" && call.prompt.startsWith("Write the OpenSpec change")) {
        const run = loadRun(fx.root, ID);
        expect(run?.clarifications.find((r) => r.question === question)?.status).toBe("unanswered");
        expect(run?.clarifications.some((r) => r.status === "pending")).toBe(false);
        for (const file of clarificationFiles()) {
          const text = readFileSync(file, "utf8");
          expect(text).toContain("_(not answered yet)_");
          expect(text).not.toContain("_(awaiting answer)_");
        }
        return { ...step, handoff: { ...(step.handoff ?? {}), openQuestions: [question] } };
      }
      return step;
    });
  };

  test("Resume normalizes a stale pending record", async () => {
    await withGates(passAll);
    await cliWith(plainRuntime(), fx.root, "run", "Add math helpers");
    await seedStalePending(recordPending("design", [pendingQuestion], pendingAt));

    const resumed = await cliWith(plainRuntime(), fx.root, "resume", ID);

    expect(resumed.code).toBe(ExitCode.Ok);
    const run = loadRun(fx.root, ID);
    expect(run?.phase).toBe("awaiting-approval");
    expect(run?.clarifications).toEqual([
      { step: "design", question: pendingQuestion, status: "unanswered", at: pendingAt },
    ]);
    expect(run?.clarifications.some((r) => r.status === "pending")).toBe(false);
    for (const file of clarificationFiles()) {
      const text = readFileSync(file, "utf8");
      expect(text).toContain("_(not answered yet)_");
      expect(text).not.toContain("_(awaiting answer)_");
    }
  });

  test("A pending question is asked again on resume", async () => {
    await withGates(passAll);
    await cliWith(plainRuntime(), fx.root, "run", "Add math helpers");
    const earlier: Clarification = {
      step: "design",
      question: "Earlier?",
      status: "answered",
      answer: "Yes",
      at: pendingAt,
    };
    await seedStalePending([
      earlier,
      { step: "design", question: pendingQuestion, status: "pending", at: pendingAt },
    ]);

    const asked: string[] = [];
    const resumed = await cliWithAsk(
      runtimeAsking(pendingQuestion),
      fx.root,
      async (question) => {
        asked.push(question);
        return "Postgres";
      },
      "resume",
      ID,
    );

    expect(resumed.code).toBe(ExitCode.Ok);
    expect(asked).toEqual([pendingQuestion]);
    const run = loadRun(fx.root, ID);
    expect(run?.clarifications).toEqual([
      earlier,
      {
        step: "design",
        question: pendingQuestion,
        status: "answered",
        answer: "Postgres",
        at: expect.any(String),
      },
    ]);
    for (const file of clarificationFiles()) {
      expect(readFileSync(file, "utf8")).toContain("**Answer:** Postgres");
    }
  });

  test("close resumes after a crash, after or before the archive commit (audit P6)", async () => {
    await withGates(passAll);
    const runtime = new ScriptedRuntime(
      factoryScript({ changeId: ID, summary: "Math helpers", repos: ["app"], tasks: SINGLE_TASKS }),
    );
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    expect((await cliWith(runtime, fx.root, "approve", ID)).code).toBe(ExitCode.Ok);
    const archive = await gitOut(fx.root, "rev-parse", `change/${ID}`);

    // Crash after the archive commit, before the run was marked done.
    await updateRun(fx.root, ID, (d) => {
      d.phase = "closing";
    });
    const again = await cliWith(runtime, fx.root, "resume", ID);
    expect(again.err).toBe("");
    expect(again.code).toBe(ExitCode.Ok);
    expect(loadRun(fx.root, ID)?.phase).toBe("done");
    expect(await gitOut(fx.root, "rev-parse", `change/${ID}`)).toBe(archive);

    // Crash between `openspec archive` and its commit.
    await updateRun(fx.root, ID, (d) => {
      d.phase = "closing";
      delete d.archivedAs;
      delete d.archiveCommit;
    });
    await fixtureGit(fx.root, "reset", "-q", "--soft", "HEAD~1");
    const resumed = await cliWith(runtime, fx.root, "resume", ID);
    expect(resumed.code).toBe(ExitCode.Ok);
    expect(await gitOut(fx.root, "log", "-1", "--format=%s", `change/${ID}`)).toBe(
      `chore(spec): archive ${ID}`,
    );
    expect(await gitOut(fx.root, "status", "--porcelain")).toBe("");
    expect(readFileSync(join(fx.root, ".factory/reports", `${ID}.md`), "utf8")).toContain(
      "Archived as",
    );
  });
});
