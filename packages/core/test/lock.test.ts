import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildLock,
  LOCK_FILE,
  LOCK_VERSION,
  type LockEntry,
  readLock,
  serializeLock,
} from "../src/lock/lock.ts";
import { opencodeRequirement } from "../src/runtime/adapters/opencode/features.ts";
import { OPENCODE } from "../src/versions.ts";

function entry(template: string): LockEntry {
  return {
    template,
    templateVersion: "1.0.0",
    mode: "file",
    sha256: "a".repeat(64),
    blob: "b".repeat(40),
  };
}

/** The expression `syncWorkspace` passes as the third argument. */
function effectiveFloor(roles: Record<string, string[]>): string {
  return opencodeRequirement({ mcp: { roles } })?.min ?? OPENCODE.min;
}

describe("buildLock opencode pin", () => {
  test("the lock records the base range", () => {
    const lock = buildLock({});
    expect(lock.tools.opencode).toEqual({
      min: "2.1.2",
      maxExclusive: "3.0.0",
      tested: "2.2.0",
    });
    expect(buildLock({}, {}).tools.opencode).toEqual(lock.tools.opencode);
    expect(lock.lockVersion).toBe(LOCK_VERSION);
  });

  test("the lock records the effective floor", () => {
    const enabled = buildLock({}, {}, effectiveFloor({ implementer: ["mantine_*"] }));
    expect(enabled.tools.opencode.min).toBe("2.2.0");
    const disabled = buildLock({}, {}, effectiveFloor({}));
    expect(disabled.tools.opencode.min).toBe("2.1.2");
  });

  test("an empty mcp.roles keeps the base floor", () => {
    const lock = buildLock({}, {}, effectiveFloor({ implementer: [] }));
    expect(lock.tools.opencode).toEqual({
      min: "2.1.2",
      maxExclusive: "3.0.0",
      tested: "2.2.0",
    });
  });

  test("an overridden opencode floor keeps the ceiling and tested pin", () => {
    expect(buildLock({}, {}, "2.2.0").tools.opencode).toEqual({
      min: "2.2.0",
      maxExclusive: "3.0.0",
      tested: "2.2.0",
    });
    // Not special-cased: the base floor passed explicitly equals the default.
    expect(buildLock({}, {}, "2.1.2").tools.opencode).toEqual(buildLock({}).tools.opencode);
  });

  test("the lock records the wider range", () => {
    expect(buildLock({}).tools.openspec).toEqual({
      min: "1.10.0",
      maxExclusive: "3.0.0",
      tested: "2.2.0",
    });
  });

  test("the other pins keep their version-range shape", () => {
    const lock = buildLock({}, {}, "2.2.0");
    expect(lock.tools.git).toEqual({ min: "2.31.0", tested: "2.54.0" });
    expect(lock.tools.openspec).toEqual({
      min: "1.10.0",
      maxExclusive: "3.0.0",
      tested: "2.2.0",
    });
    expect(lock.tools.graphify).toEqual({
      min: "0.9.93",
      maxExclusive: "0.10.0",
      tested: "0.9.93",
    });
  });
});

describe("buildLock addons and managed entries", () => {
  test("addons are unaffected by the opencode floor", () => {
    expect(buildLock({}, {}, "2.2.0").addons).toEqual({});
  });

  test("the managed map is sorted by key", () => {
    const lock = buildLock({ b: entry("b"), a: entry("a"), c: entry("c") });
    expect(Object.keys(lock.managed)).toEqual(["a", "b", "c"]);
  });
});

describe("buildLock openspec installed version", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  test("the installed version is recorded and round-trips", () => {
    const lock = buildLock({}, {}, OPENCODE.min, "2.2.1");
    expect(lock.tools.openspec.installed).toBe("2.2.1");
    const root = mkdtempSync(join(tmpdir(), "factory-lock-"));
    dirs.push(root);
    writeFileSync(join(root, LOCK_FILE), serializeLock(lock));
    expect(readLock(root)).toEqual(lock);
  });

  test("an old lock without the field still parses", () => {
    const { installed: _i, ...pin } = buildLock({}, {}, OPENCODE.min, "2.2.1").tools.openspec;
    const old = { ...buildLock({}), tools: { ...buildLock({}).tools, openspec: pin } };
    const root = mkdtempSync(join(tmpdir(), "factory-lock-"));
    dirs.push(root);
    writeFileSync(join(root, LOCK_FILE), JSON.stringify(old));
    expect(readLock(root)?.tools.openspec.installed).toBeUndefined();
    expect("installed" in buildLock({}).tools.openspec).toBe(false);
  });

  test("a version 1 lock still parses", () => {
    const { installed: _i, ...pin } = buildLock({}).tools.openspec;
    const old = {
      ...buildLock({}),
      lockVersion: 1,
      tools: { ...buildLock({}).tools, openspec: pin },
    };
    const root = mkdtempSync(join(tmpdir(), "factory-lock-"));
    dirs.push(root);
    writeFileSync(join(root, LOCK_FILE), JSON.stringify(old));
    expect(readLock(root)?.lockVersion).toBe(1);
    expect(LOCK_VERSION).toBe(2);
  });

  test("a lock newer than this CLI reads is named, not reported as invalid", () => {
    const root = mkdtempSync(join(tmpdir(), "factory-lock-"));
    dirs.push(root);
    writeFileSync(join(root, LOCK_FILE), JSON.stringify({ lockVersion: 99, extra: true }));
    expect(() => readLock(root)).toThrow("newer than this CLI reads");
  });
});
