import { describe, expect, test } from "bun:test";
import { rewordRepairPrompt } from "../src/pipeline/prompts.ts";

const omission =
  'MODIFIED "Health endpoint" omits scenario(s) the current spec still has: "Healthy service"';

describe("reword repair prompt", () => {
  test("the omission block names the scenario to keep", () => {
    const prompt = rewordRepairPrompt([omission]);
    expect(prompt).toContain(omission);
    expect(prompt).toContain("Health endpoint");
    expect(prompt).toContain("Healthy service");
    expect(prompt).toContain("must be retained");
    expect(prompt).toContain("Deleting or renaming them is not a fix");
    expect(prompt).toContain("keeps the scenario heading and edits its body");
  });

  test("other issues get no scenario block", () => {
    const prompt = rewordRepairPrompt(['proposal.md lacks a "## Why" section']);
    expect(prompt).toContain('proposal.md lacks a "## Why" section');
    expect(prompt).not.toContain("omits scenario(s)");
    expect(prompt).not.toContain("must be retained");
    expect(prompt).not.toContain("scenario heading");
  });

  test("every issue is listed verbatim, in order, one per line", () => {
    const issues = [omission, "tasks.md has no tasks"];
    const prompt = rewordRepairPrompt(issues);
    expect(prompt).toContain(`- ${issues[0]}\n- ${issues[1]}`);
  });

  test("a non-scenario issue gets no omission guidance", () => {
    const prompt = rewordRepairPrompt([
      'proposal.md lacks a "## Why" section',
      "tasks.md has no tasks",
    ]);
    expect(prompt).toContain('proposal.md lacks a "## Why" section');
    expect(prompt).toContain("tasks.md has no tasks");
    expect(prompt).not.toContain("must be retained");
    expect(prompt).not.toContain("scenario heading");
  });

  test("an empty issue list still returns a prompt with no block", () => {
    const prompt = rewordRepairPrompt([]);
    expect(typeof prompt).toBe("string");
    expect(prompt.length).toBeGreaterThan(0);
    expect(prompt).not.toContain("must be retained");
    expect(prompt).not.toContain("scenario heading");
  });

  test("a tasks.md issue may reword titles and prose but keeps the task plan", () => {
    const prompt = rewordRepairPrompt(["tasks.md:3: checkbox that is not a top-level task line"]);
    expect(prompt).toContain("keep the task plan (ids, deps, touches) as approved");
    expect(prompt).toContain("titles and prose in tasks.md may be reworded");
    expect(prompt).not.toContain("keep tasks.md as approved");
  });

  test("a mixed list lists both issues and adds exactly one block", () => {
    const prompt = rewordRepairPrompt([omission, 'proposal.md lacks a "## Why" section']);
    expect(prompt).toContain(`- ${omission}`);
    expect(prompt).toContain('- proposal.md lacks a "## Why" section');
    expect(prompt.match(/must be retained/g)).toHaveLength(1);
    expect(prompt.match(/is not a fix/g)).toHaveLength(1);
  });
});
