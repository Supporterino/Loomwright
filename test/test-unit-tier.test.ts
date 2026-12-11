import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  discoverTestFiles,
  parseTimings,
  selectUnitTier,
  TIMINGS_FILE,
  tierSummary,
  UNIT_BUDGET_MS,
} from "../scripts/test-unit.ts";

// The unit tier is `bun run test:fast` and the factory's per-task testAffected gate (ADR 0058).

const repoRoot = join(import.meta.dir, "..");

describe("selectUnitTier", () => {
  test("files at or under the budget run, slower and unrecorded ones are left out", () => {
    const tier = selectUnitTier(
      ["a.test.ts", "b.test.ts", "c.test.ts", "d.test.ts"],
      { "a.test.ts": 10, "b.test.ts": 1500, "c.test.ts": 1501 },
      1500,
    );
    expect(tier).toEqual({
      unit: ["a.test.ts", "b.test.ts"],
      slow: ["c.test.ts"],
      unknown: ["d.test.ts"],
    });
  });

  test("timings for files that no longer exist are ignored", () => {
    const tier = selectUnitTier(["a.test.ts"], { "a.test.ts": 5, "gone.test.ts": 5 });
    expect(tier.unit).toEqual(["a.test.ts"]);
    expect(tier.slow).toEqual([]);
    expect(tier.unknown).toEqual([]);
  });

  test("a non-numeric or inherited timing counts as unrecorded", () => {
    const timings = JSON.parse('{"a.test.ts": "fast"}') as Record<string, number>;
    expect(selectUnitTier(["a.test.ts", "constructor"], timings).unknown).toEqual([
      "a.test.ts",
      "constructor",
    ]);
  });

  test("the summary names the counts and the refresh command when files are unrecorded", () => {
    const summary = tierSummary({ unit: ["a"], slow: ["b", "c"], unknown: ["d"] }, 1500);
    expect(summary).toContain("unit tier: 1 of 4 test files");
    expect(summary).toContain("2 slower than 1500 ms, 1 without a timing");
    expect(summary).toContain("bun run test:timings");
    expect(tierSummary({ unit: ["a"], slow: [], unknown: [] })).not.toContain("test:timings");
  });
});

describe("discoverTestFiles", () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  test("finds .test.ts and .test.tsx files and skips node_modules and dot-directories", () => {
    dir = mkdtempSync(join(tmpdir(), "loomwright-unit-tier-"));
    const root = dir;
    const files = [
      "test/a.test.ts",
      "packages/x/test/b.test.tsx",
      "packages/x/test/helper.ts",
      "node_modules/dep/c.test.ts",
      "packages/x/node_modules/dep/d.test.ts",
      ".factory/worktrees/t/e.test.ts",
    ];
    for (const file of files) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), "");
    }
    expect(discoverTestFiles(root)).toEqual(["packages/x/test/b.test.tsx", "test/a.test.ts"]);
  });
});

describe("the committed tier", () => {
  test("test/timings.json is a version 1 Bun timings file", () => {
    expect(() => parseTimings('{"version": 2, "files": {}}')).toThrow("version 1");
    const timings = parseTimings(readFileSync(join(repoRoot, TIMINGS_FILE), "utf8"));
    expect(Object.keys(timings).length).toBeGreaterThan(0);
  });

  test("the unit tier is not empty and leaves the slow integration suites out", () => {
    const timings = parseTimings(readFileSync(join(repoRoot, TIMINGS_FILE), "utf8"));
    const tier = selectUnitTier(discoverTestFiles(repoRoot), timings);
    expect(tier.unit.length).toBeGreaterThan(0);
    expect(tier.unit.every((file) => (timings[file] ?? Infinity) <= UNIT_BUDGET_MS)).toBe(true);
    expect(tier.unit).toContain("test/test-unit-tier.test.ts");
  });

  test("test:fast and the factory's test:affected gate run the tier; test:timings refreshes it", () => {
    const pkg = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };
    expect(pkg.scripts["test:fast"]).toBe("bun scripts/test-unit.ts");
    expect(pkg.scripts["test:affected"]).toBe("bun scripts/test-unit.ts");
    expect(pkg.scripts["test:timings"]).toBe(
      `bun test --timeout 60000 --parallel --timings ${TIMINGS_FILE} --update-timings`,
    );
    const config = readFileSync(join(repoRoot, "factory.config.jsonc"), "utf8");
    expect(config).toContain('"testAffected": "test:affected"');
  });
});
