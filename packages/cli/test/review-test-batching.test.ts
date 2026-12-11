import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ExitCode } from "@loomwright/core/exit-codes";
import type { Finding } from "@loomwright/core/handoff/schema";
import { loadRun } from "@loomwright/core/state/run";
import { factoryScript, type ScriptedTask } from "../../../test/fixtures/factory-script.ts";
import { ScriptedRuntime } from "../../../test/fixtures/scripted-runtime.ts";
import {
  createInitialisedSingleRepoFixture,
  type Fixture,
  fixtureGit,
} from "../../../test/fixtures/workspaces.ts";
import { cliWith } from "../../../test/helpers.ts";

setDefaultTimeout(60_000);

const ID = "add-batch";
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

const finding = (file: string, problem: string): Finding => ({
  severity: "should",
  file,
  line: 1,
  what: "The code does something.",
  problem,
  fix: "Rename it.",
  impact: "Confusing names.",
});

async function approveWith(root: string, findings: Finding[]) {
  const file = join(root, "factory.config.jsonc");
  const text = readFileSync(file, "utf8")
    .replace(/"reviewRounds": \d+/, '"reviewRounds": 1')
    .replace('"overrides": {}', `"overrides": ${JSON.stringify({ app: passAll })}`);
  writeFileSync(file, text);
  await fixtureGit(root, "commit", "-q", "-am", "chore: configure the factory");
  const team = factoryScript({
    changeId: ID,
    summary: "Math helpers",
    repos: ["app"],
    tasks: TASKS,
    findings: { app: findings },
  });
  const runtime = new ScriptedRuntime(team);
  await cliWith(runtime, root, "run", "Add math helpers");
  expect((await cliWith(runtime, root, "approve", ID)).code).toBe(ExitCode.Ok);
  return loadRun(root, ID);
}

const pack = (root: string, task: string): string =>
  readFileSync(join(root, ".factory", "context", ID, `${task}.md`), "utf8");

describe("review test-finding batching", () => {
  let fx: Fixture;
  beforeEach(async () => {
    fx = await createInitialisedSingleRepoFixture(["init"]);
  });
  afterEach(() => fx.cleanup());

  test("Three rename findings make one task", async () => {
    const run = await approveWith(fx.root, [
      finding("src/a.test.ts", "rename alpha"),
      finding("src/b.test.ts", "rename beta"),
      finding("src/c.test.ts", "rename gamma"),
    ]);
    const fixes = run?.tasks.filter((t) => t.kind === "review-fix").map((t) => t.id);
    expect(fixes).toEqual(["fix-app-1-1"]);
    const text = pack(fx.root, "fix-app-1-1");
    for (const problem of ["rename alpha", "rename beta", "rename gamma"])
      expect(text).toContain(problem);
  });

  test("Mixed findings stay separate", async () => {
    const run = await approveWith(fx.root, [
      finding("src/a.ts", "source problem"),
      finding("src/b.test.ts", "test problem one"),
      finding("src/c.test.ts", "test problem two"),
    ]);
    const fixes = run?.tasks.filter((t) => t.kind === "review-fix").map((t) => t.id);
    expect(fixes).toEqual(["fix-app-1-1", "fix-app-1-2"]);
    const source = pack(fx.root, "fix-app-1-1");
    expect(source).toContain("source problem");
    expect(source).not.toContain("test problem");
    const batch = pack(fx.root, "fix-app-1-2");
    expect(batch).toContain("test problem one");
    expect(batch).toContain("test problem two");
  });

  test("Prompts mention scenario tags", () => {
    for (const agent of ["tester", "reviewer", "implementer"]) {
      const text = readFileSync(
        join(import.meta.dir, "../../../templates/agents", `${agent}.md`),
        "utf8",
      );
      expect(text).toContain("scenario: <name>");
    }
  });
});
