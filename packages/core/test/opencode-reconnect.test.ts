import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FactoryConfig } from "../src/config/schema.ts";
import { TransientError } from "../src/errors.ts";
import { OpencodeRuntime } from "../src/runtime/adapters/opencode/index.ts";

interface Fault {
  /** Which requests fail (all requests by default). */
  readonly match?: (method: string, url: string) => boolean;
  readonly code: string;
  /** How many matching requests fail before the rest pass through. */
  readonly failures: number;
}

/** A fetch that fails like undici does (`fetch failed` caused by a coded error) while armed. */
function flakyFetch() {
  let fault: Fault | undefined;
  let failed = 0;
  const seen: string[] = [];
  const wrapped = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (fault !== undefined && (fault.match?.(method, url) ?? true) && failed < fault.failures) {
      failed++;
      seen.push(`${method} ${new URL(url).pathname}`);
      return Promise.reject(
        Object.assign(new TypeError("fetch failed"), { cause: { code: fault.code } }),
      );
    }
    return fetch(input, init);
  };
  return {
    fetch: wrapped as typeof fetch,
    seen,
    arm(next: Fault): void {
      fault = next;
      failed = 0;
      seen.length = 0;
    },
    disarm(): void {
      fault = undefined;
    },
  };
}

describe("OpencodeRuntime reconnect", () => {
  const stub = join(import.meta.dir, "../../../test/fixtures/bin/opencode-serve-stub.ts");
  const saved = process.env.AI_FACTORY_OPENCODE_BIN;
  const http = flakyFetch();
  let root: string;
  let fast: OpencodeRuntime;
  let slow: OpencodeRuntime;

  const make = (reconnectDelaysMs: readonly number[]): OpencodeRuntime =>
    new OpencodeRuntime({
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
      reconnectDelaysMs,
      fetch: http.fetch,
      baseEnv: { PATH: process.env.PATH, HOME: join(root, "home") },
    });

  const open = (runtime: OpencodeRuntime) =>
    runtime.open({
      agent: "implementer-app",
      model: "stub/model",
      title: "reconnect",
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

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "factory-reconnect-"));
    mkdirSync(join(root, ".factory"), { recursive: true });
    process.env.AI_FACTORY_OPENCODE_BIN = stub;
    fast = make([10, 10, 10, 10, 10]);
    slow = make([5000, 5000, 5000, 5000, 5000]);
  });

  afterAll(async () => {
    await fast?.close();
    await slow?.close();
    if (saved === undefined) delete process.env.AI_FACTORY_OPENCODE_BIN;
    else process.env.AI_FACTORY_OPENCODE_BIN = saved;
    rmSync(root, { recursive: true, force: true });
  });

  test("server comes back during backoff: the turn completes without a transient error", async () => {
    const session = await open(fast);
    http.arm({ code: "ECONNREFUSED", failures: 2 });
    const turn = await session.prompt("Task 1.1");
    expect(http.seen).toHaveLength(2);
    expect(turn.outcome).toBe("succeeded");
    http.disarm();
  }, 30_000);

  test("server stays down: raises unreachable after exactly five retries", async () => {
    const session = await open(fast);
    http.arm({ code: "ConnectionRefused", failures: Number.POSITIVE_INFINITY });
    const err = await session.prompt("Task 1.1").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TransientError);
    expect((err as Error).message).toContain("opencode server unreachable");
    expect(http.seen).toHaveLength(6);
    http.disarm();
  }, 30_000);

  test("abort during backoff ends the wait within a second with the abort error", async () => {
    const session = await open(slow);
    // Let the prompt go out, then refuse the wait and the interrupt so the turn has to back off.
    http.arm({
      code: "ECONNREFUSED",
      failures: Number.POSITIVE_INFINITY,
      match: (_method, url) => url.includes("/wait") || url.endsWith("/interrupt"),
    });
    const controller = new AbortController();
    // Abort once the refused /wait request is in backoff: a timer armed before the request
    // can fire first under load and race the rejection handler.
    const abortWhenWaiting = setInterval(() => {
      if (!http.seen.some((line) => line.includes("/wait"))) return;
      clearInterval(abortWhenWaiting);
      setTimeout(() => controller.abort(), 10);
    }, 1);
    const started = Date.now();
    const err = await session.prompt("Task 1.1", controller.signal).catch((e: unknown) => e);
    clearInterval(abortWhenWaiting);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(err).not.toBeInstanceOf(TransientError);
    expect((err as Error).name).toBe("AbortError");
    http.disarm();
  }, 30_000);

  test("a POST reset is not retried so a turn is never sent twice", async () => {
    const session = await open(fast);
    http.arm({
      code: "ECONNRESET",
      failures: Number.POSITIVE_INFINITY,
      match: (method, url) => method === "POST" && url.endsWith("/prompt"),
    });
    const err = await session.prompt("Task 1.1").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TransientError);
    expect(http.seen).toEqual(["POST /api/session/ses_test/prompt"]);
    http.disarm();
  }, 30_000);
});
