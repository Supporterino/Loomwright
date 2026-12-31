import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readEvents } from "@loomwright/core/events/reader";
import { ExitCode } from "@loomwright/core/exit-codes";
import { ScriptedRuntime } from "../../../test/fixtures/scripted-runtime.ts";
import {
  createInitialisedSingleRepoFixture,
  type Fixture,
  fixtureGit,
} from "../../../test/fixtures/workspaces.ts";
import { cliWith, gitOut } from "../../../test/helpers.ts";

let fx: Fixture;
beforeEach(async () => {
  fx = await createInitialisedSingleRepoFixture(["init"]);
  writeFileSync(
    join(fx.root, "factory.config.jsonc"),
    JSON.stringify({
      schemaVersion: 3,
      layout: "single",
      repos: [{ name: "app", path: ".", languages: ["typescript"] }],
      models: {
        orchestrator: "test/model",
        architect: "test/model",
        reviewer: "test/model",
        implementer: "test/model",
        tester: "test/model",
        explorer: "test/model",
      },
      gates: {
        overrides: {
          app: { format: "true", lint: "true", types: "true", test: "true", testAffected: "true" },
        },
      },
    }),
  );
  await fixtureGit(fx.root, "add", "-A");
  await fixtureGit(fx.root, "commit", "-q", "-m", "chore: quick test config");
});
afterEach(() => fx.cleanup());

describe("quick task", () => {
  test("branch, implement, gate, review, one commit", async () => {
    let implementer = 0;
    const runtime = new ScriptedRuntime((call) => {
      if (call.agent.startsWith("implementer")) {
        implementer++;
        return {
          edits: { "src/quick.ts": `export const quick = ${implementer};\n` },
          handoff: { task: "quick" },
        };
      }
      if (call.agent === "reviewer") {
        return { handoff: { task: "quick-review", findings: [] } };
      }
      return { handoff: { task: call.agent } };
    });
    const res = await cliWith(runtime, fx.root, "quick", "add quick file", "--repo", "app");
    expect(res.code).toBe(ExitCode.Ok);
    expect(res.out).toContain("task/add-quick-file");
    expect(res.out).toContain("  ▶ [quick] add quick file · implementer-app");
    expect(res.out).toContain("  ⚙ [quick] gates:");
    expect(res.out).toContain("  ✓ [quick] gates passed in");
    expect(await gitOut(fx.root, "branch", "--show-current")).toBe("task/add-quick-file");
    expect(readFileSync(join(fx.root, "src/quick.ts"), "utf8")).toContain("quick = 1");
    expect(await gitOut(fx.root, "log", "-1", "--format=%s")).toBe("feat: add quick file");
    expect(await gitOut(fx.root, "status", "--porcelain")).toBe("");
  });

  test("review findings are fixed before the commit", async () => {
    let implementer = 0;
    let reviews = 0;
    const runtime = new ScriptedRuntime((call) => {
      if (call.agent.startsWith("implementer")) {
        implementer++;
        return {
          edits: { "src/quick.ts": `export const quick = ${implementer};\n` },
          handoff: { task: "quick" },
        };
      }
      reviews++;
      return {
        handoff: {
          task: "quick-review",
          findings:
            reviews === 1
              ? [
                  {
                    severity: "must",
                    file: "src/quick.ts",
                    line: 1,
                    what: "wrong value",
                    problem: "quick is 1",
                    fix: "make it 2",
                    impact: "wrong",
                  },
                ]
              : [],
        },
      };
    });
    const res = await cliWith(runtime, fx.root, "quick", "fix quick value", "--repo", "app");
    expect(res.code).toBe(ExitCode.Ok);
    expect(reviews).toBe(2);
    expect(readFileSync(join(fx.root, "src/quick.ts"), "utf8")).toContain("quick = 2");
  });

  test("A quick task caps its commit subject and keeps the full request", async () => {
    const request =
      "add a quick helper for parsing very long configuration option descriptions in the workspace";
    const runtime = new ScriptedRuntime((call) =>
      call.agent === "reviewer"
        ? { handoff: { task: "quick-review", findings: [] } }
        : { edits: { "src/quick.ts": "export const quick = 1;\n" }, handoff: { task: "quick" } },
    );
    const res = await cliWith(runtime, fx.root, "quick", request, "--repo", "app");
    expect(res.code).toBe(ExitCode.Ok);
    const subject = await gitOut(fx.root, "log", "-1", "--format=%s");
    expect(subject.length).toBeLessThanOrEqual(72);
    expect(subject.startsWith("feat: ")).toBe(true);
    // The cap ends on a whole word from the request, never mid-word.
    expect(request.startsWith(`${subject.slice("feat: ".length)} `)).toBe(true);
    const body = await gitOut(fx.root, "log", "-1", "--format=%B");
    expect(body).toContain(request);
    const paragraphs = body.trimEnd().split("\n\n");
    expect(paragraphs.at(-1)).toStartWith("Change-Id: quick-");
  });

  test("scenario: quick --max-cost pauses the quick task", async () => {
    const headBefore = await gitOut(fx.root, "rev-parse", "HEAD");
    const runtime = new ScriptedRuntime((call) =>
      call.agent === "reviewer"
        ? { handoff: { task: "quick-review", findings: [] } }
        : { edits: { "src/quick.ts": "export const quick = 1;\n" }, handoff: { task: "quick" } },
    );
    const res = await cliWith(
      runtime,
      fx.root,
      "quick",
      "fix typo",
      "--repo",
      "app",
      "--max-cost",
      "0.01",
    );
    expect(res.code).toBe(ExitCode.Paused);
    expect(res.out).toContain("over budget");
    expect(await gitOut(fx.root, "rev-parse", "HEAD")).toBe(headBefore);
    const events = readEvents(fx.root, "quick-fix-typo").events;
    expect(
      events.some(
        (event) =>
          event.type === "budget.exceeded" &&
          event.data.scope === "quick" &&
          event.data.limit === "cost",
      ),
    ).toBe(true);
  });

  test("scenario: Crossing the warn threshold warns once (quick)", async () => {
    const config = JSON.parse(readFileSync(join(fx.root, "factory.config.jsonc"), "utf8"));
    writeFileSync(
      join(fx.root, "factory.config.jsonc"),
      JSON.stringify({
        ...config,
        schemaVersion: 5,
        tokens: { mode: "warn", budgets: { quick: { maxCost: 0.012 }, warnAt: 0.8 } },
      }),
    );
    await fixtureGit(fx.root, "add", "-A");
    await fixtureGit(fx.root, "commit", "-q", "-m", "chore: warn mode");
    const runtime = new ScriptedRuntime(() => ({
      edits: { "src/quick.ts": "export const quick = 1;\n" },
      handoff: { task: "quick" },
    }));
    const res = await cliWith(
      runtime,
      fx.root,
      "quick",
      "warn quickly",
      "--repo",
      "app",
      "--no-review",
    );
    expect(res.code).toBe(ExitCode.Ok);
    expect(res.out).toContain("83%");
    const warnings = readEvents(fx.root, "quick-warn-quickly").events.filter(
      (event) => event.type === "budget.warning" && event.data.scope === "quick",
    );
    expect(warnings).toHaveLength(1);
  });

  test("scenario: Invalid --max-cost is rejected (quick)", async () => {
    const runtime = new ScriptedRuntime(() => ({}));
    for (const cost of ["0", "abc"]) {
      const res = await cliWith(
        runtime,
        fx.root,
        "quick",
        "fix typo",
        "--repo",
        "app",
        "--max-cost",
        cost,
      );
      expect(res.code).toBe(ExitCode.Usage);
      expect(res.err).toContain("--max-cost");
    }
    expect(runtime.calls).toHaveLength(0);
  });

  test("report-mode quick without --max-cost is unchanged", async () => {
    const config = JSON.parse(readFileSync(join(fx.root, "factory.config.jsonc"), "utf8"));
    writeFileSync(
      join(fx.root, "factory.config.jsonc"),
      JSON.stringify({
        ...config,
        schemaVersion: 5,
        tokens: { mode: "report", budgets: { quick: { maxCost: 0.001 } } },
      }),
    );
    await fixtureGit(fx.root, "add", "-A");
    await fixtureGit(fx.root, "commit", "-q", "-m", "chore: report mode");

    const runtime = new ScriptedRuntime((call) =>
      call.agent === "reviewer"
        ? { handoff: { task: "quick-review", findings: [] } }
        : { edits: { "src/quick.ts": "export const quick = 1;\n" }, handoff: { task: "quick" } },
    );
    const res = await cliWith(
      runtime,
      fx.root,
      "quick",
      "add quick file",
      "--repo",
      "app",
      "--no-review",
    );
    expect(res.code).toBe(ExitCode.Ok);
    expect(res.out).not.toContain("over budget");
  });

  test("artifacts.mode: git commits the quick task's usage ledger", async () => {
    const config = JSON.parse(readFileSync(join(fx.root, "factory.config.jsonc"), "utf8"));
    writeFileSync(
      join(fx.root, "factory.config.jsonc"),
      JSON.stringify({ ...config, artifacts: { mode: "git" } }),
    );
    await fixtureGit(fx.root, "add", "-A");
    await fixtureGit(fx.root, "commit", "-q", "-m", "chore: record artifacts");

    const runtime = new ScriptedRuntime((call) =>
      call.agent === "reviewer"
        ? { handoff: { task: "quick-review", findings: [] } }
        : { edits: { "src/quick.ts": "export const quick = 1;\n" }, handoff: { task: "quick" } },
    );
    const res = await cliWith(runtime, fx.root, "quick", "add tracked file", "--repo", "app");
    expect(res.code).toBe(ExitCode.Ok);
    expect(existsSync(join(fx.root, "factory-records/usage/quick-add-tracked-file.json"))).toBe(
      true,
    );
    expect(await gitOut(fx.root, "log", "-1", "--format=%s")).toBe(
      "docs(factory): record quick-add-tracked-file",
    );
    expect(await gitOut(fx.root, "status", "--porcelain", "--", "factory-records")).toBe("");
  });
});
