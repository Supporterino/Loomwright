import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readLock } from "@loomwright/core/lock/lock";
import { loadRun } from "@loomwright/core/state/run";
import { checkTool } from "@loomwright/core/tools";
import {
  createInitialisedSingleRepoFixture,
  type Fixture,
  fixtureGit,
} from "../../../test/fixtures/workspaces.ts";
import { cli, cliWith } from "../../../test/helpers.ts";
import { configureGates, ID, rewordHelpers } from "./reword-shared.ts";

setDefaultTimeout(60_000);

describe("OpenSpec version drift", () => {
  // test/setup.ts pins this to the real devDependency; restore that exact value, never delete it.
  const saved = process.env.AI_FACTORY_OPENSPEC_BIN;
  let fx: Fixture;
  let versionFile: string;

  /** An `openspec` that reports the version in `versionFile` and delegates the rest. */
  function installStub(): void {
    const real = saved;
    if (real === undefined) throw new Error("AI_FACTORY_OPENSPEC_BIN is not set by test/setup.ts");
    const stub = join(fx.root, "..", `openspec-stub-${ID}.sh`);
    versionFile = `${stub}.version`;
    writeFileSync(
      stub,
      `#!/bin/sh\nif [ "$1" = "--version" ]; then cat '${versionFile}'; exit 0; fi\nexec '${real}' "$@"\n`,
    );
    chmodSync(stub, 0o755);
    process.env.AI_FACTORY_OPENSPEC_BIN = stub;
  }
  const report = (version: string): void => writeFileSync(versionFile, `openspec ${version}\n`);

  function setLockInstalled(value: string | undefined): void {
    const file = join(fx.root, "factory.lock.json");
    const lock = JSON.parse(readFileSync(file, "utf8"));
    if (value === undefined) delete lock.tools.openspec.installed;
    else lock.tools.openspec.installed = value;
    writeFileSync(file, `${JSON.stringify(lock, null, 2)}\n`);
  }

  beforeEach(async () => {
    fx = await createInitialisedSingleRepoFixture(["init"]);
    await configureGates(fx.root);
    installStub();
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.AI_FACTORY_OPENSPEC_BIN;
    else process.env.AI_FACTORY_OPENSPEC_BIN = saved;
    fx.cleanup();
  });

  test("init records the installed OpenSpec version in the lock", async () => {
    // The fixture was initialised with the real binary, before the stub was installed.
    if (saved !== undefined) process.env.AI_FACTORY_OPENSPEC_BIN = saved;
    const real = await checkTool("openspec", fx.root);
    expect(real.ok).toBe(true);
    expect(readLock(fx.root)?.tools.openspec.installed).toBe(real.ok ? real.version : undefined);
  });

  test("update records the installed OpenSpec version in the lock", async () => {
    setLockInstalled(undefined);
    report("2.2.1");
    await fixtureGit(fx.root, "commit", "-q", "-am", "test: lock without version");
    const up = await cli(fx.root, "update");
    expect(up.code).toBe(0);
    expect(readLock(fx.root)?.tools.openspec.installed).toBe("2.2.1");
  });

  test("doctor reports lock drift naming both versions", async () => {
    setLockInstalled("2.2.1");
    report("2.3.0");
    const res = await cli(fx.root, "doctor");
    const line = res.out.split("\n").find((l) => l.includes("openspec version"));
    expect(line).toContain("2.3.0");
    expect(line).toContain("2.2.1");
    expect(res.out).toContain("loomwright update");
  });

  test("an old lock without the field gets no OpenSpec drift warning from doctor", async () => {
    setLockInstalled(undefined);
    report("2.3.0");
    const res = await cli(fx.root, "doctor");
    expect(res.out).not.toContain("openspec version");
  });

  test("OpenSpec updated mid-run: approve records the version and reapprove warns", async () => {
    report("2.2.1");
    const runtime = rewordHelpers(() => fx).plainTeam();
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    expect((await cliWith(runtime, fx.root, "approve", ID, "--no-continue")).code).toBe(0);
    expect(loadRun(fx.root, ID)?.toolVersions.openspec).toBe("2.2.1");

    report("2.3.0");
    const proposal = join(fx.root, `openspec/changes/${ID}/proposal.md`);
    writeFileSync(proposal, `${readFileSync(proposal, "utf8")}\n- Also mention the dashboard.\n`);
    await fixtureGit(fx.root, "commit", "-q", "-am", "docs: manual spec edit");
    const re = await cliWith(runtime, fx.root, "reapprove", ID);
    expect(re.out).toContain("OpenSpec changed from 2.2.1 to 2.3.0 since approval");
  });
});
