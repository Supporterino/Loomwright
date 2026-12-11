import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  createSingleRepoFixture,
  type Fixture,
  fixtureGit,
} from "../../../test/fixtures/workspaces.ts";
import { git } from "../src/exec.ts";
import { rebaseTaskWorktree } from "../src/git/task-rebase.ts";
import { addTaskWorktree } from "../src/git/worktrees.ts";

const ID = "demo";
const SUM = "src/sum.ts";

describe("rebaseTaskWorktree", () => {
  let fx: Fixture;
  let wt: string;
  let patchFile: string;

  beforeEach(async () => {
    fx = await createSingleRepoFixture();
    await fixtureGit(fx.root, "branch", `change/${ID}`);
    wt = (await addTaskWorktree(fx.root, fx.root, "app", ID, "1.1")).path;
    patchFile = join(fx.base, "stale", "1.1-2.patch");
  });
  afterEach(() => fx.cleanup());

  /** Commits `files` on `change/<id>` without disturbing the checkout on `main`. */
  async function commitOnChange(files: Record<string, string>): Promise<string> {
    await fixtureGit(fx.root, "checkout", "-q", `change/${ID}`);
    for (const [file, text] of Object.entries(files)) writeFileSync(join(fx.root, file), text);
    await fixtureGit(fx.root, "add", "-A");
    await fixtureGit(fx.root, "commit", "-q", "-m", "fix: operator fix");
    const head = await fixtureGit(fx.root, "rev-parse", "HEAD");
    await fixtureGit(fx.root, "checkout", "-q", "main");
    return head;
  }

  const run = () => rebaseTaskWorktree({ worktree: wt, id: ID, patchFile });
  const isAncestor = async (commit: string): Promise<boolean> =>
    (await git(["merge-base", "--is-ancestor", commit, "HEAD"], { cwd: wt })).code === 0;

  test("a worktree that already has the change head is current and left alone", async () => {
    writeFileSync(join(wt, "wip.txt"), "work\n");
    const before = await fixtureGit(wt, "rev-parse", "HEAD");
    const res = await run();
    expect(res).toEqual({ outcome: "current", from: before, onto: before });
    expect(await fixtureGit(wt, "stash", "list")).toBe("");
    expect(readFileSync(join(wt, "wip.txt"), "utf8")).toBe("work\n");
  });

  test("a stale worktree is rebased and keeps tracked and untracked uncommitted work", async () => {
    writeFileSync(join(wt, "task.txt"), "committed\n");
    await fixtureGit(wt, "add", "-A");
    await fixtureGit(wt, "commit", "-q", "-m", "feat: task commit");
    writeFileSync(join(wt, SUM), "// tracked edit\n");
    writeFileSync(join(wt, "wip.txt"), "untracked\n");
    const fix = await commitOnChange({ "fix.txt": "fix\n" });

    const res = await run();

    expect(res.outcome).toBe("rebased");
    expect(res.onto).toBe(fix);
    expect(await isAncestor(fix)).toBe(true);
    expect(readFileSync(join(wt, "fix.txt"), "utf8")).toBe("fix\n");
    expect(readFileSync(join(wt, "task.txt"), "utf8")).toBe("committed\n");
    expect(readFileSync(join(wt, SUM), "utf8")).toBe("// tracked edit\n");
    expect(readFileSync(join(wt, "wip.txt"), "utf8")).toBe("untracked\n");
    expect(await fixtureGit(wt, "stash", "list")).toBe("");
  });

  test("conflicting commits are saved as a patch and the worktree is reset", async () => {
    writeFileSync(join(wt, SUM), "export const stale = 1;\n");
    await fixtureGit(wt, "commit", "-q", "-am", "feat: stale commit");
    writeFileSync(join(wt, "wip.txt"), "uncommitted wip\n");
    const fix = await commitOnChange({ [SUM]: "export const fixed = 2;\n" });

    const res = await run();

    expect(res).toEqual({
      outcome: "reset",
      from: expect.any(String),
      onto: fix,
      patch: patchFile,
    });
    const patch = readFileSync(patchFile, "utf8");
    expect(patch).toContain("export const stale = 1;");
    expect(patch).toContain("uncommitted wip");
    expect(await fixtureGit(wt, "rev-parse", "HEAD")).toBe(fix);
    expect(await fixtureGit(wt, "status", "--porcelain")).toBe("");
    expect(existsSync(join(wt, "wip.txt"))).toBe(false);
    expect(await fixtureGit(wt, "stash", "list")).toBe("");
    expect((await git(["rev-parse", "--verify", "--quiet", "REBASE_HEAD"], { cwd: wt })).code).toBe(
      1,
    );
  });

  test("uncommitted work that conflicts after the rebase is saved and reset", async () => {
    writeFileSync(join(wt, SUM), "export const mine = 1;\n");
    const fix = await commitOnChange({ [SUM]: "export const fixed = 2;\n" });

    const res = await run();

    expect(res.outcome).toBe("reset");
    expect(res.patch).toBe(patchFile);
    expect(readFileSync(patchFile, "utf8")).toContain("export const mine = 1;");
    expect(await fixtureGit(wt, "rev-parse", "HEAD")).toBe(fix);
    expect(await fixtureGit(wt, "status", "--porcelain")).toBe("");
    expect(readFileSync(join(wt, SUM), "utf8")).toBe("export const fixed = 2;\n");
    expect(await fixtureGit(wt, "stash", "list")).toBe("");
  });

  test("parallel rebases of sibling worktrees never mix up each other's stashed work", async () => {
    const other = (await addTaskWorktree(fx.root, fx.root, "app", ID, "1.2")).path;
    const otherPatch = join(fx.base, "stale", "1.2-2.patch");
    writeFileSync(join(wt, "a.txt"), "work of 1.1\n");
    writeFileSync(join(other, "b.txt"), "work of 1.2\n");
    await commitOnChange({ "fix.txt": "fix\n" });

    const [a, b] = await Promise.all([
      run(),
      rebaseTaskWorktree({ worktree: other, id: ID, patchFile: otherPatch }),
    ]);

    expect([a.outcome, b.outcome]).toEqual(["rebased", "rebased"]);
    expect(readFileSync(join(wt, "a.txt"), "utf8")).toBe("work of 1.1\n");
    expect(existsSync(join(wt, "b.txt"))).toBe(false);
    expect(readFileSync(join(other, "b.txt"), "utf8")).toBe("work of 1.2\n");
    expect(existsSync(join(other, "a.txt"))).toBe(false);
    expect(await fixtureGit(wt, "stash", "list")).toBe("");
  });
});
