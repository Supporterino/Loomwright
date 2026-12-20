import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FactoryConfig } from "../src/config/schema.ts";
import { OpencodeRuntime, serverEnv } from "../src/runtime/adapters/opencode/index.ts";

/**
 * A turn longer than the `/wait` poll bound must keep polling. Regression test for the
 * 2026-10-27 incident: one long `/wait` request hit Node's 300 s fetch timeout and the
 * run paused with "opencode server unreachable" even though the server was healthy.
 */
describe("OpencodeRuntime long-poll bounds", () => {
  const stub = join(import.meta.dir, "../../../test/fixtures/bin/opencode-serve-stub.ts");
  const saved = process.env.AI_FACTORY_OPENCODE_BIN;
  let root: string;
  let runtime: OpencodeRuntime;

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "factory-opencode-"));
    mkdirSync(join(root, ".factory"), { recursive: true });
    process.env.AI_FACTORY_OPENCODE_BIN = stub;
    runtime = new OpencodeRuntime({
      root,
      config: FactoryConfig.parse({
        schemaVersion: 3,
        layout: "single",
        repos: [{ name: "app", path: ".", languages: ["typescript"] }],
        models: {
          orchestrator: "stub/model",
          architect: "stub/model",
          reviewer: "stub/model",
          implementer: "stub/model",
          tester: "stub/model",
          explorer: "stub/model",
        },
      }),
      changeId: "add-x",
      waitPollMs: 100,
      baseEnv: { PATH: process.env.PATH, HOME: join(root, "home") },
    });
  });

  afterAll(async () => {
    await runtime?.close();
    if (saved === undefined) delete process.env.AI_FACTORY_OPENCODE_BIN;
    else process.env.AI_FACTORY_OPENCODE_BIN = saved;
    rmSync(root, { recursive: true, force: true });
  });

  test("a turn outliving the poll bound succeeds and polls again", async () => {
    const session = await runtime.open({
      agent: "implementer-app",
      model: "stub/model",
      title: "slow turn",
      context: {
        changeId: "add-x",
        role: "implementer",
        directory: root,
        workspace: root,
        repo: "app",
        task: "1.1",
        touches: ["src/**"],
      },
    });
    const turn = await session.prompt("Task 1.1");
    expect(turn.outcome).toBe("succeeded");
    expect(turn.text).toBe("done");
    const polls = readFileSync(join(root, ".factory", "wait.log"), "utf8")
      .split("\n")
      .filter(Boolean);
    expect(polls.length).toBeGreaterThanOrEqual(2);
  }, 30_000);

  test("concurrent start calls share one in-flight server start", async () => {
    const origins = new Set<string>();
    const recording = new OpencodeRuntime({
      root,
      config: FactoryConfig.parse({
        schemaVersion: 3,
        layout: "single",
        repos: [{ name: "app", path: ".", languages: ["typescript"] }],
        models: {
          orchestrator: "stub/model",
          architect: "stub/model",
          reviewer: "stub/model",
          implementer: "stub/model",
          tester: "stub/model",
          explorer: "stub/model",
        },
      }),
      changeId: "add-y",
      fetch: ((input: string | URL | Request, init?: RequestInit) => {
        origins.add(new URL(String(input)).origin);
        return fetch(input, init);
      }) as typeof fetch,
      baseEnv: { PATH: process.env.PATH, HOME: join(root, "home") },
    });
    try {
      await Promise.all([recording.start(), recording.start(), recording.start()]);
      expect(origins.size).toBe(1);
    } finally {
      await recording.close();
    }
  }, 30_000);

  test("startup records the credential bridge result", async () => {
    await runtime.start();
    const logs = readdirSync(join(root, ".factory", "logs", "add-x"))
      .map((name) => readFileSync(join(root, ".factory", "logs", "add-x", name), "utf8"))
      .join("\n");
    expect(logs).toContain('"kind":"auth"');
    expect(logs).toContain('"ok":true');
  }, 30_000);
});

describe("opencode server env", () => {
  test("opencode server env carries both graph and workspace names", () => {
    const M = "stub/model";
    const config = FactoryConfig.parse({
      schemaVersion: 3,
      layout: "single",
      repos: [{ name: "app", path: ".", languages: ["typescript"] }],
      models: {
        orchestrator: M,
        architect: M,
        reviewer: M,
        implementer: M,
        tester: M,
        explorer: M,
      },
    });
    const env = serverEnv("/ws", config, "pw", {});
    const graph = join("/ws", "graphify-out", "graph.json");
    expect(env.LOOMWRIGHT_GRAPH).toBe(graph);
    expect(env.AI_FACTORY_GRAPH).toBe(graph);
    expect(env.LOOMWRIGHT_WORKSPACE).toBe("/ws");
    expect(env.AI_FACTORY_WORKSPACE).toBe("/ws");
  });
});
