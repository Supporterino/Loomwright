import { describe, expect, test } from "bun:test";
import { RunEvent } from "../src/events/protocol.ts";
import { TerminalSink } from "../src/events/terminal.ts";
import type { GateEvent, GateReport } from "../src/gates/run.ts";
import { describeTool, Progress, type Verbosity } from "../src/pipeline/progress.ts";
import type { Usage } from "../src/runtime/types.ts";
import { TaskState } from "../src/state/run.ts";
import { formatDuration } from "../src/util/duration.ts";

const usage = (tokens = 1200): Usage => ({
  input: tokens / 2,
  output: tokens / 4,
  reasoning: 0,
  cacheRead: tokens / 8,
  cacheWrite: tokens / 8,
  cost: 0.01,
});

const collect = () => {
  const lines: string[] = [];
  return { lines, out: (line: string) => lines.push(line) };
};

const task = (id: string, repo = "app"): TaskState =>
  TaskState.parse({
    id,
    title: `Task ${id}`,
    repo,
    deps: [],
    touches: ["src/**"],
    status: "running",
  });

const report = (passed: boolean): GateReport => ({
  repo: "app",
  mode: "task",
  base: "HEAD",
  passed,
  changed: [],
  results: [
    { type: "format", status: "pass", cwd: ".", command: "fmt", durationMs: 1200, output: "" },
    {
      type: "test",
      status: passed ? "pass" : "fail",
      cwd: ".",
      command: "test",
      durationMs: 12400,
      output: "",
    },
  ],
});

const gate = (type: "format" | "test", command: string) => ({
  type,
  command,
  cwd: ".",
});

describe("formatDuration", () => {
  test("short, unambiguous units", () => {
    expect(formatDuration(0)).toBe("0ms");
    expect(formatDuration(640)).toBe("640ms");
    expect(formatDuration(12_400)).toBe("12.4s");
    expect(formatDuration(134_000)).toBe("2m14s");
    expect(formatDuration(3_720_000)).toBe("1h02m");
  });
});

describe("describeTool", () => {
  test("shows the command or path, never file contents", () => {
    expect(describeTool("bash", { command: "  bun   test  " })).toBe("bash: bun test");
    expect(describeTool("edit", { filePath: "src/x.ts", content: "secret()" })).toBe(
      "edit: src/x.ts",
    );
    expect(describeTool("grep", { pattern: "TODO" })).toBe("grep: TODO");
    expect(describeTool("mystery", { content: "no useful field" })).toBe("mystery");
  });

  test("caps long details and redacts credentials", () => {
    const long = describeTool("bash", { command: "x".repeat(300) });
    expect(long.length).toBeLessThanOrEqual(100);
    expect(long.endsWith("…")).toBe(true);
    expect(
      describeTool("bash", { command: `curl -H "Authorization: Bearer ${"a".repeat(20)}"` }),
    ).toContain("[REDACTED");
  });
});

const renderLevel = (level: "always" | "normal" | "verbose", verbosity: Verbosity): string[] => {
  const { lines, out } = collect();
  const progress = new Progress({ out, verbosity, heartbeatMs: 0 });
  const sink = new TerminalSink(progress);
  sink.write(
    RunEvent.parse({
      v: 1,
      runId: "add-health",
      seq: 1,
      ts: "2026-11-17T10:00:00.000Z",
      type: "progress.line",
      data: { level, text: "banner" },
    }),
  );
  return lines;
};

describe("progress.line levels", () => {
  test("free-form progress uses the note channel: level maps to verbosity", () => {
    for (const verbosity of ["quiet", "normal", "verbose"] as const)
      expect(renderLevel("always", verbosity)).toEqual(["banner"]);
    expect(renderLevel("normal", "quiet")).toEqual([]);
    expect(renderLevel("normal", "normal")).toEqual(["banner"]);
    expect(renderLevel("normal", "verbose")).toEqual(["banner"]);
    expect(renderLevel("verbose", "quiet")).toEqual([]);
    expect(renderLevel("verbose", "normal")).toEqual([]);
    expect(renderLevel("verbose", "verbose")).toEqual(["banner"]);
  });

  test("quiet and verbose remain unchanged", () => {
    const { lines, out } = collect();
    const progress = new Progress({ out, verbosity: "quiet", heartbeatMs: 0 });
    const sink = new TerminalSink(progress);
    sink.write(
      RunEvent.parse({
        v: 1,
        runId: "add-health",
        seq: 1,
        ts: "2026-11-17T10:00:00.000Z",
        type: "progress.line",
        data: { level: "normal", text: "note" },
      }),
    );
    expect(lines).toEqual([]);
    progress.line("kept");
    expect(lines).toEqual(["kept"]);
  });
});

describe("Progress", () => {
  test("normal prints lifecycle, failures, slow gates and the summary", () => {
    const { lines, out } = collect();
    let clock = 0;
    const progress = new Progress({ out, maxAttempts: 3, heartbeatMs: 0, now: () => clock });
    progress.agentStarted({
      step: "1.1",
      agent: "implementer-app",
      model: "stub/model",
      label: "Add the multiply helper",
      attempt: 1,
    });
    expect(lines.at(-1)).toBe(
      "  ▶ [1.1] Add the multiply helper · implementer-app (stub/model) · attempt 1/3",
    );
    progress.activity("1.1", { kind: "tool", tool: "bash", input: { command: "bun test" } });
    expect(lines).toHaveLength(1);
    progress.activity("1.1", {
      kind: "tool-done",
      tool: "bash",
      status: "failed",
      error: "exit 1",
    });
    expect(lines.at(-1)).toBe("  ✗ [1.1] bash failed: exit 1");
    progress.activity("1.1", { kind: "step-done", usage: usage() });
    clock = 12_400;
    progress.agentFinished({
      step: "1.1",
      outcome: "succeeded",
      durationMs: 12_400,
      usage: usage(),
    });
    expect(lines.at(-1)).toBe("  ✓ [1.1] session done in 12.4s · 1.2k tok");
    progress.gate("1.1", {
      phase: "plan",
      gates: [gate("format", "fmt"), gate("test", "test")],
    });
    expect(lines.at(-1)).toBe("  ⚙ [1.1] gates: format, test");
    progress.gate("1.1", {
      phase: "end",
      gate: gate("test", "test"),
      status: "fail",
      durationMs: 12_400,
    });
    expect(lines.at(-1)).toBe("  ✗ [1.1] test fail 12.4s");
    progress.gatesDone("1.1", report(false), 13_000);
    expect(lines.at(-1)).toBe("  ✗ [1.1] gates failed (test) in 13.0s");
    progress.task({ type: "merged", task: task("1.1"), commit: "abc" });
    expect(lines.at(-1)).toBe("  ✓ 1.1 merged (app)");
    progress.implementSummary({ merged: 1, failed: 0, cancelled: 0, pending: 0, total: 1 }, 13_000);
    expect(lines.at(-1)).toBe("implement: 1/1 merged in 13.0s");
    progress.stop();
  });

  test("verbose adds every tool call and gate start", () => {
    const { lines, out } = collect();
    const progress = new Progress({
      out,
      verbosity: "verbose",
      maxAttempts: 3,
      heartbeatMs: 0,
    });
    progress.agentStarted({ step: "1.1", agent: "implementer-app", model: "stub/model" });
    progress.activity("1.1", { kind: "tool", tool: "edit", input: { filePath: "src/x.ts" } });
    expect(lines.at(-1)).toBe("  · [1.1] edit: src/x.ts");
    progress.gate("1.1", { phase: "start", gate: gate("test", "bun test") });
    expect(lines.at(-1)).toBe("  ⚙ [1.1] test started (bun test)");
    progress.gate("1.1", {
      phase: "end",
      gate: gate("format", "fmt"),
      status: "pass",
      durationMs: 100,
    });
    expect(lines.at(-1)).toBe("  ✓ [1.1] format 100ms");
    progress.stop();
  });

  test("quiet keeps problems, merges and the summary only", () => {
    const { lines, out } = collect();
    const progress = new Progress({ out, verbosity: "quiet", maxAttempts: 3, heartbeatMs: 0 });
    progress.agentStarted({ step: "1.1", agent: "implementer-app", model: "stub/model" });
    progress.activity("1.1", { kind: "tool", tool: "bash", input: { command: "bun test" } });
    progress.gate("1.1", { phase: "plan", gates: [gate("test", "test")] });
    progress.task({ type: "waiting", tasks: [{ id: "1.2", reason: "waiting on 1.1" }] });
    expect(lines).toHaveLength(0);
    progress.task({ type: "retry", task: task("1.1"), attempt: 2, reason: "gates failed" });
    expect(lines).toHaveLength(0);
    progress.task({ type: "merged", task: task("1.1"), commit: "abc" });
    progress.implementSummary({ merged: 1, failed: 0, cancelled: 0, pending: 0, total: 1 }, 1000);
    expect(lines.slice(-2)).toEqual(["  ✓ 1.1 merged (app)", "implement: 1/1 merged in 1.0s"]);
    progress.stop();
  });

  test("the heartbeat line lists every running session with elapsed time and tokens", () => {
    const { lines, out } = collect();
    let clock = 1000;
    const progress = new Progress({ out, maxAttempts: 3, heartbeatMs: 0, now: () => clock });
    progress.agentStarted({ step: "1.1", agent: "implementer-app", model: "stub/model" });
    progress.agentStarted({ step: "1.2", agent: "implementer-app", model: "stub/model" });
    progress.activity("1.1", { kind: "tool", tool: "bash", input: { command: "bun test" } });
    progress.activity("1.1", { kind: "step-done", usage: usage() });
    progress.gate("1.2", { phase: "start", gate: gate("test", "bun test") });
    clock += 134_000;
    progress.tick();
    const line = lines.at(-1) ?? "";
    expect(line).toContain("running 3");
    expect(line).toContain("1.1 2m14s · bash: bun test · 1.2k tok");
    expect(line).toContain("1.2 2m14s");
    // A long gate is visible too: no agent session is running during it.
    expect(line).toContain("[1.2] test 2m14s");
    progress.stop();
  });

  test("the heartbeat hook replaces the line and prints exactly once", () => {
    const { lines, out } = collect();
    const beats: string[] = [];
    const progress = new Progress({
      out,
      heartbeatMs: 0,
      now: () => 1000,
      onHeartbeat: (text) => beats.push(text),
    });
    progress.agentStarted({ step: "1.1", agent: "implementer-app", model: "stub/model" });
    const before = lines.length;
    progress.tick();
    expect(beats).toHaveLength(1);
    expect(beats[0]).toContain("running 1");
    expect(lines).toHaveLength(before);
    progress.stop();
  });

  test("waiting lines say why a task has not started", () => {
    const { lines, out } = collect();
    const progress = new Progress({ out, maxAttempts: 3, heartbeatMs: 0 });
    progress.task({
      type: "waiting",
      tasks: [
        { id: "1.2", reason: "waiting on 1.1" },
        { id: "1.3", reason: "touches overlap with 1.2" },
      ],
    });
    expect(lines.at(-1)).toBe("  … waiting: 1.2 (waiting on 1.1), 1.3 (touches overlap with 1.2)");
    progress.stop();
  });

  test("gate events from a failing plan keep their own icon", () => {
    const { lines, out } = collect();
    const progress = new Progress({ out, verbosity: "verbose", heartbeatMs: 0 });
    const event: GateEvent = {
      phase: "end",
      gate: gate("format", "fmt"),
      status: "not-check-only",
      durationMs: 30,
    };
    progress.gate("1.1", event);
    expect(lines.at(-1)).toBe("  ✗ [1.1] format not-check-only 30ms");
    progress.stop();
  });

  test("A long clarify wait prints a waiting heartbeat", () => {
    const { lines, out } = collect();
    let clock = 0;
    const progress = new Progress({ out, heartbeatMs: 0, now: () => clock });
    progress.agentStarted({
      step: "adopt",
      agent: "architect",
      model: "stub/model",
      label: "Add health endpoint",
    });
    progress.waitingStarted({
      step: "adopt",
      label: "design",
      questionCount: 1,
      question: "Which storage backend?",
    });
    clock += 2 * 3_600_000 + 51 * 60_000;
    progress.tick();
    const line = lines.at(-1) ?? "";
    expect(line).toContain("waiting for your answer (design, 1 question)");
    expect(line).toContain("2h51m");
    expect(line).not.toContain("running");
    progress.stop();
    const afterStop = lines.length;
    progress.tick();
    expect(lines).toHaveLength(afterStop);
  });

  test("Waiting and running work are counted separately", () => {
    const { lines, out } = collect();
    let clock = 0;
    const progress = new Progress({ out, heartbeatMs: 0, now: () => clock });
    progress.agentStarted({ step: "1.1", agent: "implementer-app", model: "stub/model" });
    progress.agentStarted({ step: "adopt", agent: "architect", model: "stub/model" });
    progress.waitingStarted({
      step: "adopt",
      label: "design",
      questionCount: 2,
      question: "Which storage backend?\nPrefer Postgres.",
    });
    clock += 60_000;
    progress.tick();
    const withSession = lines.at(-1) ?? "";
    expect(withSession).toContain("running 1:");
    expect(withSession).toContain("1.1 1m00s");
    expect(withSession).not.toContain("adopt");
    expect(withSession).toContain("waiting for your answer (design, 2 questions)");

    progress.agentFinished({
      step: "1.1",
      outcome: "succeeded",
      durationMs: 60_000,
      usage: usage(),
    });
    progress.gate("1.2", { phase: "start", gate: gate("test", "bun test") });
    clock += 30_000;
    progress.tick();
    const withGate = lines.at(-1) ?? "";
    expect(withGate).toContain("running 1:");
    expect(withGate).toContain("[1.2] test");
    expect(withGate).toContain("waiting for your answer (design, 2 questions)");

    progress.install("1.3", "app", "start");
    clock += 30_000;
    progress.tick();
    const withInstall = lines.at(-1) ?? "";
    expect(withInstall).toContain("running 2:");
    expect(withInstall).toContain("[1.3] install app");
    expect(withInstall).not.toContain("adopt");
    expect(withInstall).toContain("waiting for your answer (design, 2 questions)");
    progress.stop();
  });

  test("The first question line repeats on every heartbeat", () => {
    const { lines, out } = collect();
    let clock = 0;
    const progress = new Progress({ out, heartbeatMs: 0, now: () => clock });
    progress.agentStarted({ step: "adopt", agent: "architect", model: "stub/model" });
    progress.waitingStarted({
      step: "adopt",
      label: "design",
      questionCount: 1,
      question: "Which storage backend?\nPrefer Postgres.",
    });
    const beats: string[] = [];
    for (let i = 0; i < 2; i++) {
      clock += 30_000;
      progress.tick();
      beats.push(lines.at(-1) ?? "");
    }
    for (const line of beats) {
      expect(line).toContain("Which storage backend?");
      expect(line).not.toContain("Prefer Postgres.");
    }
    progress.stop();
  });

  test("A long question is capped", () => {
    const { lines, out } = collect();
    let clock = 1000;
    const progress = new Progress({ out, heartbeatMs: 0, now: () => clock });
    progress.agentStarted({ step: "adopt", agent: "architect", model: "stub/model" });
    const question = `Which ${"storage ".repeat(40)}backend?`;
    progress.waitingStarted({
      step: "adopt",
      label: "design",
      questionCount: 1,
      question,
    });
    clock += 1000;
    progress.tick();
    const line = lines.at(-1) ?? "";
    expect(line.length).toBeLessThanOrEqual(220);
    expect(line.endsWith("…")).toBe(true);
    expect(line).toContain("waiting for your answer (design, 1 question)");
    expect(line).not.toContain(question);
    progress.stop();
  });

  test("The heartbeat session elapsed pauses while waiting", () => {
    const { lines, out } = collect();
    let clock = 0;
    const progress = new Progress({ out, heartbeatMs: 0, now: () => clock });
    progress.agentStarted({ step: "adopt", agent: "architect", model: "stub/model" });
    clock += 2 * 60_000;
    progress.waitingStarted({
      step: "adopt",
      label: "design",
      questionCount: 1,
      question: "Which storage backend?",
    });
    clock += 10 * 60_000;
    progress.tick();
    const line = lines.at(-1) ?? "";
    expect(line).toContain("waiting for your answer (design, 1 question)");
    expect(line).toContain("10m00s");
    expect(line).not.toContain("running");
    expect(line).not.toContain("adopt");
    progress.stop();
  });

  test("`agent.finished` excludes the wait", () => {
    const { lines, out } = collect();
    let clock = 0;
    const progress = new Progress({ out, heartbeatMs: 0, now: () => clock });
    progress.agentStarted({ step: "adopt", agent: "architect", model: "stub/model" });
    clock += 2 * 60_000;
    progress.waitingStarted({
      step: "adopt",
      label: "design",
      questionCount: 1,
      question: "Which storage backend?",
    });
    clock += 10 * 60_000;
    progress.waitingEnded("adopt");
    clock += 60_000;
    expect(progress.waitElapsed("adopt")).toBe(10 * 60_000);
    expect(clock - progress.waitElapsed("adopt")).toBe(3 * 60_000);
    progress.tick();
    const line = lines.at(-1) ?? "";
    expect(line).toContain("running 1");
    expect(line).toContain("adopt 3m00s");
    progress.stop();
  });

  test("the heartbeat keeps ticking while a session waits", async () => {
    const { out } = collect();
    const beats: string[] = [];
    const progress = new Progress({
      out,
      heartbeatMs: 5,
      onHeartbeat: (text) => beats.push(text),
    });
    progress.waitingStarted({
      step: "adopt",
      label: "design",
      questionCount: 1,
      question: "Which storage backend?",
    });
    const deadline = Date.now() + 500;
    while (beats.length < 2 && Date.now() < deadline) await Bun.sleep(5);
    progress.stop();
    expect(beats.length).toBeGreaterThanOrEqual(2);
    expect(beats.every((text) => text.includes("waiting for your answer"))).toBe(true);
  });
});
