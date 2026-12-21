import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, copyFileSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DoctorReport } from "@loomwright/core/doctor/doctor";
import {
  createInitialisedSingleRepoFixture,
  type Fixture,
  fixtureGit,
} from "../../../test/fixtures/workspaces.ts";
import { cli } from "../../../test/helpers.ts";

const BIN = join(import.meta.dir, "../../../test/fixtures/bin");
const leftovers = (root: string): string[] =>
  readdirSync(root).filter((n) => n.startsWith("loomwright-sign-"));

describe("doctor commit signing", () => {
  let fx: Fixture;
  const savedTimeout = process.env.AI_FACTORY_DOCTOR_SIGN_TIMEOUT_MS;
  afterEach(() => {
    if (savedTimeout === undefined) delete process.env.AI_FACTORY_DOCTOR_SIGN_TIMEOUT_MS;
    else process.env.AI_FACTORY_DOCTOR_SIGN_TIMEOUT_MS = savedTimeout;
    fx.cleanup();
  });

  async function signingCheck() {
    const res = await cli(fx.root, "doctor", "--json");
    const report: DoctorReport = JSON.parse(res.out);
    return report.checks.find((c) => c.name === "commit signing");
  }

  async function stub(name: string): Promise<string> {
    const path = join(fx.base, name);
    copyFileSync(join(BIN, name), path);
    chmodSync(path, 0o755);
    await fixtureGit(fx.root, "config", "commit.gpgsign", "true");
    await fixtureGit(fx.root, "config", "gpg.program", path);
    await fixtureGit(fx.root, "config", "user.signingkey", "TEST");
    return path;
  }

  test("signer hangs during doctor: fails, names the program, suggests commits.sign false", async () => {
    fx = await createInitialisedSingleRepoFixture(["init", "--no-graph"]);
    const path = await stub("gpg-hang");
    process.env.AI_FACTORY_DOCTOR_SIGN_TIMEOUT_MS = "1000";
    // Other test files run in parallel and also create loomwright-sign-* dirs in tmpdir();
    // point this check's os.tmpdir() at a private root so the leftovers assertion is isolated.
    const savedTmpdir = process.env.TMPDIR;
    const tmpHome = mkdtempSync(join(tmpdir(), "doctor-signing-home-"));
    try {
      process.env.TMPDIR = tmpHome;
      const before = leftovers(tmpHome);
      const check = await signingCheck();
      expect(check?.status).toBe("fail");
      expect(check?.detail).toContain(path);
      expect(check?.fix).toContain('"sign": false');
      expect(leftovers(tmpHome)).toEqual(before);
    } finally {
      if (savedTmpdir === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = savedTmpdir;
      rmSync(tmpHome, { recursive: true, force: true });
    }
  });

  test("signing not enabled (commit.gpgsign=false): the check is skipped", async () => {
    fx = await createInitialisedSingleRepoFixture(["init", "--no-graph"]);
    await fixtureGit(fx.root, "config", "commit.gpgsign", "false");
    const check = await signingCheck();
    expect(check?.status).toBe("ok");
    expect(check?.detail).toContain("skipped");
  });

  test("signing not enabled (commit.gpgsign unset): the check is skipped", async () => {
    fx = await createInitialisedSingleRepoFixture(["init", "--no-graph"]);
    // Neither the local repo nor an empty global config sets it, whatever the host has.
    await fixtureGit(fx.root, "config", "--unset-all", "commit.gpgsign").catch(() => undefined);
    const savedGlobal = process.env.GIT_CONFIG_GLOBAL;
    process.env.GIT_CONFIG_GLOBAL = "/dev/null";
    try {
      const check = await signingCheck();
      expect(check?.status).toBe("ok");
      expect(check?.detail).toContain("skipped");
    } finally {
      if (savedGlobal === undefined) delete process.env.GIT_CONFIG_GLOBAL;
      else process.env.GIT_CONFIG_GLOBAL = savedGlobal;
    }
  });

  test("a working signer passes", async () => {
    fx = await createInitialisedSingleRepoFixture(["init", "--no-graph"]);
    const path = await stub("gpg-sign");
    const check = await signingCheck();
    expect(check?.status).toBe("ok");
    expect(check?.detail).toContain(path);
  });
});
