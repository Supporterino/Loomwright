import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { readFactoryEnv } from "@loomwright/core/legacy-names";

const ROOT = join(import.meta.dir, "../../..");
const REPETITIONS = 3;
const WATCH_SUITE = "packages/cli/test/state-commands.test.ts";

function tail(text: string, limit = 2_000): string {
  return text.length <= limit ? text : text.slice(text.length - limit);
}

describe("the status --watch suite is deterministic", () => {
  // Opt-in stress test (ADR-0056): LOOMWRIGHT_STRESS=1 (or the deprecated AI_FACTORY_STRESS=1) runs it.
  test.skipIf(readFactoryEnv(process.env, "STRESS") !== "1")(
    `repeated parallel runs stay green (${REPETITIONS} repetitions)`,
    () => {
      const failures: string[] = [];
      for (let repetition = 1; repetition <= REPETITIONS; repetition += 1) {
        // No `-t` filter: every watch test must repeat, including the ones that do not mention watch.
        const run = spawnSync(
          process.execPath,
          ["test", WATCH_SUITE, "--parallel", "--timeout", "60000"],
          { cwd: ROOT, encoding: "utf8" },
        );
        if (run.status !== 0) {
          failures.push(
            `repetition ${repetition} exited ${String(run.status)}\n${tail(run.stdout)}${tail(run.stderr)}`,
          );
        }
      }
      expect(failures).toEqual([]);
    },
    180_000,
  );
});
