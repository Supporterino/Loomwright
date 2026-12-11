import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { eventLogPath } from "@loomwright/core/events/jsonl";
import { RunEvent } from "@loomwright/core/events/protocol";
import { newRun, saveRun } from "@loomwright/core/state/run";
import {
  createInitialisedSingleRepoFixture,
  type Fixture,
} from "../../../test/fixtures/workspaces.ts";

const ID = "add-x";
const BIN = join(import.meta.dir, "../src/bin.ts");

let fx: Fixture;

beforeEach(async () => {
  fx = await createInitialisedSingleRepoFixture(["init", "--no-graph"]);
});

afterEach(() => fx.cleanup());

// Runs the real entry with its output piped into another process, as a shell pipeline would.
function piped(pipeline: string): string {
  const result = spawnSync("sh", ["-c", pipeline], { cwd: fx.root, encoding: "utf8" });
  return result.stdout;
}

describe("CLI output is complete when piped", () => {
  test("Large events output through a pipe", () => {
    const lines: string[] = [];
    for (let seq = 1; seq <= 5000; seq += 1) {
      const event = RunEvent.parse({
        v: 1,
        runId: ID,
        seq,
        ts: "2026-11-17T10:00:00.000Z",
        type: "heartbeat",
        data: { text: `beat ${seq}` },
      });
      lines.push(JSON.stringify(event));
    }
    saveRun(fx.root, newRun(ID, "Add a health endpoint", "implementing"));
    const path = eventLogPath(fx.root, ID);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${lines.join("\n")}\n`);

    // A slow reader fills the pipe, so output is still queued when the command finishes.
    const out = piped(`bun ${BIN} events ${ID} | (sleep 1; wc -l)`);

    expect(Number(out.trim())).toBe(5000);
  }, 60_000);

  test("Error details through a pipe", () => {
    saveRun(fx.root, newRun(ID, "Add a health endpoint", "done"));
    writeFileSync(join(fx.root, "one.txt"), "1\n");
    writeFileSync(join(fx.root, "two.txt"), "2\n");

    const out = piped(`bun ${BIN} land ${ID} 2>&1 | cat`);
    const rows = out.split("\n");
    const at = rows.findIndex((row) => row.startsWith("error:"));

    expect(at).toBeGreaterThanOrEqual(0);
    expect(rows.slice(at + 1, at + 4).every((row) => row.startsWith("  "))).toBe(true);
    expect(rows.slice(at + 1, at + 4).map((row) => row.trim())).toEqual([
      "one.txt",
      "two.txt",
      "commit or stash them first",
    ]);
  }, 60_000);
});
