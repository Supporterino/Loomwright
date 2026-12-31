import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BenchConfig } from "@loomwright/core/bench/config";
import {
  type Cli,
  copyPayload,
  driveChange,
  forbiddenTouched,
  type PreparedWorkspace,
  runAccept,
  runGoldenTask,
  specHash,
} from "@loomwright/core/bench/runner";
import { type GoldenTask, loadTask } from "@loomwright/core/bench/tasks";
import { loadConfig } from "@loomwright/core/config/load";
import { ExitCode } from "@loomwright/core/exit-codes";
import type { Io } from "@loomwright/core/io";
import { readFactoryEnv } from "@loomwright/core/legacy-names";
import { sandboxEnabled, selectSandboxBackend } from "@loomwright/core/policy/sandbox";
import { newRun, saveRun } from "@loomwright/core/state/run";
import { factoryScript, type ScriptedTask } from "../../../test/fixtures/factory-script.ts";
import {
  type Script,
  ScriptedRuntime,
  USAGE_PER_TURN,
} from "../../../test/fixtures/scripted-runtime.ts";
import { fixtureGit, writeFiles } from "../../../test/fixtures/workspaces.ts";
import { runCli } from "../src/main.ts";

// Real git and OpenSpec back the pipeline tests; several seconds each.
setDefaultTimeout(60_000);

const NO_STRESS = readFactoryEnv(process.env, "STRESS") !== "1";
const MARKER = "BENCH-MARKER-7f3a";
const CHANGE = "add-x";

let tmp: string;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "bench-runner-"));
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

const config = BenchConfig.parse({
  schemaVersion: 1,
  models: {
    orchestrator: "x/bench-model",
    architect: "x/bench-model",
    reviewer: "x/bench-model",
    implementer: "x/bench-model",
    tester: "x/bench-model",
    explorer: "x/bench-model",
  },
  prices: { "x/bench-model": { input: 1, output: 1 } },
  estimate: { baseTokens: 1, tokensPerTask: 1, roleShare: { implementer: 1 }, outputRatio: 0.5 },
  suites: { smoke: ["tiny"] },
});

/** A tiny task in a temp bench dir; `over` merges into task.json. */
function makeTask(
  over: Record<string, unknown> = {},
  script?: string,
  forbidden?: string[],
): GoldenTask {
  const dir = join(tmp, "bench", "tasks", "tiny");
  writeFiles(dir, {
    "task.json": JSON.stringify({
      schemaVersion: 1,
      id: "tiny",
      fixture: "single-ts",
      request: "Add src/x.ts",
      difficulty: "easy",
      repos: ["app"],
      expectedTasks: 1,
      timeoutSeconds: 600,
      acceptTimeoutSeconds: 30,
      ...over,
    }),
    "accept/run.sh":
      script ?? "test -f src/x.ts && grep -q BENCH-MARKER-7f3a src/x.bench-accept.txt\n",
    "accept/files/src/x.bench-accept.txt.txt": `${MARKER}\n`,
    ...(forbidden === undefined ? {} : { "forbidden.json": JSON.stringify({ paths: forbidden }) }),
  });
  return loadTask(dir);
}

const tasks: ScriptedTask[] = [
  {
    id: "1.1",
    title: "Add x",
    repo: "app",
    deps: [],
    touches: ["src/**"],
    file: "src/x.ts",
    content: "export const x = 1;\n",
  },
];
const team = (over: Partial<Parameters<typeof factoryScript>[0]> = {}): Script =>
  factoryScript({ changeId: CHANGE, summary: "Add x", repos: ["app"], tasks, ...over });

interface Harness {
  readonly calls: string[][];
  readonly configs: string[];
  readonly errs: string[];
  readonly bases: string[];
  readonly run: (
    task: GoldenTask,
    extra?: {
      graceMs?: number;
      maxCost?: number;
      onBudgetPaused?: () => void;
      onWorkspace?: (base: string) => void;
    },
  ) => ReturnType<typeof runGoldenTask>;
}

function harness(runtime: ScriptedRuntime): Harness {
  const calls: string[][] = [];
  const configs: string[] = [];
  const errs: string[] = [];
  const bases: string[] = [];
  const cli: Cli = async (argv, io) => {
    calls.push([...argv]);
    if (argv[0] === "approve") {
      configs.push(readFileSync(join(io.cwd, "factory.config.jsonc"), "utf8"));
    }
    return runCli(argv, io);
  };
  const io: Io = { cwd: tmp, out: () => {}, err: (t) => errs.push(t), runtime: () => runtime };
  return {
    calls,
    configs,
    errs,
    bases,
    run: (task, extra = {}) =>
      runGoldenTask({
        task,
        repeat: 1,
        config,
        cli,
        io,
        install: false,
        tmpRoot: join(tmp, "tmp"),
        onWorkspace: (base) => {
          bases.push(base);
          extra.onWorkspace?.(base);
        },
        ...(extra.graceMs === undefined ? {} : { graceMs: extra.graceMs }),
        ...(extra.maxCost === undefined ? {} : { maxCost: extra.maxCost }),
        ...(extra.onBudgetPaused === undefined ? {} : { onBudgetPaused: extra.onBudgetPaused }),
      }),
  };
}

const tmpEmpty = (): boolean =>
  !existsSync(join(tmp, "tmp")) || readdirSync(join(tmp, "tmp")).length === 0;
const beforeRun = () => mkdirSync(join(tmp, "tmp"), { recursive: true });

describe("bench runner: pure helpers", () => {
  test("identical specs hash equally and a changed byte changes the hash", () => {
    const files = { "proposal.md": "a", "specs/x/spec.md": "b" };
    writeFiles(join(tmp, "one"), files);
    writeFiles(join(tmp, "two"), files);
    writeFiles(join(tmp, "three"), { ...files, "proposal.md": "c" });
    expect(specHash(join(tmp, "one"))).toMatch(/^[0-9a-f]{64}$/);
    expect(specHash(join(tmp, "one"))).toBe(specHash(join(tmp, "two")));
    expect(specHash(join(tmp, "one"))).not.toBe(specHash(join(tmp, "three")));
  });

  test("the payload is copied with .txt stripped", () => {
    const task = makeTask();
    const root = join(tmp, "ws");
    mkdirSync(root);
    expect(copyPayload(root, task.payload)).toEqual({
      copied: ["src/x.bench-accept.txt"],
      collision: null,
    });
    expect(readFileSync(join(root, "src/x.bench-accept.txt"), "utf8")).toBe(`${MARKER}\n`);
  });

  test("payload collides with a factory file: nothing is copied", () => {
    const task = makeTask();
    const root = join(tmp, "ws");
    writeFiles(root, { "src/x.bench-accept.txt": "mine" });
    expect(copyPayload(root, task.payload)).toEqual({
      copied: [],
      collision: "src/x.bench-accept.txt",
    });
    expect(readFileSync(join(root, "src/x.bench-accept.txt"), "utf8")).toBe("mine");
  });

  test("payload target behind a symlink out of the root is a collision and nothing is written", () => {
    const task = makeTask();
    const root = join(tmp, "ws");
    const outside = join(tmp, "outside");
    mkdirSync(outside, { recursive: true });
    mkdirSync(root, { recursive: true });
    symlinkSync(outside, join(root, "src"));
    const res = copyPayload(root, task.payload);
    expect(res.collision).toBe("src/x.bench-accept.txt");
    expect(readdirSync(outside)).toEqual([]);
  });

  // scenario: gates and bench accept scripts are wrapped by the selected backend
  test("scenario: gates and bench accept scripts are wrapped by the selected backend (accept cannot write outside root)", async () => {
    // test/setup.ts turns the sandbox off for the suite; this test needs it on.
    const saved = process.env.AI_FACTORY_SANDBOX;
    delete process.env.AI_FACTORY_SANDBOX;
    try {
      if (!sandboxEnabled("auto")) return; // no backend on this machine
      const root = join(tmp, "ws");
      mkdirSync(root, { recursive: true });
      const task = makeTask(
        {},
        `test "$AI_FACTORY_SANDBOX" = wrapped\necho x > "${join(tmp, "escaped.txt")}"\n`,
      );
      const res = await runAccept(root, task, "done", null);
      expect(res.passed).toBe(false);
      expect(existsSync(join(tmp, "escaped.txt"))).toBe(false);
    } finally {
      if (saved !== undefined) process.env.AI_FACTORY_SANDBOX = saved;
    }
  });

  test.skipIf(
    process.platform !== "linux" || selectSandboxBackend("bubblewrap").backend === undefined,
  )("scenario: bench accept scripts are wrapped by the selected bubblewrap backend", async () => {
    const saved = process.env.AI_FACTORY_SANDBOX;
    delete process.env.AI_FACTORY_SANDBOX;
    try {
      const root = join(tmp, "ws");
      mkdirSync(root, { recursive: true });
      const task = makeTask({}, 'test "$AI_FACTORY_SANDBOX" = wrapped\n');
      const res = await runAccept(root, task, "done", null, "bubblewrap");
      expect(res.passed).toBe(true);
    } finally {
      if (saved === undefined) delete process.env.AI_FACTORY_SANDBOX;
      else process.env.AI_FACTORY_SANDBOX = saved;
    }
  });

  test("scenario: bench accept already inside a profile is not wrapped again", async () => {
    const saved = {
      sandbox: process.env.AI_FACTORY_SANDBOX,
      network: process.env.AI_FACTORY_SANDBOX_NETWORK,
      image: process.env.AI_FACTORY_SANDBOX_IMAGE,
    };
    delete process.env.AI_FACTORY_SANDBOX_NETWORK;
    delete process.env.AI_FACTORY_SANDBOX_IMAGE;
    process.env.AI_FACTORY_SANDBOX = "wrapped";
    try {
      const root = join(tmp, "ws");
      mkdirSync(root, { recursive: true });
      for (const sandbox of ["auto", "bubblewrap", "docker", "podman"] as const) {
        const task = makeTask(
          {},
          'test "$AI_FACTORY_SANDBOX" = off && test "$AI_FACTORY_SANDBOX_NETWORK" = allow && test "$AI_FACTORY_SANDBOX_IMAGE" = loomwright/toolchains:latest\n',
        );
        const res = await runAccept(root, task, "done", null, sandbox);
        expect(res.passed, sandbox).toBe(true);
      }
    } finally {
      if (saved.sandbox === undefined) delete process.env.AI_FACTORY_SANDBOX;
      else process.env.AI_FACTORY_SANDBOX = saved.sandbox;
      if (saved.network === undefined) delete process.env.AI_FACTORY_SANDBOX_NETWORK;
      else process.env.AI_FACTORY_SANDBOX_NETWORK = saved.network;
      if (saved.image === undefined) delete process.env.AI_FACTORY_SANDBOX_IMAGE;
      else process.env.AI_FACTORY_SANDBOX_IMAGE = saved.image;
    }
  });

  test("scenario: a passing acceptance check (exit 0 with BENCH_* set and the output kept)", async () => {
    const task = makeTask(
      {},
      'echo "$BENCH_PHASE $BENCH_CHANGE_ID $BENCH_TASK_DIR"; echo err >&2\n',
    );
    const res = await runAccept(tmp, task, "done", "add-x");
    expect(res.passed).toBe(true);
    expect(res.output).toContain(`done add-x ${task.dir}`);
    expect(res.output).toContain("err");
  });

  test("container accept scripts forward BENCH_* through envPassthrough", async () => {
    const savedPath = process.env.PATH;
    const savedMarker = process.env.AI_FACTORY_SANDBOX;
    delete process.env.AI_FACTORY_SANDBOX;
    try {
      const bin = join(tmp, "bin");
      const record = join(tmp, "docker-args.txt");
      mkdirSync(bin, { recursive: true });
      const docker = join(bin, "docker");
      writeFileSync(
        docker,
        `#!/bin/sh\nfor arg in "$@"; do echo "$arg"; done > ${JSON.stringify(record)}\n`,
      );
      chmodSync(docker, 0o755);
      process.env.PATH = `${bin}:${savedPath ?? ""}`;
      const root = join(tmp, "ws");
      mkdirSync(root, { recursive: true });
      const res = await runAccept(root, makeTask(), "done", CHANGE, "docker");
      expect(res.passed).toBe(true);
      const args = readFileSync(record, "utf8")
        .split("\n")
        .filter((line) => line.length > 0);
      for (const name of ["BENCH_PHASE", "BENCH_CHANGE_ID", "BENCH_TASK_DIR"]) {
        expect(args[args.indexOf(name) - 1], name).toBe("-e");
      }
    } finally {
      if (savedPath === undefined) delete process.env.PATH;
      else process.env.PATH = savedPath;
      if (savedMarker === undefined) delete process.env.AI_FACTORY_SANDBOX;
      else process.env.AI_FACTORY_SANDBOX = savedMarker;
    }
  });

  test("accept script does not see provider keys", async () => {
    const saved = process.env.ANTHROPIC_API_KEY;
    process.env.ANTHROPIC_API_KEY = "sk-secret-bench";
    try {
      const task = makeTask({}, 'echo "key=[$ANTHROPIC_API_KEY] phase=$BENCH_PHASE"\n');
      const res = await runAccept(tmp, task, "done", null);
      expect(res.output).toContain("key=[] phase=done");
      expect(res.output).not.toContain("sk-secret-bench");
    } finally {
      if (saved === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = saved;
    }
  });

  test("scenario: a failing or slow acceptance check, failing (non-zero exit and only the last 4 KiB)", async () => {
    const task = makeTask({}, 'head -c 10000 /dev/zero | tr "\\0" a; echo END; exit 3\n');
    const res = await runAccept(tmp, task, "done", null);
    expect(res.passed).toBe(false);
    expect(Buffer.byteLength(res.output)).toBeLessThanOrEqual(4096);
    expect(res.output).toContain("END");
  });

  test("scenario: a failing or slow acceptance check, slow (the timeout fails it and says so)", async () => {
    const task = makeTask({ acceptTimeoutSeconds: 1 }, "sleep 10\n");
    const res = await runAccept(tmp, task, "done", null);
    expect(res.passed).toBe(false);
    expect(res.output).toContain("accept timed out");
  });

  test("a forbidden path is touched: recorded workspace-relative, none without globs", async () => {
    const root = join(tmp, "ai");
    writeFiles(root, { "README.md": "x" });
    await fixtureGit(root, "init", "-q", "-b", "main");
    await fixtureGit(root, "config", "user.email", "a@b.c");
    await fixtureGit(root, "config", "user.name", "n");
    await fixtureGit(root, "add", "-A");
    await fixtureGit(root, "commit", "-q", "-m", "base");
    const base = await fixtureGit(root, "rev-parse", "HEAD");
    await fixtureGit(root, "checkout", "-q", "-b", "change/add-x");
    writeFiles(root, {
      "src/sum.test.ts": "y",
      "src/ok.ts": "z",
      "openspec/changes/add-x/p.md": "q",
    });
    await fixtureGit(root, "add", "-A");
    await fixtureGit(root, "commit", "-q", "-m", "work");
    const state = {
      ...newRun("add-x", "req", "done"),
      branches: { ".": { branch: "change/add-x", base } },
    };
    const repos = [{ name: "ai", path: "." }];
    expect(await forbiddenTouched(root, state, repos, ["src/sum.test.ts", "openspec/**"])).toEqual([
      "src/sum.test.ts",
    ]);
    expect(await forbiddenTouched(root, state, repos, [])).toEqual([]);
    expect(await forbiddenTouched(root, undefined, repos, ["src/**"])).toEqual([]);
  });

  test("submodule paths are workspace-relative", async () => {
    const root = join(tmp, "ws");
    const sub = join(root, "repos/backend");
    writeFiles(sub, { "README.md": "x" });
    await fixtureGit(sub, "init", "-q", "-b", "main");
    await fixtureGit(sub, "config", "user.email", "a@b.c");
    await fixtureGit(sub, "config", "user.name", "n");
    await fixtureGit(sub, "add", "-A");
    await fixtureGit(sub, "commit", "-q", "-m", "base");
    const base = await fixtureGit(sub, "rev-parse", "HEAD");
    await fixtureGit(sub, "checkout", "-q", "-b", "change/add-x");
    writeFiles(sub, { "api/openapi.yaml": "y", "api/other.yaml": "z" });
    await fixtureGit(sub, "add", "-A");
    await fixtureGit(sub, "commit", "-q", "-m", "work");
    const state = {
      ...newRun("add-x", "req", "done"),
      branches: { backend: { branch: "change/add-x", base } },
    };
    const repos = [{ name: "backend", path: "repos/backend" }];
    expect(await forbiddenTouched(root, state, repos, ["repos/backend/api/openapi.yaml"])).toEqual([
      "repos/backend/api/openapi.yaml",
    ]);
  });
});

describe("bench runner: timeouts", () => {
  test("no timeout: a run slower than 1 ms is not aborted", async () => {
    const root = mkdtempSync(join(tmpdir(), "bench-notimeout-"));
    try {
      const io: Io = { out: () => {}, err: () => {}, cwd: root };
      // Only `root` and `io` are read by driveChange; the rest of the workspace is irrelevant here.
      const ws = { root, io } as unknown as PreparedWorkspace;
      const cli: Cli = async () => {
        await new Promise((r) => setTimeout(r, 50));
        return 0;
      };
      const outcome = await driveChange(ws, { request: "x", cli });
      expect(outcome.timedOut).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("a timeout during intake aborts the run's signal before the grace wait", async () => {
    const root = mkdtempSync(join(tmpdir(), "bench-intake-timeout-"));
    try {
      const controller = new AbortController();
      const io: Io = { out: () => {}, err: () => {}, cwd: root, signal: controller.signal };
      const ws = { root, io, abort: () => controller.abort() } as unknown as PreparedWorkspace;
      // Intake never creates a change, so only the signal can stop it.
      const cli: Cli = (_argv, runIo) =>
        new Promise((resolve) => {
          runIo.signal?.addEventListener("abort", () => resolve(1));
        });
      const outcome = await driveChange(ws, { request: "x", cli, timeoutMs: 20, graceMs: 2000 });
      expect(outcome.timedOut).toBe(true);
      expect(outcome.changeId).toBeNull();
      expect(controller.signal.aborted).toBe(true);
      expect(outcome.wallTimeSeconds).toBeLessThan(1);
      expect(outcome.stillActive).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("a budget pause is a normal run outcome with no error", async () => {
    const root = mkdtempSync(join(tmpdir(), "bench-budget-pause-"));
    try {
      const run = newRun(CHANGE, "x", "paused");
      run.pausedReason = "budget";
      saveRun(root, run);
      const io: Io = { out: () => {}, err: () => {}, cwd: root };
      const ws = { root, io } as unknown as PreparedWorkspace;
      const cli: Cli = async (argv) => (argv[0] === "run" ? ExitCode.Paused : ExitCode.Ok);
      const outcome = await driveChange(ws, { request: "x", cli });
      expect(outcome.error).toBeNull();
      expect(outcome.phase).toBe("paused");
      expect(outcome.budgetPaused).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("a run that ignores the abort is reported as still active after the grace wait", async () => {
    const root = mkdtempSync(join(tmpdir(), "bench-active-"));
    try {
      const io: Io = { out: () => {}, err: () => {}, cwd: root };
      const ws = { root, io } as unknown as PreparedWorkspace;
      const cli: Cli = () => new Promise<number>(() => {});
      const outcome = await driveChange(ws, { request: "x", cli, timeoutMs: 10, graceMs: 20 });
      expect(outcome.timedOut).toBe(true);
      expect(outcome.stillActive).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("a still-active run skips the payload and the acceptance check", async () => {
    beforeRun();
    const errs: string[] = [];
    let release: (code: number) => void = () => {};
    const cli: Cli = (argv, io) =>
      argv[0] === "run"
        ? new Promise<number>((resolve) => {
            release = resolve;
          })
        : runCli(argv, io);
    const io: Io = {
      cwd: tmp,
      out: () => {},
      err: (t) => errs.push(t),
      runtime: () => new ScriptedRuntime(team()),
    };
    let base = "";
    let stillActive = 0;
    const record = await runGoldenTask({
      task: makeTask({ timeoutSeconds: 1 }, "echo ran-accept\n"),
      repeat: 1,
      config,
      cli,
      io,
      install: false,
      tmpRoot: join(tmp, "tmp"),
      graceMs: 20,
      onWorkspace: (b) => {
        base = b;
      },
      onStillActive: () => {
        stillActive++;
      },
    });
    expect(base).not.toBe("");
    expect(record.timedOut).toBe(true);
    expect(record.acceptPassed).toBe(false);
    expect(record.acceptOutput).toContain("run still active after abort");
    expect(record.acceptOutput).not.toContain("ran-accept");
    // The caller is told to stop, and the folder stays until the old run has ended.
    expect(stillActive).toBe(1);
    expect(existsSync(base)).toBe(true);
    release(1);
    await new Promise((r) => setTimeout(r, 20));
    expect(existsSync(base)).toBe(false);
  });
});

describe("bench runner: throwaway workspaces", () => {
  test("the temp workspace is removed after a failure", async () => {
    beforeRun();
    const h = harness(
      new ScriptedRuntime(() => {
        throw new Error("boom");
      }),
    );
    const record = await h.run(makeTask());
    expect(h.bases).toHaveLength(1);
    expect(tmpEmpty()).toBe(true);
    expect(record.acceptPassed).toBe(false);
    expect(record.error).toContain("boom");
  });

  // Full scripted pipelines take about 8 s each: opt in with LOOMWRIGHT_STRESS=1 (ADR-0056).
  test.skipIf(NO_STRESS)(
    "the spec is approved and hashed, with the pinned models and no reword",
    async () => {
      beforeRun();
      const runtime = new ScriptedRuntime(team());
      const h = harness(runtime);
      const record = await h.run(makeTask());
      expect(tmpEmpty()).toBe(true);
      expect(h.calls.filter((c) => c[0] === "approve")).toEqual([["approve", CHANGE]]);
      expect(h.calls.some((c) => c[0] === "reword")).toBe(false);
      expect(h.configs[0]).toContain("x/bench-model");
      expect(record.specHash).toMatch(/^[0-9a-f]{64}$/);
      expect(record.changeId).toBe(CHANGE);
      expect(record.phase).toBe("done");
      expect(record.error).toBeNull();
      expect(record.acceptPassed).toBe(true);
    },
  );

  test.skipIf(NO_STRESS)("a forbidden path is touched: the run records it", async () => {
    beforeRun();
    const h = harness(new ScriptedRuntime(team()));
    const record = await h.run(makeTask({}, undefined, ["src/x.ts"]));
    expect(record.forbiddenTouched).toEqual(["src/x.ts"]);
    expect(tmpEmpty()).toBe(true);
  });

  test.skipIf(NO_STRESS)(
    "the factory never sees the payload: no prompt or workspace file has it before the run ends",
    async () => {
      beforeRun();
      const script = team();
      const present: boolean[] = [];
      const runtime = new ScriptedRuntime((call) => {
        // The payload would land at src/x.bench-accept.txt; it must not exist during the run.
        present.push(existsSync(join(call.spec.context.workspace, "src/x.bench-accept.txt")));
        return script(call);
      });
      const h = harness(runtime);
      const record = await h.run(makeTask());
      expect(runtime.calls.length).toBeGreaterThan(0);
      expect(present.length).toBe(runtime.calls.length);
      expect(present).not.toContain(true);
      expect(runtime.calls.some((c) => c.prompt.includes(MARKER))).toBe(false);
      // It is copied only for the acceptance check, which then finds it.
      expect(record.acceptPassed).toBe(true);
      expect(record.acceptOutput).toBe("");
    },
  );

  test.skipIf(NO_STRESS)(
    "a payload that collides with a factory file fails the acceptance without running it",
    async () => {
      beforeRun();
      const h = harness(
        new ScriptedRuntime(
          team({
            implement: (task) => ({
              edits: { [task.file]: task.content, "src/x.bench-accept.txt": "taken" },
              handoff: { task: task.id },
            }),
          }),
        ),
      );
      const record = await h.run(makeTask({}, "echo ran-accept\n"));
      expect(record.acceptPassed).toBe(false);
      expect(record.acceptOutput).toContain("src/x.bench-accept.txt");
      expect(record.acceptOutput).not.toContain("ran-accept");
    },
  );

  // The tests below reach approval with a real design phase, then fail the implementer: the
  // same observable behaviour as the stress runs above, in a few seconds instead of eight.
  const failAfterApproval =
    (inner: Script): Script =>
    (call) => {
      if (call.agent.startsWith("implementer")) throw new Error("boom");
      return inner(call);
    };

  test("scenario: the spec is approved and hashed (implementer fails afterwards)", async () => {
    beforeRun();
    const h = harness(new ScriptedRuntime(failAfterApproval(team())));
    const record = await h.run(makeTask());
    expect(h.calls.filter((c) => c[0] === "approve")).toEqual([["approve", CHANGE]]);
    expect(h.calls.some((c) => c[0] === "reword")).toBe(false);
    expect(h.configs[0]).toContain("x/bench-model");
    expect(record.specHash).toMatch(/^[0-9a-f]{64}$/);
    expect(record.changeId).toBe(CHANGE);
    expect(tmpEmpty()).toBe(true);
  });

  test("scenario: the factory never sees the payload (implementer fails afterwards)", async () => {
    beforeRun();
    const script = failAfterApproval(team());
    const present: boolean[] = [];
    const runtime = new ScriptedRuntime((call) => {
      // The payload would land at src/x.bench-accept.txt; it must not exist during the run.
      present.push(existsSync(join(call.spec.context.workspace, "src/x.bench-accept.txt")));
      return script(call);
    });
    const h = harness(runtime);
    const record = await h.run(makeTask({}, "grep -q BENCH-MARKER-7f3a src/x.bench-accept.txt\n"));
    expect(runtime.calls.length).toBeGreaterThan(1);
    expect(present.length).toBe(runtime.calls.length);
    expect(present).not.toContain(true);
    expect(runtime.calls.some((c) => c.prompt.includes(MARKER))).toBe(false);
    // It is copied only for the acceptance check, which then finds it.
    expect(record.acceptPassed).toBe(true);
  });

  test("scenario: a payload collides with a factory file (fixture file)", async () => {
    beforeRun();
    const base = makeTask({}, "echo ran-accept\n");
    // package.json is part of the single-ts fixture, so the payload target already exists.
    writeFiles(base.dir, { "accept/files/package.json.txt": "taken" });
    const h = harness(
      new ScriptedRuntime(() => {
        throw new Error("boom");
      }),
    );
    const record = await h.run(loadTask(base.dir));
    expect(record.acceptPassed).toBe(false);
    expect(record.acceptOutput).toContain("package.json");
    expect(record.acceptOutput).not.toContain("ran-accept");
  });

  test("maxCost enables shared budget enforcement in the throwaway workspace and stops on a budget pause", async () => {
    beforeRun();
    const base = team();
    const script: Script = (call) =>
      call.agent === "explorer"
        ? {
            activity: {
              kind: "step-done",
              usage: { ...USAGE_PER_TURN, cost: 0.02 },
            },
            handoff: { task: "explore", decisions: ["entry point: src/x.ts"] },
          }
        : base(call);
    let tokens: ReturnType<typeof loadConfig>["config"]["tokens"] | undefined;
    let budgetPaused = 0;
    const h = harness(new ScriptedRuntime(script));
    const record = await h.run(makeTask({ expect: "paused" }, 'test "$BENCH_PHASE" = paused\n'), {
      maxCost: 0.01,
      onWorkspace: (dir) => {
        tokens = loadConfig(join(dir, "app")).config.tokens;
      },
      onBudgetPaused: () => {
        budgetPaused++;
      },
    });
    expect(tokens?.mode).toBe("enforce");
    expect(tokens?.budgets.change?.maxCost).toBe(0.01);
    expect(tokens?.prices["x/bench-model"]).toEqual({ input: 1, output: 1 });
    expect(budgetPaused).toBe(1);
    expect(record.phase).toBe("paused");
    expect(record.error).toBeNull();
    expect(record.costUsd).toBeCloseTo(0.02, 10);
    expect(record.costSource).toBe("reported");
    expect(tmpEmpty()).toBe(true);
  });

  test("the throwaway workspace carries the bench prices for shared accounting", async () => {
    beforeRun();
    let tokens: ReturnType<typeof loadConfig>["config"]["tokens"] | undefined;
    const h = harness(
      new ScriptedRuntime(() => {
        throw new Error("boom");
      }),
    );
    await h.run(makeTask(), {
      onWorkspace: (dir) => {
        tokens = loadConfig(join(dir, "app")).config.tokens;
      },
    });
    expect(tokens?.mode).toBe("report");
    expect(tokens?.prices["x/bench-model"]).toEqual({ input: 1, output: 1 });
    expect(tmpEmpty()).toBe(true);
  });

  test("scenario: a run paused before approval (paused during design is not approved and has no spec hash)", async () => {
    beforeRun();
    const base = team();
    const h = harness(
      new ScriptedRuntime((call) =>
        call.agent === "architect" && call.prompt.startsWith("Write the OpenSpec change")
          ? { handoff: { status: "blocked", openQuestions: ["which one?"] } }
          : base(call),
      ),
    );
    const record = await h.run(makeTask({ expect: "paused" }, 'test "$BENCH_PHASE" = paused\n'));
    expect(h.calls.some((c) => c[0] === "approve")).toBe(false);
    expect(record.specHash).toBeNull();
    expect(record.phase).toBe("paused");
    expect(record.acceptPassed).toBe(true);
    expect(tmpEmpty()).toBe(true);
  });

  test("a run times out: aborted, recorded, and the workspace is removed", async () => {
    beforeRun();
    // One session (the intake) outlasts the 1 s timeout, so the deadline passes mid-step. A
    // slow implementer instead would race the design phase against the deadline.
    const base = team();
    const h = harness(
      new ScriptedRuntime(async (call) =>
        call.agent === "orchestrator" ? { ...(await base(call)), delayMs: 3000 } : base(call),
      ),
    );
    const record = await h.run(makeTask({ timeoutSeconds: 1 }), { graceMs: 20_000 });
    expect(record.timedOut).toBe(true);
    expect(h.calls.some((c) => c[0] === "abort") || record.changeId === null).toBe(true);
    expect(tmpEmpty()).toBe(true);
  });
});
