import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  EVENT_TYPES,
  EventEnvelope,
  PROTOCOL_VERSION,
  RunEvent,
  reduce,
} from "@loomwright/protocol";

const base = (seq: number) =>
  ({
    v: PROTOCOL_VERSION,
    runId: "add-health",
    seq,
    ts: "2026-11-17T10:00:00.000Z",
  }) as const;

const valid = {
  ...base(1),
  type: "run.started",
  data: { phase: "design" },
} as const;

describe("event envelope", () => {
  test("a valid event parses unchanged", () => {
    expect(RunEvent.parse(valid)).toEqual(valid);
  });

  test("the envelope is validated", () => {
    const { ts: _ts, ...missingTs } = valid;
    const bad = [
      { ...valid, v: 0 },
      { ...valid, seq: 0 },
      missingTs,
      { ...valid, ts: "2026-11-17T10:00:00+02:00" },
      { ...valid, ts: "2026-11-17T10:00:00" },
      { ...valid, runId: "" },
      { ...valid, seq: 1.5 },
    ];
    for (const event of bad) expect(RunEvent.safeParse(event).success).toBe(false);
  });

  test("seq is monotonic per run: the schema rejects 0 and non-integers", () => {
    expect(RunEvent.safeParse(valid).success).toBe(true);
    expect(RunEvent.safeParse({ ...valid, seq: 0 }).success).toBe(false);
    expect(RunEvent.safeParse({ ...valid, seq: 1.5 }).success).toBe(false);
  });

  test("resume continues the sequence: a stream starting at seq 8 parses", () => {
    const resumed = { ...base(8), type: "run.paused", data: { reason: "resume" } };
    expect(RunEvent.parse(resumed).seq).toBe(8);
  });

  test("an added optional field is accepted", () => {
    const parsed = RunEvent.safeParse({
      ...valid,
      data: { phase: "design", futureField: 1 },
    });
    expect(parsed.success).toBe(true);
  });

  test("a removed field is a version change: the envelope v is a literal", () => {
    expect(EventEnvelope.safeParse({ ...valid, type: "run.started" }).success).toBe(true);
    expect(RunEvent.safeParse({ ...valid, v: PROTOCOL_VERSION + 1 }).success).toBe(false);
  });

  test("an unknown event type validates as an envelope", () => {
    expect(EventEnvelope.safeParse({ ...base(2), type: "future.thing" }).success).toBe(true);
  });
});

describe("event families", () => {
  test("the event families match the committed EVENT_TYPES list", () => {
    const unionTypes = RunEvent.options.map((option) => option.shape.type.value);
    expect(unionTypes).toEqual([...EVENT_TYPES]);
    expect(EVENT_TYPES).toEqual([
      "run.started",
      "run.finished",
      "run.paused",
      "run.resumed",
      "run.aborted",
      "run.branches",
      "run.pause-requested",
      "phase.changed",
      "task.queued",
      "task.started",
      "task.passed",
      "task.failed",
      "task.retried",
      "task.blocked",
      "task.skipped",
      "task.merging",
      "task.merged",
      "task.conflict",
      "task.requeued",
      "task.transient",
      "task.interrupted",
      "task.waiting",
      "task.removed",
      "task.amended",
      "task.rebased",
      "gate.planned",
      "gate.started",
      "gate.finished",
      "gate.report",
      "gates.refreshed",
      "agent.started",
      "agent.finished",
      "agent.activity",
      "agent.retry",
      "install.started",
      "install.finished",
      "install.failed",
      "artifact.synced",
      "artifact.failed",
      "artifact.drift",
      "question.raised",
      "question.answered",
      "approval.pending",
      "approval.requested",
      "approval.granted",
      "usage.delta",
      "budget.warning",
      "budget.exceeded",
      "budget.raised",
      "progress.line",
      "heartbeat",
      "forge.published",
      "forge.pr.opened",
      "forge.pr.merged",
    ]);
  });

  const task = { id: "1.1", repo: "engine" };
  const operatorFixes: [string, unknown][] = [
    ["task.amended", { task, touches: ["src/sim.ts"], answer: "use the sim" }],
    ["task.amended", { task, touches: [] }],
    ["task.rebased", { task, from: "abc", onto: "def", outcome: "rebased" }],
    ["task.rebased", { task, from: "abc", onto: "def", outcome: "reset", patch: "p.patch" }],
    ["gates.refreshed", { oldHash: "a", newHash: "b", changed: ["lint"] }],
    [
      "artifact.synced",
      {
        name: "engine-tgz",
        provider: "engine",
        providerHead: "abc",
        changed: true,
        consumers: [{ repo: "server", changed: true, commit: "def", paths: ["vendor/e.tgz"] }],
      },
    ],
    [
      "artifact.failed",
      {
        name: "engine-tgz",
        provider: "engine",
        command: "bun pm pack",
        exitCode: null,
        reason: "x",
      },
    ],
    ["artifact.drift", { name: "engine-tgz", repo: "server", paths: ["vendor/e.tgz"] }],
  ];

  test("the operator-fix events parse and carry the bounded fields", () => {
    for (const [type, data] of operatorFixes) {
      expect(RunEvent.safeParse({ ...base(1), type, data }).success).toBe(true);
      const bounded = { ...(data as object), truncated: true };
      expect(RunEvent.safeParse({ ...base(1), type, data: bounded }).success).toBe(true);
    }
  });

  test("a task.rebased outcome outside rebased and reset is rejected", () => {
    const data = { task, from: "a", onto: "b", outcome: "merged" };
    expect(RunEvent.safeParse({ ...base(1), type: "task.rebased", data }).success).toBe(false);
  });

  test("task.started accepts the optional base and task.retried the optional error", () => {
    const started = {
      ...base(1),
      type: "task.started",
      data: { task, attempt: 1, base: "abc" },
    } as const;
    expect(RunEvent.parse(started)).toEqual(started);
    const retried = {
      ...base(2),
      type: "task.retried",
      data: { task, attempt: 2, error: "gate failed" },
    } as const;
    expect(RunEvent.parse(retried)).toEqual(retried);
    expect(
      RunEvent.safeParse({ ...started, data: { task, attempt: 1 } }).success &&
        RunEvent.safeParse({ ...retried, data: { task, attempt: 2 } }).success,
    ).toBe(true);
  });

  test("payloads are bounded: a truncation reference is accepted", () => {
    const event = {
      ...base(1),
      type: "progress.line",
      data: {
        level: "normal",
        text: "a long line",
        truncated: true,
        ref: { path: ".factory/logs/add-health", offset: 0, bytes: 12 },
      },
    };
    expect(RunEvent.safeParse(event).success).toBe(true);
  });

  test("progress.line accepts the three levels", () => {
    for (const level of ["always", "normal", "verbose"]) {
      const event = { ...base(1), type: "progress.line", data: { level, text: "note" } };
      expect(RunEvent.safeParse(event).success).toBe(true);
    }
  });

  test("the event is additive: approval.pending validates with the hash and change dir", () => {
    const event = {
      ...base(1),
      type: "approval.pending",
      data: { specHash: "a".repeat(64), changeDir: "openspec/changes/add-health" },
    };
    const parsed = RunEvent.safeParse(event);
    expect(parsed.success).toBe(true);
    expect(RunEvent.safeParse({ ...event, v: PROTOCOL_VERSION }).success).toBe(true);
    const { changeDir: _changeDir, ...missingChangeDir } = event.data;
    expect(RunEvent.safeParse({ ...event, data: missingChangeDir }).success).toBe(false);
  });

  test("A budget warning event parses", () => {
    const event = {
      v: 1,
      runId: "add-health",
      seq: 4,
      ts: "2026-12-31T10:00:00.000Z",
      type: "budget.warning",
      data: { scope: "change", limit: "tokens", spent: 800, cap: 1000, warnAt: 0.8 },
    } as const;
    const parsed = RunEvent.parse(event);
    expect(parsed).toEqual(event);
    expect(parsed.v).toBe(PROTOCOL_VERSION);
    expect(PROTOCOL_VERSION).toBe(1);
  });

  test("budget.exceeded and budget.raised parse their fields", () => {
    const exceeded = {
      ...base(5),
      type: "budget.exceeded",
      data: {
        scope: "task",
        limit: "cost",
        spent: 1.2,
        cap: 1,
        step: "implement",
        task: "1.1",
      },
    } as const;
    expect(RunEvent.parse(exceeded)).toEqual(exceeded);
    const raised = {
      ...base(6),
      type: "budget.raised",
      data: { limit: "cost", previousCap: 1, cap: 2 },
    } as const;
    expect(RunEvent.parse(raised)).toEqual(raised);
    expect(
      RunEvent.safeParse({
        ...base(7),
        type: "budget.warning",
        data: { scope: "planet", limit: "tokens", spent: 1, cap: 2 },
      }).success,
    ).toBe(false);
  });

  test("usage.delta accepts an optional role", () => {
    const usage = { input: 1, output: 2, reasoning: 0, cacheRead: 0, cacheWrite: 0, cost: 0.1 };
    const withRole = {
      ...base(1),
      type: "usage.delta",
      data: { step: "implement", role: "implementer", usage },
    } as const;
    const withoutRole = {
      ...base(2),
      type: "usage.delta",
      data: { step: "implement", usage },
    } as const;
    expect(RunEvent.parse(withRole)).toEqual(withRole);
    const parsed = RunEvent.parse(withoutRole);
    expect(parsed).toEqual(withoutRole);
    if (parsed.type !== "usage.delta") throw new Error("expected usage.delta");
    expect(parsed.data.role).toBeUndefined();
  });

  test("Pending status is additive for the protocol: question.raised parses pending at version 1", () => {
    const event = {
      ...base(1),
      type: "question.raised",
      data: { step: "design", question: "Which repo?", status: "pending" },
    } as const;
    expect(RunEvent.parse(event)).toEqual(event);
    expect(PROTOCOL_VERSION).toBe(1);
    expect(event.v).toBe(1);
    for (const status of ["answered", "skipped", "unanswered", "pending"]) {
      expect(
        RunEvent.safeParse({ ...base(1), type: "question.raised", data: { ...event.data, status } })
          .success,
      ).toBe(true);
    }
    expect(
      RunEvent.safeParse({
        ...base(1),
        type: "question.raised",
        data: { ...event.data, status: "deferred" },
      }).success,
    ).toBe(false);
  });

  test("scenario: Each forge event parses", () => {
    const repos = [
      { repo: "engine", remote: "origin", branch: "change/add-health" },
      {
        repo: "server",
        remote: "origin",
        branch: "change/add-health",
        number: 12,
        url: "http://127.0.0.1:8080/pr/12",
      },
    ];
    const published = {
      ...base(1),
      type: "forge.published",
      data: { provider: "github", repos },
    } as const;
    const opened = {
      ...base(2),
      type: "forge.pr.opened",
      data: {
        repo: "engine",
        number: 12,
        url: "http://127.0.0.1:8080/pr/12",
        draft: true,
        base: "main",
      },
    } as const;
    const merged = {
      ...base(3),
      type: "forge.pr.merged",
      data: {
        repo: "engine",
        number: 12,
        url: "http://127.0.0.1:8080/pr/12",
        commit: "abc123",
      },
    } as const;
    for (const event of [published, opened, merged]) {
      expect(RunEvent.parse(event)).toEqual(event);
    }
  });

  test("scenario: Malformed forge payloads are rejected", () => {
    expect(
      RunEvent.safeParse({
        ...base(1),
        type: "forge.pr.opened",
        data: { repo: "engine", number: 12, draft: false },
      }).success,
    ).toBe(false);
    expect(
      RunEvent.safeParse({
        ...base(2),
        type: "forge.pr.merged",
        data: { repo: "engine", number: 0, url: "http://127.0.0.1:8080/pr/0" },
      }).success,
    ).toBe(false);
  });

  test("scenario: The protocol version stays 1", () => {
    expect(PROTOCOL_VERSION).toBe(1);
    const root = fileURLToPath(new URL("../../../", import.meta.url));
    const dirs = [join(root, "packages/cli/test/fixtures/events"), join(root, "test/fixtures/tui")];
    let parsed = 0;
    for (const dir of dirs) {
      for (const name of readdirSync(dir).filter((entry) => entry.endsWith(".jsonl"))) {
        for (const line of readFileSync(join(dir, name), "utf8").split("\n")) {
          if (line.trim() === "") continue;
          const event: unknown = JSON.parse(line);
          const result = RunEvent.safeParse(event);
          expect(result.success).toBe(true);
          if (result.success) expect(event).toEqual(result.data);
          parsed += 1;
        }
      }
    }
    expect(parsed).toBeGreaterThan(0);
  });

  test("scenario: Snapshots know the types", () => {
    for (const type of ["forge.published", "forge.pr.opened", "forge.pr.merged"] as const) {
      expect(EVENT_TYPES).toContain(type);
    }
    const published = {
      ...base(1),
      type: "forge.published",
      data: { provider: "github", repos: [] },
    } as const;
    const opened = {
      ...base(2),
      type: "forge.pr.opened",
      data: { repo: "engine", number: 1, url: "http://127.0.0.1:8080/pr/1", draft: false },
    } as const;
    const merged = {
      ...base(3),
      type: "forge.pr.merged",
      data: { repo: "engine", number: 1, url: "http://127.0.0.1:8080/pr/1" },
    } as const;
    const events = [published, opened, merged].map((event) => RunEvent.parse(event));
    // `lastSeq` only advances for types `KNOWN_TYPES` knows and `reduce` switches on.
    expect(reduce(events).lastSeq).toBe(3);
  });
});

const MODULE_SPECIFIER =
  /\bfrom\s*["']([^"']+)["']|\bimport\s*\(\s*["']([^"']+)["']\s*\)|\bimport\s*["']([^"']+)["']/g;

function moduleSpecifiers(source: string): string[] {
  const found: string[] = [];
  for (const match of source.matchAll(MODULE_SPECIFIER)) {
    const specifier = match[1] ?? match[2] ?? match[3];
    if (specifier !== undefined) found.push(specifier);
  }
  return found;
}

function sourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...sourceFiles(path));
    else if (entry.name.endsWith(".ts")) files.push(path);
  }
  return files;
}

test("protocol stays a leaf package: no engine or escaping imports", () => {
  const srcDir = fileURLToPath(new URL("../src/", import.meta.url));
  const files = sourceFiles(srcDir);
  expect(files.length).toBeGreaterThan(0);
  for (const file of files) {
    for (const specifier of moduleSpecifiers(readFileSync(file, "utf8"))) {
      if (specifier.startsWith(".")) {
        const resolved = resolve(dirname(file), specifier);
        expect(relative(srcDir, resolved).startsWith("..")).toBe(false);
      } else {
        // The only allowed dependency of the protocol leaf is zod.
        expect(specifier).toBe("zod");
      }
    }
  }
});
