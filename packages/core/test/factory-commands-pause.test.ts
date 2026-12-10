import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { reduce } from "../src/events/protocol.ts";
import { readEvents } from "../src/events/reader.ts";
import { readActive } from "../src/state/active.ts";
import { loadRun } from "../src/state/run.ts";
import {
  designed,
  fx,
  ID,
  inboxOf,
  pauseDuringImplement,
  script,
  useFactoryFixture,
} from "./factory-commands-shared.ts";

setDefaultTimeout(60_000);

useFactoryFixture();

describe("Factory commands", () => {
  test("a pause is requested and consumed", async () => {
    const h = await designed(script({ delayMs: 300 }));
    const before = loadRun(fx.root, ID);
    // Sentinel under the worktree root: pause must not clean up what the step kept.
    const sentinel = join(fx.root, ".factory", "worktrees", ID, "app", "sentinel");
    mkdirSync(sentinel, { recursive: true });
    writeFileSync(join(sentinel, "kept.txt"), "kept\n");

    const outcome = await pauseDuringImplement(h);
    expect(outcome).toMatchObject({ phase: "paused", detail: "pause requested" });

    const run = loadRun(fx.root, ID);
    expect(before?.branches["."]).toBeDefined();
    expect(run?.phase).toBe("paused");
    expect(run?.pausedReason).toBe("pause requested");
    expect(run?.branches["."]).toEqual(before?.branches["."]);
    expect(run?.branches.app?.branch).toBe(`change/${ID}`);
    expect(run?.tasks.some((task) => task.status === "merged")).toBe(true);
    expect(existsSync(join(sentinel, "kept.txt"))).toBe(true);
    expect(readdirSync(inboxOf())).toHaveLength(0);
    const active = readActive(fx.root);
    expect(active?.changeId).toBe(ID);
    expect(active?.pid).toBeNull();

    const events = readEvents(fx.root, ID).events;
    const requested = events.findIndex((event) => event.type === "run.pause-requested");
    const stopped = events.findIndex((event) => event.type === "run.paused");
    expect(requested).toBeGreaterThanOrEqual(0);
    expect(stopped).toBeGreaterThan(requested);
    expect(events.filter((event) => event.type === "run.paused")).toHaveLength(1);
    const snapshot = reduce(events);
    expect(snapshot.phase).toBe("paused");
    expect(snapshot.pausedReason).toBe("pause requested");
  });

  test("pause then resume continues from paused", async () => {
    const h = await designed(script({ delayMs: 200 }));
    const paused = await pauseDuringImplement(h);
    expect(paused.phase).toBe("paused");

    const outcome = await h.factory.resume(ID);
    expect(outcome.phase).toBe("done");
    expect(loadRun(fx.root, ID)?.pausedReason).toBeUndefined();
    // The replay matches the run file: resuming drops the reason the pause recorded.
    const snapshot = reduce(readEvents(fx.root, ID).events);
    expect(snapshot.phase).toBe("done");
    expect(snapshot.pausedReason).toBeNull();
    const starts = readEvents(fx.root, ID).events.filter((event) => event.type === "run.started");
    expect(starts).toHaveLength(1);
  });
});
