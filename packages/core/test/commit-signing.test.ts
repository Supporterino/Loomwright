import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CommitTimeoutError } from "../src/errors.ts";
import { gitOk } from "../src/exec.ts";
import { clearPendingCommit, commitAll, readPendingCommit } from "../src/git/commit.ts";
import { mergeTask } from "../src/git/merge-queue.ts";
import { commitTimeoutMs, setCommitSigning } from "../src/git/signing.ts";
import { addTaskWorktree } from "../src/git/worktrees.ts";

setDefaultTimeout(30_000);

const BIN = join(import.meta.dir, "../../../test/fixtures/bin");
const ENV_KEYS = [
  "LOOMWRIGHT_COMMIT_TIMEOUT_MS",
  "AI_FACTORY_COMMIT_TIMEOUT_MS",
  "GIT_CONFIG_GLOBAL",
  "GIT_CONFIG_NOSYSTEM",
];

describe("commit signing", () => {
  let tmp: string;
  let repo: string;
  let hang: string;
  let sign: string;
  const saved = new Map<string, string | undefined>();

  const git = (cwd: string, ...args: string[]) => gitOk(args, { cwd, timeoutMs: 20_000 });

  beforeEach(async () => {
    for (const k of ENV_KEYS) saved.set(k, process.env[k]);
    process.env.GIT_CONFIG_GLOBAL = "/dev/null";
    process.env.GIT_CONFIG_NOSYSTEM = "1";
    tmp = mkdtempSync(join(tmpdir(), "commit-signing-"));
    for (const name of ["gpg-hang", "gpg-sign"]) {
      copyFileSync(join(BIN, name), join(tmp, name));
      chmodSync(join(tmp, name), 0o755);
    }
    hang = join(tmp, "gpg-hang");
    sign = join(tmp, "gpg-sign");
    repo = join(tmp, "app");
    mkdirSync(repo);
    await git(repo, "init", "-q", "-b", "main");
    await git(repo, "config", "user.name", "Fixture");
    await git(repo, "config", "user.email", "fixture@example.com");
    writeFileSync(join(repo, "a.txt"), "a\n");
    await git(repo, "add", "-A");
    await git(repo, "commit", "-q", "-m", "chore: initial commit");
    await git(repo, "config", "commit.gpgsign", "true");
    await git(repo, "config", "user.signingkey", "STUBKEY");
  });

  afterEach(() => {
    setCommitSigning("inherit");
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(tmp, { recursive: true, force: true });
  });

  const useSigner = (program: string) => git(repo, "config", "gpg.program", program);
  const headObject = () => git(repo, "cat-file", "commit", "HEAD");

  test("Signing disabled with a hanging signer", async () => {
    await useSigner(hang);
    setCommitSigning(false);
    writeFileSync(join(repo, "b.txt"), "b\n");
    const started = performance.now();
    expect(await commitAll(repo, "feat: b")).toBeDefined();
    expect(performance.now() - started).toBeLessThan(10_000);
    expect(await headObject()).not.toContain("gpgsig");
  });

  test("Inherit keeps signing", async () => {
    await useSigner(sign);
    writeFileSync(join(repo, "b.txt"), "b\n");
    await commitAll(repo, "feat: b");
    expect(await headObject()).toContain("gpgsig");
  });

  test("Locked signer during a task commit is replayed by the merge after unlocking", async () => {
    await git(repo, "switch", "-q", "-c", "change/x");
    const worktree = await addTaskWorktree(tmp, repo, "app", "x", "1.1");
    await useSigner(hang);
    process.env.AI_FACTORY_COMMIT_TIMEOUT_MS = "1000";
    writeFileSync(join(worktree.path, "b.txt"), "b\n");

    const error = await commitAll(worktree.path, "feat: b", { "Change-Id": "x" }).catch(
      (err: unknown) => err,
    );
    expect(error).toBeInstanceOf(CommitTimeoutError);
    const message = error instanceof Error ? error.message : "";
    expect(message).toContain("commit signing timed out");
    expect(message).toContain(hang);
    expect(message).toContain("timed out in app (");
    const lock = await git(worktree.path, "rev-parse", "--absolute-git-dir");
    expect(existsSync(join(lock, "index.lock"))).toBe(false);
    expect(await readPendingCommit(worktree.path)).toEqual({
      subject: "feat: b",
      trailers: { "Change-Id": "x" },
    });

    await useSigner(sign);
    const merged = await mergeTask({
      repoDir: repo,
      id: "x",
      worktree,
      regate: async () => true,
    });
    expect(merged.status).toBe("merged");
    expect(await headObject()).toContain("stub-signature");
    expect(await git(repo, "log", "-1", "--format=%s%n%b")).toContain("Change-Id: x");
  });

  test("scenario: the merge replay preserves the pending body", async () => {
    await git(repo, "switch", "-q", "-c", "change/x");
    const worktree = await addTaskWorktree(tmp, repo, "app", "x", "1.1");
    await useSigner(hang);
    process.env.AI_FACTORY_COMMIT_TIMEOUT_MS = "1000";
    writeFileSync(join(worktree.path, "b.txt"), "b\n");

    const error = await commitAll(
      worktree.path,
      "fix(review): 🐛 address finding",
      { "Change-Id": "x", Task: "1.1" },
      "The full task title",
    ).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(CommitTimeoutError);

    await useSigner(sign);
    const merged = await mergeTask({
      repoDir: repo,
      id: "x",
      worktree,
      regate: async () => true,
    });
    expect(merged.status).toBe("merged");
    expect(await git(repo, "log", "-1", "--format=%s")).toBe("fix(review): 🐛 address finding");
    expect(await git(repo, "log", "-1", "--format=%b")).toBe(
      "The full task title\n\nChange-Id: x\nTask: 1.1",
    );
  });

  test("scenario: the pending marker keeps the body across a timeout", async () => {
    await git(repo, "switch", "-q", "-c", "change/x");
    const worktree = await addTaskWorktree(tmp, repo, "app", "x", "1.1");
    await useSigner(hang);
    process.env.AI_FACTORY_COMMIT_TIMEOUT_MS = "1000";
    writeFileSync(join(worktree.path, "b.txt"), "b\n");

    const error = await commitAll(
      worktree.path,
      "feat: b",
      { "Change-Id": "x", Task: "1.1" },
      "The full task title",
    ).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(CommitTimeoutError);
    const pending = await readPendingCommit(worktree.path);
    expect(pending).toEqual({
      subject: "feat: b",
      trailers: { "Change-Id": "x", Task: "1.1" },
      body: "The full task title",
    });

    await useSigner(sign);
    if (pending === undefined) throw new Error("expected a pending commit marker");
    await commitAll(worktree.path, pending.subject, pending.trailers, pending.body);
    await clearPendingCommit(worktree.path);
    expect(await git(worktree.path, "log", "-1", "--format=%s")).toBe("feat: b");
    expect(await git(worktree.path, "log", "-1", "--format=%b")).toBe(
      "The full task title\n\nChange-Id: x\nTask: 1.1",
    );
  });
});

describe("commit and doctor signing timeouts under either name (commit)", () => {
  test("the new name alone sets the commit timeout", () => {
    expect(commitTimeoutMs({ LOOMWRIGHT_COMMIT_TIMEOUT_MS: "1500" })).toBe(1500);
  });

  test("the old name alone still sets the commit timeout", () => {
    expect(commitTimeoutMs({ AI_FACTORY_COMMIT_TIMEOUT_MS: "1000" })).toBe(1000);
  });

  test("the new name wins when both are set", () => {
    expect(
      commitTimeoutMs({
        LOOMWRIGHT_COMMIT_TIMEOUT_MS: "1500",
        AI_FACTORY_COMMIT_TIMEOUT_MS: "1000",
      }),
    ).toBe(1500);
  });

  test("neither name gives the 120 s default", () => {
    expect(commitTimeoutMs({})).toBe(120000);
  });
});
