import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { FactoryConfig } from "../../../config/schema.ts";
import { TransientError } from "../../../errors.ts";
import { appendLog } from "../../../logs/log.ts";
import { sessionContextFile } from "../../../policy/session-files.ts";
import { toolBin } from "../../../tools.ts";
import {
  type AgentRuntime,
  type AgentSession,
  type Ask,
  type Availability,
  type Capabilities,
  type CredentialListing,
  classifyFailure,
  type FailureKind,
  type ModelListing,
  type SessionActivity,
  type SessionSpec,
  type Turn,
} from "../../types.ts";
import {
  credentialProviders,
  readStoredCredentials,
  scopeCredentials,
  syncCredentials,
} from "./auth.ts";
import { freePort, serverEnv } from "./env.ts";
import {
  mapOpencodeEvent,
  minus,
  rejectOpencodePermission,
  type ServerEvent,
  type ServerMessage,
  type SessionInfo,
  usageOf,
} from "./events.ts";
import { splitModel } from "./model.ts";
import { checkOpencodeAvailability, listOpencodeCredentials, listOpencodeModels } from "./probe.ts";

/**
 * Drives one private `opencode serve` per CLI run (ADR-0001; verified end to end in
 * docs/research/opencode-e2e.md): REST over HTTP Basic auth, one session per agent call,
 * the role's model passed explicitly, a curated environment, and every permission prompt
 * rejected (headless `ask` would wait forever).
 */

/**
 * Upper bound on one `/wait` long-poll. That request sends no response headers until the
 * turn goes idle, and Node's fetch defaults to a 300 s headers timeout, so an agent turn
 * longer than 5 minutes used to fail with a bogus "server unreachable". A poll that runs
 * out is simply retried; the turn limit itself stays `turnTimeoutMs`.
 */
const WAIT_POLL_MS = 60_000;

/** True for the timeouts thrown by `AbortSignal.timeout` and by undici's fetch. */
function isTimeout(err: unknown): boolean {
  const seen = new Set<unknown>();
  let current: unknown = err;
  while (current !== null && typeof current === "object" && !seen.has(current)) {
    seen.add(current);
    const { name, cause } = current as { name?: unknown; cause?: unknown };
    if (name === "TimeoutError" || name === "HeadersTimeoutError" || name === "BodyTimeoutError")
      return true;
    current = cause;
  }
  return false;
}

/** Delays before each reconnect attempt when the server refuses connections (1, 2, 4, 8, 16 s). */
const RECONNECT_DELAYS_MS: readonly number[] = [1000, 2000, 4000, 8000, 16000];

/** Every string `code` on an error and its `cause` chain (Node: ECONNREFUSED; Bun: ConnectionRefused). */
function errorCodes(err: unknown): string[] {
  const seen = new Set<unknown>();
  const codes: string[] = [];
  let current: unknown = err;
  while (current !== null && typeof current === "object" && !seen.has(current)) {
    seen.add(current);
    const { code, cause } = current as { code?: unknown; cause?: unknown };
    if (typeof code === "string") codes.push(code);
    current = cause;
  }
  return codes;
}

const REFUSED = ["ECONNREFUSED", "ConnectionRefused"];
const RESET = ["ECONNRESET", "EPIPE", "UND_ERR_SOCKET", "ConnectionClosed"];

/**
 * Whether a failed request may be sent again. Refused: nothing reached the server, so any
 * method is safe. Reset: the request may have been delivered, so only idempotent GETs retry
 * (a POST must never send a turn twice).
 */
function canReconnect(method: string, err: unknown): boolean {
  const codes = errorCodes(err);
  if (codes.some((c) => REFUSED.includes(c))) return true;
  return method === "GET" && codes.some((c) => RESET.includes(c));
}

/** Resolves after `ms`; rejects with the abort reason as soon as `signal` aborts. */
function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export interface OpencodeRuntimeOptions {
  readonly root: string;
  readonly config: FactoryConfig;
  /** Change id for logs. */
  readonly changeId: string;
  /** Per prompt wall-clock limit (default 60 minutes; `runtime.turnTimeoutMinutes`). */
  readonly turnTimeoutMs?: number;
  readonly startTimeoutMs?: number;
  /** Bound on one `/wait` long-poll (tests shorten it); expiry retries the poll. */
  readonly waitPollMs?: number;
  /** Waits before each reconnect try on a refused or reset connection (default 1, 2, 4, 8, 16 s). */
  readonly reconnectDelaysMs?: readonly number[];
  /** HTTP client (tests inject failures here; default: global fetch). */
  readonly fetch?: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
  /** Base environment the curated server env is taken from (default: process.env). */
  readonly baseEnv?: NodeJS.ProcessEnv;
  /** Clarification prompt; `undefined` when the caller cannot answer questions. */
  readonly ask?: Ask;
}

export class OpencodeRuntime implements AgentRuntime {
  readonly kind = "opencode";
  readonly capabilities: Capabilities = {
    mcp: true,
    skills: true,
    webSearch: true,
    variants: true,
    structuredHandoff: false,
  };
  readonly #opts: OpencodeRuntimeOptions;
  #proc?: ChildProcess;
  #base = "";
  #auth = "";
  #events = new AbortController();
  readonly #loaded = new Set<string>();
  /** Session id → its progress callback (registered on `open`). */
  readonly #activity = new Map<string, (activity: SessionActivity) => void>();
  /** `assistantMessageID\0toolID` → tool name: `session.tool.called` does not repeat it. */
  readonly #toolNames = new Map<string, string>();

  /** The server start in flight, shared by concurrent `start()` callers. */
  #starting: Promise<void> | undefined;
  /** Aborted by `stop()` so a start in flight cancels instead of spawning after shutdown. */
  #startAbort: AbortController | undefined;

  constructor(opts: OpencodeRuntimeOptions) {
    this.#opts = opts;
  }

  /**
   * `reconnect: false` skips the backoff (the readiness probe and best-effort calls).
   * `backoffSignal` ends the backoff instead of `signal` when they differ: the `/wait` poll
   * passes its slice-limited signal as `signal` and the turn's `stop` as `backoffSignal`,
   * so a slice expiring never cuts a reconnect short.
   */
  async #api<T>(
    method: string,
    path: string,
    body?: unknown,
    signal?: AbortSignal,
    opts: { readonly reconnect?: boolean; readonly backoffSignal?: AbortSignal } = {},
  ): Promise<{ status: number; data: T }> {
    const delays =
      opts.reconnect === false ? [] : (this.#opts.reconnectDelaysMs ?? RECONNECT_DELAYS_MS);
    const doFetch = this.#opts.fetch ?? fetch;
    let restarted = false;
    let res: Response;
    for (let attempt = 0; ; attempt++) {
      try {
        res = await doFetch(this.#base + path, {
          method,
          headers: {
            authorization: this.#auth,
            ...(body === undefined ? {} : { "content-type": "application/json" }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          ...(signal ? { signal } : {}),
        });
        break;
      } catch (err) {
        if (signal?.aborted) throw err;
        const detail = err instanceof Error ? err.message : String(err);
        // A client-side limit, not a dead server: saying "unreachable" sends readers to the
        // wrong layer. (The bounded /wait poll makes this rare; see WAIT_POLL_MS.)
        if (isTimeout(err))
          throw new TransientError(
            `opencode client timed out during ${method} ${path}${this.#alive() ? "" : " (the server exited)"}: ${detail}`,
          );
        const delay = delays[attempt];
        // Connection refused or reset: the server is gone, which is not the agent's fault.
        if (delay === undefined || !canReconnect(method, err))
          throw new TransientError(
            `opencode server unreachable${this.#alive() ? "" : " (it exited)"}: ${detail}`,
          );
        // The process exited: start a new one once; the next fetch uses its #base and #auth.
        if (!restarted && !this.#alive()) {
          restarted = true;
          await this.start();
        }
        await sleepAbortable(delay, opts.backoffSignal ?? signal);
      }
    }
    const text = await res.text();
    let json: unknown = text;
    try {
      json = JSON.parse(text);
    } catch {
      // Empty bodies (204) and plain-text errors stay as text.
    }
    const data = (
      typeof json === "object" && json !== null && "data" in json
        ? (json as { data: T }).data
        : json
    ) as T;
    return { status: res.status, data };
  }

  #alive(): boolean {
    return (
      this.#proc !== undefined && this.#proc.exitCode === null && this.#proc.signalCode === null
    );
  }

  /** The server's pid while it runs (tests use it to simulate a crash). */
  get serverPid(): number | undefined {
    return this.#alive() ? this.#proc?.pid : undefined;
  }

  /** Checks the installed opencode version and feature floor without starting the server. */
  async checkAvailability(): Promise<Availability> {
    return checkOpencodeAvailability(this.#opts.root, this.#opts.config);
  }

  async listCredentials(): Promise<CredentialListing> {
    return listOpencodeCredentials(
      this.#opts.root,
      this.#opts.config,
      this.#opts.baseEnv ?? process.env,
    );
  }

  /** Lists models through a throwaway database; stored credentials never leave the probe. */
  async listModels(): Promise<ModelListing> {
    return listOpencodeModels(
      this.#opts.root,
      this.#opts.config,
      this.#opts.baseEnv ?? process.env,
    );
  }

  async ask(question: string, initial?: string, signal?: AbortSignal): Promise<string | undefined> {
    return this.#opts.ask?.(question, initial, signal);
  }

  /** Starts the server, or starts a new one if the previous one died (audit P5). */
  async start(): Promise<void> {
    if (this.#starting) return this.#starting;
    if (this.#alive()) return;
    // One shared start: concurrent callers await it instead of each spawning a server.
    const cancel = new AbortController();
    this.#startAbort = cancel;
    const starting = this.#startServer(cancel.signal);
    this.#starting = starting;
    try {
      await starting;
    } finally {
      if (this.#starting === starting) this.#starting = undefined;
      if (this.#startAbort === cancel) this.#startAbort = undefined;
    }
  }

  async #startServer(stop: AbortSignal): Promise<void> {
    const checkStopped = (): void => {
      if (stop.aborted) throw new Error("opencode runtime stopped during startup");
    };
    checkStopped();
    // Always reset: an early stop()/close() aborts #events before #proc exists.
    this.#events.abort();
    this.#events = new AbortController();
    if (this.#proc !== undefined) {
      this.#loaded.clear();
      this.#toolNames.clear();
    }
    const password = randomBytes(18).toString("base64url");
    const port = await freePort();
    checkStopped();
    mkdirSync(join(this.#opts.root, ".factory", "opencode"), { recursive: true });
    this.#base = `http://127.0.0.1:${port}`;
    this.#auth = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`;
    checkStopped();
    this.#proc = spawn(
      toolBin("opencode"),
      ["serve", "--hostname", "127.0.0.1", "--port", String(port)],
      {
        cwd: this.#opts.root,
        env: serverEnv(this.#opts.root, this.#opts.config, password, this.#opts.baseEnv),
        stdio: ["ignore", "ignore", "pipe"],
      },
    );
    let stderr = "";
    this.#proc.stderr?.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString("utf8")).slice(-4000);
    });
    const deadline = Date.now() + (this.#opts.startTimeoutMs ?? 30_000);
    for (;;) {
      checkStopped();
      if (this.#proc.exitCode !== null)
        throw new TransientError(`opencode serve exited (${this.#proc.exitCode}): ${stderr}`);
      try {
        if (
          (await this.#api("GET", "/api/plugin", undefined, undefined, { reconnect: false }))
            .status === 200
        )
          break;
      } catch {
        // Not listening yet.
      }
      checkStopped();
      if (Date.now() > deadline)
        throw new TransientError(`opencode serve did not start: ${stderr}`);
      await new Promise((r) => setTimeout(r, 200));
    }
    checkStopped();
    await this.#syncCredentials();
    checkStopped();
    void this.#watchEvents();
  }

  /**
   * Copy the user's `opencode auth login` credentials into the private server. Best effort:
   * a missing or older opencode, or a failed export, leaves the server on env credentials and
   * never blocks a run. The private DB is the only place these secrets are written.
   */
  async #syncCredentials(): Promise<void> {
    try {
      const exported = await readStoredCredentials(
        this.#opts.root,
        this.#opts.baseEnv ?? process.env,
      );
      if (exported === undefined) {
        appendLog(this.#opts.root, this.#opts.changeId, {
          kind: "auth",
          ok: false,
          error: "opencode auth export failed; using environment credentials only",
        });
        return;
      }
      const scoped = scopeCredentials(exported, credentialProviders(this.#opts.config));
      const summary = await syncCredentials(
        { request: (method, path, body) => this.#api(method, path, body) },
        scoped,
      );
      appendLog(this.#opts.root, this.#opts.changeId, {
        kind: "auth",
        ok: true,
        ...summary,
        providers: [...new Set(scoped.map((entry) => entry.integrationID))],
      });
    } catch (err) {
      appendLog(this.#opts.root, this.#opts.changeId, {
        kind: "auth",
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /** Rejects every permission prompt (allow/deny-only rule sets should never produce one). */
  async #watchEvents(): Promise<void> {
    try {
      const res = await fetch(`${this.#base}/api/event`, {
        headers: { authorization: this.#auth, accept: "text/event-stream" },
        signal: this.#events.signal,
      });
      const reader = res.body?.getReader();
      if (!reader) return;
      const decoder = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        buf += decoder.decode(value, { stream: true });
        for (let i = buf.indexOf("\n\n"); i !== -1; i = buf.indexOf("\n\n")) {
          const chunk = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const data = chunk
            .split("\n")
            .filter((l) => l.startsWith("data:"))
            .map((l) => l.slice(5).trimStart())
            .join("\n");
          if (data) await this.#onEvent(data);
        }
      }
    } catch {
      // Stream closed (shutdown or server exit).
    }
  }

  async #onEvent(raw: string): Promise<void> {
    let event: ServerEvent;
    try {
      event = JSON.parse(raw) as ServerEvent;
    } catch {
      // A malformed event line is ignored.
      return;
    }
    const sessionID = event.data?.sessionID;
    if (typeof sessionID === "string") {
      const listener = this.#activity.get(sessionID);
      if (listener !== undefined) {
        const activity = mapOpencodeEvent(event, this.#toolNames);
        if (activity !== undefined) {
          // Progress is display-only: a broken terminal must never break the session.
          try {
            listener(activity);
          } catch {
            // Ignored on purpose.
          }
        }
      }
      await rejectOpencodePermission(this.#opts.root, this.#opts.changeId, sessionID, event, {
        request: (method, path, body) => this.#api<unknown>(method, path, body),
      });
    }
  }

  /**
   * opencode loads agents per directory asynchronously; wait until ours is visible. 2.2.0 can
   * return 503 while plugins settle, so any non-array response is treated as "not yet".
   */
  async #awaitAgent(directory: string, agent: string): Promise<void> {
    const key = `${directory}\0${agent}`;
    if (this.#loaded.has(key)) return;
    const q = `location%5Bdirectory%5D=${encodeURIComponent(directory)}`;
    for (let i = 0; i < 100; i++) {
      const res = await this.#api<{ id: string }[]>("GET", `/api/agent?${q}`);
      if (Array.isArray(res.data) && res.data.some((a) => a.id === agent)) {
        this.#loaded.add(key);
        return;
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error(
      `opencode did not load agent ${agent} for ${directory} (check .opencode/agents)`,
    );
  }

  async open(spec: SessionSpec): Promise<AgentSession> {
    await this.start();
    const directory = spec.workingDir ?? spec.context.directory;
    await this.#awaitAgent(directory, spec.agent);
    const model = splitModel(spec.model);
    const created = await this.#api<{ id: string }>("POST", "/api/session", {
      agent: spec.agent,
      model,
      location: { directory },
      title: spec.title,
    });
    const id = created.data?.id;
    if (created.status >= 400 || typeof id !== "string") {
      throw new Error(
        `opencode session create failed (${created.status}): ${JSON.stringify(created.data)}`,
      );
    }
    if (spec.onActivity !== undefined) this.#activity.set(id, spec.onActivity);
    // The plugin refuses every tool call of a session without its context file.
    const file = sessionContextFile(this.#opts.root, id);
    mkdirSync(join(this.#opts.root, ".factory", "sessions"), { recursive: true });
    writeFileSync(file, JSON.stringify({ sessionId: id, ...spec.context, directory }, null, 2));
    const timeoutMs = spec.timeoutMs ?? this.#opts.turnTimeoutMs ?? 60 * 60_000;
    let active: AbortController | undefined;
    return {
      id,
      provider: model.providerID,
      prompt: (text, signal) => {
        const cancel = new AbortController();
        active = cancel;
        return this.#prompt(id, text, signal, cancel.signal, timeoutMs).finally(() => {
          if (active === cancel) active = undefined;
        });
      },
      cancel: () => {
        active?.abort();
      },
    };
  }

  async #session(id: string): Promise<SessionInfo> {
    return (await this.#api<SessionInfo>("GET", `/api/session/${id}`)).data ?? {};
  }

  /** Newest first. 200 is the server's page limit (larger values are rejected). */
  async #recent(id: string): Promise<(ServerMessage & { id?: string })[]> {
    const res = await this.#api<(ServerMessage & { id?: string })[]>(
      "GET",
      `/api/session/${id}/message?order=desc&limit=200`,
    );
    return Array.isArray(res.data) ? res.data : [];
  }

  /** Messages newer than `marker` (the newest message before our prompt), newest first. */
  #since(
    messages: (ServerMessage & { id?: string })[],
    marker: string | undefined,
  ): ServerMessage[] {
    const cut = marker === undefined ? -1 : messages.findIndex((m) => m.id === marker);
    return cut === -1 ? messages : messages.slice(0, cut);
  }

  /**
   * Waits until the turn started by our prompt finished: the newest message is an `idle`
   * entry newer than our user message. (`/wait` alone can return before the queued prompt
   * starts executing.)
   *
   * `/wait` is polled in short slices so no single request outlives the HTTP client's
   * 300 s headers timeout (see WAIT_POLL_MS). Only `stop` ends the turn; a slice expiring
   * just means "still working".
   */
  async #awaitTurn(
    id: string,
    marker: string | undefined,
    stop: AbortSignal,
  ): Promise<ServerMessage[]> {
    const pollMs = this.#opts.waitPollMs ?? WAIT_POLL_MS;
    for (;;) {
      const poll = AbortSignal.any([stop, AbortSignal.timeout(pollMs)]);
      try {
        await this.#api("POST", `/api/experimental/session/${id}/wait`, undefined, poll, {
          backoffSignal: stop,
        });
      } catch (err) {
        // Our slice ran out mid-turn: inspect the messages, then poll again. A stop or a
        // genuine connection failure is the real end of the turn (or of the run).
        if (stop.aborted || !poll.aborted) throw err;
      }
      const all = await this.#recent(id);
      const fresh = this.#since(all, marker);
      const markerSeen = marker === undefined || all.some((m) => m.id === marker);
      if (fresh[0]?.type === "idle" && (fresh.some((m) => m.type === "user") || !markerSeen))
        return fresh;
      if (stop.aborted) throw new Error("aborted");
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  async #prompt(
    id: string,
    text: string,
    signal?: AbortSignal,
    cancelSignal?: AbortSignal,
    timeoutMs = 60 * 60_000,
  ): Promise<Turn> {
    const before = usageOf(await this.#session(id));
    const marker = (await this.#recent(id))[0]?.id;
    const sent = await this.#api("POST", `/api/session/${id}/prompt`, { text });
    if (sent.status >= 400)
      throw new Error(`opencode prompt failed (${sent.status}): ${JSON.stringify(sent.data)}`);

    const timeout = AbortSignal.timeout(timeoutMs);
    const stop = AbortSignal.any([
      timeout,
      ...(signal === undefined ? [] : [signal]),
      ...(cancelSignal === undefined ? [] : [cancelSignal]),
    ]);
    let interrupted = false;
    let timedOut = false;
    let messages: ServerMessage[];
    try {
      messages = await this.#awaitTurn(id, marker, stop);
      timedOut = timeout.aborted;
    } catch (err) {
      if (err instanceof TransientError) throw err; // the server died mid-turn
      interrupted = true;
      timedOut = timeout.aborted;
      try {
        await this.#api("POST", `/api/session/${id}/interrupt`, undefined, undefined, {
          reconnect: false,
        });
      } catch (interruptErr) {
        // The server is down, so the interrupt cannot be delivered: report why the turn ended.
        if (interruptErr instanceof TransientError) throw err;
        throw interruptErr;
      }
      try {
        await this.#api(
          "POST",
          `/api/experimental/session/${id}/wait`,
          undefined,
          AbortSignal.timeout(this.#opts.waitPollMs ?? WAIT_POLL_MS),
        );
      } catch {
        // Best effort: the message list below shows whatever the turn produced.
      }
      messages = this.#since(await this.#recent(id), marker);
    }

    const after = await this.#session(id);
    const last = messages.find((m) => m.type === "assistant");
    const textOut = (last?.content ?? [])
      .filter((c) => c.type === "text")
      .map((c) => c.text ?? "")
      .join("\n");
    const idle = messages.find((m) => m.type === "idle");
    const finalOutcome = idle?.outcome ?? after.outcome;
    const outcome =
      interrupted || finalOutcome === "interrupted"
        ? "interrupted"
        : finalOutcome === "failed"
          ? "failed"
          : "succeeded";
    const errorParts = [last?.error?.message, ...(timedOut ? ["turn timed out"] : [])].filter(
      (part): part is string => part !== undefined && part !== "",
    );
    const error = errorParts.length === 0 ? undefined : errorParts.join("; ");
    const failureKind: FailureKind | undefined =
      timedOut && outcome !== "succeeded"
        ? "timeout"
        : outcome === "succeeded"
          ? undefined
          : interrupted || outcome === "interrupted"
            ? "interrupted"
            : classifyFailure(error, outcome);
    return {
      text: textOut,
      outcome,
      usage: minus(usageOf(after), before),
      ...(error ? { error } : {}),
      ...(failureKind === undefined ? {} : { failureKind }),
    };
  }

  /** Stops the private server; `close()` is kept as an alias. */
  async stop(): Promise<void> {
    this.#startAbort?.abort();
    this.#events.abort();
    this.#activity.clear();
    this.#toolNames.clear();
    const starting = this.#starting;
    if (starting !== undefined) {
      try {
        await starting;
      } catch {
        // Startup cut short by stop is expected; kill any child it managed to spawn below.
      }
    }
    const proc = this.#proc;
    if (!proc || !this.#alive()) return;
    proc.kill("SIGTERM");
    await Promise.race([
      new Promise((r) => proc.once("exit", r)),
      new Promise((r) => setTimeout(r, 5000)),
    ]);
    if (proc.exitCode === null) proc.kill("SIGKILL");
  }

  async close(): Promise<void> {
    await this.stop();
  }
}
