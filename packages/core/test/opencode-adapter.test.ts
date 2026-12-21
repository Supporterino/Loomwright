import { describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { FactoryConfig } from "../src/config/schema.ts";
import {
  mapOpencodeEvent,
  OpencodeRuntime,
  rejectOpencodePermission,
  type ServerEvent,
  serverEnv,
  splitModel,
} from "../src/runtime/adapters/opencode/index.ts";
import {
  checkRuntimeAvailability,
  checkRuntimeTool,
  createRuntime,
} from "../src/runtime/registry.ts";
import type { AgentRuntime, SessionActivity, SessionSpec } from "../src/runtime/types.ts";

setDefaultTimeout(30_000);

const MODEL = "anthropic/claude-sonnet-5-5";

function config(): FactoryConfig {
  return FactoryConfig.parse({
    schemaVersion: 4,
    layout: "single",
    repos: [{ name: "app", path: ".", languages: ["typescript"] }],
    models: {
      orchestrator: MODEL,
      architect: MODEL,
      reviewer: MODEL,
      implementer: MODEL,
      tester: MODEL,
      explorer: MODEL,
    },
  });
}

function spec(root: string): SessionSpec {
  return {
    agent: "implementer-app",
    model: MODEL,
    title: "adapter test",
    context: {
      changeId: "add-adapter",
      role: "implementer",
      directory: root,
      workspace: root,
      repo: "app",
      task: "1.1",
      touches: ["src/**"],
    },
  };
}

/** Writes a fake opencode executable for `root` and returns the env restore hook. */
function fakeOpencodeBin(root: string, body: string): () => void {
  const saved = process.env.AI_FACTORY_OPENCODE_BIN;
  const bin = join(root, "fake-opencode.sh");
  writeFileSync(bin, `#!/bin/sh\n${body}\n`);
  chmodSync(bin, 0o755);
  process.env.AI_FACTORY_OPENCODE_BIN = bin;
  return () => {
    if (saved === undefined) delete process.env.AI_FACTORY_OPENCODE_BIN;
    else process.env.AI_FACTORY_OPENCODE_BIN = saved;
  };
}

interface FakeEngine {
  readonly fetch: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
  readonly interrupts: () => number;
  readonly prompts: () => number;
}

interface FakeEngineOptions {
  readonly turnDelayMs: number | null;
}

function fakeEngine(options: FakeEngineOptions): FakeEngine {
  const SESSION = "ses_test";
  let nextId = 0;
  let messages: Record<string, unknown>[] = [];
  let interrupts = 0;
  let prompts = 0;
  let pending:
    | {
        readonly done: Promise<void>;
        readonly resolve: () => void;
        readonly timer?: ReturnType<typeof setTimeout>;
      }
    | undefined;

  const finish = (): void => {
    const current = pending;
    if (current === undefined) return;
    pending = undefined;
    if (current.timer !== undefined) clearTimeout(current.timer);
    const user = { id: `m${++nextId}`, type: "user" };
    const assistant = {
      id: `m${++nextId}`,
      type: "assistant",
      content: [{ type: "text", text: "done" }],
    };
    const idle = { id: `m${++nextId}`, type: "idle", outcome: "succeeded" };
    messages = [idle, assistant, user, ...messages];
    current.resolve();
  };

  const json = (data: unknown): Response =>
    new Response(JSON.stringify({ data }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });

  const fetchImpl = async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const pathname = new URL(String(input)).pathname;
    const method = init?.method ?? "GET";
    if (pathname === "/api/plugin") return new Response("ok");
    if (pathname === "/api/credential" && method === "GET") return json([]);
    if (pathname === "/api/agent") return json([{ id: "implementer-app" }]);
    if (pathname === "/api/session" && method === "POST") return json({ id: SESSION });
    if (pathname === `/api/session/${SESSION}` && method === "GET")
      return json({ cost: 0.02, tokens: {} });
    if (pathname === `/api/session/${SESSION}/message` && method === "GET") return json(messages);
    if (pathname === `/api/session/${SESSION}/prompt` && method === "POST") {
      prompts++;
      let resolve: () => void = () => {};
      const done = new Promise<void>((r) => {
        resolve = r;
      });
      const timer =
        options.turnDelayMs === null ? undefined : setTimeout(finish, options.turnDelayMs ?? 10);
      pending = { done, resolve, ...(timer === undefined ? {} : { timer }) };
      return new Response(null, { status: 204 });
    }
    if (pathname === `/api/session/${SESSION}/interrupt` && method === "POST") {
      interrupts++;
      const current = pending;
      if (current !== undefined) {
        pending = undefined;
        if (current.timer !== undefined) clearTimeout(current.timer);
        current.resolve();
      }
      return new Response(null, { status: 204 });
    }
    if (pathname === `/api/experimental/session/${SESSION}/wait` && method === "POST") {
      const current = pending;
      if (current === undefined) return new Response(null, { status: 204 });
      const waitSignal = init?.signal ?? undefined;
      if (waitSignal?.aborted) {
        return Promise.reject(waitSignal.reason ?? new DOMException("Aborted", "AbortError"));
      }
      return new Promise<Response>((resolve, reject) => {
        let settled = false;
        const onAbort = (): void => {
          if (settled) return;
          settled = true;
          reject(waitSignal?.reason ?? new DOMException("Aborted", "AbortError"));
        };
        waitSignal?.addEventListener("abort", onAbort, { once: true });
        void current.done.then(() => {
          if (settled) return;
          settled = true;
          waitSignal?.removeEventListener("abort", onAbort);
          resolve(new Response(null, { status: 204 }));
        });
      });
    }
    return new Response("not found", { status: 404 });
  };

  return {
    fetch: fetchImpl,
    interrupts: () => interrupts,
    prompts: () => prompts,
  };
}

describe("opencode adapter registry and availability", () => {
  test("scenario: the registry selects the adapter by kind", () => {
    const root = mkdtempSync(join(tmpdir(), "loomwright-registry-"));
    try {
      const parsed = config();
      const runtime: AgentRuntime = createRuntime({
        root,
        config: parsed,
        changeId: "add-registry",
      });
      expect(parsed.runtime.kind).toBe("opencode");
      expect(runtime.kind).toBe("opencode");
      expect(runtime.capabilities).toEqual({
        mcp: true,
        skills: true,
        webSearch: true,
        variants: true,
        structuredHandoff: false,
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("scenario: the availability hook reports status without starting the server", async () => {
    const root = mkdtempSync(join(tmpdir(), "loomwright-adapter-avail-"));
    const restore = fakeOpencodeBin(root, 'echo "opencode v2.2.0"');
    try {
      const cfg = config();
      const runtime = createRuntime({ root, config: cfg, changeId: "doctor" });
      expect(await runtime.checkAvailability()).toEqual({ ok: true, version: "2.2.0" });
      expect(await checkRuntimeAvailability({ root, config: cfg })).toEqual({
        ok: true,
        version: "2.2.0",
      });
      expect(await checkRuntimeTool({ root, config: cfg })).toEqual({
        tool: "opencode",
        ok: true,
        version: "2.2.0",
      });
      expect(existsSync(join(root, ".factory", "opencode"))).toBe(false);

      restore();
      const newer = fakeOpencodeBin(root, 'echo "opencode v3.0.0"');
      try {
        const status = await runtime.checkAvailability();
        expect(status.ok).toBe(false);
        if (status.ok) throw new Error("expected an unsupported opencode version");
        expect(status.problem).toContain("newer than supported");
        expect(status.fix).toContain("@opencode/cli@2.2.0");
        expect(status.version).toBe("3.0.0");
        expect(await checkRuntimeAvailability({ root, config: cfg })).toEqual(status);
        expect(await checkRuntimeTool({ root, config: cfg })).toEqual({
          tool: "opencode",
          ok: false,
          version: "3.0.0",
          problem: status.problem,
          fix: status.fix,
        });
        expect(existsSync(join(root, ".factory", "opencode"))).toBe(false);
      } finally {
        newer();
      }
    } finally {
      restore();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("opencode adapter behaviour", () => {
  test("scenario: the adapter owns model-id parsing", () => {
    expect(splitModel("provider/model#variant")).toEqual({
      providerID: "provider",
      id: "model",
      variant: "variant",
    });
    expect(splitModel("provider/model")).toEqual({ providerID: "provider", id: "model" });
    expect(splitModel("provider/nested/model#fast")).toEqual({
      providerID: "provider",
      id: "nested/model",
      variant: "fast",
    });
  });

  test("scenario: opencode SSE events map to existing activity kinds", () => {
    const toolNames = new Map<string, string>();
    const events: ServerEvent[] = [
      {
        type: "session.step.started",
        data: { sessionID: "ses", model: { providerID: "stub", id: "claude-stub" } },
      },
      {
        type: "session.tool.input.started",
        data: { sessionID: "ses", assistantMessageID: "m2", id: "t1", name: "bash" },
      },
      {
        type: "session.tool.called",
        data: {
          sessionID: "ses",
          assistantMessageID: "m2",
          id: "t1",
          input: { command: "bun test" },
        },
      },
      {
        type: "session.tool.success",
        data: { sessionID: "ses", assistantMessageID: "m2", id: "t1" },
      },
      {
        type: "session.step.ended",
        data: {
          sessionID: "ses",
          tokens: { input: 10, output: 2, reasoning: 1, cache: { read: 5, write: 1 } },
          cost: 0.01,
        },
      },
      {
        type: "session.retry.scheduled",
        data: { sessionID: "ses", error: { message: "rate limited" } },
      },
    ];
    const activities = events
      .map((event) => mapOpencodeEvent(event, toolNames))
      .filter((activity): activity is SessionActivity => activity !== undefined);
    expect(activities).toEqual([
      { kind: "step-started", model: "stub/claude-stub" },
      { kind: "tool", tool: "bash", input: { command: "bun test" } },
      { kind: "tool-done", tool: "bash", status: "ok" },
      {
        kind: "step-done",
        usage: { input: 10, output: 2, reasoning: 1, cacheRead: 5, cacheWrite: 1, cost: 0.01 },
      },
      { kind: "retry", reason: "rate limited" },
    ]);
    expect(
      mapOpencodeEvent(
        { type: "session.retry.scheduled", data: { reason: "overloaded" } },
        new Map<string, string>(),
      ),
    ).toEqual({ kind: "retry", reason: "overloaded" });
  });

  test("scenario: credential summaries contain no secret values", async () => {
    const root = mkdtempSync(join(tmpdir(), "loomwright-adapter-creds-"));
    const credentials = join(root, "credentials.json");
    writeFileSync(
      credentials,
      JSON.stringify([
        {
          id: "cred-key",
          integrationID: "anthropic",
          label: "primary",
          active: true,
          value: { type: "key", key: "sk-secret", metadata: { token: "secret-meta" } },
        },
        {
          id: "cred-oauth",
          integrationID: "anthropic",
          label: "oauth",
          active: false,
          value: {
            type: "oauth",
            methodID: "device",
            refresh: "secret-refresh",
            access: "secret-access",
            expires: 999,
            metadata: { account: "secret-account" },
          },
        },
        {
          id: "cred-other",
          integrationID: "other",
          label: "other",
          active: true,
          value: { type: "key", key: "other-secret" },
        },
      ]),
    );
    const restore = fakeOpencodeBin(
      root,
      `if [ "$1" = "auth" ] && [ "$2" = "export" ]; then cat '${credentials}'; exit 0; fi\nexit 1`,
    );
    try {
      const runtime = new OpencodeRuntime({
        root,
        config: config(),
        changeId: "add-creds",
        baseEnv: { PATH: process.env.PATH },
      });
      const listing = await runtime.listCredentials();
      expect(listing).toEqual({
        ok: true,
        credentials: [
          { provider: "anthropic", label: "primary", active: true },
          { provider: "anthropic", label: "oauth", active: false },
        ],
      });
      const serialized = JSON.stringify(listing);
      expect(serialized).not.toContain("sk-secret");
      expect(serialized).not.toContain("secret-refresh");
      expect(serialized).not.toContain("secret-access");
      expect(serialized).not.toContain("secret-meta");
      expect(serialized).not.toContain("key");
      expect(serialized).not.toContain("refresh");
      expect(serialized).not.toContain("access");
    } finally {
      restore();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("listModels uses a throwaway database and removes it", async () => {
    const root = mkdtempSync(join(tmpdir(), "loomwright-adapter-models-"));
    const credentials = join(root, "credentials.json");
    writeFileSync(
      credentials,
      JSON.stringify([
        {
          id: "cred-key",
          integrationID: "anthropic",
          label: "primary",
          active: true,
          value: { type: "key", key: "sk-secret" },
        },
      ]),
    );
    const restore = fakeOpencodeBin(
      root,
      `case "$1" in
  auth)
    if [ "$2" = "export" ]; then cat '${credentials}'; exit 0; fi
    if [ "$2" = "import" ]; then printf '%s' "$OPENCODE_DB" > "$LOOMWRIGHT_WORKSPACE/import-db.txt"; exit 0; fi
    ;;
  models)
    printf '%s' "$OPENCODE_DB" > "$LOOMWRIGHT_WORKSPACE/models-db.txt"
    printf '%s\\n' anthropic/claude-sonnet-5-5 anthropic/claude-opus-5-5
    exit 0
    ;;
esac
exit 1`,
    );
    try {
      const runtime = new OpencodeRuntime({
        root,
        config: config(),
        changeId: "add-models",
        baseEnv: { PATH: process.env.PATH },
      });
      const listing = await runtime.listModels();
      expect(listing).toEqual({
        ok: true,
        models: ["anthropic/claude-sonnet-5-5", "anthropic/claude-opus-5-5"],
      });
      const importedDb = readFileSync(join(root, "import-db.txt"), "utf8");
      const modelsDb = readFileSync(join(root, "models-db.txt"), "utf8");
      expect(importedDb).toBe(modelsDb);
      expect(importedDb).toContain("loomwright-doctor-");
      expect(existsSync(dirname(importedDb))).toBe(false);
      expect(existsSync(join(root, ".factory", "opencode", "opencode.db"))).toBe(false);
    } finally {
      restore();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("listModels carries the import warning when models listing also fails", async () => {
    const root = mkdtempSync(join(tmpdir(), "loomwright-adapter-models-fail-"));
    const credentials = join(root, "credentials.json");
    writeFileSync(
      credentials,
      JSON.stringify([
        {
          id: "cred-key",
          integrationID: "anthropic",
          label: "primary",
          active: true,
          value: { type: "key", key: "sk-secret" },
        },
      ]),
    );
    const restore = fakeOpencodeBin(
      root,
      `case "$1" in
  auth)
    if [ "$2" = "export" ]; then cat '${credentials}'; exit 0; fi
    if [ "$2" = "import" ]; then echo "import failed" >&2; exit 2; fi
    ;;
  models)
    echo "models failed" >&2
    exit 2
    ;;
esac
exit 1`,
    );
    try {
      const runtime = new OpencodeRuntime({
        root,
        config: config(),
        changeId: "add-models",
        baseEnv: { PATH: process.env.PATH },
      });
      const listing = await runtime.listModels();
      expect(listing).toMatchObject({
        ok: false,
        problem: "could not list opencode's models: models failed",
        warning: "could not import stored credentials into the check database: import failed",
      });
    } finally {
      restore();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("scenario: private DB, credentials and permission rejection are unchanged", async () => {
    const root = mkdtempSync(join(tmpdir(), "loomwright-adapter-perm-"));
    try {
      const env = serverEnv(root, config(), "doctor", {});
      expect(env.OPENCODE_DB).toBe(join(root, ".factory", "opencode", "opencode.db"));
      expect(env.OPENCODE_PASSWORD).toBe("doctor");
      expect(env.AI_FACTORY_SCRUB).toContain("OPENCODE_PASSWORD");
      expect(env.AI_FACTORY_SCRUB).toContain("OPENCODE_DB");

      const event: ServerEvent = {
        type: "permission.asked",
        data: {
          sessionID: "ses_1",
          id: "per_1",
          action: "edit",
          resources: ["src/**"],
        },
      };
      const calls: { method: string; path: string; body: unknown }[] = [];
      await rejectOpencodePermission(root, "add-perm", "ses_1", event, {
        request(method, path, body) {
          calls.push({ method, path, body });
          return Promise.resolve({ status: 200 });
        },
      });
      expect(calls).toEqual([
        {
          method: "POST",
          path: "/api/session/ses_1/permission/per_1/reply",
          body: { decision: "reject" },
        },
      ]);
      const logs = readdirSync(join(root, ".factory", "logs", "add-perm"))
        .map((name) => readFileSync(join(root, ".factory", "logs", "add-perm", name), "utf8"))
        .join("\n");
      expect(logs).toContain('"kind":"permission-rejected"');
      expect(logs).toContain('"session":"ses_1"');
      expect(logs).toContain('"action":"edit"');
      expect(logs).toContain('"resources":["src/**"]');

      const fallback: string[] = [];
      await rejectOpencodePermission(root, "add-perm-fallback", "ses_1", event, {
        request(method, path) {
          fallback.push(`${method} ${path}`);
          return Promise.resolve({ status: path.endsWith("/reply") ? 404 : 204 });
        },
      });
      expect(fallback).toEqual([
        "POST /api/session/ses_1/permission/per_1/reply",
        "POST /api/session/ses_1/interrupt",
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("writes the plugin session context file", async () => {
    const root = mkdtempSync(join(tmpdir(), "loomwright-adapter-context-"));
    const restore = fakeOpencodeBin(
      root,
      'if [ "$1" = "auth" ] && [ "$2" = "export" ]; then printf \'[]\\n\'; exit 0; fi\nexec sleep 60',
    );
    const server = fakeEngine({ turnDelayMs: 5 });
    const runtime = new OpencodeRuntime({
      root,
      config: config(),
      changeId: "add-context",
      waitPollMs: 5000,
      fetch: server.fetch,
      baseEnv: { PATH: process.env.PATH, HOME: join(root, "home") },
    });
    try {
      const session = await runtime.open(spec(root));
      expect(session.id).toBe("ses_test");
      const parsed: unknown = JSON.parse(
        readFileSync(join(root, ".factory", "sessions", "ses_test.json"), "utf8"),
      );
      expect(parsed).toMatchObject({
        sessionId: "ses_test",
        changeId: "add-adapter",
        role: "implementer",
        directory: root,
        workspace: root,
        repo: "app",
        task: "1.1",
        touches: ["src/**"],
      });
      expect(existsSync(join(root, ".factory", "opencode", "opencode.db"))).toBe(false);
    } finally {
      await runtime.close();
      restore();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("writes the context file with the workingDir directory", async () => {
    const root = mkdtempSync(join(tmpdir(), "loomwright-adapter-context-workdir-"));
    const workingDir = join(root, "wt");
    mkdirSync(workingDir, { recursive: true });
    const restore = fakeOpencodeBin(
      root,
      'if [ "$1" = "auth" ] && [ "$2" = "export" ]; then printf \'[]\\n\'; exit 0; fi\nexec sleep 60',
    );
    const server = fakeEngine({ turnDelayMs: 5 });
    const runtime = new OpencodeRuntime({
      root,
      config: config(),
      changeId: "add-context-workdir",
      waitPollMs: 5000,
      fetch: server.fetch,
      baseEnv: { PATH: process.env.PATH, HOME: join(root, "home") },
    });
    try {
      const session = await runtime.open({ ...spec(root), workingDir });
      expect(session.id).toBe("ses_test");
      const parsed: unknown = JSON.parse(
        readFileSync(join(root, ".factory", "sessions", "ses_test.json"), "utf8"),
      );
      expect(parsed).toMatchObject({
        sessionId: "ses_test",
        directory: workingDir,
        workspace: root,
      });
    } finally {
      await runtime.close();
      restore();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("scenario: cancelling an idle session is a no-op", async () => {
    const root = mkdtempSync(join(tmpdir(), "loomwright-adapter-idle-"));
    const restore = fakeOpencodeBin(
      root,
      'if [ "$1" = "auth" ] && [ "$2" = "export" ]; then printf \'[]\\n\'; exit 0; fi\nexec sleep 60',
    );
    const server = fakeEngine({ turnDelayMs: 5 });
    const runtime = new OpencodeRuntime({
      root,
      config: config(),
      changeId: "add-idle",
      waitPollMs: 5000,
      fetch: server.fetch,
      baseEnv: { PATH: process.env.PATH, HOME: join(root, "home") },
    });
    try {
      const session = await runtime.open(spec(root));
      session.cancel();
      const first = await session.prompt("Task 1.1");
      expect(first.outcome).toBe("succeeded");
      expect(first.text).toBe("done");
      session.cancel();
      const second = await session.prompt("Task 1.2");
      expect(second.outcome).toBe("succeeded");
      expect(server.interrupts()).toBe(0);
      expect(server.prompts()).toBe(2);
    } finally {
      await runtime.close();
      restore();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("stop during startup before the child spawns cancels start without leaving a server", async () => {
    const root = mkdtempSync(join(tmpdir(), "loomwright-adapter-stop-"));
    const marker = join(root, "spawned.txt");
    const restore = fakeOpencodeBin(
      root,
      `if [ "$1" = "serve" ]; then printf spawned > '${marker}'; fi\nexit 0`,
    );
    const runtime = new OpencodeRuntime({
      root,
      config: config(),
      changeId: "add-stop",
      baseEnv: { PATH: process.env.PATH, HOME: join(root, "home") },
    });
    try {
      const started = runtime.start().then(
        () => "started",
        (err: unknown) => (err instanceof Error ? err.message : String(err)),
      );
      await runtime.stop();
      expect(await started).toContain("stopped during startup");
      expect(existsSync(marker)).toBe(false);
      expect(runtime.serverPid).toBeUndefined();
    } finally {
      await runtime.close();
      restore();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("cancel interrupts a running turn with exactly one interrupt request", async () => {
    const root = mkdtempSync(join(tmpdir(), "loomwright-adapter-cancel-"));
    const restore = fakeOpencodeBin(
      root,
      'if [ "$1" = "auth" ] && [ "$2" = "export" ]; then printf \'[]\\n\'; exit 0; fi\nexec sleep 60',
    );
    const server = fakeEngine({ turnDelayMs: null });
    const runtime = new OpencodeRuntime({
      root,
      config: config(),
      changeId: "add-cancel",
      waitPollMs: 5000,
      fetch: server.fetch,
      baseEnv: { PATH: process.env.PATH, HOME: join(root, "home") },
    });
    try {
      const session = await runtime.open(spec(root));
      const pending = session.prompt("Task 1.1");
      await Bun.sleep(20);
      session.cancel();
      const turn = await pending;
      expect(turn.outcome).toBe("interrupted");
      expect(turn.failureKind).toBe("interrupted");
      expect(server.interrupts()).toBe(1);
    } finally {
      await runtime.close();
      restore();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
