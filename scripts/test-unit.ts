/**
 * Runs the unit tier: every test file whose recorded duration in `test/timings.json` is at
 * most UNIT_BUDGET_MS, in parallel. This is `bun run test:fast` and the factory's per-task
 * `testAffected` gate (ADR 0058); `bun run test` stays the full suite.
 *
 *   bun scripts/test-unit.ts [ignored...]
 *
 * Arguments are ignored: the factory passes the task's changed files, and the whole unit tier
 * runs regardless. Files without a recorded timing are left out until `bun run test:timings`
 * records them, so a new integration test cannot slow the gate down.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Per-file cutoff in milliseconds. The tier runs in about 1.5 s on a 14-core machine. */
export const UNIT_BUDGET_MS = 1500;

/** Bun's own timings file, written by `bun run test:timings` (`--update-timings`). */
export const TIMINGS_FILE = "test/timings.json";

const TEST_FILE = /\.test\.tsx?$/;

/** Test files under `root`, repo-relative with `/`; skips what `bun test` skips. */
export function discoverTestFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (rel: string): void => {
    for (const entry of readdirSync(join(root, rel), { withFileTypes: true })) {
      if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
      const path = rel === "" ? entry.name : `${rel}/${entry.name}`;
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile() && TEST_FILE.test(entry.name)) out.push(path);
    }
  };
  walk("");
  return out.sort();
}

/** The `files` map of a Bun timings file (`{ "version": 1, "files": { path: ms } }`). */
export function parseTimings(text: string): Readonly<Record<string, number>> {
  const parsed = JSON.parse(text) as { version?: unknown; files?: unknown };
  if (parsed.version !== 1 || typeof parsed.files !== "object" || parsed.files === null) {
    throw new Error(`${TIMINGS_FILE} is not a version 1 Bun timings file`);
  }
  return parsed.files as Record<string, number>;
}

export interface Tier {
  /** Recorded at or under the budget: runs. */
  readonly unit: readonly string[];
  /** Recorded over the budget: left to the full suite. */
  readonly slow: readonly string[];
  /** No recorded timing yet: left to the full suite until the next refresh. */
  readonly unknown: readonly string[];
}

export function selectUnitTier(
  files: readonly string[],
  timings: Readonly<Record<string, number>>,
  budgetMs: number = UNIT_BUDGET_MS,
): Tier {
  const unit: string[] = [];
  const slow: string[] = [];
  const unknown: string[] = [];
  for (const file of files) {
    const ms = Object.hasOwn(timings, file) ? timings[file] : undefined;
    if (typeof ms !== "number" || !Number.isFinite(ms)) unknown.push(file);
    else if (ms <= budgetMs) unit.push(file);
    else slow.push(file);
  }
  return { unit, slow, unknown };
}

export function tierSummary(tier: Tier, budgetMs: number = UNIT_BUDGET_MS): string {
  const total = tier.unit.length + tier.slow.length + tier.unknown.length;
  return (
    `unit tier: ${tier.unit.length} of ${total} test files; left to \`bun run test\`: ` +
    `${tier.slow.length} slower than ${budgetMs} ms, ${tier.unknown.length} without a timing` +
    (tier.unknown.length > 0 ? " (record them with `bun run test:timings`)" : "")
  );
}

if (import.meta.main) {
  const root = join(import.meta.dir, "..");
  const timingsPath = join(root, TIMINGS_FILE);
  if (!existsSync(timingsPath)) {
    console.error(`${TIMINGS_FILE} is missing: record it with \`bun run test:timings\``);
    process.exit(1);
  }
  const tier = selectUnitTier(
    discoverTestFiles(root),
    parseTimings(readFileSync(timingsPath, "utf8")),
  );
  if (tier.unit.length === 0) {
    console.error(`no test file is within ${UNIT_BUDGET_MS} ms in ${TIMINGS_FILE}`);
    process.exit(1);
  }
  console.log(tierSummary(tier));
  // `./` makes Bun read each argument as a path, not as a file-name filter.
  const files = tier.unit.map((file) => `./${file}`);
  const run = spawnSync(
    process.execPath,
    ["test", "--timeout", "60000", "--parallel", "--timings", TIMINGS_FILE, ...files],
    { cwd: root, stdio: "inherit" },
  );
  process.exit(run.status ?? 1);
}
