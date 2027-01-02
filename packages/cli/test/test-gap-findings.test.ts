import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { eventLogPath } from "@loomwright/core/events/jsonl";
import { ExitCode } from "@loomwright/core/exit-codes";
import type { Finding } from "@loomwright/core/handoff/schema";
import { loadRun, type TaskState } from "@loomwright/core/state/run";
import { factoryScript, type ScriptedTask } from "../../../test/fixtures/factory-script.ts";
import { ScriptedRuntime } from "../../../test/fixtures/scripted-runtime.ts";
import {
  createInitialisedSingleRepoFixture,
  type Fixture,
  fixtureGit,
} from "../../../test/fixtures/workspaces.ts";
import { cliWith, gitOut } from "../../../test/helpers.ts";

setDefaultTimeout(60_000);

const ID = "add-gap";
const passAll = { format: "true", lint: "true", types: "true", test: "true", testAffected: "true" };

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

const gap = (file: string, n = 1, touches?: string[]): Finding => ({
  severity: "must",
  file,
  line: 3,
  what: `The handler ${n} omits the '400' response.`,
  problem: `Scenario "Bad request ${n}" fails: no 400 is returned.`,
  fix: "Return 400 for invalid input.",
  impact: "Clients cannot tell bad input from success.",
  ...(touches ? { touches } : {}),
});

async function configure(root: string): Promise<void> {
  const file = join(root, "factory.config.jsonc");
  writeFileSync(
    file,
    readFileSync(file, "utf8").replace(
      '"overrides": {}',
      `"overrides": ${JSON.stringify({ app: passAll })}`,
    ),
  );
  await fixtureGit(root, "commit", "-q", "-am", "chore: configure the factory");
}

/** The tester reports `findingsFor(round)`; `seen` records test-app's state at each call. */
function scripted(findingsFor: (round: number) => Finding[]) {
  const team = factoryScript({
    changeId: ID,
    summary: "Math helpers",
    repos: ["app"],
    tasks: TASKS,
  });
  const seen: (TaskState | undefined)[] = [];
  const root = { dir: "" };
  const runtime = new ScriptedRuntime((call) => {
    if (call.agent === "tester") {
      seen.push(loadRun(root.dir, ID)?.tasks.find((t) => t.id === "test-app"));
      return { handoff: { task: "test-app", findings: findingsFor(seen.length) } };
    }
    if (call.agent.startsWith("implementer-") && call.prompt.startsWith("Task fix-app-gap-")) {
      const tid = call.prompt.match(/^Task (\S+):/)?.[1] ?? "fix-app-gap";
      return {
        edits: { "src/http/openapi.ts": `export const fixed = "${tid}";\n` },
        handoff: { task: tid },
      };
    }
    return team(call);
  });
  return { runtime, seen, root };
}

const eventTypes = (root: string): { type: string; data: { task?: { id: string } } }[] =>
  readFileSync(eventLogPath(root, ID), "utf8")
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => JSON.parse(l));

describe("test task implementation gaps", () => {
  let fx: Fixture;
  beforeEach(async () => {
    fx = await createInitialisedSingleRepoFixture(["init"]);
    await configure(fx.root);
  });
  afterEach(() => fx.cleanup());

  test("Missing response becomes a fix task", async () => {
    const finding = gap("src/http/openapi.ts");
    const { runtime, seen, root } = scripted((round) => (round === 1 ? [finding] : []));
    root.dir = fx.root;
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    expect((await cliWith(runtime, fx.root, "approve", ID)).code).toBe(ExitCode.Ok);

    const run = loadRun(fx.root, ID);
    const fix = run?.tasks.find((t) => t.id === "fix-app-gap-1");
    expect(fix?.kind).toBe("review-fix");
    expect(fix?.finding?.file).toBe("src/http/openapi.ts");
    expect(fix?.touches).toEqual(["src/http/openapi.ts"]);
    expect(fix?.status).toBe("merged");
    expect(existsSync(join(fx.root, ".factory/context", ID, "fix-app-gap-1.md"))).toBe(true);

    const commit = fix?.commit;
    if (commit === undefined) throw new Error("gap fix task has no commit");
    const subject = await gitOut(fx.root, "show", "-s", "--format=%s", commit);
    expect(subject.length).toBeLessThanOrEqual(72);
    expect(subject.startsWith("fix(src/http/openapi.ts): ")).toBe(true);
    expect(subject.endsWith(" ")).toBe(false);
    const body = await gitOut(fx.root, "show", "-s", "--format=%B", commit);
    for (const text of [
      finding.severity,
      finding.what,
      finding.problem,
      finding.fix,
      finding.impact,
      `${finding.file}:${finding.line}`,
    ])
      expect(body).toContain(text);
    expect(body.trimEnd().split("\n\n").at(-1)).toBe("Change-Id: add-gap\nTask: fix-app-gap-1");

    const test = run?.tasks.find((t) => t.id === "test-app");
    expect(test?.deps).toContain("fix-app-gap-1");
    expect(test?.gapRounds).toBe(1);
    expect(test?.failures).toBe(0);
    expect(test?.history.some((h) => h.event === "requeued")).toBe(true);
    expect(seen).toHaveLength(2);
    expect(seen[1]?.status).toBe("running");
    expect(seen[1]?.failures).toBe(0);

    const events = eventTypes(fx.root);
    expect(events.some((e) => e.type === "task.requeued" && e.data.task?.id === "test-app")).toBe(
      true,
    );
    expect(events.some((e) => e.type === "task.retried" && e.data.task?.id === "test-app")).toBe(
      false,
    );
  });

  test("A gap finding scopes its fix task", async () => {
    const { runtime, root } = scripted((round) =>
      round === 1 ? [gap("src/http/openapi.ts")] : [],
    );
    root.dir = fx.root;
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    await cliWith(runtime, fx.root, "approve", ID);

    const run = loadRun(fx.root, ID);
    const fix = run?.tasks.find((t) => t.id === "fix-app-gap-1");
    expect(fix?.touches).toEqual(["src/http/openapi.ts"]);
  });

  // scenario: Gap tests cover a multi-touch gap finding
  test("A gap finding with additional touches scopes its fix task", async () => {
    const { runtime, root } = scripted((round) =>
      round === 1 ? [gap("src/http/openapi.ts", 1, ["src/handler.ts", "docs/cli.md"])] : [],
    );
    root.dir = fx.root;
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    expect((await cliWith(runtime, fx.root, "approve", ID)).code).toBe(ExitCode.Ok);

    const run = loadRun(fx.root, ID);
    const fix = run?.tasks.find((t) => t.id === "fix-app-gap-1");
    expect(fix?.touches).toEqual(["src/http/openapi.ts", "src/handler.ts", "docs/cli.md"]);
    expect(fix?.status).toBe("merged");
  });

  test("A gap finding with an unusable file falls back to all files", async () => {
    const { runtime, root } = scripted((round) =>
      round === 1 ? [gap("/etc/passwd"), gap("src\\openapi.ts"), gap("src/../openapi.ts")] : [],
    );
    root.dir = fx.root;
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    await cliWith(runtime, fx.root, "approve", ID);

    const run = loadRun(fx.root, ID);
    const fixes = run?.tasks.filter((t) => /^fix-app-gap-\d+$/.test(t.id)) ?? [];
    expect(fixes).toHaveLength(3);
    for (const fix of fixes) {
      expect(fix.touches).toEqual(["**"]);
      expect(fix.status).toBe("merged");
    }
  });

  test("Third gap round blocks the test task", async () => {
    const { runtime, root } = scripted((round) => [gap("src/http/openapi.ts", round)]);
    root.dir = fx.root;
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    expect((await cliWith(runtime, fx.root, "approve", ID)).code).toBe(ExitCode.Paused);

    const run = loadRun(fx.root, ID);
    expect(run?.tasks.filter((t) => /^fix-app-gap-\d+$/.test(t.id)).map((t) => t.id)).toEqual([
      "fix-app-gap-1",
      "fix-app-gap-2",
    ]);
    const test = run?.tasks.find((t) => t.id === "test-app");
    expect(test?.status).toBe("failed");
    expect(test?.lastError).toStartWith("blocked: implementation gaps remain after 2 fix rounds");
    expect(test?.lastError).toContain("src/http/openapi.ts:3");
    expect(test?.failures).toBe(0);
  });

  test("Findings in test files only add no fix task", async () => {
    const { runtime, root } = scripted((round) => (round === 1 ? [gap("src/x.test.ts")] : []));
    root.dir = fx.root;
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    await cliWith(runtime, fx.root, "approve", ID);

    const run = loadRun(fx.root, ID);
    expect(run?.tasks.some((t) => /-gap-/.test(t.id))).toBe(false);
    expect(run?.tasks.find((t) => t.id === "test-app")?.gapRounds).toBe(0);
  });

  test("Findings on spec paths add no fix task", async () => {
    const { runtime, root } = scripted((round) =>
      round === 1 ? [gap(`openspec/changes/${ID}/specs/app/spec.md`)] : [],
    );
    root.dir = fx.root;
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    await cliWith(runtime, fx.root, "approve", ID);

    const run = loadRun(fx.root, ID);
    expect(run?.tasks.some((t) => /-gap-/.test(t.id))).toBe(false);
    expect(run?.tasks.find((t) => t.id === "test-app")?.gapRounds).toBe(0);
  });
});
