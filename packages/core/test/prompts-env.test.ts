import { expect, test } from "bun:test";
import { Finding } from "../src/handoff/schema.ts";
import {
  findingPack,
  findingTouches,
  reviewPrompt,
  testerPrompt,
} from "../src/pipeline/prompts.ts";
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

const finding = (file?: string, touches?: string[]): Finding => ({
  severity: "should",
  ...(file === undefined ? {} : { file }),
  ...(touches === undefined ? {} : { touches }),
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

// scenario: Helper tests cover union, dedupe and invalid entries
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

test("Finding touches derive from finding files: A finding's file and touches are combined in order", () => {
  const f = finding("src/a.ts", [
    "src/b.ts",
    "templates/plugin/factory-plugin.txt",
    "src/a.ts",
    "../escape.ts",
    "/abs.ts",
    "src\\bad.ts",
    "",
  ]);
  expect(findingTouches([f])).toEqual([
    "src/a.ts",
    "src/b.ts",
    "templates/plugin/factory-plugin.txt",
  ]);
});

test("Finding touches derive from finding files: A finding with only usable touches returns those", () => {
  const f = finding(undefined, ["src/a.ts", "/etc/passwd"]);
  expect(findingTouches([f])).toEqual(["src/a.ts"]);
});

test("Finding touches derive from finding files: Batched findings merge touches without duplicates", () => {
  const findings = [finding("src/a.ts", ["src/shared.ts"]), finding("src/b.ts", ["src/shared.ts"])];
  expect(findingTouches(findings)).toEqual(["src/a.ts", "src/shared.ts", "src/b.ts"]);
});

test("Reviewer and tester prompts request full fix touches: Reviewer prompt asks for the additional files", () => {
  const prompt = reviewPrompt({
    id: "c",
    repo: { name: "app", path: ".", role: "code", languages: [] },
    base: "main",
    head: "change/c",
    spec: "spec",
    profiles: [],
  });
  expect(prompt).toContain("`touches`");
  expect(prompt).toContain("every additional repo-relative path or glob");
  expect(prompt).toContain("including docs and generated files required by project instructions");
});

test("Reviewer and tester prompts request full fix touches: Tester prompt asks for the additional files", () => {
  const prompt = testerPrompt({
    task,
    spec: "spec",
    testGlobs: ["**/*.test.ts"],
    gates: [],
  });
  expect(prompt).toContain("`touches`");
  expect(prompt).toContain("every additional repo-relative path or glob");
  expect(prompt).toContain("including docs and generated files required by project instructions");
});

test("Reviewer and tester prompts request full fix touches: Finding pack lists additional touches", () => {
  const pack = findingPack(finding("src/a.ts", ["src/b.ts"]));
  expect(pack).toContain("- Location: src/a.ts");
  expect(pack).toContain("src/b.ts");
});

test("Reviewer and tester prompts request full fix touches: Finding pack lists only usable deduplicated touches", () => {
  const pack = findingPack(
    finding("src/a.ts", ["src/a.ts", "src/../x.ts", "", "src/b.ts", "src/b.ts"]),
  );
  expect(pack).toContain("- Additional files to edit: src/b.ts");
  expect(pack).not.toContain("src/../x.ts");
  expect(pack.match(/src\/a\.ts/g)).toHaveLength(1);
  expect(pack.match(/src\/b\.ts/g)).toHaveLength(1);
});

test("Reviewer and tester prompts request full fix touches: Finding pack omits the touches line when nothing usable remains", () => {
  const pack = findingPack(finding("src/a.ts", ["src/a.ts", "src/../x.ts", "/abs.ts", ""]));
  expect(pack).not.toContain("Additional files to edit");
});
