import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fixtureGit } from "../../../test/fixtures/workspaces.ts";
import {
  captureEnvironment,
  loomwrightCheckout,
  toolVersion,
  UNAVAILABLE,
  UNKNOWN,
} from "../src/bench/environment.ts";
import { Environment } from "../src/bench/result.ts";
import { FACTORY_VERSION } from "../src/version.ts";

const ROOT = join(import.meta.dir, "..", "..", "..");
const STUB_ENV: NodeJS.ProcessEnv = {
  PATH: `${join(ROOT, "test/fixtures/bin")}:${dirname(process.execPath)}`,
};
const EMPTY_ENV: NodeJS.ProcessEnv = { PATH: "" };
const base = { models: { spec: "anthropic/x" }, repeat: 3, benchConfigHash: "abc123" };

const dirs: string[] = [];
function tmp(): string {
  const dir = mkdtempSync(join(tmpdir(), "bench-env-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("environment capture", () => {
  test("loomwrightCheckout is the repo root", () => {
    expect(loomwrightCheckout()).toBe(ROOT);
  });

  test("tool versions come from the stubs on PATH", async () => {
    expect(await toolVersion("opencode", STUB_ENV)).toBe("2.2.0");
    expect(await toolVersion("graphify", STUB_ENV)).toBe("0.9.93");
  });

  test("scenario: a missing binary does not fail the run (unavailable and the run proceeds)", async () => {
    const env = await captureEnvironment({ ...base, env: EMPTY_ENV, checkout: tmp() });
    expect(env.opencode).toBe(UNAVAILABLE);
    expect(env.openspec).toBe(UNAVAILABLE);
    expect(env.graphify).toBe(UNAVAILABLE);
  });

  test("the version comes from the CLI and inputs are echoed", async () => {
    const env = await captureEnvironment({ ...base, env: EMPTY_ENV, checkout: tmp() });
    expect(env.loomwright.version).toBe(FACTORY_VERSION);
    expect(env.repeat).toBe(3);
    expect(env.models).toEqual(base.models);
    expect(env.benchConfigHash).toBe("abc123");
    expect(env.platform).toMatch(/^\w+-\w+$/);
    expect(Environment.parse(env)).toEqual(env);
  });

  test("a checkout that is not a git repo has an unknown sha", async () => {
    const env = await captureEnvironment({ ...base, env: EMPTY_ENV, checkout: tmp() });
    expect(env.loomwright.gitSha).toBe(UNKNOWN);
    expect(env.loomwright.dirty).toBeNull();
  });

  test("a git checkout records its sha and dirty flag", async () => {
    const dir = tmp();
    mkdirSync(dir, { recursive: true });
    await fixtureGit(dir, "init", "-q", "-b", "main");
    writeFileSync(join(dir, "a.txt"), "a");
    await fixtureGit(dir, "add", "-A");
    await fixtureGit(dir, "commit", "-q", "-m", "init");
    const clean = await captureEnvironment({ ...base, env: EMPTY_ENV, checkout: dir });
    expect(clean.loomwright.gitSha).toMatch(/^[0-9a-f]{40}$/);
    expect(clean.loomwright.dirty).toBe(false);
    writeFileSync(join(dir, "untracked.txt"), "x");
    const dirty = await captureEnvironment({ ...base, env: EMPTY_ENV, checkout: dir });
    expect(dirty.loomwright.gitSha).toBe(clean.loomwright.gitSha);
    expect(dirty.loomwright.dirty).toBe(true);
  });
});
