import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { factoryScript } from "../../../test/fixtures/factory-script.ts";
import { readApproval } from "../src/approval/approval.ts";
import { writeCommand } from "../src/events/inbox.ts";
import type { Finding } from "../src/handoff/schema.ts";
import { ChangeAborted } from "../src/pipeline/context.ts";
import { loadRun } from "../src/state/run.ts";
import {
  designed,
  fx,
  ID,
  inboxOf,
  queueRewordDuringImplement,
  SPEC,
  TASKS,
  TASKS_MD,
  useFactoryFixture,
} from "./factory-commands-shared.ts";

setDefaultTimeout(60_000);

useFactoryFixture();

describe("Factory commands", () => {
  test("a queued reword is applied between phases", async () => {
    const h = await designed(
      factoryScript({
        changeId: ID,
        summary: "Math helpers",
        repos: ["app"],
        tasks: TASKS,
        delayMs: 500,
        reword: (call) => ({
          edits: {
            [SPEC]: readFileSync(join(call.directory, SPEC), "utf8").replace(
              "returning 200 with status ok.",
              "returning 200 with a body that carries `status`.",
            ),
          },
          handoff: { task: "reword" },
        }),
      }),
    );
    const before = readApproval(fx.root, ID);
    if (before === undefined) throw new Error("approve did not record an approval");

    const outcome = await queueRewordDuringImplement(h, { prompt: "make the body explicit" });

    expect(outcome.phase).toBe("done");
    expect(readdirSync(inboxOf())).toHaveLength(0);
    const after = readApproval(fx.root, ID);
    expect(after?.hash).not.toBe(before.hash);
    expect(after?.specCommit).not.toBe(before.specCommit);
    const archived = loadRun(fx.root, ID)?.archivedAs;
    if (archived === undefined) throw new Error("close did not archive the spec");
    expect(
      readFileSync(
        join(fx.root, "openspec", "changes", "archive", archived, "specs/health/spec.md"),
        "utf8",
      ),
    ).toContain("carries `status`");
  });

  test("a partial queued reword rewrites the pause reason to the remaining findings", async () => {
    const findings: Finding[] = [
      {
        severity: "must",
        file: SPEC,
        line: 5,
        what: "The response body is unspecified.",
        problem: "The first spec issue.",
        fix: "State the response body.",
        impact: "Tests cannot agree on the shape.",
      },
      {
        severity: "must",
        file: SPEC,
        line: 5,
        what: "The response body is unspecified.",
        problem: "The second spec issue.",
        fix: "State the response body.",
        impact: "Tests cannot agree on the shape.",
      },
      {
        severity: "must",
        file: SPEC,
        line: 5,
        what: "The response body is unspecified.",
        problem: "The third spec issue.",
        fix: "State the response body.",
        impact: "Tests cannot agree on the shape.",
      },
    ];
    let queued = false;
    const team = factoryScript({
      changeId: ID,
      summary: "Math helpers",
      repos: ["app"],
      tasks: TASKS,
      findings: { app: findings },
      reword: (call) => ({
        edits: {
          [SPEC]: readFileSync(join(call.directory, SPEC), "utf8").replace(
            "returning 200 with status ok.",
            "returning 200 with a body that carries `status`.",
          ),
        },
        handoff: { task: "reword" },
      }),
    });
    // Queue a partial reword while the reviewer records the three findings it will leave.
    const h = await designed(async (call) => {
      if (call.agent === "reviewer" && !queued) {
        queued = true;
        writeCommand(fx.root, { command: "reword", runId: ID, finding: [1] });
      }
      return team(call);
    });

    const outcome = await h.factory.resume(ID);

    expect(queued).toBe(true);
    expect(readdirSync(inboxOf())).toHaveLength(0);
    const paused = loadRun(fx.root, ID);
    expect(paused?.phase).toBe("paused");
    expect(paused?.specFindings).toHaveLength(2);
    expect(paused?.pausedReason).toContain("2 review findings");
    expect(paused?.pausedReason).not.toContain("3 review findings");
    expect(outcome.phase).toBe("paused");
    expect(outcome.detail).toContain("2 review findings");
    expect(outcome.detail).not.toContain("3 review findings");
  });

  test("a partial queued reword keeps the failed prefix and refreshes the pause report", async () => {
    const codeFindings: Finding[] = [1, 2, 3, 4].map((n) => ({
      severity: "must",
      file: "app/src/health.ts",
      line: n,
      what: "The handler cannot follow the spec's response body.",
      problem: `The handler cannot follow the spec's response body (${n}).`,
      fix: "Reword the spec.",
      impact: "The code and the spec disagree.",
    }));
    let queued = false;
    const team = factoryScript({
      changeId: ID,
      summary: "Math helpers",
      repos: ["app"],
      tasks: TASKS,
      findings: { app: codeFindings },
      reword: (call) => ({
        edits: {
          [SPEC]: readFileSync(join(call.directory, SPEC), "utf8").replace(
            "returning 200 with status ok.",
            "returning 200 with a body that carries `status`.",
          ),
        },
        handoff: { task: "reword" },
      }),
    });
    // Three fix tasks block on the spec (routed to findings); the first stays a real failure.
    const h = await designed(async (call) => {
      const fix = /^Task (fix-[^:]+):/.exec(call.prompt);
      if (fix === null) return team(call);
      if (!queued) {
        queued = true;
        writeCommand(fx.root, { command: "reword", runId: ID, finding: [1] });
      }
      return {
        handoff: {
          status: "blocked",
          task: fix[1] ?? "",
          openQuestions: [],
          risks:
            fix[1] === "fix-app-1-1"
              ? ["the handler needs a human decision"]
              : ["the openspec change must be reworded first"],
        },
      };
    });

    const outcome = await h.factory.resume(ID);

    expect(queued).toBe(true);
    const paused = loadRun(fx.root, ID);
    expect(paused?.phase).toBe("paused");
    expect(paused?.specFindings).toHaveLength(2);
    expect(paused?.pausedReason).toStartWith("failed: fix-app-1-1; ");
    expect(paused?.pausedReason).toContain("2 review findings");
    expect(paused?.pausedReason).not.toContain("3 review findings");
    expect(outcome.phase).toBe("paused");
    expect(outcome.detail).toStartWith("failed: fix-app-1-1; ");
    expect(outcome.detail).toContain("2 review findings");
    expect(outcome.detail).not.toContain("3 review findings");
    const report = outcome.detail?.match(/report: (.+)$/)?.[1];
    if (report === undefined) throw new Error("the pause did not name a report");
    const text = readFileSync(report, "utf8");
    expect(text).toContain("Reason: failed: fix-app-1-1; ");
    expect(text).toContain("2 review findings");
    expect(text).not.toContain("3 review findings");
    expect(text).toContain("- Failed: fix-app-1-1");
    expect(text).toContain("The handler cannot follow the spec's response body (3).");
    expect(text).not.toContain("The handler cannot follow the spec's response body (2).");
  });

  test("a failed queued reword is reported once and the task plan stays immutable in the mode", async () => {
    const h = await designed(
      factoryScript({
        changeId: ID,
        summary: "Math helpers",
        repos: ["app"],
        tasks: TASKS,
        delayMs: 500,
        reword: (call) => ({
          edits: {
            [SPEC]: readFileSync(join(call.directory, SPEC), "utf8").replace(
              "returning 200 with status ok.",
              "returning 200 with a body that carries `status`.",
            ),
            [TASKS_MD]: readFileSync(join(call.directory, TASKS_MD), "utf8")
              .replace("Add a multiply helper", "Add a multiplication helper")
              .replace("touches: src/mul.ts", "touches: src/**"),
          },
          handoff: { task: "reword" },
        }),
      }),
    );
    const before = readApproval(fx.root, ID);
    if (before === undefined) throw new Error("approve did not record an approval");

    const outcome = await queueRewordDuringImplement(h, { prompt: "widen the task scope" });

    expect(outcome.phase).toBe("done");
    expect(h.err.filter((line) => line.includes("task DAG"))).toHaveLength(1);
    expect(readdirSync(inboxOf())).toHaveLength(0);
    const after = readApproval(fx.root, ID);
    expect(after?.hash).toBe(before.hash);
    expect(after?.specCommit).toBe(before.specCommit);
    const archived = loadRun(fx.root, ID)?.archivedAs;
    if (archived === undefined) throw new Error("close did not archive the spec");
    expect(
      readFileSync(join(fx.root, "openspec", "changes", "archive", archived, "tasks.md"), "utf8"),
    ).toContain("touches: src/mul.ts");
    // The rejected wording edit is rolled back with the task-plan change.
    expect(
      readFileSync(
        join(fx.root, "openspec", "changes", "archive", archived, "specs/health/spec.md"),
        "utf8",
      ),
    ).not.toContain("carries `status`");

    // The file is gone, so a later resume is not stuck on the failed command.
    expect((await h.factory.resume(ID)).phase).toBe("done");
  });

  test("a failed queued reword is removed when its architect session is aborted", async () => {
    const h = await designed(
      factoryScript({
        changeId: ID,
        summary: "Math helpers",
        repos: ["app"],
        tasks: TASKS,
        delayMs: 500,
        onCall: (call) => {
          // An abort lands while the queued reword's architect session runs.
          if (call.agent === "architect" && call.prompt.startsWith("Revise the OpenSpec change")) {
            throw new ChangeAborted(ID);
          }
        },
      }),
    );
    const before = readApproval(fx.root, ID);
    if (before === undefined) throw new Error("approve did not record an approval");

    const outcome = await queueRewordDuringImplement(h, { prompt: "make the body explicit" });

    expect(outcome.phase).toBe("aborted");
    expect(readdirSync(inboxOf())).toHaveLength(0);
    const after = readApproval(fx.root, ID);
    expect(after?.hash).toBe(before.hash);
    expect(after?.specCommit).toBe(before.specCommit);
    // The file is gone, so a resume does not replay the aborted reword.
    expect((await h.factory.resume(ID)).phase).toBe("done");
  });
});
