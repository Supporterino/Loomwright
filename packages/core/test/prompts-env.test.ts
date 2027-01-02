import { expect, test } from "bun:test";
import { Finding } from "../src/handoff/schema.ts";
import { findingTouches, testerPrompt } from "../src/pipeline/prompts.ts";
import { TaskState } from "../src/state/run.ts";

const task = TaskState.parse({
  id: "1.1",
  title: "t",
  repo: "app",
  deps: [],
  touches: [],
  status: "pending",
});

test("tester prompt uses the new workspace variable", () => {
  const prompt = testerPrompt({
    task,
    spec: "spec",
    testGlobs: ["**/*.test.ts"],
    gates: [],
    instructions: ["docs/testing.md"],
  });
  expect(prompt).toContain("`$LOOMWRIGHT_WORKSPACE/<path>`");
  expect(prompt).not.toContain("$AI_FACTORY_WORKSPACE");
});

const finding = (file?: string): Finding => ({
  severity: "should",
  ...(file === undefined ? {} : { file }),
  what: "what",
  problem: "problem",
  fix: "fix",
  impact: "impact",
});

test("Finding handoff schema accepts optional touches: A finding with touches parses", () => {
  const parsed = Finding.safeParse({
    ...finding("src/a.ts"),
    touches: ["src/b.ts", "templates/plugin/factory-plugin.txt"],
  });
  expect(parsed.success).toBe(true);
  if (!parsed.success) return;
  expect(parsed.data.touches).toEqual(["src/b.ts", "templates/plugin/factory-plugin.txt"]);
});

test("Finding handoff schema accepts optional touches: A finding without touches still parses", () => {
  expect(Finding.safeParse(finding("src/a.ts")).success).toBe(true);
});

test("Finding handoff schema accepts optional touches: Non-string touches entries are rejected", () => {
  expect(Finding.safeParse({ ...finding("src/a.ts"), touches: [42] }).success).toBe(false);
  expect(Finding.safeParse({ ...finding("src/a.ts"), touches: "src/a.ts" }).success).toBe(false);
});

test("Finding touches derive from finding files: Two findings for different files return both paths", () => {
  expect(findingTouches([finding("src/a.ts"), finding("src/b.ts")])).toEqual([
    "src/a.ts",
    "src/b.ts",
  ]);
});

test("Finding touches derive from finding files: Duplicate and unusable files are filtered", () => {
  const findings = [
    finding("src/a.ts"),
    finding("src/a.ts"),
    finding("/etc/passwd"),
    finding("src\\a.ts"),
    finding("src/../a.ts"),
    finding(""),
  ];
  expect(findingTouches(findings)).toEqual(["src/a.ts"]);
});

test("Finding touches derive from finding files: No finding names a usable file", () => {
  expect(findingTouches([finding(), finding("/etc/passwd"), finding("")])).toEqual(["**"]);
});

test("Finding touches derive from finding files: first-seen order is kept", () => {
  expect(findingTouches([finding("src/b.ts"), finding("src/a.ts"), finding("src/b.ts")])).toEqual([
    "src/b.ts",
    "src/a.ts",
  ]);
});
