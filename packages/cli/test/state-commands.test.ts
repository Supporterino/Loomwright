import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  appendFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { eventLogPath } from "@loomwright/core/events/jsonl";
import { RunEvent } from "@loomwright/core/events/protocol";
import { ExitCode } from "@loomwright/core/exit-codes";
import { open } from "@loomwright/core/factory";
import { FORGE_STATE_VERSION, type ForgeState, saveForgeState } from "@loomwright/core/forge/state";
import { claimActive, enqueue, readActive, readQueue } from "@loomwright/core/state/active";
import { loadRun, newRun, runFile, saveRun, TaskState } from "@loomwright/core/state/run";
import { FACTORY_VERSION } from "@loomwright/core/version";
import {
  createInitialisedSingleRepoFixture,
  createSingleRepoFixture,
  type Fixture,
} from "../../../test/fixtures/workspaces.ts";
import { cli } from "../../../test/helpers.ts";
import { runCli } from "../src/main.ts";

const ISO = "2026-11-17T10:00:00.000Z";

async function waitFor(predicate: () => boolean, ms = 20_000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > ms) throw new Error("timed out waiting for output");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function saveStatusForge(root: string, change = "add-x"): void {
  const state: ForgeState = {
    version: FORGE_STATE_VERSION,
    change,
    provider: "github",
    repos: {
      server: {
        remote: "origin",
        branch: `change/${change}`,
        base: "main",
        number: 12,
        url: "https://github.com/o/server/pull/12",
        state: "open",
        draft: true,
      },
      web: {
        remote: "origin",
        branch: `change/${change}`,
        base: "main",
        number: 3,
        url: "https://github.com/o/web/pull/3",
        state: "merged",
        draft: false,
      },
    },
  };
  saveForgeState(root, state);
}

function heartbeat(seq: number): string {
  return JSON.stringify(
    RunEvent.parse({
      v: 1,
      runId: "add-x",
      seq,
      ts: ISO,
      type: "heartbeat",
      data: { text: "beat" },
    }),
  );
}

/** Bytes, mtime and siblings of a run's event log, to prove a reader never writes it. */
function snapshotLog(root: string): { text: string; mtimeMs: number; files: string[] } {
  const path = eventLogPath(root, "add-x");
  return {
    text: readFileSync(path, "utf8"),
    mtimeMs: statSync(path).mtimeMs,
    files: readdirSync(dirname(path)).sort(),
  };
}

describe("status, retry and abort", () => {
  let fx: Fixture;
  beforeEach(async () => {
    fx = await createInitialisedSingleRepoFixture(["init", "--no-graph"]);
    const run = newRun("add-x", "Add a health endpoint", "paused");
    run.pausedReason = "failed: 1.1; cancelled: 1.2";
    run.branches = { ".": { branch: "change/add-x", base: "0123456789abcdef" } };
    const t = (id: string, status: TaskState["status"], extra: Partial<TaskState> = {}) =>
      TaskState.parse({
        id,
        title: `Task ${id}`,
        repo: "app",
        deps: [],
        touches: ["src/**"],
        status,
        ...extra,
      });
    run.tasks = [
      t("1.1", "failed", {
        failures: 4,
        lastError: "lint; retry budget (3) exhausted",
        lastGateOutput: "src/sum.ts:1 error",
      }),
      t("1.2", "cancelled", { deps: ["1.1"] }),
      t("1.3", "merged", { commit: "abcdef0123456789" }),
    ];
    saveRun(fx.root, run);
    saveRun(fx.root, newRun("next-thing", "later", "queued"));
    await claimActive(fx.root, "add-x");
    await enqueue(fx.root, "next-thing");
  });
  afterEach(() => fx.cleanup());

  test("status shows the active change, the queue and the task DAG", async () => {
    const run = await cli(fx.root, "status", "add-x");
    expect(run.code).toBe(ExitCode.Ok);
    expect(run.out.split("\n")).toEqual([
      `change add-x — paused (active, driven by pid ${process.pid}; factory ${FACTORY_VERSION})`,
      "  paused: failed: 1.1; cancelled: 1.2",
      "  branches: . change/add-x @0123456789ab",
      "  tasks: 1/3 merged (merge seq 0)",
      "    ✗ 1.1 app Task 1.1 — failed: lint; retry budget (3) exhausted",
      "        src/sum.ts:1 error",
      "    ⊘ 1.2 app Task 1.2 — cancelled (a dependency failed)",
      "    ✓ 1.3 app Task 1.3 — merged abcdef012345",
    ]);
    const all = await cli(fx.root, "status", "--json");
    const json = JSON.parse(all.out) as {
      active: { changeId: string };
      queue: string[];
      runs: { id: string }[];
    };
    expect(json.active.changeId).toBe("add-x");
    expect(json.queue).toEqual(["next-thing"]);
    expect(json.runs.map((r) => r.id).sort()).toEqual(["add-x", "next-thing"]);
  });

  test("status reports the pending question", async () => {
    const run = loadRun(fx.root, "add-x");
    if (run === undefined) throw new Error("the seeded run is missing");
    run.clarifications = [
      { step: "design", question: "Which repo?", status: "pending", at: ISO },
      { step: "design", question: "Which branch?", status: "pending", at: ISO },
    ];
    saveRun(fx.root, run);
    const text = await cli(fx.root, "status", "add-x");
    expect(text.code).toBe(ExitCode.Ok);
    const awaiting = text.out.split("\n").find((line) => line.includes("awaiting answer"));
    expect(awaiting).toBeDefined();
    const awaitingLine = awaiting ?? "";
    expect(awaitingLine).toContain("design");
    expect(awaitingLine).toContain("2 questions");
    expect(awaitingLine).toContain("loomwright tui (Q)");
    const json = JSON.parse((await cli(fx.root, "status", "add-x", "--json")).out) as {
      runs: { id: string; clarifications: { step: string; status: string }[] }[];
    };
    const documented = json.runs.find((r) => r.id === "add-x");
    expect(documented?.clarifications).toMatchObject([
      { step: "design", question: "Which repo?", status: "pending" },
      { step: "design", question: "Which branch?", status: "pending" },
    ]);
  });

  test("status shows no awaiting line after settling", async () => {
    const run = loadRun(fx.root, "add-x");
    if (run === undefined) throw new Error("the seeded run is missing");
    run.clarifications = [
      { step: "intake", question: "Any auth?", status: "answered", answer: "No", at: ISO },
      { step: "design", question: "Which repo?", status: "skipped", at: ISO },
      { step: "design", question: "Which branch?", status: "unanswered", at: ISO },
    ];
    saveRun(fx.root, run);
    const text = await cli(fx.root, "status", "add-x");
    expect(text.code).toBe(ExitCode.Ok);
    expect(text.out).not.toContain("awaiting answer");
    expect(text.out).not.toContain("loomwright tui (Q)");
  });

  test("events prints the pending question line", async () => {
    const log = eventLogPath(fx.root, "add-x");
    mkdirSync(dirname(log), { recursive: true });
    const line = JSON.stringify(
      RunEvent.parse({
        v: 1,
        runId: "add-x",
        seq: 1,
        ts: ISO,
        type: "question.raised",
        data: { step: "design", question: "Which repo?", status: "pending" },
      }),
    );
    writeFileSync(log, `${line}\n`);
    const result = await cli(fx.root, "events", "add-x");
    expect(result.code).toBe(ExitCode.Ok);
    expect(result.out).toContain(line);
    expect(result.out).toContain('"status":"pending"');
  });

  test("status --json deep-equals the document Factory.status() returns", async () => {
    const factory = await open(fx.root);
    const all = JSON.parse((await cli(fx.root, "status", "--json")).out) as unknown;
    expect(all).toEqual(await factory.status());
    const one = JSON.parse((await cli(fx.root, "status", "add-x", "--json")).out) as {
      workspaceUsage?: unknown;
    };
    expect(one).toEqual(await factory.status("add-x"));
    expect("workspaceUsage" in one).toBe(false);
    expect((await cli(fx.root, "status", "nope", "--json")).code).toBe(ExitCode.Precondition);
  });

  test("Status text lists the PRs", async () => {
    saveStatusForge(fx.root);
    const result = await cli(fx.root, "status", "add-x");
    expect(result.code).toBe(ExitCode.Ok);
    expect(result.out).toContain("  pr: server #12 open https://github.com/o/server/pull/12");
    expect(result.out).toContain("  pr: web #3 merged https://github.com/o/web/pull/3");
    expect(result.out).toContain("#12");
    expect(result.out).toContain("open");
    const all = await cli(fx.root, "status");
    expect(all.code).toBe(ExitCode.Ok);
    expect(all.out).toContain("  pr: server #12 open https://github.com/o/server/pull/12");
  });

  test("Status text lists a landed change's PRs", async () => {
    saveStatusForge(fx.root);
    rmSync(runFile(fx.root, "add-x"));
    const all = await cli(fx.root, "status");
    expect(all.code).toBe(ExitCode.Ok);
    expect(all.out).toContain("published add-x");
    expect(all.out).toContain("  pr: server #12 open https://github.com/o/server/pull/12");
    expect(all.out).toContain("  pr: web #3 merged https://github.com/o/web/pull/3");
    expect(all.out).toContain("#12");
    expect(all.out).toContain("open");
    const one = await cli(fx.root, "status", "add-x");
    expect(one.code).toBe(ExitCode.Ok);
    expect(one.out).toContain("published add-x");
    expect(one.out).toContain("  pr: server #12 open https://github.com/o/server/pull/12");
    expect(one.out).toContain("  pr: web #3 merged https://github.com/o/web/pull/3");
  });

  test("Status JSON stays compatible", async () => {
    saveStatusForge(fx.root);
    const result = await cli(fx.root, "status", "--json");
    expect(result.code).toBe(ExitCode.Ok);
    const json = JSON.parse(result.out) as {
      runs: {
        id: string;
        forge?: {
          provider: string;
          repos: { repo: string; number: number; state: string; url: string }[];
        };
      }[];
    };
    expect(Object.keys(json)).toEqual([
      "active",
      "driverAlive",
      "queue",
      "workspaceUsage",
      "runs",
      "corrupt",
    ]);
    const entry = json.runs.find((run) => run.id === "add-x");
    expect(entry?.forge).toEqual({
      provider: "github",
      repos: [
        { repo: "server", number: 12, state: "open", url: "https://github.com/o/server/pull/12" },
        { repo: "web", number: 3, state: "merged", url: "https://github.com/o/web/pull/3" },
      ],
    });
    const other = json.runs.find((run) => run.id === "next-thing");
    expect(other?.forge).toBeUndefined();

    saveStatusForge(fx.root, "landed");
    const withPublished = JSON.parse((await cli(fx.root, "status", "--json")).out) as {
      runs: { id: string; forge?: unknown }[];
      published?: { id: string }[];
    };
    expect(Object.keys(withPublished)).toEqual([
      "active",
      "driverAlive",
      "queue",
      "workspaceUsage",
      "runs",
      "corrupt",
      "published",
    ]);
    expect(withPublished.runs.find((run) => run.id === "add-x")?.forge).toBeDefined();
    expect(withPublished.published?.map((entry) => entry.id)).toEqual(["landed"]);
  });

  test("Status JSON lists forge state without a run record", async () => {
    saveStatusForge(fx.root, "landed");
    const result = await cli(fx.root, "status", "--json");
    expect(result.code).toBe(ExitCode.Ok);
    const json = JSON.parse(result.out) as {
      runs: { id: string }[];
      published?: {
        id: string;
        provider: string;
        repos: { repo: string; number: number; state: string; url: string }[];
      }[];
    };
    expect(Object.keys(json)).toEqual([
      "active",
      "driverAlive",
      "queue",
      "workspaceUsage",
      "runs",
      "corrupt",
      "published",
    ]);
    expect(json.runs.some((run) => run.id === "landed")).toBe(false);
    expect(json.published).toEqual([
      {
        id: "landed",
        provider: "github",
        repos: [
          { repo: "server", number: 12, state: "open", url: "https://github.com/o/server/pull/12" },
          { repo: "web", number: 3, state: "merged", url: "https://github.com/o/web/pull/3" },
        ],
      },
    ]);
  });

  test("Status works offline", async () => {
    saveStatusForge(fx.root);
    const originalFetch = Reflect.get(globalThis, "fetch");
    Reflect.set(globalThis, "fetch", () => {
      throw new Error("status must not call the network");
    });
    try {
      const text = await cli(fx.root, "status", "add-x");
      expect(text.code).toBe(ExitCode.Ok);
      expect(text.out).toContain("server #12 open");
      const json = await cli(fx.root, "status", "add-x", "--json");
      expect(json.code).toBe(ExitCode.Ok);
      expect(json.out).toContain("https://github.com/o/server/pull/12");
    } finally {
      Reflect.set(globalThis, "fetch", originalFetch);
    }
  });

  test("status without forge state has no forge field or PR lines", async () => {
    const text = await cli(fx.root, "status", "add-x");
    expect(text.code).toBe(ExitCode.Ok);
    expect(text.out).not.toContain("pr:");
    const json = JSON.parse((await cli(fx.root, "status", "--json")).out) as {
      runs: { id: string }[];
    };
    for (const run of json.runs) expect("forge" in run).toBe(false);
  });

  test("a corrupt forge state leaves status readable", async () => {
    const forgeDir = join(fx.root, ".factory", "forge");
    mkdirSync(forgeDir, { recursive: true });
    writeFileSync(join(forgeDir, "add-x.json"), "{not json");
    const text = await cli(fx.root, "status", "add-x");
    expect(text.code).toBe(ExitCode.Ok);
    expect(text.out).toContain("change add-x — paused");
    expect(text.out).not.toContain("pr:");
    expect(text.out).toContain("forge add-x — unreadable: .factory/forge/add-x.json is corrupt");
    expect(text.out).toContain("fix or delete .factory/forge/<id>.json");
    const all = await cli(fx.root, "status");
    expect(all.code).toBe(ExitCode.Ok);
    expect(all.out).toContain("forge add-x — unreadable: .factory/forge/add-x.json is corrupt");
    const json = JSON.parse((await cli(fx.root, "status", "add-x", "--json")).out) as {
      runs: { id: string; forge?: unknown }[];
      corrupt: { id?: string; file?: string; error: string }[];
    };
    expect(json.runs[0]?.forge).toBeUndefined();
    expect(json.corrupt.some((entry) => entry.id === "add-x")).toBe(true);
  });

  test("an unreadable or unknown-version forge file is reported as corrupt state", async () => {
    const forgeDir = join(fx.root, ".factory", "forge");
    mkdirSync(forgeDir, { recursive: true });
    writeFileSync(join(forgeDir, "add-x.json"), JSON.stringify({ version: 999 }));
    const text = await cli(fx.root, "status", "add-x");
    expect(text.code).toBe(ExitCode.Ok);
    expect(text.out).toContain(
      "forge add-x — unreadable: .factory/forge/add-x.json is corrupt (unsupported version 999",
    );
    expect(text.out).toContain("upgrade Loomwright to read this file");
    const all = await cli(fx.root, "status");
    expect(all.code).toBe(ExitCode.Ok);
    expect(all.out).toContain(
      "forge add-x — unreadable: .factory/forge/add-x.json is corrupt (unsupported version 999",
    );
  });

  test("status --json resolves the workspace root from a subdirectory", async () => {
    const nested = join(fx.root, "src", "deep");
    mkdirSync(nested, { recursive: true });
    const result = await cli(nested, "status", "--json");
    expect(result.code).toBe(ExitCode.Ok);
    const json = JSON.parse(result.out) as { active: { changeId: string } | null };
    expect(json.active?.changeId).toBe("add-x");
  });

  test("two observed frames, then abort: status --watch reprints frames until interrupted", async () => {
    const out: string[] = [];
    const frames = (): number => out.filter((line) => line.startsWith("updated ")).length;
    const controller = new AbortController();
    const pending = runCli(["status", "add-x", "--watch", "--interval", "0.01"], {
      cwd: fx.root,
      out: (line) => out.push(line),
      err: () => {},
      signal: controller.signal,
    });
    try {
      await waitFor(() => frames() >= 2);
    } finally {
      controller.abort();
    }
    expect(await pending).toBe(ExitCode.Ok);
    expect(out.join("\n")).toContain("change add-x — paused");
    expect((await cli(fx.root, "status", "add-x", "--watch", "--json")).code).toBe(ExitCode.Usage);
  });

  test("an event-triggered frame is awaited by status --watch", async () => {
    const log = eventLogPath(fx.root, "add-x");
    mkdirSync(dirname(log), { recursive: true });
    writeFileSync(log, `${heartbeat(1)}\n`);
    const out: string[] = [];
    const controller = new AbortController();
    const pending = runCli(["status", "add-x", "--watch", "--interval", "0.05"], {
      cwd: fx.root,
      out: (line) => out.push(line),
      err: () => {},
      signal: controller.signal,
    });
    let merged = "";
    try {
      await waitFor(() => out.some((line) => line.startsWith("updated ")));
      const run = loadRun(fx.root, "add-x");
      if (run === undefined) throw new Error("the seeded run is missing");
      const task = run.tasks.find((candidate) => candidate.id === "1.1");
      if (task === undefined) throw new Error("the seeded task is missing");
      task.status = "merged";
      task.commit = "1234567890abcdef";
      saveRun(fx.root, run);
      merged = JSON.stringify(
        RunEvent.parse({
          v: 1,
          runId: "add-x",
          seq: 2,
          ts: ISO,
          type: "task.merged",
          data: { task: { id: "1.1", repo: "app" }, commit: "1234567890abcdef" },
        }),
      );
      appendFileSync(log, `${merged}\n`);
      await waitFor(() => out.some((line) => line.includes("✓ 1.1")));
    } finally {
      controller.abort();
    }
    expect(await pending).toBe(ExitCode.Ok);
    // Only the test appended; the watcher never touched the log.
    expect(snapshotLog(fx.root)).toMatchObject({
      text: `${heartbeat(1)}\n${merged}\n`,
      files: ["add-x.jsonl"],
    });
  }, 30_000);

  test("a second process only reads: status --watch and events --follow leave the log untouched", async () => {
    const log = eventLogPath(fx.root, "add-x");
    mkdirSync(dirname(log), { recursive: true });
    const line = heartbeat(1);
    writeFileSync(log, `${line}\n`);
    const before = snapshotLog(fx.root);
    const statusOut: string[] = [];
    const eventsOut: string[] = [];
    const status = new AbortController();
    const events = new AbortController();
    const watching = runCli(["status", "add-x", "--watch", "--interval", "0.01"], {
      cwd: fx.root,
      out: (out) => statusOut.push(out),
      err: () => {},
      signal: status.signal,
    });
    const following = runCli(["events", "add-x", "--follow"], {
      cwd: fx.root,
      out: (out) => eventsOut.push(out),
      err: () => {},
      signal: events.signal,
    });
    try {
      await waitFor(() => statusOut.some((out) => out.startsWith("updated ")));
      await waitFor(() => eventsOut.includes(line));
    } finally {
      status.abort();
      events.abort();
    }
    expect(await watching).toBe(ExitCode.Ok);
    expect(await following).toBe(ExitCode.Ok);
    expect(snapshotLog(fx.root)).toEqual(before);
  }, 30_000);

  test("a status --watch whose run file is removed exits cleanly", async () => {
    const log = eventLogPath(fx.root, "add-x");
    mkdirSync(dirname(log), { recursive: true });
    writeFileSync(log, `${heartbeat(1)}\n`);
    const out: string[] = [];
    const err: string[] = [];
    const pending = runCli(["status", "add-x", "--watch", "--interval", "0.01"], {
      cwd: fx.root,
      out: (line) => out.push(line),
      err: (line) => err.push(line),
    });
    await waitFor(() => out.some((line) => line.startsWith("updated ")));
    rmSync(runFile(fx.root, "add-x"));
    expect(await pending).toBe(ExitCode.Precondition);
    expect(err.join("\n")).toContain("no change add-x in this workspace");
    expect(err.join("\n")).not.toContain("internal error");
  }, 30_000);

  test("the frame format is unchanged", async () => {
    const body = (await cli(fx.root, "status", "add-x")).out.split("\n");
    const tty: string[] = [];
    const ttyController = new AbortController();
    const ttyWatch = runCli(["status", "add-x", "--watch", "--interval", "10"], {
      cwd: fx.root,
      out: (line) => tty.push(line),
      err: () => {},
      tty: true,
      signal: ttyController.signal,
    });
    try {
      await waitFor(() => tty.length >= 2 + body.length);
    } finally {
      ttyController.abort();
    }
    expect(await ttyWatch).toBe(ExitCode.Ok);
    expect(tty[0]).toBe("\x1b[2J\x1b[H");
    expect(tty[1]).toStartWith("updated ");
    expect(tty[1]).toEndWith(" · Ctrl-C to stop");
    expect(tty.slice(2, 2 + body.length)).toEqual(body);

    const piped: string[] = [];
    const frames = (): number => piped.filter((line) => line.startsWith("updated ")).length;
    const controller = new AbortController();
    const watch = runCli(["status", "add-x", "--watch", "--interval", "0.01"], {
      cwd: fx.root,
      out: (line) => piped.push(line),
      err: () => {},
      signal: controller.signal,
    });
    try {
      await waitFor(() => frames() >= 2);
    } finally {
      controller.abort();
    }
    expect(await watch).toBe(ExitCode.Ok);
    expect(piped[0]).toStartWith("updated ");
    expect(piped.includes("")).toBe(true);
    expect(piped.join("\n")).toContain(body.join("\n"));
  });

  test("a missing event log falls back to polling", async () => {
    const out: string[] = [];
    const frames = (): number => out.filter((line) => line.startsWith("updated ")).length;
    const controller = new AbortController();
    const pending = runCli(["status", "add-x", "--watch", "--interval", "0.01"], {
      cwd: fx.root,
      out: (line) => out.push(line),
      err: () => {},
      signal: controller.signal,
    });
    try {
      await waitFor(() => frames() >= 2);
    } finally {
      controller.abort();
    }
    expect(await pending).toBe(ExitCode.Ok);
    expect(frames()).toBeGreaterThanOrEqual(2);
  });

  test("the existing watch guards still apply", async () => {
    const conflict = await cli(fx.root, "status", "add-x", "--watch", "--json");
    expect(conflict.code).toBe(ExitCode.Usage);
    expect(conflict.err).toContain("status: --watch and --json exclude each other");
    const interval = await cli(fx.root, "status", "add-x", "--watch", "--interval", "0");
    expect(interval.code).toBe(ExitCode.Usage);
    expect(interval.err).toContain("status: --interval must be a positive number of seconds");
  });

  test("status shows the full suite, contract results and provisional pointers (audit G4)", async () => {
    const run = newRun("closed-x", "Close it", "done");
    run.fullSuite = { app: { passed: true, output: "" }, web: { passed: false, output: "x" } };
    run.contractResults = {
      "openapi backend:api/openapi.yaml": { passed: false, summary: "breaking: GET /x removed" },
    };
    run.pointerCommit = "fedcba9876543210";
    run.pointers = ["repos/backend: 111111111111 → 222222222222"];
    saveRun(fx.root, run);
    const out = (await cli(fx.root, "status", "closed-x")).out.split("\n");
    expect(out).toContain("  full suite: app ✓, web ✗");
    expect(out).toContain(
      "  contracts: openapi backend:api/openapi.yaml ✗ (breaking: GET /x removed)",
    );
    expect(out).toContain(
      "  pointers: fedcba987654 (provisional; repos/backend: 111111111111 → 222222222222)",
    );
  });

  test("status --task prints the blocked task detail in full", async () => {
    const reason = `blocked: ${"x".repeat(891)}`;
    const run = loadRun(fx.root, "add-x");
    if (run === undefined) throw new Error("missing run");
    run.tasks.push(
      TaskState.parse({
        id: "2.1",
        title: "Server task",
        repo: "server",
        deps: ["1.3"],
        touches: ["server/**"],
        status: "failed",
        failures: 1,
        lastError: reason,
        // The CLI reports paths against the real workspace root (/var is a symlink on macOS).
        worktree: join(realpathSync(fx.root), ".factory", "worktrees", "add-x", "server", "2.1"),
        branch: "change/add-x--2.1",
        base: "abc123def456",
        answers: ["Use v2"],
        history: Array.from({ length: 7 }, (_, i) => ({ at: ISO, event: `event-${i}` })),
      }),
    );
    run.handoffs["2.1"] = {
      status: "blocked",
      risks: ["risk one"],
      openQuestions: ["question one"],
    };
    saveRun(fx.root, run);
    const result = await cli(fx.root, "status", "add-x", "--task", "2.1");
    expect(result.code).toBe(ExitCode.Ok);
    expect(reason).toHaveLength(900);
    expect(result.out).toContain(reason);
    for (const text of [
      "task 2.1 — Server task",
      "risk one",
      "question one",
      "server/**",
      "worktree: .factory/worktrees/add-x/server/2.1",
      "branch: change/add-x--2.1",
      "base: abc123def456",
      "Use v2",
      "event-6",
      "event-2",
    ])
      expect(result.out).toContain(text);
    expect(result.out).not.toContain("event-1");
    expect(result.out).not.toContain("event-0");
  });

  test("status --task reports an unknown task", async () => {
    const result = await cli(fx.root, "status", "add-x", "--task", "9.9");
    expect(result.code).toBe(ExitCode.Usage);
    expect(result.err).toContain("9.9");
  });

  test("status --task without a change id is a usage error", async () => {
    expect((await cli(fx.root, "status", "--task", "2.1")).code).toBe(ExitCode.Usage);
  });

  test("retry requeues a failed task and its cancelled dependents", async () => {
    expect((await cli(fx.root, "retry", "add-x", "--task", "1.3")).code).toBe(
      ExitCode.Precondition,
    );
    const run = await cli(fx.root, "retry", "add-x", "--task", "1.1");
    expect(run.code).toBe(ExitCode.Ok);
    expect(run.out).toContain("requeued 1.1 with a fresh retry budget (pending: 1.1, 1.2)");
    const state = loadRun(fx.root, "add-x");
    expect(state?.tasks.map((t) => [t.id, t.status, t.failures])).toEqual([
      ["1.1", "pending", 0],
      ["1.2", "pending", 0],
      ["1.3", "merged", 0],
    ]);
  });

  test("retry keeps its usage and precondition errors", async () => {
    const missing = await cli(fx.root, "retry", "add-x");
    expect(missing.code).toBe(ExitCode.Usage);
    expect(missing.err).toContain("retry: --task <id> is required");
    const unknownChange = await cli(fx.root, "retry", "nope", "--task", "1.1");
    expect(unknownChange.code).toBe(ExitCode.Precondition);
    expect(unknownChange.err).toContain("no change nope in this workspace");
    const unknownTask = await cli(fx.root, "retry", "add-x", "--task", "nope");
    expect(unknownTask.code).toBe(ExitCode.Usage);
    expect(unknownTask.err).toContain("retry: add-x has no task nope");
    const notFailed = await cli(fx.root, "retry", "add-x", "--task", "1.3");
    expect(notFailed.code).toBe(ExitCode.Precondition);
    expect(notFailed.err).toContain("task 1.3 is merged, not failed");
  });

  test("status --json, events, retry and abort work in a git repository that is not initialised", async () => {
    rmSync(join(fx.root, "factory.lock.json"));
    rmSync(join(fx.root, "factory.config.jsonc"));

    const json = await cli(fx.root, "status", "--json");
    expect(json.code).toBe(ExitCode.Ok);
    expect((JSON.parse(json.out) as { runs: { id: string }[] }).runs.map((r) => r.id)).toContain(
      "add-x",
    );
    expect((await cli(fx.root, "events", "add-x")).code).toBe(ExitCode.Ok);
    const retried = await cli(fx.root, "retry", "add-x", "--task", "1.1");
    expect(retried.code).toBe(ExitCode.Ok);
    const aborted = await cli(fx.root, "abort", "add-x");
    expect(aborted.code).toBe(ExitCode.Ok);
    expect(loadRun(fx.root, "add-x")?.phase).toBe("aborted");
  });

  test("status --json, events, retry and abort work when the config does not parse", async () => {
    writeFileSync(join(fx.root, "factory.config.jsonc"), "{ not jsonc");

    expect((await cli(fx.root, "status", "--json")).code).toBe(ExitCode.Ok);
    expect((await cli(fx.root, "events", "add-x")).code).toBe(ExitCode.Ok);
    expect((await cli(fx.root, "retry", "add-x", "--task", "1.1")).code).toBe(ExitCode.Ok);
    expect((await cli(fx.root, "abort", "add-x")).code).toBe(ExitCode.Ok);
    expect(loadRun(fx.root, "add-x")?.phase).toBe("aborted");
  });

  test("status in a git repository that is not initialised shows the empty view", async () => {
    const plain = await createSingleRepoFixture();
    try {
      const text = await cli(plain.root, "status");
      expect(text.code).toBe(ExitCode.Ok);
      expect(text.out).toContain('no changes yet (start one with `loomwright run "<request>"`)');
      const json = await cli(plain.root, "status", "--json");
      expect(json.code).toBe(ExitCode.Ok);
      expect(JSON.parse(json.out)).toMatchObject({
        active: null,
        queue: [],
        runs: [],
        corrupt: [],
      });
    } finally {
      plain.cleanup();
    }
  });

  test("a corrupt run file or lock is reported, not a crash (audit P15)", async () => {
    writeFileSync(join(fx.root, ".factory/runs/broken.json"), "{not json");
    const all = await cli(fx.root, "status");
    expect(all.err).toBe("");
    expect(all.code).toBe(ExitCode.Ok);
    expect(all.out).toContain("change add-x — paused");
    expect(all.out).toContain("change broken — unreadable: .factory/runs/broken.json is corrupt");
    const json = JSON.parse((await cli(fx.root, "status", "--json")).out) as {
      runs: { id: string }[];
      corrupt: { id: string; error: string }[];
    };
    expect(json.runs.map((r) => r.id).sort()).toEqual(["add-x", "next-thing"]);
    expect(json.corrupt.map((c) => c.id)).toEqual(["broken"]);
    const one = await cli(fx.root, "status", "broken");
    expect(one.code).toBe(ExitCode.Precondition);
    expect(one.err).toContain(".factory/runs/broken.json is corrupt");

    writeFileSync(join(fx.root, ".factory/active.lock"), "");
    const locked = await cli(fx.root, "status");
    expect(locked.code).toBe(ExitCode.Ok);
    expect(locked.out).toContain("active: unreadable: .factory/active.lock is corrupt");
    const abort = await cli(fx.root, "abort", "add-x");
    expect(abort.code).toBe(ExitCode.Precondition);
    expect(abort.err).toContain(".factory/active.lock is corrupt");
    expect(abort.err).toContain("rm .factory/active.lock");
    // Refused before anything changed.
    expect(loadRun(fx.root, "add-x")?.phase).toBe("paused");
  });

  test("abort marks the change, releases the lock and leaves the queue to the user", async () => {
    const run = await cli(fx.root, "abort", "add-x");
    expect(run.code).toBe(ExitCode.Ok);
    expect(run.out.split("\n")[0]).toBe("aborted add-x");
    expect(run.out).toContain("kept branches: .: change/add-x");
    expect(loadRun(fx.root, "add-x")).toMatchObject({ phase: "aborted", abortRequested: true });
    expect(readActive(fx.root)).toBeUndefined();
    expect(readQueue(fx.root).entries.map((e) => e.changeId)).toEqual(["next-thing"]);
    expect((await cli(fx.root, "abort", "nope")).code).toBe(ExitCode.Precondition);
  });

  test("abort reports the live driver that stops at its next safe point", async () => {
    const driver = Bun.spawn(["sleep", "60"]);
    try {
      writeFileSync(
        join(fx.root, ".factory/active.lock"),
        JSON.stringify({ changeId: "add-x", pid: driver.pid, host: hostname(), since: "now" }),
      );
      const run = await cli(fx.root, "abort", "add-x");
      expect(run.code).toBe(ExitCode.Ok);
      expect(run.out.split("\n")[0]).toBe(
        `aborted add-x; pid ${driver.pid} stops at its next safe point and frees the workspace`,
      );
      expect(readActive(fx.root)?.changeId).toBe("add-x");
    } finally {
      driver.kill();
    }
  });
});
