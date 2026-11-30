import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { isChangeSpecPath, isSpecPath } from "@loomwright/core/approval/approval";
import { loadConfig } from "@loomwright/core/config/load";
import { readCommands, writeCommand } from "@loomwright/core/events/inbox";
import { ExitCode } from "@loomwright/core/exit-codes";
import { open } from "@loomwright/core/factory";
import type { Finding } from "@loomwright/core/handoff/schema";
import { Pipeline } from "@loomwright/core/pipeline/context";
import { queueReword } from "@loomwright/core/pipeline/reword";
import { loadRun, updateRun } from "@loomwright/core/state/run";
import { factoryScript, type ScriptedTask } from "../../../test/fixtures/factory-script.ts";
import { ScriptedRuntime } from "../../../test/fixtures/scripted-runtime.ts";
import {
  BACKEND_FILES,
  createSingleRepoFixture,
  createSubmoduleFixture,
  type Fixture,
  fixtureGit,
} from "../../../test/fixtures/workspaces.ts";
import { cli, cliWith, gitOut } from "../../../test/helpers.ts";

// These suites drive real git and OpenSpec; keep the repo-wide 60s default even when the
// preload from test/setup.ts is not applied.
setDefaultTimeout(60_000);

const ID = "add-health";

const TASKS: ScriptedTask[] = [
  {
    id: "1.1",
    title: "Add a multiply helper",
    repo: "app",
    deps: [],
    touches: ["src/mul.ts"],
    file: "src/mul.ts",
    content: "export const mul = (a: number, b: number) => a * b;\n",
  },
];

const passAll = { format: "true", lint: "true", types: "true", test: "true", testAffected: "true" };
const SPEC = `openspec/changes/${ID}/specs/health/spec.md`;
const TASKS_MD = `openspec/changes/${ID}/tasks.md`;

const specFinding: Finding = {
  severity: "must",
  file: SPEC,
  line: 5,
  what: "The requirement says the body carries `status`.",
  problem: "The handler returns a bare 200 and the spec does not say what the body is.",
  fix: "State the response body explicitly.",
  impact: "Tests cannot agree on the response shape.",
};

async function configureGates(root: string): Promise<void> {
  const file = join(root, "factory.config.jsonc");
  const text = readFileSync(file, "utf8").replace(
    '"overrides": {}',
    `"overrides": ${JSON.stringify({ app: passAll })}`,
  );
  writeFileSync(file, text);
  await fixtureGit(root, "commit", "-q", "-am", "chore: configure the factory");
}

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

  const approval = () =>
    JSON.parse(readFileSync(join(fx.root, `.factory/approvals/${ID}.json`), "utf8")) as {
      hash: string;
      specCommit: string;
      history?: { hash: string; reason: string }[];
    };

  /** A team that reports one spec finding and (optionally) rewrites the spec. */
  const team = (reword?: (directory: string) => Record<string, string | null>) =>
    new ScriptedRuntime(
      factoryScript({
        changeId: ID,
        summary: "Math helpers",
        repos: ["app"],
        tasks: TASKS,
        findings: { app: [specFinding] },
        reword: (call) =>
          reword === undefined
            ? { handoff: { task: "reword" } }
            : {
                edits: reword(call.directory),
                handoff: { task: "reword" },
              },
      }),
    );

  /** A team with no review findings, for the reapprove paths. */
  const plainTeam = () =>
    new ScriptedRuntime(
      factoryScript({
        changeId: ID,
        summary: "Math helpers",
        repos: ["app"],
        tasks: TASKS,
      }),
    );

  const rewritten = (directory: string): Record<string, string> => ({
    [SPEC]: readFileSync(join(directory, SPEC), "utf8").replace(
      "returning 200 with status ok.",
      "returning 200 with a body that carries `status`.",
    ),
  });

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

  test("a blocked reword restores the spec and keeps the findings", async () => {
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
    const before = readFileSync(join(fx.root, SPEC), "utf8");
    const hash = approval().hash;

    const reword = await cliWith(runtime, fx.root, "reword", ID);
    expect(reword.code).toBe(ExitCode.Precondition);
    expect(reword.err).toContain("could not reword");
    expect(readFileSync(join(fx.root, SPEC), "utf8")).toBe(before);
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

  test("--finding applies one finding and reapprove can accept the rest", async () => {
    const runtime = new ScriptedRuntime(
      factoryScript({
        changeId: ID,
        summary: "Math helpers",
        repos: ["app"],
        tasks: TASKS,
        findings: {
          app: [specFinding, { ...specFinding, problem: "A second spec issue." }],
        },
        reword: (call) => ({ edits: rewritten(call.directory), handoff: { task: "reword" } }),
      }),
    );
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    expect((await cliWith(runtime, fx.root, "approve", ID)).code).toBe(ExitCode.Paused);

    const reword = await cliWith(runtime, fx.root, "reword", ID, "--finding", "1");
    expect(reword.err).toBe("");
    expect(reword.code).toBe(ExitCode.Ok);
    expect(loadRun(fx.root, ID)?.specFindings).toHaveLength(1);
    expect((await cliWith(runtime, fx.root, "resume", ID)).code).toBe(ExitCode.Paused);

    const re = await cliWith(runtime, fx.root, "reapprove", ID);
    expect(re.code).toBe(ExitCode.Ok);
    expect(re.out).toContain("cleared 1 spec finding");
    expect(loadRun(fx.root, ID)?.specFindings).toHaveLength(0);
    expect((await cliWith(runtime, fx.root, "resume", ID)).code).toBe(ExitCode.Ok);
    expect(loadRun(fx.root, ID)?.phase).toBe("done");
  });

  test("a nice spec finding is report-only: no task, no pause", async () => {
    const runtime = new ScriptedRuntime(
      factoryScript({
        changeId: ID,
        summary: "Math helpers",
        repos: ["app"],
        tasks: TASKS,
        findings: { app: [{ ...specFinding, severity: "nice" }] },
      }),
    );
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    expect((await cliWith(runtime, fx.root, "approve", ID)).code).toBe(ExitCode.Ok);
    const done = loadRun(fx.root, ID);
    expect(done?.phase).toBe("done");
    expect(done?.specFindings).toHaveLength(0);
    expect(done?.tasks.some((t) => t.kind === "review-fix")).toBe(false);
  });

  test("reapprove accepts a hand edit and keeps task progress", async () => {
    const runtime = plainTeam();
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    expect((await cliWith(runtime, fx.root, "approve", ID, "--no-continue")).code).toBe(
      ExitCode.Ok,
    );
    const proposal = join(fx.root, `openspec/changes/${ID}/proposal.md`);
    writeFileSync(proposal, `${readFileSync(proposal, "utf8")}\n- Also mention the dashboard.\n`);
    await fixtureGit(fx.root, "commit", "-q", "-am", "docs: manual spec edit");
    expect((await cliWith(runtime, fx.root, "resume", ID)).code).toBe(ExitCode.Precondition);

    const before = approval();
    const re = await cliWith(runtime, fx.root, "reapprove", ID);
    expect(re.err).toBe("");
    expect(re.code).toBe(ExitCode.Ok);
    expect(re.out).toContain(`re-approved ${ID}`);
    const after = approval();
    expect(after.hash).not.toBe(before.hash);
    expect(after.history?.[0]?.hash).toBe(before.hash);

    const done = await cliWith(runtime, fx.root, "resume", ID);
    expect(done.code).toBe(ExitCode.Ok);
    expect(loadRun(fx.root, ID)?.phase).toBe("done");
  });

  test("reapprove refuses a task-plan change", async () => {
    const runtime = plainTeam();
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    expect((await cliWith(runtime, fx.root, "approve", ID, "--no-continue")).code).toBe(
      ExitCode.Ok,
    );
    const tasksFile = join(fx.root, TASKS_MD);
    writeFileSync(
      tasksFile,
      `${readFileSync(tasksFile, "utf8")}\n- [ ] 1.9 Sneak in a task\n  - repo: app\n  - deps: none\n  - touches: src/sneak.ts\n`,
    );
    await fixtureGit(fx.root, "commit", "-q", "-am", "docs: add a task after approval");
    const re = await cliWith(runtime, fx.root, "reapprove", ID);
    expect(re.code).toBe(ExitCode.Precondition);
    expect(re.err).toContain("cannot change the task plan");
  });

  test("reapprove refuses a change that was never approved or is already closed", async () => {
    const runtime = plainTeam();
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    const early = await cliWith(runtime, fx.root, "reapprove", ID);
    expect(early.code).toBe(ExitCode.Precondition);
    expect(early.err).toContain("not approved yet");

    expect((await cliWith(runtime, fx.root, "approve", ID)).code).toBe(ExitCode.Ok);
    const closed = await cliWith(runtime, fx.root, "reapprove", ID);
    expect(closed.code).toBe(ExitCode.Precondition);
    expect(closed.err).toContain("is closed");
  });
});

describe("queued rewords while a driver is alive", () => {
  let fx: Fixture;
  beforeEach(async () => {
    fx = await createSingleRepoFixture();
    expect((await cli(fx.root, "init")).code).toBe(ExitCode.Ok);
    await configureGates(fx.root);
  });
  afterEach(() => fx.cleanup());

  const findings: Finding[] = [
    specFinding,
    { ...specFinding, problem: "A second spec issue." },
    { ...specFinding, problem: "A third spec issue." },
  ];

  /** An approved run paused on three spec findings, as a real driver would leave it. */
  const pausedWithFindings = async (): Promise<void> => {
    const runtime = new ScriptedRuntime(
      factoryScript({
        changeId: ID,
        summary: "Math helpers",
        repos: ["app"],
        tasks: TASKS,
        findings: { app: findings },
      }),
    );
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    expect((await cliWith(runtime, fx.root, "approve", ID)).code).toBe(ExitCode.Paused);
    expect(loadRun(fx.root, ID)?.specFindings).toHaveLength(3);
  };

  /** An approved run paused with the mode on and nothing left to reword. */
  const pausedWithoutFindings = async (): Promise<void> => {
    await pausedWithFindings();
    await updateRun(fx.root, ID, (d) => {
      d.specFindings = [];
      d.rewords = true;
    });
  };

  /** A runtime whose every session would fail: a queued reword must not open one. */
  const closedRuntime = (): ScriptedRuntime =>
    new ScriptedRuntime(() => {
      throw new Error("queueReword must not open an architect session");
    });

  const pipeline = (runtime: ScriptedRuntime): Pipeline =>
    new Pipeline(fx.root, loadConfig(fx.root).config, {
      runtime,
      out: () => {},
      signal: new AbortController().signal,
    });

  /** Another live process owns `.factory/active.lock`, as a running driver would. */
  const liveDriver = (changeId = ID) => {
    const driver = Bun.spawn(["sleep", "60"]);
    writeFileSync(
      join(fx.root, ".factory/active.lock"),
      JSON.stringify({ changeId, pid: driver.pid, host: hostname(), since: "now" }),
    );
    return driver;
  };

  const specText = (): string => readFileSync(join(fx.root, SPEC), "utf8");
  const approvalHash = (): string =>
    (
      JSON.parse(readFileSync(join(fx.root, `.factory/approvals/${ID}.json`), "utf8")) as {
        hash: string;
      }
    ).hash;

  test("a live driver accepts a queued reword", async () => {
    await pausedWithFindings();
    await updateRun(fx.root, ID, (d) => {
      d.rewords = true;
    });
    const beforeSpec = specText();
    const beforeHash = approvalHash();
    const runtime = closedRuntime();
    const driver = liveDriver();
    try {
      const queued = await queueReword(pipeline(runtime), ID, {
        prompt: "tighten the impact wording",
      });
      expect(queued).toEqual({ pid: driver.pid });

      const commands = readCommands(fx.root, ID);
      expect(commands).toHaveLength(1);
      expect(commands[0]?.command).toEqual({
        command: "reword",
        runId: ID,
        prompt: "tighten the impact wording",
      });
      expect(runtime.calls).toHaveLength(0);
      expect(specText()).toBe(beforeSpec);
      expect(approvalHash()).toBe(beforeHash);
    } finally {
      driver.kill();
      await driver.exited;
    }
  });

  test("a reword queued while implementing is applied before the pause on findings", async () => {
    // A code finding whose fix belongs to the spec: the fix task blocks and implementing pauses.
    const codeFinding: Finding = {
      ...specFinding,
      file: "app/src/health.ts",
      problem: "The handler cannot follow the spec's response body.",
    };
    const specFixed = (directory: string): Record<string, string> => ({
      [SPEC]: readFileSync(join(directory, SPEC), "utf8").replace(
        "returning 200 with status ok.",
        "returning 200 with a body that carries `status`.",
      ),
    });
    let queued = false;
    const team = factoryScript({
      changeId: ID,
      summary: "Math helpers",
      repos: ["app"],
      tasks: TASKS,
      findings: { app: [codeFinding] },
      reword: (call) => ({ edits: specFixed(call.directory), handoff: { task: "reword" } }),
    });
    // The fix task blocks because the real fix is in the spec: implementing then pauses on it.
    const runtime = new ScriptedRuntime(async (call) => {
      const fix = /^Task (fix-[^:]+):/.exec(call.prompt);
      if (fix === null) return team(call);
      if (!queued) {
        queued = true;
        writeCommand(fx.root, {
          command: "reword",
          runId: ID,
          prompt: "tighten the impact wording",
        });
      }
      return {
        handoff: {
          status: "blocked",
          task: fix[1] ?? "",
          openQuestions: [],
          risks: ["the openspec change must be reworded first"],
        },
      };
    });
    await cliWith(runtime, fx.root, "run", "Add math helpers", "--rewords");
    expect((await cliWith(runtime, fx.root, "approve", ID, "--no-continue")).code).toBe(
      ExitCode.Ok,
    );
    const beforeHash = approvalHash();

    const resumed = await cliWith(runtime, fx.root, "resume", ID);

    // Without consuming the queued reword after the step, the run would stop paused on the finding.
    expect(resumed.code).not.toBe(ExitCode.Paused);
    expect(queued).toBe(true);
    expect(readCommands(fx.root, ID)).toHaveLength(0);
    expect(loadRun(fx.root, ID)?.phase).not.toBe("paused");
    expect(approvalHash()).not.toBe(beforeHash);
  });

  test("finding selection is carried with the queued request", async () => {
    await pausedWithFindings();
    await updateRun(fx.root, ID, (d) => {
      d.rewords = true;
    });
    const driver = liveDriver();
    try {
      await queueReword(pipeline(closedRuntime()), ID, { finding: [1, 3] });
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

  test("another change still blocks the reword", async () => {
    await pausedWithFindings();
    await updateRun(fx.root, ID, (d) => {
      d.rewords = true;
    });
    const driver = liveDriver("other-change");
    try {
      await expect(
        queueReword(pipeline(closedRuntime()), ID, { prompt: "tighten the impact wording" }),
      ).rejects.toThrow(
        `other-change is the active change; finish or abort it before rewording ${ID}`,
      );
      expect(readCommands(fx.root, ID)).toHaveLength(0);
    } finally {
      driver.kill();
      await driver.exited;
    }
  });

  test("without the mode the live driver still blocks", async () => {
    await pausedWithFindings();
    const driver = liveDriver();
    try {
      await expect(
        queueReword(pipeline(closedRuntime()), ID, { prompt: "tighten the impact wording" }),
      ).rejects.toThrow(`is being driven by pid ${driver.pid}; stop it first`);
      expect(readCommands(fx.root, ID)).toHaveLength(0);
    } finally {
      driver.kill();
      await driver.exited;
    }
  });

  test("queueReword returns undefined when no driver is alive", async () => {
    await pausedWithFindings();
    await updateRun(fx.root, ID, (d) => {
      d.rewords = true;
    });
    const queued = await queueReword(pipeline(closedRuntime()), ID, {
      prompt: "tighten the impact wording",
    });
    expect(queued).toBeUndefined();
    expect(readCommands(fx.root, ID)).toHaveLength(0);
  });

  test("queueReword refuses an empty request when no findings are recorded", async () => {
    await pausedWithoutFindings();
    const driver = liveDriver();
    try {
      await expect(queueReword(pipeline(closedRuntime()), ID, {})).rejects.toThrow(
        `${ID} has no spec findings to reword`,
      );
      expect(readCommands(fx.root, ID)).toHaveLength(0);
    } finally {
      driver.kill();
      await driver.exited;
    }
  });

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

  test("a prompt alone still queues when no findings are recorded", async () => {
    await pausedWithoutFindings();
    const driver = liveDriver();
    try {
      const queued = await queueReword(pipeline(closedRuntime()), ID, {
        prompt: "tighten the proposal wording",
      });
      expect(queued).toEqual({ pid: driver.pid });
      const commands = readCommands(fx.root, ID);
      expect(commands).toHaveLength(1);
      expect(commands[0]?.command).toEqual({
        command: "reword",
        runId: ID,
        prompt: "tighten the proposal wording",
      });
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
