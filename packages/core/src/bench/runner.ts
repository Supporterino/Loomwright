import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { setJsonc } from "../config/jsonc.ts";
import { exec, git, gitOk } from "../exec.ts";
import { ExitCode } from "../exit-codes.ts";
import { cacheEnv } from "../gates/install.ts";
import type { Io } from "../io.ts";
import {
  checkoutPolicy,
  effectiveNetwork,
  type NetworkSetting,
  type SandboxBackend,
  type SandboxSetting,
  selectSandboxBackend,
} from "../policy/sandbox.ts";
import { containerBackend, DEFAULT_CONTAINER_IMAGE } from "../policy/sandbox-container.ts";
import { agentProcessEnv } from "../runtime/credentials.ts";
import { loadRun, type RunState } from "../state/run.ts";
import { opencodeGlobRegExp } from "../tasks/glob.ts";
import type { BenchConfig } from "./config.ts";
import {
  BENCH_FIXTURES,
  type BenchFixture,
  type BuiltWorkspace,
  buildFixture,
  gateOverrides,
} from "./fixtures.ts";
import { changedPaths, collectRunRecord, type RepoRef, workspaceRepos } from "./metrics.ts";
import type { RunRecord } from "./result.ts";
import type { GoldenTask, Payload } from "./tasks.ts";

/**
 * The generic bench runner: builds a throwaway workspace from a fixture, configures it,
 * drives one change (auto-approving the spec), then checks the outcome. It never reads or
 * writes the invoking workspace. `bench ponytail` reuses `prepareWorkspace` and `driveChange`.
 */

/** The CLI entry point, injected to avoid a cli ↔ core import cycle. */
export type Cli = (argv: readonly string[], io: Io) => Promise<number>;

export interface JsoncEdit {
  readonly path: readonly (string | number)[];
  readonly value: unknown;
}

export interface PrepareOptions {
  readonly fixture: BenchFixture;
  /** Written verbatim to `models`. */
  readonly models: unknown;
  /** Applied after models and gates. */
  readonly overlay?: readonly JsoncEdit[];
  /** Prefix of stderr lines and part of the temp dir name. */
  readonly label: string;
  readonly cli: Cli;
  /** Only `out`, `err`, `runtime` and `signal` are forwarded. */
  readonly io: Io;
  readonly tmpRoot?: string;
  /** Default true. */
  readonly install?: boolean;
}

export interface PreparedWorkspace extends BuiltWorkspace {
  /** `cwd` is the workspace root. */
  readonly io: Io;
  /** Aborts `io.signal` so a run still in intake (no change id yet) stops. */
  readonly abort?: () => void;
}

const ACCEPT_OUTPUT_BYTES = 4096;
const DEFAULT_GRACE_MS = 30_000;

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** Builds, initialises and configures a throwaway workspace; the caller must `cleanup()` it. */
export async function prepareWorkspace(opts: PrepareOptions): Promise<PreparedWorkspace> {
  const { fixture, cli, label } = opts;
  const built = await buildFixture(fixture, {
    prefix: `loomwright-bench-${label.replace(/[^A-Za-z0-9._-]+/g, "-")}-`,
    install: opts.install ?? true,
    ...(opts.tmpRoot === undefined ? {} : { tmpRoot: opts.tmpRoot }),
  });
  try {
    const controller = new AbortController();
    const signal =
      opts.io.signal === undefined
        ? controller.signal
        : AbortSignal.any([opts.io.signal, controller.signal]);
    // No ask/confirm/tty: nobody answers inside a bench run, so clarifications stay unanswered.
    const io: Io = {
      cwd: built.root,
      out: () => {},
      err: (text) => opts.io.err(`  [${label}] ${text}`),
      ...(opts.io.runtime === undefined ? {} : { runtime: opts.io.runtime }),
      signal,
    };
    const init = async (): Promise<void> => {
      const code = await cli(["init", "--no-graph"], io);
      if (code !== 0) throw new Error(`bench: \`init\` exited with ${code}`);
    };
    await init();
    const file = join(built.root, "factory.config.jsonc");
    let text = readFileSync(file, "utf8");
    text = setJsonc(text, ["models"], opts.models);
    text = setJsonc(text, ["gates", "overrides"], gateOverrides(fixture));
    for (const edit of opts.overlay ?? []) text = setJsonc(text, [...edit.path], edit.value);
    writeFileSync(file, text);
    await init();
    await gitOk(["add", "-A"], { cwd: built.root });
    // "nothing to commit" is fine, so `git` rather than `gitOk`.
    await git(["commit", "-q", "-m", "chore: bench config"], { cwd: built.root });
    return { ...built, io, abort: () => controller.abort() };
  } catch (err: unknown) {
    built.cleanup();
    throw err;
  }
}

/** Sorted list of files below `dir`, relative, POSIX separators. */
function listRelative(dir: string, sub = ""): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(join(dir, sub), { withFileTypes: true })) {
    const rel = sub === "" ? entry.name : `${sub}/${entry.name}`;
    if (entry.isDirectory()) out.push(...listRelative(dir, rel));
    else if (entry.isFile()) out.push(rel);
  }
  return out;
}

/** sha256 over the sorted relative paths and contents of `dir`. */
export function specHash(dir: string): string {
  const hash = createHash("sha256");
  for (const rel of listRelative(dir).sort()) {
    hash
      .update(`${rel}\0`)
      .update(readFileSync(join(dir, rel)))
      .update("\0");
  }
  return hash.digest("hex");
}

type Raced<T> = { readonly timedOut: false; readonly value: T } | { readonly timedOut: true };

/** Resolves with the promise, or with `timedOut` once `ms` passed; the promise keeps running. */
async function race<T>(promise: Promise<T>, ms: number): Promise<Raced<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  // No timer for an infinite limit; setTimeout would fire after 1 ms. 2^31-1 is the largest delay.
  const deadline = new Promise<{ timedOut: true }>((resolve) => {
    if (!Number.isFinite(ms)) return;
    timer = setTimeout(() => resolve({ timedOut: true }), Math.min(Math.max(0, ms), 2 ** 31 - 1));
  });
  try {
    return await Promise.race([
      promise.then((value) => ({ timedOut: false as const, value })),
      deadline,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function safeLoadRun(root: string, id: string | null): RunState | undefined {
  if (id === null) return undefined;
  try {
    return loadRun(root, id);
  } catch {
    // A corrupt run file reads as "unknown"; the bench must still record the run.
    return undefined;
  }
}

function findChangeId(root: string): string | null {
  try {
    const file = readdirSync(join(root, ".factory", "runs"))
      .filter((f) => f.endsWith(".json"))
      .sort()[0];
    return file === undefined ? null : file.slice(0, -".json".length);
  } catch {
    // No runs dir yet: the change was never created.
    return null;
  }
}

export interface DriveOptions {
  readonly request: string;
  readonly cli: Cli;
  /** No limit when omitted. */
  readonly timeoutMs?: number;
  /** How long to wait for the aborted run to stop; default 30 000. */
  readonly graceMs?: number;
}

export interface DriveOutcome {
  readonly changeId: string | null;
  /** The phase reached; for a timeout, the phase before the abort. */
  readonly phase: string;
  readonly specHash: string | null;
  readonly approved: boolean;
  readonly timedOut: boolean;
  /** True when the run paused because its shared budget cap was exceeded. */
  readonly budgetPaused: boolean;
  /** True when the aborted run had not stopped after the grace wait. */
  readonly stillActive: boolean;
  /** Settles (never rejects) once the last `loomwright` call of the run has returned. */
  readonly settled: Promise<void>;
  readonly error: string | null;
  readonly wallTimeSeconds: number;
}

/** Runs the request, hashes and approves the spec (never `reword`), and enforces the timeout. */
export async function driveChange(
  ws: PreparedWorkspace,
  opts: DriveOptions,
): Promise<DriveOutcome> {
  const { root } = ws;
  const started = performance.now();
  const deadline = started + (opts.timeoutMs ?? Number.POSITIVE_INFINITY);
  const remaining = (): number => deadline - performance.now();
  let changeId: string | null = null;
  let hash: string | null = null;
  let approved = false;
  let timedOut = false;
  let stillActive = false;
  let error: string | null = null;
  let phase = "unknown";
  let inflight: Promise<unknown> = Promise.resolve();
  let ended = started;
  const firstErr: string[] = [];
  const io: Io = {
    ...ws.io,
    err: (text) => {
      firstErr.push(text);
      ws.io.err(text);
    },
  };
  // Paused is a normal outcome of `run` and `approve`; any other non-zero code is a failure.
  const step = async (argv: readonly string[]): Promise<void> => {
    const code = await opts.cli(argv, io);
    if (code !== ExitCode.Ok && code !== ExitCode.Paused) {
      const reason = firstErr.at(-1)?.split("\n")[0] ?? "";
      error ??= `\`${argv[0]}\` exited with ${code}${reason === "" ? "" : `: ${reason}`}`;
    }
  };
  try {
    inflight = step(["run", opts.request]);
    timedOut = (await race(inflight, remaining())).timedOut;
    changeId = findChangeId(root);
    if (!timedOut && changeId !== null) {
      const state = safeLoadRun(root, changeId);
      if (state?.phase === "awaiting-approval" && remaining() > 0) {
        hash = specHash(join(root, state.draft ?? "", "openspec", "changes", changeId));
        approved = true;
        inflight = step(["approve", changeId]);
        timedOut = (await race(inflight, remaining())).timedOut;
      }
    }
  } catch (err: unknown) {
    error = messageOf(err);
    changeId ??= findChangeId(root);
  }
  ended = performance.now();
  // Read before the abort rewrites it: this is the phase the run reached.
  const finalState = safeLoadRun(root, changeId);
  phase = finalState?.phase ?? "unknown";
  const budgetPaused =
    !timedOut && finalState?.phase === "paused" && finalState.pausedReason === "budget";
  if (timedOut) {
    // Intake has no change id to abort, so cancel the signal first.
    ws.abort?.();
    try {
      if (changeId !== null) await opts.cli(["abort", changeId], io);
      stillActive = (await race(inflight, opts.graceMs ?? DEFAULT_GRACE_MS)).timedOut;
    } catch (err: unknown) {
      error ??= messageOf(err);
    }
    // The abandoned promise may still reject once the temp dir is gone.
    inflight.catch(() => {});
  }
  const settled = inflight.then(
    () => {},
    () => {},
  );
  return {
    changeId,
    phase,
    specHash: hash,
    approved,
    timedOut,
    budgetPaused,
    stillActive,
    settled,
    error,
    wallTimeSeconds: (ended - started) / 1000,
  };
}

/** Whether `target`, through its deepest existing ancestor, resolves inside `root`. */
function resolvesInside(root: string, target: string): boolean {
  let dir = dirname(target);
  while (!existsSync(dir)) dir = dirname(dir);
  const base = realpathSync(root);
  const real = realpathSync(dir);
  return real === base || real.startsWith(base + sep);
}

/**
 * Copies the payload into `root`; any existing target, or one reached through a symlink out of
 * `root`, is a collision and nothing is copied.
 */
export function copyPayload(
  root: string,
  payload: readonly Payload[],
): { copied: string[]; collision: string | null } {
  const collision = payload.find(
    (p) => existsSync(join(root, p.target)) || !resolvesInside(root, join(root, p.target)),
  );
  if (collision !== undefined) return { copied: [], collision: collision.target };
  for (const p of payload) {
    const target = join(root, p.target);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, readFileSync(p.source));
  }
  return { copied: payload.map((p) => p.target), collision: null };
}

/** Checks out `change/<id>` in the root and every submodule repo that has it. */
export async function checkoutChangeBranches(
  root: string,
  changeId: string,
  repos: readonly RepoRef[],
): Promise<void> {
  const branch = `change/${changeId}`;
  const dirs = [root, ...repos.filter((r) => r.path !== ".").map((r) => join(root, r.path))];
  for (const cwd of dirs) {
    if ((await git(["rev-parse", "--verify", "-q", `refs/heads/${branch}`], { cwd })).code !== 0) {
      continue;
    }
    await gitOk(["checkout", "-q", "-f", branch], { cwd });
  }
}

const lastBytes = (text: string, n: number): string => {
  const buf = Buffer.from(text, "utf8");
  return buf.length <= n ? text : buf.subarray(buf.length - n).toString("utf8");
};

function networkSetting(): NetworkSetting {
  const value = process.env.AI_FACTORY_SANDBOX_NETWORK;
  return value === "allow" || value === "install-only" || value === "deny" ? value : "allow";
}

function acceptBackend(setting: SandboxSetting): SandboxBackend | undefined {
  const marker = process.env.AI_FACTORY_SANDBOX;
  if (marker === "wrapped" || marker === "off") return undefined;
  const backend = selectSandboxBackend(setting).backend;
  if (backend === undefined) return undefined;
  if (backend.id !== "docker" && backend.id !== "podman") return backend;
  const image = process.env.AI_FACTORY_SANDBOX_IMAGE;
  return containerBackend(backend.id, image === undefined || image === "" ? {} : { image });
}

/** Runs the task's `accept/run.sh` from the workspace root. */
export async function runAccept(
  root: string,
  task: GoldenTask,
  phase: string,
  changeId: string | null,
  sandbox: SandboxSetting = "auto",
): Promise<{ passed: boolean; output: string }> {
  // Agent-written code runs here, sandboxed like the gates: only `root` is writable inside the
  // temp base (the parent of `root`), plus the shared caches.
  const backend = acceptBackend(sandbox);
  const caches = cacheEnv(root, "accept");
  const network = networkSetting();
  const image = process.env.AI_FACTORY_SANDBOX_IMAGE;
  const envImage = image === undefined || image === "" ? DEFAULT_CONTAINER_IMAGE : image;
  // The script lives beside the task, outside the temp workspace the sandbox mounts, so pass
  // its contents with `-c`; containers without stdin work too.
  const argv = ["sh", "-c", readFileSync(task.acceptScript, "utf8")];
  const basePolicy = checkoutPolicy(
    dirname(root),
    root,
    [join(root, ".factory", "cache")],
    process.env.HOME,
    { network: effectiveNetwork(network, "gate") },
  );
  // Containers forward only envPassthrough names; accept scripts read the BENCH_* variables.
  const policy = {
    ...basePolicy,
    envPassthrough: [
      ...(basePolicy.envPassthrough ?? []),
      "BENCH_PHASE",
      "BENCH_CHANGE_ID",
      "BENCH_TASK_DIR",
    ],
  };
  // No provider keys or forge tokens, like the gates.
  const env = {
    ...agentProcessEnv(),
    ...caches,
    // A wrapped child must not wrap again; macOS cannot nest sandbox-exec.
    AI_FACTORY_SANDBOX: backend === undefined ? "off" : "wrapped",
    AI_FACTORY_SANDBOX_NETWORK: network,
    AI_FACTORY_SANDBOX_IMAGE: envImage,
    BENCH_PHASE: phase,
    BENCH_CHANGE_ID: changeId ?? "",
    BENCH_TASK_DIR: task.dir,
  };
  const res = await exec(backend === undefined ? argv : backend.wrap(argv, policy, env), {
    cwd: root,
    env,
    replaceEnv: true,
    timeoutMs: task.acceptTimeoutSeconds * 1000,
    // `go test`, `bun test` or `helm` children must die with the script on a timeout.
    killProcessGroup: true,
  });
  const output = lastBytes(res.stdout + res.stderr, ACCEPT_OUTPUT_BYTES);
  return {
    passed: res.code === 0 && !res.timedOut,
    output: res.timedOut ? `${output}\naccept timed out` : output,
  };
}

/** Workspace-relative paths changed by the run that match a forbidden glob. */
export async function forbiddenTouched(
  root: string,
  state: RunState | undefined,
  repos: readonly RepoRef[],
  globs: readonly string[],
): Promise<string[]> {
  if (state === undefined || globs.length === 0) return [];
  const patterns = globs.map(opencodeGlobRegExp);
  const touched = (await changedPaths(root, state, repos)).filter((p) =>
    patterns.some((re) => re.test(p)),
  );
  return [...new Set(touched)].sort();
}

export interface GoldenRunOptions {
  readonly task: GoldenTask;
  readonly repeat: number;
  readonly config: BenchConfig;
  readonly cli: Cli;
  readonly io: Io;
  readonly tmpRoot?: string;
  /** Default true. */
  readonly install?: boolean;
  readonly graceMs?: number;
  /** Remaining USD budget for this run; enforced through the shared accounting. */
  readonly maxCost?: number;
  /** Test hook: called with the temp base right after the workspace is built. */
  readonly onWorkspace?: (base: string) => void;
  /** Called when the run paused because its shared budget cap was exceeded. */
  readonly onBudgetPaused?: () => void;
  /** Called when the run outlived its abort: the caller must not start another run. */
  readonly onStillActive?: () => void;
}

/** The record of a run that failed before it could be measured. */
async function failureRecord(
  root: string,
  opts: GoldenRunOptions,
  changeId: string | null,
  message: string,
): Promise<RunRecord> {
  const input = {
    root,
    changeId,
    repeat: opts.repeat,
    expected: opts.task.expect,
    timedOut: false,
    error: message,
    accept: { passed: false, output: message },
    forbiddenTouched: [],
    specHash: null,
    wallTimeSeconds: 0,
    prices: opts.config.prices,
  };
  try {
    return await collectRunRecord(input);
  } catch {
    // A corrupt run file must not turn a failed run into a throw; record it without state.
    return await collectRunRecord({ ...input, changeId: null });
  }
}

/** Runs one golden task once in a throwaway workspace. Never throws for a failed run. */
export async function runGoldenTask(opts: GoldenRunOptions): Promise<RunRecord> {
  const { task, cli } = opts;
  let ws: PreparedWorkspace | undefined;
  let changeId: string | null = null;
  let stillRunning: Promise<void> | undefined;
  try {
    // The throwaway workspace prices with the bench table; a cap enables the shared enforcement.
    const overlay: JsoncEdit[] = [
      { path: ["tokens", "prices"], value: opts.config.prices },
      ...(opts.maxCost === undefined
        ? []
        : [
            { path: ["tokens", "mode"], value: "enforce" },
            { path: ["tokens", "budgets", "change", "maxCost"], value: opts.maxCost },
          ]),
    ];
    ws = await prepareWorkspace({
      fixture: BENCH_FIXTURES[task.fixture],
      models: opts.config.models,
      overlay,
      label: `${task.id} #${opts.repeat}`,
      cli,
      io: opts.io,
      ...(opts.tmpRoot === undefined ? {} : { tmpRoot: opts.tmpRoot }),
      ...(opts.install === undefined ? {} : { install: opts.install }),
    });
    opts.onWorkspace?.(ws.base);
    const { root } = ws;
    const outcome = await driveChange(ws, {
      request: task.request,
      cli,
      timeoutMs: task.timeoutSeconds * 1000,
      ...(opts.graceMs === undefined ? {} : { graceMs: opts.graceMs }),
    });
    if (outcome.budgetPaused) opts.onBudgetPaused?.();
    changeId = outcome.changeId;
    const repos = workspaceRepos(root);
    const notes: string[] = [];
    // A run that outlived the abort still writes to the workspace: touching git or exposing the
    // payload now would race it, so only the read-only forbidden-path check runs.
    let accept: { passed: boolean; output: string };
    if (outcome.stillActive) {
      stillRunning = outcome.settled;
      opts.onStillActive?.();
      accept = { passed: false, output: "run still active after abort" };
    } else {
      if (changeId !== null) {
        try {
          await checkoutChangeBranches(root, changeId, repos);
        } catch (err: unknown) {
          notes.push(`checkout failed: ${messageOf(err)}`);
        }
      }
      const { collision } = copyPayload(root, task.payload);
      accept =
        collision === null
          ? await runAccept(root, task, outcome.phase, changeId)
          : { passed: false, output: `payload collides with an existing file: ${collision}` };
    }
    const state = safeLoadRun(root, changeId);
    return await collectRunRecord({
      root,
      changeId,
      repeat: opts.repeat,
      expected: task.expect,
      timedOut: outcome.timedOut,
      error: outcome.error,
      accept:
        notes.length === 0
          ? accept
          : { ...accept, output: `${notes.join("\n")}\n${accept.output}` },
      forbiddenTouched: await forbiddenTouched(root, state, repos, task.forbidden),
      specHash: outcome.specHash,
      wallTimeSeconds: outcome.wallTimeSeconds,
      prices: opts.config.prices,
      phase: outcome.phase,
    });
  } catch (err: unknown) {
    const root = ws?.root ?? join(opts.tmpRoot ?? tmpdir(), "loomwright-bench-missing");
    return await failureRecord(root, opts, changeId, messageOf(err));
  } finally {
    // An old run still writes to the folder: remove it only once that run has ended.
    if (stillRunning === undefined) ws?.cleanup();
    else {
      const cleanup = ws?.cleanup;
      void stillRunning.then(() => cleanup?.());
    }
  }
}
