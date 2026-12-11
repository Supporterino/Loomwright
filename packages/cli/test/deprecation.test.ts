import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FACTORY_VERSION } from "@loomwright/core/version";
import { aliasDeprecationNotice, DEPRECATION_LINE } from "../src/deprecation.ts";

const SPEC_LINE =
  "ai-factory is deprecated and will be removed in 2.0.0; use loomwright instead (set LOOMWRIGHT_NO_DEPRECATION_WARNINGS=1 to hide this).";

describe("aliasDeprecationNotice", () => {
  test("the line names 2.0.0 and matches the spec text", () => {
    expect(DEPRECATION_LINE).toBe(SPEC_LINE);
    expect(DEPRECATION_LINE).toContain("2.0.0");
  });

  test("detection helper returns the line for the alias", () => {
    for (const argv1 of [
      "/usr/local/bin/ai-factory",
      "/x/ai-factory.js",
      "/x/ai-factory.mjs",
      "/x/ai-factory.cjs",
      "/x/ai-factory.ts",
    ]) {
      expect(aliasDeprecationNotice(argv1, {})).toBe(SPEC_LINE);
    }
  });

  test("detection helper returns undefined for other names", () => {
    for (const argv1 of [
      "/usr/local/bin/loomwright",
      "/x/cli.js",
      "/x/ai-factory-foo.js",
      undefined,
    ]) {
      expect(aliasDeprecationNotice(argv1, {})).toBeUndefined();
    }
  });

  test("helper honours suppression", () => {
    const argv1 = "/usr/local/bin/ai-factory";
    expect(
      aliasDeprecationNotice(argv1, { LOOMWRIGHT_NO_DEPRECATION_WARNINGS: "1" }),
    ).toBeUndefined();
    expect(aliasDeprecationNotice(argv1, { LOOMWRIGHT_NO_DEPRECATION_WARNINGS: "0" })).toBe(
      SPEC_LINE,
    );
  });
});

const BIN = join(import.meta.dir, "../src/bin.ts");
let dir: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "loomwright-alias-"));
  for (const name of ["ai-factory", "loomwright"]) {
    writeFileSync(join(dir, `${name}.ts`), `import ${JSON.stringify(BIN)};\n`);
  }
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

function run(name: string, args: string[], extra: Record<string, string> = {}) {
  const env: Record<string, string | undefined> = { ...process.env, ...extra };
  if (!("LOOMWRIGHT_NO_DEPRECATION_WARNINGS" in extra)) {
    delete env.LOOMWRIGHT_NO_DEPRECATION_WARNINGS;
  }
  return spawnSync(process.execPath, [join(dir, `${name}.ts`), ...args], {
    cwd: dir,
    encoding: "utf8",
    env,
  });
}

const count = (stderr: string): number => stderr.split("\n").filter((l) => l === SPEC_LINE).length;

describe("ai-factory entry", () => {
  test("alias invocation warns exactly once and version output unchanged", () => {
    const a = run("ai-factory", ["--version"]);
    expect(a.status).toBe(0);
    expect(a.stdout).toBe(`${FACTORY_VERSION}\n`);
    expect(count(a.stderr)).toBe(1);
    expect(a.stderr).toContain("2.0.0");
  });

  test("no warning under the new name", () => {
    const l = run("loomwright", ["--version"]);
    expect(l.stderr).not.toContain("deprecated");
    expect(l.stdout).toBe(`${FACTORY_VERSION}\n`);
  });

  test("warning suppressed by env", () => {
    const a = run("ai-factory", ["--version"]);
    const s = run("ai-factory", ["--version"], { LOOMWRIGHT_NO_DEPRECATION_WARNINGS: "1" });
    expect(s.stderr).not.toContain("deprecated");
    expect(s.stdout).toBe(a.stdout);
    expect(s.status).toBe(a.status);
  });

  test("exit code preserved on failure", () => {
    const a = run("ai-factory", ["no-such-command"]);
    const l = run("loomwright", ["no-such-command"]);
    expect(a.status).not.toBe(0);
    expect(a.status).toBe(l.status);
    expect(a.stdout).toBe(l.stdout);
    expect(count(a.stderr)).toBe(1);
    expect(l.stderr).not.toContain("deprecated");
  });
});
