import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { readApproval } from "@loomwright/core/approval/approval";
import { findWorkspaceRoot, loadConfig } from "@loomwright/core/config/load";
import { PreconditionError, UsageError } from "@loomwright/core/errors";
import { ExitCode } from "@loomwright/core/exit-codes";
import {
  type Factory,
  type FactoryOptions,
  open,
  openReadOnly,
  type RunOutcome,
} from "@loomwright/core/factory";
import { CHANGE_ID } from "@loomwright/core/git/repo";
import { LOCK_FILE } from "@loomwright/core/lock/lock";
import { pruneLogs } from "@loomwright/core/logs/log";
import { interruptMessage, Pipeline } from "@loomwright/core/pipeline/context";
import type { Verbosity } from "@loomwright/core/pipeline/progress";
import { assertRuntimeCapabilities } from "@loomwright/core/runtime/capabilities";
import { createRuntime } from "@loomwright/core/runtime/registry";
import { readActive, releaseDriver } from "@loomwright/core/state/active";
import { readOrCorrupt } from "@loomwright/core/state/files";
import { loadRun } from "@loomwright/core/state/run";
import { gateDrift } from "@loomwright/core/update/snapshot";
import { type Command, type CommandOptions, type Io, parseCommandArgs } from "../command.ts";

async function setup(
  io: Io,
): Promise<{ root: string; config: ReturnType<typeof loadConfig>["config"] }> {
  const root = await findWorkspaceRoot(io.cwd);
  if (root === undefined) throw new PreconditionError("not inside a git repository");
  if (!existsSync(join(root, LOCK_FILE)))
    throw new PreconditionError("loomwright is not installed here", ["run `loomwright init`"]);
  const { config } = loadConfig(root);
  pruneLogs(root, config.logs.retentionDays);
  return { root, config };
}

/**
 * Runs pipeline work with a runtime and a signal wired to SIGINT/SIGTERM: an interrupt stops
 * dispatch, interrupts agents and leaves a resumable state. The runtime is always closed and
 * the active-change driver released (the change itself stays active).
 */
export async function withPipeline<T>(
  io: Io,
  changeId: string,
  options: { readonly verbosity?: Verbosity; readonly clarify?: boolean },
  work: (p: Pipeline) => Promise<T>,
): Promise<T> {
  const { root, config } = await setup(io);
  const factory =
    io.runtime ??
    ((r, c, id) =>
      createRuntime({
        root: r,
        config: c,
        changeId: id,
        turnTimeoutMs: c.runtime.turnTimeoutMinutes * 60_000,
        ...(io.ask === undefined ? {} : { ask: io.ask }),
      }));
  const runtime = factory(root, config, changeId);
  try {
    assertRuntimeCapabilities(runtime, config);
  } catch (err: unknown) {
    try {
      await runtime.close();
    } catch {
      // Keep the capability refusal; a close failure must not hide why the run did not start.
    }
    throw err;
  }
  const controller = new AbortController();
  const p = new Pipeline(root, config, {
    runtime,
    out: (l) => io.out(l),
    signal: controller.signal,
    ...(options.verbosity === undefined ? {} : { verbosity: options.verbosity }),
    ...(io.ask === undefined ? {} : { ask: io.ask }),
    clarify: options.clarify ?? true,
  });
  const onSignal = (): void => {
    io.err(interruptMessage(p));
    controller.abort();
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  try {
    return await work(p);
  } finally {
    p.progress.stop();
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    try {
      await runtime.close();
    } finally {
      // A close that throws must not leave this pid holding the driver lock for the next command.
      const active = readOrCorrupt(() => readActive(root)).value;
      if (active?.pid === process.pid) await releaseDriver(root, active.changeId);
    }
  }
}

/** `--verbose` and `--quiet` are per command; the default is `normal`. */
export function verbosityOf(values: {
  readonly verbose?: boolean;
  readonly quiet?: boolean;
}): Verbosity {
  if (values.verbose === true && values.quiet === true)
    throw new UsageError("--verbose and --quiet exclude each other");
  if (values.quiet === true) return "quiet";
  if (values.verbose === true) return "verbose";
  return "normal";
}

/** The flags every pipeline command accepts. */
export const PROGRESS_OPTIONS = {
  verbose: {
    type: "boolean",
    default: false,
    description: "Print one line per agent tool call and per gate",
  },
  quiet: {
    type: "boolean",
    default: false,
    description: "Only print banners, merges, failures and the summary",
  },
} as const satisfies CommandOptions;

/** Validates a `--max-cost <usd>` value: absent stays undefined, otherwise a positive number. */
export function parseMaxCost(command: string, text: string | undefined): number | undefined {
  if (text === undefined) return undefined;
  const cost = Number(text);
  if (text.trim() === "" || !Number.isFinite(cost) || cost <= 0)
    throw new UsageError(`${command}: --max-cost must be a positive number of USD`);
  return cost;
}

function parseRaiseBudget(text: string | undefined): "tokens" | "cost" | undefined {
  if (text === undefined) return undefined;
  if (text === "tokens" || text === "cost") return text;
  throw new UsageError('resume: --raise-budget must be "tokens" or "cost"');
}

/** `resume` can also turn the rewords mode on for the run it drives. */
const RESUME_OPTIONS = {
  rewords: {
    type: "boolean",
    default: false,
    description:
      "Accept rewords while the change is running; the driver applies them at a safe point",
  },
  "raise-budget": {
    type: "string",
    description: "Lift one change cap for this run: tokens or cost",
  },
  ...PROGRESS_OPTIONS,
} satisfies CommandOptions;

/** The `Factory` seam the run-state commands share; the one-shot paths keep `withPipeline`. */
function factoryOptions(io: Io, verbosity?: Verbosity): FactoryOptions {
  return {
    out: (line) => io.out(line),
    err: (line) => io.err(line),
    ...(io.signal === undefined ? {} : { signal: io.signal }),
    ...(io.runtime === undefined ? {} : { runtime: io.runtime }),
    ...(io.ask === undefined ? {} : { ask: io.ask }),
    ...(verbosity === undefined ? {} : { verbosity }),
    // `Factory.open` treats a passed workspace as already resolved; the CLI runs from anywhere.
    cwd: io.cwd,
  };
}

export async function openFactory(io: Io, verbosity?: Verbosity): Promise<Factory> {
  return open(undefined, factoryOptions(io, verbosity));
}

/**
 * Reads and recovery: `status`, `events`, `abort` and `retry` work without an install marker
 * or a parseable config, exactly when they are needed to inspect or unstick a broken workspace.
 */
export async function openReadOnlyFactory(io: Io): Promise<Factory> {
  return openReadOnly(undefined, factoryOptions(io));
}

/** A paused, aborted or interrupted drive exits 6; every other outcome exits 0. */
function exitCodeFor(outcome: RunOutcome): ExitCode {
  return outcome.phase === "paused" ||
    outcome.phase === "aborted" ||
    outcome.detail === "interrupted"
    ? ExitCode.Paused
    : ExitCode.Ok;
}

export function changeIdArg(command: string, positionals: readonly string[]): string {
  const id = positionals[0];
  if (id === undefined || positionals.length > 1)
    throw new UsageError(`${command}: expected exactly one <change-id>`);
  if (!CHANGE_ID.test(id)) throw new UsageError(`${command}: invalid change id "${id}"`);
  return id;
}

const RUN_OPTIONS = {
  request: {
    type: "string",
    complete: "file",
    description: "Read the request from a file",
  },
  "request-file": {
    type: "string",
    complete: "file",
    description: "Read the request from a file (use it for requests with backticks or quotes)",
  },
  "no-interactive": {
    type: "boolean",
    default: false,
    description: "Record agent-raised questions without asking them",
  },
  rewords: {
    type: "boolean",
    default: false,
    description:
      "Accept rewords while the change is running; the driver applies them at a safe point",
  },
  "max-cost": { type: "string", description: "One-off change cost cap in USD" },
  ...PROGRESS_OPTIONS,
} satisfies CommandOptions;

export const runCommand: Command = {
  name: "run",
  summary: "Start a change from a request and run it up to spec approval",
  options: RUN_OPTIONS,
  positionals: [{ name: "request", variadic: true }],
  help: `Usage: loomwright run "<request>" [--request <file>] [--request-file <file>] [--no-interactive] [--rewords] [--max-cost <usd>] [--verbose|--quiet]

Intake (change id and summary), a change branch in the AI repo, explorers per likely repo,
then the architect writes the OpenSpec change. Stops at spec approval: review
openspec/changes/<id>/ and run \`loomwright approve <id>\`. If another change is active, the
new one is drafted in .factory/drafts/<id> and queued after approval.

The intake orchestrator and architect may raise questions in their handoffs. When stdin is a
terminal, the CLI asks them, sends the answers back to the same session, and records the Q&A
in openspec/changes/<id>/questions.md and .factory/clarifications/<id>.md.

  --request <file>   Read the request from a file (e.g. one written by \`loomwright refine\`)
  --request-file <file>
                     Read the request from a file instead of the command line; use it for
                     requests with backticks or quotes (not with a positional request)
  --no-interactive   Do not ask; record the questions and continue
  --rewords          Accept rewords while this change is running (default: off)
  --max-cost <usd>   One-off change cost cap in USD (exceeding it pauses, exit 6)
  --verbose          Also print one line per agent tool call and per gate
  --quiet            Only phase banners, merges, failures and the summary`,
  async run(args, io) {
    const removed = args.find((arg) => arg === "--interactive" || arg.startsWith("--interactive="));
    if (removed !== undefined) {
      throw new UsageError("run: --interactive was removed", [
        'use `loomwright refine "<request>"` and `loomwright run --request <file>` for a pre-run interview',
        "`run` now asks agent-raised questions automatically; pass --no-interactive to record them without asking",
      ]);
    }
    const { values, positionals } = parseCommandArgs("run", args, RUN_OPTIONS, true);
    const maxCost = parseMaxCost("run", values["max-cost"]);
    let request = positionals.join(" ").trim();
    const requestFile = values["request-file"];
    if (requestFile !== undefined) {
      if (request !== "")
        throw new UsageError(
          "run: pass the request either as text or with --request-file, not both",
        );
      if (values.request !== undefined)
        throw new UsageError("run: --request and --request-file exclude each other");
      const path = resolve(io.cwd, requestFile);
      if (!existsSync(path)) throw new PreconditionError(`run: cannot read ${requestFile}`);
      request = readFileSync(path, "utf8").trim();
    } else if (values.request !== undefined) {
      request = readFileSync(resolve(io.cwd, values.request), "utf8").trim();
    }
    if (request === "")
      throw new UsageError('run: expected a request, e.g. loomwright run "add a health endpoint"');
    const verbosity = verbosityOf(values);
    const factory = await openFactory(io, verbosity);
    const outcome = await factory.run(request, {
      clarify: values["no-interactive"] !== true,
      ...(values.rewords === true ? { rewords: true } : {}),
      ...(maxCost === undefined ? {} : { maxCost }),
    });
    return exitCodeFor(outcome);
  },
};

const APPROVE_OPTIONS = {
  "no-continue": {
    type: "boolean",
    default: false,
    description: "Record the approval without starting implementation",
  },
  ...PROGRESS_OPTIONS,
} satisfies CommandOptions;

export const approveCommand: Command = {
  name: "approve",
  summary: "Approve a change's spec and continue the pipeline",
  options: APPROVE_OPTIONS,
  positionals: [{ name: "change-id", complete: "change" }],
  help: `Usage: loomwright approve <change-id> [--no-continue] [--verbose|--quiet]

Validates the change, commits the spec on its AI-repo branch (\`docs(spec): <id>\`) and
records the approval (approver = git user.email, spec commit, content hash; task checkboxes
are excluded from the hash). Then continues automatically: implementation starts, or the
change is queued while another one is active. --no-continue only records the approval.

  --verbose         Also print one line per agent tool call and per gate
  --quiet           Only phase banners, merges, failures and the summary`,
  async run(args, io) {
    const { values, positionals } = parseCommandArgs("approve", args, APPROVE_OPTIONS, true);
    const id = changeIdArg("approve", positionals);
    const verbosity = verbosityOf(values);
    const factory = await openFactory(io, verbosity);
    if (values["no-continue"] === true) {
      await factory.approve(id, { continue: false });
      return ExitCode.Ok;
    }
    // Approve here, drive through `resume`: the exit code stays the old `drive` outcome
    // (a queued change that pauses while this one closes must still exit 6).
    await factory.approve(id, { continue: false });
    return exitCodeFor(await factory.resume(id));
  },
};

export const resumeCommand: Command = {
  name: "resume",
  summary: "Continue a paused, aborted, interrupted or queued change",
  options: RESUME_OPTIONS,
  positionals: [{ name: "change-id", complete: "change" }],
  help: `Usage: loomwright resume <change-id> [--rewords] [--raise-budget <tokens|cost>] [--verbose|--quiet]

Continues the change from its last consistent state: interrupted tasks restart in their
kept worktrees, finished ones stay; a queued change starts when the workspace is free.

  --rewords                    Accept rewords while this change is running (default: off)
  --raise-budget <tokens|cost>
                               Lift one change cap for this run only; a refused pause
                               (cap still exceeded without --raise-budget) exits 4, and
                               exceeding a cap while driving pauses the change (exit 6)
  --verbose                    Also print one line per agent tool call and per gate
  --quiet                      Only phase banners, merges, failures and the summary`,
  async run(args, io) {
    const { positionals, values } = parseCommandArgs("resume", args, RESUME_OPTIONS, true);
    const id = changeIdArg("resume", positionals);
    const raiseBudget = parseRaiseBudget(values["raise-budget"]);
    const verbosity = verbosityOf(values);
    // Setup first, so an uninstalled workspace fails the same way it did through `withPipeline`.
    const { root, config } = await setup(io);
    const run = loadRun(root, id);
    if (run === undefined) throw new PreconditionError(`no change ${id}`);
    if (run.phase === "done") {
      io.out(`${id} is already done`);
      io.out(`review the diff first: \`loomwright diff ${id}\``);
      io.out(`next: \`loomwright land ${id}\` merges the finished change into its base branches`);
      return ExitCode.Ok;
    }
    // Read only: the snapshot is the change's definition, `gates refresh` is the way to update it.
    if (readApproval(root, id) !== undefined && gateDrift(root, id, config).length > 0)
      io.out(
        `⚠ gate settings differ from the snapshot; run \`loomwright gates refresh ${id}\` to use them`,
      );
    const factory = await openFactory(io, verbosity);
    return exitCodeFor(
      await factory.resume(id, {
        ...(values.rewords === true ? { rewords: true } : {}),
        ...(raiseBudget === undefined ? {} : { raiseBudget }),
      }),
    );
  },
};
