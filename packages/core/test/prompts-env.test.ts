import { expect, test } from "bun:test";
import { testerPrompt } from "../src/pipeline/prompts.ts";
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
