import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  createSubmoduleFixture,
  type Fixture,
  fixtureGit,
} from "../../../test/fixtures/workspaces.ts";
import { gitOut } from "../../../test/helpers.ts";
import { git } from "../src/exec.ts";
import {
  agentGitEnv,
  CHAINED_HOOK,
  installPrePush,
  LEGACY_CHAINED_HOOK,
  PRE_PUSH_HOOK,
  prePushState,
} from "../src/git/hooks.ts";

/** The pre-push hook text written by 1.0.x. */
const HOOK_1_0_0 = `#!/bin/sh
# ai-factory-hook v1 (installed by Loomwright; reinstalled by \`loomwright init\`, checked by \`doctor\`)
# Agents run with AI_FACTORY_AGENT set while a change is active; they must never push.
if [ -n "$AI_FACTORY_AGENT" ]; then
  echo "loomwright: pushes are blocked for agents while a change is active" >&2
  exit 1
fi
# A pre-push hook that existed before Loomwright was installed still runs.
chained="$(dirname "$0")/pre-push.ai-factory-chained"
if [ -x "$chained" ]; then
  exec "$chained" "$@"
fi
exit 0
`;
const OLD_CHAINED = "#!/bin/sh\necho old-chained-ran >&2\nexit 0\n";

describe("pre-push hook and agent push block", () => {
  let fx: Fixture;
  let backend: string;
  beforeEach(async () => {
    fx = await createSubmoduleFixture();
    backend = join(fx.root, "repos/backend");
    await fixtureGit(backend, "switch", "-q", "-c", "change/x");
    writeFileSync(join(backend, "x.txt"), "x\n");
    await fixtureGit(backend, "add", "x.txt");
    await fixtureGit(backend, "commit", "-q", "-m", "feat: x");
  });
  afterEach(() => fx.cleanup());

  const push = (env: Record<string, string>, ...extra: string[]) =>
    git(["push", ...extra, "origin", "change/x"], { cwd: backend, env });

  const hooksDir = () =>
    gitOut(backend, "rev-parse", "--path-format=absolute", "--git-path", "hooks");

  const writeExec = (path: string, text: string) => {
    writeFileSync(path, text);
    chmodSync(path, 0o755);
  };

  test("push blocked by the new variable", async () => {
    expect((await installPrePush(backend)).status).toBe("installed");
    const agent = await push({ LOOMWRIGHT_AGENT: "1" });
    expect(agent.code).not.toBe(0);
    expect(agent.stderr).toContain(
      "loomwright: pushes are blocked for agents while a change is active",
    );
  });

  test("push blocked by the old variable", async () => {
    await installPrePush(backend);
    const agent = await push({ AI_FACTORY_AGENT: "1" });
    expect(agent.code).not.toBe(0);
    expect(agent.stderr).toContain(
      "loomwright: pushes are blocked for agents while a change is active",
    );
  });

  test("push allowed without either variable", async () => {
    await installPrePush(backend);
    expect((await push({})).code).toBe(0);
  });

  test("the installed hook starts with the new marker", async () => {
    await installPrePush(backend);
    const text = readFileSync(join(await hooksDir(), "pre-push"), "utf8");
    expect(text.startsWith("#!/bin/sh\n# loomwright-hook v1")).toBe(true);
  });

  test("agent git env carries both marker names", () => {
    expect(agentGitEnv({})).toMatchObject({
      LOOMWRIGHT_AGENT: "1",
      AI_FACTORY_AGENT: "1",
      GIT_CONFIG_KEY_0: "url.loomwright-push-blocked://.pushInsteadOf",
    });
  });

  test("an old-marker hook is rewritten in place and a second run is idempotent", async () => {
    const pre = join(await hooksDir(), "pre-push");
    writeExec(pre, HOOK_1_0_0);
    expect((await installPrePush(backend)).status).toBe("updated");
    const text = readFileSync(pre, "utf8");
    expect(text).toBe(PRE_PUSH_HOOK);
    expect(text).not.toContain("ai-factory-hook");
    expect((await installPrePush(backend)).status).toBe("unchanged");
  });

  test("an old chained hook is renamed, not duplicated", async () => {
    const hooks = await hooksDir();
    writeExec(join(hooks, "pre-push"), HOOK_1_0_0);
    writeExec(join(hooks, LEGACY_CHAINED_HOOK), OLD_CHAINED);
    expect((await installPrePush(backend)).status).toBe("updated");
    expect(readFileSync(join(hooks, CHAINED_HOOK), "utf8")).toBe(OLD_CHAINED);
    expect(statSync(join(hooks, CHAINED_HOOK)).mode & 0o111).not.toBe(0);
    expect(existsSync(join(hooks, LEGACY_CHAINED_HOOK))).toBe(false);
    expect((await push({})).stderr).toContain("old-chained-ran");
    expect((await installPrePush(backend)).status).toBe("unchanged");
  });

  test("both chained files present: skipped and nothing modified", async () => {
    const hooks = await hooksDir();
    writeExec(join(hooks, "pre-push"), HOOK_1_0_0);
    writeExec(join(hooks, LEGACY_CHAINED_HOOK), OLD_CHAINED);
    writeExec(join(hooks, CHAINED_HOOK), "#!/bin/sh\nexit 0\n");
    const res = await installPrePush(backend);
    expect(res.status).toBe("skipped");
    if (res.status !== "skipped") throw new Error("expected skipped");
    expect(res.reason).toContain(LEGACY_CHAINED_HOOK);
    expect(res.reason).toContain(CHAINED_HOOK);
    expect(readFileSync(join(hooks, "pre-push"), "utf8")).toBe(HOOK_1_0_0);
    expect(readFileSync(join(hooks, LEGACY_CHAINED_HOOK), "utf8")).toBe(OLD_CHAINED);
    expect(readFileSync(join(hooks, CHAINED_HOOK), "utf8")).toBe("#!/bin/sh\nexit 0\n");
  });

  test("doctor flags an unmigrated hook", async () => {
    writeExec(join(await hooksDir(), "pre-push"), HOOK_1_0_0);
    expect(await prePushState(backend)).toBe("outdated");
    await installPrePush(backend);
    expect(await prePushState(backend)).toBe("installed");
  });

  test("doctor flags a leftover old chained file", async () => {
    const hooks = await hooksDir();
    await installPrePush(backend);
    writeExec(join(hooks, LEGACY_CHAINED_HOOK), OLD_CHAINED);
    expect(await prePushState(backend)).toBe("outdated");
    await installPrePush(backend);
    expect(await prePushState(backend)).toBe("installed");
  });

  test("the agent git env blocks pushes even with --no-verify; fetch still works", async () => {
    const env = agentGitEnv({});
    const res = await push(env, "--no-verify");
    expect(res.code).not.toBe(0);
    expect(res.stderr).toContain("loomwright-push-blocked");
    expect((await git(["fetch", "-q", "origin"], { cwd: backend, env })).code).toBe(0);
  });

  test("agentGitEnv appends to existing GIT_CONFIG_* entries", () => {
    expect(agentGitEnv({ GIT_CONFIG_COUNT: "2" })).toMatchObject({
      GIT_CONFIG_COUNT: "3",
      GIT_CONFIG_KEY_2: "url.loomwright-push-blocked://.pushInsteadOf",
    });
  });

  test("an existing pre-push hook is chained and still runs", async () => {
    const hooks = await gitOut(
      backend,
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "hooks",
    );
    const original = "#!/bin/sh\necho original-hook-ran >&2\nexit 0\n";
    writeFileSync(join(hooks, "pre-push"), original);
    chmodSync(join(hooks, "pre-push"), 0o755);

    expect((await installPrePush(backend)).status).toBe("chained");
    expect(readFileSync(join(hooks, CHAINED_HOOK), "utf8")).toBe(original);
    expect(readFileSync(join(hooks, "pre-push"), "utf8")).toBe(PRE_PUSH_HOOK);
    expect((await push({})).stderr).toContain("original-hook-ran");
    expect((await installPrePush(backend)).status).toBe("unchanged");
  });

  test("a hooksPath inside the working tree (husky) is skipped, not dirtied", async () => {
    await fixtureGit(backend, "config", "core.hooksPath", ".husky");
    const res = await installPrePush(backend);
    expect(res.status).toBe("skipped");
    expect(await gitOut(backend, "status", "--porcelain")).toBe("");
  });
});
