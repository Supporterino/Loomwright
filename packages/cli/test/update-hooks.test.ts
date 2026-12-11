import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ExitCode } from "@loomwright/core/exit-codes";
import { PRE_PUSH_HOOK } from "@loomwright/core/git/hooks";
import { fixtureGit } from "../../../test/fixtures/workspaces.ts";
import { cli } from "../../../test/helpers.ts";

const SNAPSHOT = JSON.parse(
  readFileSync(join(import.meta.dir, "../../../test/fixtures/install-1.0.0.json"), "utf8"),
) as { version: string; files: Record<string, string> };

/** The pre-push hook text written by 1.0.0. */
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
const CHAINED = "#!/bin/sh\necho old-chained-ran >&2\nexit 0\n";

describe("loomwright update migrates the pre-push hook", () => {
  let base: string;
  let root: string;
  beforeEach(async () => {
    base = mkdtempSync(join(tmpdir(), "loomwright-update-hooks-"));
    root = join(base, "app");
    for (const [rel, content] of Object.entries(SNAPSHOT.files)) {
      mkdirSync(dirname(join(root, rel)), { recursive: true });
      writeFileSync(join(root, rel), content);
    }
    await fixtureGit(root, "init", "-q", "-b", "main");
    await fixtureGit(root, "add", "-A");
    await fixtureGit(root, "commit", "-q", "-m", `chore(factory): init v${SNAPSHOT.version}`);
  });
  afterEach(() => rmSync(base, { recursive: true, force: true }));

  const hookFiles = (hooks: string) =>
    readdirSync(hooks)
      .filter((f) => f.startsWith("pre-push") && !f.endsWith(".sample"))
      .sort();

  test("update rewrites an old-marker hook in place", async () => {
    const hooks = join(root, ".git/hooks");
    mkdirSync(hooks, { recursive: true });
    writeFileSync(join(hooks, "pre-push"), HOOK_1_0_0);
    chmodSync(join(hooks, "pre-push"), 0o755);

    const res = await cli(root, "update");
    expect(res.code).toBe(ExitCode.Ok);
    const text = readFileSync(join(hooks, "pre-push"), "utf8");
    expect(text).toBe(PRE_PUSH_HOOK);
    expect(text).toContain("# loomwright-hook v1");
    expect(text).not.toContain("ai-factory-hook");
    expect(hookFiles(hooks)).toEqual(["pre-push"]);

    expect((await cli(root, "update")).code).toBe(ExitCode.Ok);
    expect(readFileSync(join(hooks, "pre-push"), "utf8")).toBe(PRE_PUSH_HOOK);
    expect(hookFiles(hooks)).toEqual(["pre-push"]);
  });

  test("update renames an old chained hook without duplicates", async () => {
    const hooks = join(root, ".git/hooks");
    mkdirSync(hooks, { recursive: true });
    writeFileSync(join(hooks, "pre-push"), HOOK_1_0_0);
    chmodSync(join(hooks, "pre-push"), 0o755);
    writeFileSync(join(hooks, "pre-push.ai-factory-chained"), CHAINED);
    chmodSync(join(hooks, "pre-push.ai-factory-chained"), 0o755);

    expect((await cli(root, "update")).code).toBe(ExitCode.Ok);
    expect(readFileSync(join(hooks, "pre-push"), "utf8")).toBe(PRE_PUSH_HOOK);
    expect(readFileSync(join(hooks, "pre-push.loomwright-chained"), "utf8")).toBe(CHAINED);
    expect(hookFiles(hooks)).toEqual(["pre-push", "pre-push.loomwright-chained"]);
  });
});
