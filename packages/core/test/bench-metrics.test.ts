import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fixtureGit, writeFiles } from "../../../test/fixtures/workspaces.ts";
import {
  type CollectInput,
  changedPaths,
  collectRunRecord,
  countRewords,
  diffStats,
  findingsBySeverity,
  firstAttemptPass,
  fixRounds,
  roleOf,
  tokensByRole,
} from "../src/bench/metrics.ts";
import { RunRecord } from "../src/bench/result.ts";
import { eventLogPath } from "../src/events/jsonl.ts";
import { RunEvent } from "../src/events/protocol.ts";
import type { Usage } from "../src/runtime/types.ts";
import { newRun, type RunState, saveRun, TaskState } from "../src/state/run.ts";
import { recordUsage } from "../src/usage/usage.ts";

const ID = "add-x";
const ISO = "2026-11-17T10:00:00.000Z";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "bench-metrics-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const task = (id: string, over: Record<string, unknown> = {}): TaskState =>
  TaskState.parse({
    id,
    title: `task ${id}`,
    repo: ".",
    deps: [],
    touches: [],
    status: "merged",
    ...over,
  });

function withState(over: Partial<RunState>, phase: RunState["phase"] = "done"): RunState {
  return { ...newRun(ID, "req", phase), ...over };
}

function gateReport(seq: number, step: string, results: [string, string][]): RunEvent {
  return RunEvent.parse({
    v: 1,
    runId: ID,
    seq,
    ts: ISO,
    type: "gate.report",
    data: {
      passed: results.every(([, status]) => status === "pass" || status === "skipped"),
      step,
      results: results.map(([name, status]) => ({ name, type: name, status, durationMs: 1 })),
    },
  });
}

function writeLog(events: readonly RunEvent[]): void {
  const path = eventLogPath(root, ID);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, events.map((e) => `${JSON.stringify(e)}\n`).join(""));
}

const usage = (input: number, over: Partial<Usage> = {}): Usage => ({
  input,
  output: 0,
  reasoning: 0,
  cacheRead: 0,
  cacheWrite: 0,
  cost: 0,
  ...over,
});

function entry(agent: string, tokens: number, step = "1.1", over: Partial<Usage> = {}) {
  return {
    at: ISO,
    sessionId: `s-${agent}-${step}`,
    agent,
    model: "p/m",
    step,
    kind: "step" as const,
    usage: usage(tokens, over),
  };
}

const baseInput = (over: Partial<CollectInput> = {}): CollectInput => ({
  root,
  changeId: ID,
  repeat: 1,
  expected: "done",
  timedOut: false,
  error: null,
  accept: { passed: true, output: "ok" },
  forbiddenTouched: [],
  specHash: null,
  wallTimeSeconds: 12.5,
  prices: {},
  ...over,
});

describe("firstAttemptPass", () => {
  test("first-attempt pass by gate: first report per task counts", () => {
    const state = withState({ tasks: [task("1.1"), task("1.2", { failures: 1 })] });
    const events = [
      gateReport(1, "1.1", [
        ["test", "pass"],
        ["lint", "pass"],
      ]),
      gateReport(2, "1.2", [
        ["test", "fail"],
        ["lint", "pass"],
      ]),
      gateReport(3, "1.2", [
        ["test", "pass"],
        ["lint", "pass"],
      ]),
    ];
    expect(firstAttemptPass(state, events)).toEqual({
      overall: 0.5,
      byGate: { test: 0.5, lint: 1 },
    });
  });

  test("skipped gates are left out of byGate", () => {
    const state = withState({ tasks: [task("1.1")] });
    const events = [
      gateReport(1, "1.1", [
        ["test", "skipped"],
        ["lint", "pass"],
      ]),
    ];
    expect(firstAttemptPass(state, events).byGate).toEqual({ lint: 1 });
  });

  test("missing events fall back to failures === 0 with an empty byGate", () => {
    const state = withState({ tasks: [task("1.1"), task("1.2", { failures: 2 })] });
    expect(firstAttemptPass(state, [])).toEqual({ overall: 0.5, byGate: {} });
  });

  test("unfinished tasks without a report do not count as passed", () => {
    const state = withState({
      tasks: [
        task("1.1"),
        task("1.2", { status: "pending" }),
        task("1.3", { status: "running" }),
        task("1.4", { status: "failed" }),
      ],
    });
    expect(firstAttemptPass(state, []).overall).toBe(0.25);
  });

  test("follow-up tasks are not spec tasks", () => {
    const state = withState({ tasks: [task("1.1"), task("2.1", { kind: "review-fix" })] });
    expect(firstAttemptPass(state, []).overall).toBe(1);
  });

  test("no state or no spec tasks gives zero", () => {
    expect(firstAttemptPass(undefined, [])).toEqual({ overall: 0, byGate: {} });
  });
});

describe("fix rounds and findings", () => {
  test("fix rounds and findings: counts rounds and severities", () => {
    const finding = (severity: string) => ({
      severity,
      what: "w",
      problem: "p",
      fix: "f",
      impact: "i",
    });
    const state = withState({
      reviewRound: 2,
      suiteRounds: 1,
      contractRounds: 0,
      handoffs: {
        "review:backend": { findings: [finding("must"), finding("nice")] },
        "review:frontend": { findings: [finding("nice")] },
        "implementer:1.1": { findings: [finding("must")] },
        "review:empty": { status: "done" },
      },
    });
    expect(fixRounds(state)).toBe(2);
    expect(findingsBySeverity(state)).toEqual({ must: 1, should: 0, nice: 2 });
  });

  test("a first review round is not a fix round", () => {
    expect(fixRounds(withState({ reviewRound: 1 }))).toBe(0);
    expect(fixRounds(withState({ reviewRound: 0 }))).toBe(0);
    expect(fixRounds(undefined)).toBe(0);
  });
});

describe("tokens by role", () => {
  test("tokens by role: implementer agents merge", () => {
    expect(
      tokensByRole({
        "implementer-app": usage(100),
        "implementer-backend": usage(50),
        architect: usage(30),
      }),
    ).toEqual({ total: 180, byRole: { implementer: 150, architect: 30 } });
  });

  test("roleOf maps contract-reviewer and keeps custom agents", () => {
    expect(roleOf("contract-reviewer")).toBe("contractReviewer");
    expect(roleOf("reviewer")).toBe("reviewer");
    expect(roleOf("custom-agent")).toBe("custom-agent");
  });

  test("total counts cache and reasoning tokens", () => {
    expect(
      tokensByRole({ tester: usage(1, { output: 2, reasoning: 3, cacheRead: 4 }) }).total,
    ).toBe(10);
  });
});

describe("rewords", () => {
  test("a reword spoils spec quality", async () => {
    saveRun(root, withState({}));
    await recordUsage(root, ID, entry("architect", 10, "design"));
    await recordUsage(root, ID, entry("architect", 5, "reword"));
    const rec = await collectRunRecord(baseInput());
    expect(rec.rewords).toBe(1);
    expect(rec.specQuality).toBe(false);
    expect(rec.acceptPassed).toBe(true);
  });

  test("countRewords also reads a reword kind", () => {
    const ledger = {
      version: 1 as const,
      changeId: ID,
      entries: [{ ...entry("architect", 1), kind: "reword" as never }],
    };
    expect(countRewords(ledger)).toBe(1);
  });
});

describe("collectRunRecord outcome", () => {
  test("a clean scripted run reaches done and round-trips the schema", async () => {
    saveRun(root, withState({ tasks: [task("1.1")] }));
    await recordUsage(root, ID, entry("implementer-app", 100, "1.1", { cost: 0.5 }));
    writeLog([gateReport(1, "1.1", [["test", "pass"]])]);
    const rec = await collectRunRecord(baseInput());
    expect(RunRecord.parse(rec)).toEqual(rec);
    expect(rec).toMatchObject({
      phase: "done",
      finalPass: true,
      acceptPassed: true,
      rewords: 0,
      specQuality: true,
      retries: 0,
      costUsd: 0.5,
      costSource: "reported",
      tokens: { total: 100, byRole: { implementer: 100 } },
      firstAttemptPass: { overall: 1, byGate: { test: 1 } },
      diff: { files: 0, linesAdded: 0, linesDeleted: 0 },
    });
    expect(rec.wallTimeSeconds).toBeGreaterThan(0);
  });

  test("an expected pause is a final pass", async () => {
    saveRun(root, withState({}, "paused"));
    const rec = await collectRunRecord(baseInput({ expected: "paused" }));
    expect(rec.phase).toBe("paused");
    expect(rec.finalPass).toBe(true);
  });

  test("a known phase wins over the run file, and retries sum all tasks", async () => {
    saveRun(
      root,
      withState({
        tasks: [task("1.1", { failures: 2 }), task("2.1", { kind: "test", failures: 1 })],
      }),
    );
    const rec = await collectRunRecord(baseInput({ phase: "aborted" }));
    expect(rec.phase).toBe("aborted");
    expect(rec.finalPass).toBe(false);
    expect(rec.retries).toBe(3);
  });

  test("no change id gives zero metrics", async () => {
    const rec = await collectRunRecord(baseInput({ changeId: null }));
    expect(RunRecord.parse(rec)).toEqual(rec);
    expect(rec).toMatchObject({
      phase: "unknown",
      finalPass: false,
      retries: 0,
      costUsd: 0,
      costSource: "priced",
      tokens: { total: 0, byRole: {} },
      firstAttemptPass: { overall: 0, byGate: {} },
    });
  });

  test("cost is priced from the bench prices when nothing was reported", async () => {
    saveRun(root, withState({}));
    await recordUsage(root, ID, entry("architect", 1_000_000));
    const rec = await collectRunRecord(baseInput({ prices: { "p/m": { input: 2, output: 8 } } }));
    expect(rec.costUsd).toBe(2);
    expect(rec.costSource).toBe("priced");
    const unpriced = await collectRunRecord(baseInput());
    expect(unpriced.costSource).toBe("unpriced");
  });
});

async function initRepo(dir: string, files: Record<string, string>): Promise<string> {
  mkdirSync(dir, { recursive: true });
  writeFiles(dir, files);
  await fixtureGit(dir, "init", "-q", "-b", "main");
  await fixtureGit(dir, "add", "-A");
  await fixtureGit(dir, "commit", "-q", "-m", "init");
  return (await fixtureGit(dir, "rev-parse", "HEAD")).trim();
}

const lines = (n: number): string => `${Array.from({ length: n }, (_, i) => `l${i}`).join("\n")}\n`;

async function commitOnBranch(dir: string, files: Record<string, string>): Promise<void> {
  await fixtureGit(dir, "checkout", "-q", "-b", `change/${ID}`);
  writeFiles(dir, files);
  await fixtureGit(dir, "add", "-A");
  await fixtureGit(dir, "commit", "-q", "-m", "change");
}

describe("diff", () => {
  test("diff excludes the spec", async () => {
    const base = await initRepo(root, { "README.md": "hi\n" });
    await commitOnBranch(root, { "src/a.ts": lines(10), "openspec/x.md": lines(40) });
    const state = withState({ branches: { ".": { branch: `change/${ID}`, base } } });
    const repos = [{ name: ".", path: "." }];
    expect(await diffStats(root, state, repos)).toEqual({
      files: 1,
      linesAdded: 10,
      linesDeleted: 0,
    });
    expect(await changedPaths(root, state, repos)).toEqual(["src/a.ts"]);
  });

  test("a single-repo workspace with a named repo at path . counts the diff once", async () => {
    const base = await initRepo(root, { "README.md": "hi\n" });
    await commitOnBranch(root, { "src/a.ts": lines(10) });
    const branch = { branch: `change/${ID}`, base };
    const state = withState({ branches: { ".": branch, app: branch } });
    const repos = [{ name: "app", path: "." }];
    expect(await diffStats(root, state, repos)).toEqual({
      files: 1,
      linesAdded: 10,
      linesDeleted: 0,
    });
    expect(await changedPaths(root, state, repos)).toEqual(["src/a.ts"]);
  });

  test("a missing branch or missing state counts nothing", async () => {
    const base = await initRepo(root, { "README.md": "hi\n" });
    const state = withState({ branches: { ".": { branch: "change/none", base } } });
    const zero = { files: 0, linesAdded: 0, linesDeleted: 0 };
    expect(await diffStats(root, state, [{ name: ".", path: "." }])).toEqual(zero);
    expect(await diffStats(root, undefined, [])).toEqual(zero);
  });

  test("binary files count as a file with no lines", async () => {
    const base = await initRepo(root, { "README.md": "hi\n" });
    await commitOnBranch(root, { "logo.bin": "a\0b\0c\n" });
    const state = withState({ branches: { ".": { branch: `change/${ID}`, base } } });
    expect(await diffStats(root, state, [{ name: ".", path: "." }])).toEqual({
      files: 1,
      linesAdded: 0,
      linesDeleted: 0,
    });
  });

  test("changedPaths prefixes a submodule repo and skips its gitlink in the root", async () => {
    const rootBase = await initRepo(root, { "README.md": "hi\n" });
    const sub = join(root, "repos/backend");
    const subBase = await initRepo(sub, { "api/openapi.yaml": "a: 1\n" });
    await commitOnBranch(sub, { "api/openapi.yaml": "a: 1\nb: 2\n", "openspec/y.md": "x\n" });
    // The root sees the nested repo as a gitlink-like path; its pointer bump must not count.
    await fixtureGit(root, "checkout", "-q", "-b", `change/${ID}`);
    writeFiles(root, { "docs/n.md": "n\n", "repos/backend/pointer.txt": "bump\n" });
    await fixtureGit(root, "add", "docs/n.md");
    await fixtureGit(root, "commit", "-q", "-m", "docs");
    const state = withState({
      branches: {
        ".": { branch: `change/${ID}`, base: rootBase },
        backend: { branch: `change/${ID}`, base: subBase },
        ghost: { branch: `change/${ID}`, base: subBase },
      },
    });
    const repos = [
      { name: ".", path: "." },
      { name: "backend", path: "repos/backend" },
    ];
    expect((await changedPaths(root, state, repos)).sort()).toEqual([
      "docs/n.md",
      "repos/backend/api/openapi.yaml",
    ]);
    expect(await diffStats(root, state, repos)).toEqual({
      files: 2,
      linesAdded: 2,
      linesDeleted: 0,
    });
  });
});
