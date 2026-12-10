import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, copyFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readEventLines } from "@loomwright/core/events/reader";
import { ExitCode } from "@loomwright/core/exit-codes";
import type { Finding } from "@loomwright/core/handoff/schema";
import { loadRun, updateRun } from "@loomwright/core/state/run";
import {
  ARTIFACT,
  ARTIFACT_TASKS,
  crossRepoConfig,
  TARBALL,
} from "../../../test/fixtures/cross-repo/index.ts";
import { factoryScript } from "../../../test/fixtures/factory-script.ts";
import {
  type ScriptCall,
  ScriptedRuntime,
  type ScriptStep,
} from "../../../test/fixtures/scripted-runtime.ts";
import {
  createInitialisedSubmoduleFixture,
  type Fixture,
  fixtureGit,
} from "../../../test/fixtures/workspaces.ts";
import { cliWith, gitOut } from "../../../test/helpers.ts";
import { configure, ID, SUB_TASKS } from "./pipeline-shared.ts";

// These suites drive real git and OpenSpec; keep the repo-wide 60s default even when the
// preload from test/setup.ts is not applied (multi-file run without --timeout).
setDefaultTimeout(60_000);

const BRANCH = `change/${ID}`;
const PASS = { format: "true", lint: "true", types: "true", test: "true", testAffected: "true" };

describe("cross-repo artifacts in the pipeline", () => {
  let fx: Fixture;
  let flag: string;
  beforeEach(async () => {
    fx = await createInitialisedSubmoduleFixture(["init"]);
    flag = join(fx.base, "build-ok");
  });
  afterEach(() => fx.cleanup());

  const repo = (name: string) => join(fx.root, "repos", name);
  const events = () =>
    readEventLines(fx.root, ID).lines.flatMap((line) => (line.event ? [line.event] : []));
  const attempts = (runtime: ScriptedRuntime, task: string) =>
    runtime.calls.filter((c) => c.prompt.startsWith(`Task ${task}:`)).length;

  /** Runs `run` with the scripted team; `extra` may answer a call before the team does. */
  async function start(
    seen: (task: string, dir: string) => void = () => {},
    extra?: (call: ScriptCall) => ScriptStep | undefined,
  ): Promise<ScriptedRuntime> {
    const team = factoryScript({
      changeId: ID,
      summary: "Vendor the backend pack into the UI",
      repos: ["backend", "frontend"],
      tasks: ARTIFACT_TASKS,
      implement: (task, call) => {
        seen(task.id, call.directory);
        return undefined;
      },
    });
    const runtime = new ScriptedRuntime((call) => extra?.(call) ?? team(call));
    expect((await cliWith(runtime, fx.root, "run", "Vendor the pack")).code).toBe(ExitCode.Ok);
    return runtime;
  }

  test("Consumer task sees the vendored tarball before it starts", async () => {
    await configure(fx.root, crossRepoConfig({ flag }));
    writeFileSync(flag, "");
    const present: Record<string, boolean> = {};
    const runtime = await start((task, dir) => {
      present[task] = existsSync(join(dir, TARBALL));
    });
    const approve = await cliWith(runtime, fx.root, "approve", ID);
    expect(approve.code).toBe(ExitCode.Ok);

    expect(present).toEqual({ "1.1": false, "2.1": true, "2.2": true });
    const log = await gitOut(repo("frontend"), "log", BRANCH, "--format=%B");
    expect(log).toContain(`Change-Id: ${ID}`);
    expect(log).toContain(`Artifact: ${ARTIFACT}`);
    const synced = events().flatMap((e) => (e.type === "artifact.synced" ? [e.data] : []));
    expect(synced).toHaveLength(1);
    expect(synced[0]).toMatchObject({
      name: ARTIFACT,
      provider: "backend",
      changed: true,
      consumers: [{ repo: "frontend", changed: true, paths: [TARBALL] }],
    });
    // The build ran at the provider head the event names.
    const built = await gitOut(repo("frontend"), "show", `${BRANCH}:${TARBALL}`);
    expect(synced[0]?.providerHead.startsWith(built)).toBe(true);
  });

  test("Pinned contract is copied byte for byte", async () => {
    await configure(fx.root, crossRepoConfig({ flag, pin: "contracts/openapi.yaml" }));
    const team = factoryScript({
      changeId: ID,
      summary: "Add a health endpoint and show it in the UI",
      repos: ["backend", "frontend"],
      tasks: SUB_TASKS,
    });
    const runtime = new ScriptedRuntime(team);
    await cliWith(runtime, fx.root, "run", "Add a health endpoint");
    expect((await cliWith(runtime, fx.root, "approve", ID)).code).toBe(ExitCode.Ok);

    const provider = await gitOut(repo("backend"), "show", `${BRANCH}:api/openapi.yaml`);
    const pinned = await gitOut(repo("frontend"), "show", `${BRANCH}:contracts/openapi.yaml`);
    expect(pinned).toBe(provider);
    expect(provider).toContain("version: 1.1.0");
  });

  describe("a failing build", () => {
    let runtime: ScriptedRuntime;
    let frontendBase: string;
    beforeEach(async () => {
      await configure(fx.root, crossRepoConfig({ flag }));
      frontendBase = await gitOut(repo("frontend"), "rev-parse", "HEAD");
      runtime = await start();
    });

    test("Failing build pauses the run without spending retry budget", async () => {
      const approve = await cliWith(runtime, fx.root, "approve", ID);
      expect(approve.code).toBe(ExitCode.Paused);

      const run = loadRun(fx.root, ID);
      expect(run?.phase).toBe("paused");
      expect(run?.pausedReason).toContain(`artifact ${ARTIFACT} failed`);
      expect(run?.pausedReason).toContain("exited with 3");
      expect(run?.tasks.map((t) => [t.id, t.status, t.failures])).toEqual([
        ["1.1", "merged", 0],
        ["2.1", "pending", 0],
        ["2.2", "pending", 0],
      ]);
      expect(attempts(runtime, "2.1")).toBe(0);
      expect(await gitOut(repo("frontend"), "rev-parse", BRANCH)).toBe(frontendBase);
      const failed = events().flatMap((e) => (e.type === "artifact.failed" ? [e.data] : []));
      // The merge-time failure pauses at once: no consumer task re-runs the slow build.
      expect(failed).toHaveLength(1);
      expect(failed[0]).toMatchObject({ name: ARTIFACT, provider: "backend", exitCode: 3 });
      expect(events().some((e) => e.type === "artifact.synced")).toBe(false);
    });

    test("Resume retries the failed step before the consumer task starts", async () => {
      await cliWith(runtime, fx.root, "approve", ID);
      writeFileSync(flag, "");
      const present: Record<string, boolean> = {};
      const resumed = new ScriptedRuntime(
        factoryScript({
          changeId: ID,
          summary: "Vendor the backend pack into the UI",
          repos: ["backend", "frontend"],
          tasks: ARTIFACT_TASKS,
          implement: (task, call) => {
            present[task.id] = existsSync(join(call.directory, TARBALL));
            return undefined;
          },
        }),
      );
      const resume = await cliWith(resumed, fx.root, "resume", ID);
      expect(resume.code).toBe(ExitCode.Ok);

      expect(present).toEqual({ "2.1": true, "2.2": true });
      const types = events()
        .map((e) => e.type)
        .filter((t) => t === "artifact.failed" || t === "artifact.synced");
      expect(types.at(-1)).toBe("artifact.synced");
      expect(types.indexOf("artifact.failed")).toBeLessThan(types.indexOf("artifact.synced"));
      expect(loadRun(fx.root, ID)?.tasks.every((t) => t.failures === 0)).toBe(true);
    });

    test("Stale consumer gate result is cleared when the re-sync commits to the consumer", async () => {
      await cliWith(runtime, fx.root, "approve", ID);
      await updateRun(fx.root, ID, (d) => {
        const t = d.tasks.find((x) => x.id === "2.2");
        if (t) t.gatesPassed = true;
      });
      writeFileSync(flag, "");
      let during: boolean | undefined;
      const resumed = new ScriptedRuntime(
        factoryScript({
          changeId: ID,
          summary: "Vendor the backend pack into the UI",
          repos: ["backend", "frontend"],
          tasks: ARTIFACT_TASKS,
          implement: (task) => {
            if (task.id === "2.1") {
              during = loadRun(fx.root, ID)?.tasks.find((x) => x.id === "2.2")?.gatesPassed;
            }
            return undefined;
          },
        }),
      );
      expect((await cliWith(resumed, fx.root, "resume", ID)).code).toBe(ExitCode.Ok);

      // Cleared by the re-sync, before 2.1 even ran.
      expect(during).toBe(false);
      const task = loadRun(fx.root, ID)?.tasks.find((x) => x.id === "2.2");
      expect(task?.status).toBe("merged");
      expect(task?.history?.some((h) => h.event === "artifact re-sync")).toBe(true);
      expect(attempts(resumed, "2.2")).toBe(1);
    });
  });

  test("Locked signer during an artifact sync after a merge pauses without failing the merged task", async () => {
    await configure(fx.root, crossRepoConfig({ flag }));
    writeFileSync(flag, "");
    const timeoutBefore = process.env.AI_FACTORY_COMMIT_TIMEOUT_MS;
    process.env.AI_FACTORY_COMMIT_TIMEOUT_MS = "1500";
    try {
      const runtime = await start();
      // Only the consumer repo signs, so the provider task commits and merges fine.
      const stub = join(fx.base, "gpg-hang");
      copyFileSync(join(import.meta.dir, "../../../test/fixtures/bin/gpg-hang"), stub);
      chmodSync(stub, 0o755);
      const frontend = repo("frontend");
      await fixtureGit(frontend, "config", "commit.gpgsign", "true");
      await fixtureGit(frontend, "config", "user.signingkey", "STUBKEY");
      await fixtureGit(frontend, "config", "gpg.program", stub);

      expect((await cliWith(runtime, fx.root, "approve", ID)).code).toBe(ExitCode.Paused);
      const run = loadRun(fx.root, ID);
      expect(run?.phase).toBe("paused");
      expect(run?.pausedReason).toContain("commit signing timed out");
      expect(run?.tasks.map((t) => [t.id, t.status, t.failures])).toEqual([
        ["1.1", "merged", 0],
        ["2.1", "pending", 0],
        ["2.2", "pending", 0],
      ]);
      expect(events().some((e) => e.type === "task.failed")).toBe(false);
    } finally {
      if (timeoutBefore === undefined) delete process.env.AI_FACTORY_COMMIT_TIMEOUT_MS;
      else process.env.AI_FACTORY_COMMIT_TIMEOUT_MS = timeoutBefore;
    }
  });

  test("Review fix in the provider refreshes the consumer", async () => {
    await configure(fx.root, crossRepoConfig({ flag }));
    writeFileSync(flag, "");
    const finding: Finding = {
      severity: "must",
      file: "health.go",
      line: 1,
      what: "The health handler has no comment.",
      problem: "The handler is undocumented.",
      fix: "Document it.",
      impact: "Readers guess.",
    };
    let reviewed = false;
    const runtime = await start(undefined, (call) => {
      if (call.agent === "reviewer" && call.spec.context.repo === "backend" && !reviewed) {
        reviewed = true;
        return { handoff: { task: "review:backend", findings: [finding] } };
      }
      if (call.agent === "implementer-backend" && call.prompt.startsWith("Task fix-backend-1-1:")) {
        return {
          edits: { "health.go": "package main\n// documented\n" },
          handoff: { task: "fix" },
        };
      }
      return undefined;
    });
    const approve = await cliWith(runtime, fx.root, "approve", ID);
    expect(approve.code).toBe(ExitCode.Ok);

    const run = loadRun(fx.root, ID);
    expect(run?.tasks.find((t) => t.id === "fix-backend-1-1")?.status).toBe("merged");
    const synced = events().flatMap((e) => (e.type === "artifact.synced" ? [e.data] : []));
    expect(synced).toHaveLength(2);
    const head = await gitOut(repo("backend"), "rev-parse", BRANCH);
    expect(synced[1]?.providerHead).toBe(head);
    expect(synced[1]?.providerHead).not.toBe(synced[0]?.providerHead);
    const commits = await gitOut(
      repo("frontend"),
      "log",
      BRANCH,
      "--format=%(trailers:key=Artifact)",
    );
    expect(commits.split("\n").filter((l) => l.includes(ARTIFACT))).toHaveLength(2);
  });

  test("Config without the section is unchanged", async () => {
    await configure(fx.root, (t) =>
      t.replace(
        '"overrides": {}',
        `"overrides": ${JSON.stringify({ backend: PASS, frontend: PASS })}`,
      ),
    );
    const team = factoryScript({
      changeId: ID,
      summary: "Add a health endpoint and show it in the UI",
      repos: ["backend", "frontend"],
      tasks: SUB_TASKS,
    });
    const runtime = new ScriptedRuntime(team);
    await cliWith(runtime, fx.root, "run", "Add a health endpoint");
    expect((await cliWith(runtime, fx.root, "approve", ID)).code).toBe(ExitCode.Ok);
    expect(events().some((e) => e.type.startsWith("artifact."))).toBe(false);
  });
});
