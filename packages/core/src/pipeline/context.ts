import { join } from "node:path";
import {
  type Accounting,
  accountUsage,
  type BudgetScope,
  type Spend,
} from "../budget/accounting.ts";
import {
  activeTaskId,
  type BudgetExceeded,
  BudgetExceededError,
  type BudgetWarning,
  budgetWarningLine,
  checkBudget,
  type EffectiveCaps,
  type OneOffBudget,
  resolveCaps,
  spendOfUsage,
} from "../budget/enforce.ts";
import { type FactoryConfig, modelFor, type RepoConfig, type Role } from "../config/schema.ts";
import { type Emitter, EventEmitter } from "../events/emitter.ts";
import { JsonlSink } from "../events/jsonl.ts";
import type { EventType } from "../events/protocol.ts";
import type { EventSink } from "../events/sink.ts";
import { TerminalSink } from "../events/terminal.ts";
import type { InstallStep } from "../gates/install.ts";
import { setCommitSigning } from "../git/signing.ts";
import type { Handoff } from "../handoff/schema.ts";
import { appendLog } from "../logs/log.ts";
import type { AgentRole } from "../policy/permissions.ts";
import { customAgentAccess, roleAccess } from "../render/workspace.ts";
import { promptForHandoff } from "../runtime/handoff.ts";
import { limited, RateLimiter } from "../runtime/rate-limit.ts";
import {
  type AgentRuntime,
  type AgentSession,
  addUsage,
  type SessionActivity,
  type SessionSpec,
  type Usage,
  ZERO_USAGE,
} from "../runtime/types.ts";
import { loadRun, type RunState, updateRun } from "../state/run.ts";
import { effectivePrices } from "../usage/pricing.ts";
import { recordUsage, type UsageEntry } from "../usage/usage.ts";
import { Semaphore } from "../util/semaphore.ts";
import type { Ask } from "./clarify.ts";
import { pauseForBudget } from "./finish.ts";
import { describeTool, failedToolLine, Progress, type Verbosity } from "./progress.ts";

/** Everything a pipeline step needs; one per CLI command invocation. */
export interface PipelineDeps {
  readonly runtime: AgentRuntime;
  /** Progress lines for the user. */
  readonly out: (line: string) => void;
  readonly signal: AbortSignal;
  /** How much progress to print; defaults to "normal". */
  readonly verbosity?: Verbosity;
  /** Tests: 0 disables the heartbeat, `now` freezes elapsed time. */
  readonly heartbeatMs?: number;
  readonly now?: () => number;
  /** Asks the user free text; undefined when nobody can answer (no TTY). */
  readonly ask?: Ask;
  /** Tests: the dependency installer; defaults to `installDeps`. */
  readonly install?: (
    root: string,
    dir: string,
    repo: RepoConfig,
    security?: FactoryConfig["security"],
  ) => Promise<InstallStep[]>;
  /** Whether agent-raised questions may be asked; false records them and continues. */
  readonly clarify?: boolean;
  /** Tests: an extra sink (a `MemorySink`) receives the same events as the terminal. */
  readonly events?: { readonly sink?: EventSink };
  /** Tests: the shared rate limiter; defaults to one with real backoff sleeps. */
  readonly limiter?: RateLimiter;
  /** One-off caps from the command (e.g. `run --max-cost`) before run state exists. */
  readonly oneOffBudget?: OneOffBudget;
}

export interface AgentCall {
  readonly changeId: string;
  /** Budget scope for this call; defaults to "change", quick tasks set "quick". */
  readonly budgetScope?: "change" | "quick";
  /** Effective caps resolved by the caller (a quick task's one-off --max-cost). */
  readonly budgetCaps?: EffectiveCaps;
  readonly agent: string;
  readonly role: AgentRole;
  readonly modelRole: Role;
  readonly context: Omit<SessionSpec["context"], "changeId" | "role">;
  readonly title: string;
  /** Progress label, usually the task title. */
  readonly label?: string;
  readonly prompt: string;
  /** Usage bookkeeping: task id or step name, and the attempt kind (§11). */
  readonly step: string;
  readonly kind?: UsageEntry["kind"];
  readonly attempt?: number;
  /** Follow-up prompts in the same session when `retry` returns text (design repair). */
  readonly retry?: (handoff: Handoff | undefined, attempt: number) => Promise<string | undefined>;
  /**
   * Follow-up prompts for questions the CLI asked the user. Called after each successful
   * handoff; returning undefined ends the clarification rounds.
   */
  readonly clarify?: (handoff: Handoff, round: number) => Promise<string | undefined>;
}

export interface AgentResult {
  readonly handoff?: Handoff;
  readonly problem?: string;
  readonly outcome: "succeeded" | "failed" | "interrupted";
  readonly usage: Usage;
  readonly sessionId: string;
  readonly model: string;
}

interface BudgetSnapshot {
  readonly scope: BudgetScope;
  readonly caps: EffectiveCaps;
  readonly accounting: Accounting;
}

/** Neutral request fields the pipeline passes alongside the session context. */
function requestFields(
  config: FactoryConfig,
  call: AgentCall,
): Pick<SessionSpec, "role" | "workingDir" | "permissions" | "skills" | "mcpGrants" | "timeoutMs"> {
  const timeoutMs = config.runtime.turnTimeoutMinutes * 60_000;
  const custom = config.agents.find((agent) => agent.id === call.agent);
  const access =
    custom !== undefined
      ? customAgentAccess(custom, config.codeMode.enabled)
      : roleAccess(
          config,
          call.role,
          call.modelRole,
          call.role === "implementer" ? call.context.repo : undefined,
        );
  return {
    role: call.role,
    workingDir: call.context.directory,
    ...access,
    timeoutMs,
  };
}

/** `loomwright abort` was requested for the change: stop at the next safe point. */
export class ChangeAborted extends Error {
  constructor(readonly changeId: string) {
    super(`${changeId} was aborted`);
  }
}

function isSamePhaseChange(data: unknown): boolean {
  if (typeof data !== "object" || data === null) return false;
  if (!("from" in data) || !("to" in data)) return false;
  return data.from === data.to;
}

/** The line a SIGINT/SIGTERM handler prints; a bound clarify wait names the next steps. */
export function interruptMessage(p: Pick<Pipeline, "waiting" | "runId">): string {
  if (p.waiting && p.runId !== undefined)
    return `answer in loomwright tui (Q), then loomwright resume ${p.runId}`;
  return "interrupt: stopping safely (state is kept; continue with `loomwright resume`)";
}

export class Pipeline {
  readonly limiter: RateLimiter;
  readonly agents: Semaphore;
  readonly gates: Semaphore;
  readonly progress: Progress;
  #events: Emitter;
  #bound: string | undefined;
  #waiting = false;
  #interruptedWait = false;
  #budgetWarnings = new Set<string>();
  #pendingBudgetWarnings: BudgetWarning[] = [];
  #budgetExceeded: BudgetExceeded | undefined;
  #budgetExceededEmitted = false;
  #pendingSpends = new Map<
    symbol,
    { readonly task: string | undefined; readonly spend: () => Spend }
  >();
  #budgetAbort = new AbortController();
  #budgetPause: Promise<void> | undefined;

  constructor(
    readonly root: string,
    readonly config: FactoryConfig,
    readonly deps: PipelineDeps,
  ) {
    setCommitSigning(config.commits.sign);
    this.limiter = deps.limiter ?? new RateLimiter();
    this.agents = new Semaphore(config.parallel.maxAgents);
    this.gates = new Semaphore(config.parallel.maxGateProcesses);
    this.progress = new Progress({
      out: (line) => this.deps.out(line),
      ...(deps.verbosity === undefined ? {} : { verbosity: deps.verbosity }),
      maxAttempts: config.gates.maxRetries + 1,
      ...(deps.heartbeatMs === undefined ? {} : { heartbeatMs: deps.heartbeatMs }),
      ...(deps.now === undefined ? {} : { now: deps.now }),
      onHeartbeat: (text) => {
        if (this.#bound === undefined) this.deps.out(text);
        else this.#events.emit("heartbeat", { text });
      },
    });
    this.#events = this.#newEmitter();
    deps.signal.addEventListener(
      "abort",
      () => {
        if (this.#waiting) this.#interruptedWait = true;
      },
      { once: true },
    );
  }

  /** The event stream of the bound run. */
  get events(): Emitter {
    return this.#events;
  }

  /** Whether the stream is bound to a run; before that every line stays terminal-only. */
  get bound(): boolean {
    return this.#bound !== undefined;
  }

  /** The run this pipeline reached, once a step bound its stream. */
  get runId(): string | undefined {
    return this.#bound;
  }

  /** Whether a clarify callback is waiting for the user's answer. */
  get waiting(): boolean {
    return this.#waiting;
  }

  /** The first change-level budget cap this pipeline saw exceeded, if any. */
  get budgetExceeded(): BudgetExceeded | undefined {
    return this.#budgetExceeded;
  }

  /** Emits `budget.exceeded` once per pipeline instance. */
  markBudgetExceeded(exceeded: BudgetExceeded): void {
    this.#budgetExceeded ??= exceeded;
    // A change cap stops every concurrent call, not just the one that tripped it.
    if (exceeded.scope === "change") this.#budgetAbort.abort();
    if (!this.bound || this.#budgetExceededEmitted) return;
    this.#budgetExceededEmitted = true;
    this.#events.emit("budget.exceeded", {
      scope: exceeded.scope,
      limit: exceeded.limit,
      spent: exceeded.spent,
      cap: exceeded.cap,
      ...(exceeded.step === undefined ? {} : { step: exceeded.step }),
      ...(exceeded.task === undefined ? {} : { task: exceeded.task }),
    });
  }

  #emitBudgetWarning(warning: BudgetWarning): void {
    this.emit("budget.warning", {
      scope: warning.scope,
      limit: warning.limit,
      spent: warning.spent,
      cap: warning.cap,
      warnAt: warning.warnAt,
      ...(warning.step === undefined ? {} : { step: warning.step }),
      ...(warning.task === undefined ? {} : { task: warning.task }),
    });
  }

  /** Emits one `budget.warning` per scope and limit and prints one matching line. */
  warnBudget(warning: BudgetWarning): void {
    const key = `${warning.scope}:${warning.limit}:${warning.task ?? ""}`;
    if (this.#budgetWarnings.has(key)) return;
    this.#budgetWarnings.add(key);
    if (this.bound) this.#emitBudgetWarning(warning);
    else this.#pendingBudgetWarnings.push(warning);
    this.out(budgetWarningLine(warning));
  }

  /** Emits warnings raised before the stream was bound, e.g. during intake. */
  flushBudgetWarnings(): void {
    if (!this.bound) return;
    for (const warning of this.#pendingBudgetWarnings.splice(0)) this.#emitBudgetWarning(warning);
  }

  #budgetSnapshotFor(changeId: string, scope: BudgetScope, caps?: EffectiveCaps): BudgetSnapshot {
    const run =
      scope === "quick" || changeId === "intake" ? undefined : loadRun(this.root, changeId);
    return {
      scope,
      caps: caps ?? resolveCaps(this.config, run, this.deps.oneOffBudget),
      accounting: accountUsage(this.root, changeId, effectivePrices(this.config.tokens.prices)),
    };
  }

  #budgetSnapshot(call: AgentCall): BudgetSnapshot {
    return this.#budgetSnapshotFor(call.changeId, call.budgetScope ?? "change", call.budgetCaps);
  }

  #checkBudget(
    snapshot: BudgetSnapshot,
    pending: Spend | undefined,
    taskId: string | undefined,
  ): BudgetExceeded | undefined {
    const result = checkBudget({
      scope: snapshot.scope,
      accounting: snapshot.accounting,
      caps: snapshot.caps,
      ...(pending === undefined ? {} : { pending }),
      task: taskId,
      ...(pending === undefined || taskId === undefined
        ? {}
        : { taskPending: this.#inFlightPending(taskId) }),
    });
    for (const warning of result.warnings ?? []) this.warnBudget(warning);
    if (result.exceeded !== undefined) {
      this.markBudgetExceeded(result.exceeded);
      return result.exceeded;
    }
    return undefined;
  }

  /** Reads fresh caps and accounting, so calls that finished mid-turn count in the ledger. */
  #checkBudgetFor(
    call: AgentCall,
    pending: Spend | undefined,
    taskId: string | undefined,
  ): BudgetExceeded | undefined {
    return this.#checkBudget(this.#budgetSnapshot(call), pending, taskId);
  }

  /** Spend from concurrent calls not yet in the ledger; one task's calls when `taskId` is set. */
  #inFlightPending(taskId?: string): Spend {
    let tokens = 0;
    let cost = 0;
    for (const entry of this.#pendingSpends.values()) {
      if (taskId !== undefined && entry.task !== taskId) continue;
      const current = entry.spend();
      tokens += current.tokens;
      cost += current.cost;
    }
    return { tokens, cost, usage: ZERO_USAGE };
  }

  async #handleBudgetExceeded(call: AgentCall, exceeded: BudgetExceeded): Promise<void> {
    if (call.budgetScope === "quick") return;
    // Task attempts are halted by the scheduler's non-budget-spending path; drive pauses there.
    if (call.kind === "attempt" || call.kind === "conflict") return;
    this.#budgetPause ??= pauseForBudget(this, call.changeId, exceeded).then(() => undefined);
    await this.#budgetPause;
  }

  /**
   * Pauses a change when intake or another step outside a call left it over a cap, using the
   * resolved change id and its recorded spend. Returns the pause detail when it paused.
   */
  async pauseIfOverBudget(id: string): Promise<string | undefined> {
    const exceeded =
      this.#budgetExceeded ??
      this.#checkBudget(this.#budgetSnapshotFor(id, "change"), undefined, undefined);
    if (exceeded === undefined) return undefined;
    const { detail } = await pauseForBudget(this, id, exceeded);
    return detail;
  }

  /** Binds to a run's stream, continuing its sequence; a different run gets a fresh emitter. */
  bindRun(id: string): void {
    if (this.#bound === id) return;
    if (this.#bound !== undefined) {
      this.#events.close();
      this.#events = this.#newEmitter();
      this.#budgetWarnings.clear();
      this.#pendingBudgetWarnings = [];
      this.#budgetExceeded = undefined;
      this.#budgetExceededEmitted = false;
      this.#budgetAbort = new AbortController();
      this.#budgetPause = undefined;
    }
    // `resumed` keeps a second `run.started` out of an existing log; a fresh log starts where we say.
    this.#events.bind(id, { resumed: true });
    this.#bound = id;
  }

  /** Emits one event when bound; unbound steps print directly instead (there is no run id yet). */
  emit(type: EventType, data: unknown): void {
    if (this.#bound === undefined) return;
    // A phase transition suppressed by an interrupt must not replay as a no-op change.
    if (type === "phase.changed" && isSamePhaseChange(data)) return;
    this.#events.emit(type, data);
  }

  #newEmitter(): Emitter {
    const extra = this.deps.events?.sink;
    return new EventEmitter({
      root: this.root,
      sinks: [
        new JsonlSink(this.root),
        new TerminalSink(this.progress),
        ...(extra === undefined ? [] : [extra]),
      ],
      ...(this.deps.verbosity === undefined ? {} : { verbosity: this.deps.verbosity }),
      redact: this.config.logs.redact,
    });
  }

  codeRepos(): RepoConfig[] {
    return this.config.repos.filter((r) => r.role === "code");
  }

  repo(name: string): RepoConfig {
    const repo = this.config.repos.find((r) => r.name === name);
    if (repo === undefined) throw new Error(`unknown repo ${name}`);
    return repo;
  }

  repoDir(repo: RepoConfig): string {
    return join(this.root, repo.path);
  }

  /** `▶ …` banners print once: as a `progress.line` event once bound, on the terminal before. */
  out(line: string): void {
    if (this.#bound === undefined) this.deps.out(line);
    else this.#events.emit("progress.line", { level: "always", text: line });
  }

  run(id: string): RunState {
    const run = loadRun(this.root, id);
    if (run === undefined) throw new Error(`no run state for ${id}`);
    return run;
  }

  update(id: string, mutate: (draft: RunState) => void): Promise<RunState> {
    if (!this.#interruptedWait) return updateRun(this.root, id, mutate);
    return updateRun(this.root, id, (draft) => {
      const phase = draft.phase;
      const pausedReason = draft.pausedReason;
      mutate(draft);
      // An interrupt during a clarify wait stops resumable in the phase it interrupted.
      draft.phase = phase;
      if (pausedReason === undefined) delete draft.pausedReason;
      else draft.pausedReason = pausedReason;
    });
  }

  /** Whether `loomwright abort` asked this change to stop. */
  abortRequested(id: string): boolean {
    return id !== "intake" && loadRun(this.root, id)?.abortRequested === true;
  }

  /**
   * A signal that fires on SIGINT/SIGTERM or when `abort` marks the change (polled), so a
   * running session is interrupted either way.
   */
  #callSignal(id: string): { signal: AbortSignal; stop: () => void } {
    const controller = new AbortController();
    const timer = setInterval(() => {
      if (this.abortRequested(id)) controller.abort();
    }, 1000);
    return {
      signal: AbortSignal.any([this.deps.signal, controller.signal, this.#budgetAbort.signal]),
      stop: () => clearInterval(timer),
    };
  }

  /** One agent session: open, prompt for a handoff (one repair), optional follow-ups. */
  async call(call: AgentCall): Promise<AgentResult> {
    if (this.abortRequested(call.changeId)) throw new ChangeAborted(call.changeId);
    const watch = this.#callSignal(call.changeId);
    try {
      return await this.#call(call, watch.signal);
    } finally {
      watch.stop();
    }
  }

  async #call(call: AgentCall, signal: AbortSignal): Promise<AgentResult> {
    // The runtime may call onActivity from its shared event loop, outside this async context.
    const taskId = activeTaskId();
    const started = this.progress.now();
    const elapsed = (): number =>
      Math.max(0, this.progress.now() - started - this.progress.waitElapsed(call.step));
    const first = modelFor(this.config, call.modelRole, {
      ...(call.context.repo === undefined ? {} : { repo: call.context.repo }),
      agent: call.agent,
    });
    let model = first;
    const prices = effectivePrices(this.config.tokens.prices);
    let pendingUsage: Usage = ZERO_USAGE;
    const pendingSpend = (): Spend => spendOfUsage(pendingUsage, model, prices);
    const pendingKey = Symbol(call.step);
    let turnBudget: BudgetExceeded | undefined;
    const callAbort = new AbortController();
    const turnSignal = AbortSignal.any([signal, callAbort.signal]);
    const checkBeforeTurn = (): boolean => {
      if (turnBudget !== undefined) return false;
      const exceeded = this.#checkBudgetFor(call, this.#inFlightPending(), taskId);
      if (exceeded === undefined) return true;
      turnBudget = exceeded;
      callAbort.abort();
      return false;
    };
    const preTurn = this.#checkBudgetFor(call, this.#inFlightPending(), taskId);
    if (preTurn !== undefined) {
      // Intake has no run id yet: return so the caller can create the run and pause it.
      if (call.changeId === "intake") {
        return {
          outcome: "interrupted",
          usage: ZERO_USAGE,
          sessionId: "",
          model: first,
          problem: new BudgetExceededError(preTurn).message,
        };
      }
      await this.#handleBudgetExceeded(call, preTurn);
      throw new BudgetExceededError(preTurn);
    }
    this.#pendingSpends.set(pendingKey, { task: taskId, spend: pendingSpend });
    let raw: AgentSession | undefined;
    let lastError: unknown;
    const request = requestFields(this.config, call);
    for (const candidate of [first, ...this.config.models.fallback]) {
      try {
        raw = await this.deps.runtime.open({
          agent: call.agent,
          model: candidate,
          title: call.title,
          context: { ...call.context, changeId: call.changeId, role: call.role },
          ...request,
          onActivity: (activity) => {
            if (activity.kind === "step-done" && turnBudget === undefined) {
              pendingUsage = addUsage(pendingUsage, activity.usage);
              const exceeded = this.#checkBudgetFor(call, this.#inFlightPending(), taskId);
              if (exceeded !== undefined) {
                turnBudget = exceeded;
                callAbort.abort();
              }
            }
            this.#activity(call.step, activity);
          },
        });
        model = candidate;
        break;
      } catch (err) {
        lastError = err;
      }
    }
    if (raw === undefined) {
      const err =
        lastError instanceof Error
          ? lastError
          : new Error(`could not open a session for ${call.agent}`);
      const durationMs = elapsed();
      if (this.bound)
        this.#events.emit("agent.finished", {
          step: call.step,
          role: call.role,
          outcome: "failed",
          durationMs,
          usage: ZERO_USAGE,
          sessionId: "",
          problem: err.message,
        });
      else
        this.progress.agentFinished({
          step: call.step,
          outcome: "failed",
          durationMs,
          usage: ZERO_USAGE,
          problem: err.message,
        });
      this.#pendingSpends.delete(pendingKey);
      throw err;
    }
    const sessionId = raw.id;
    if (this.bound)
      this.#events.emit("agent.started", {
        step: call.step,
        agent: call.agent,
        model,
        ...(call.label === undefined ? {} : { label: call.label }),
        ...(call.attempt === undefined ? {} : { attempt: call.attempt }),
      });
    else
      this.progress.agentStarted({
        step: call.step,
        agent: call.agent,
        model,
        ...(call.label === undefined ? {} : { label: call.label }),
        ...(call.attempt === undefined ? {} : { attempt: call.attempt }),
      });
    let finished = false;
    const finish = (
      outcome: "succeeded" | "failed" | "interrupted",
      usage: Usage,
      problem?: string,
    ) => {
      finished = true;
      const durationMs = elapsed();
      if (this.bound)
        this.#events.emit("agent.finished", {
          step: call.step,
          role: call.role,
          outcome,
          durationMs,
          usage,
          sessionId,
          ...(problem === undefined ? {} : { problem }),
        });
      else
        this.progress.agentFinished({
          step: call.step,
          outcome,
          durationMs,
          usage,
          ...(problem === undefined ? {} : { problem }),
        });
    };
    try {
      const session = limited(raw, this.limiter, raw.provider);
      let turn = await promptForHandoff(session, call.prompt, turnSignal);
      let usage = turn.usage;
      pendingUsage = usage;
      const pipelineBudget = this.#budgetExceeded;
      if (
        turnBudget === undefined &&
        this.#budgetAbort.signal.aborted &&
        pipelineBudget !== undefined &&
        pipelineBudget.scope === "change"
      ) {
        turnBudget = pipelineBudget;
      }
      for (
        let round = 1;
        call.clarify && turnBudget === undefined && turn.outcome === "succeeded" && turn.handoff;
        round++
      ) {
        this.#waiting = true;
        if (this.deps.signal.aborted) this.#interruptedWait = true;
        let next: string | undefined;
        try {
          next = await call.clarify(turn.handoff, round);
        } finally {
          this.#waiting = false;
        }
        if (this.deps.signal.aborted) this.#interruptedWait = true;
        if (next === undefined || signal.aborted || turnBudget !== undefined) break;
        if (!checkBeforeTurn()) break;
        turn = await promptForHandoff(session, next, turnSignal);
        usage = addUsage(usage, turn.usage);
        pendingUsage = usage;
      }
      for (
        let attempt = 1;
        call.retry && turnBudget === undefined && turn.outcome === "succeeded" && !signal.aborted;
        attempt++
      ) {
        const next = await call.retry(turn.handoff, attempt);
        if (next === undefined || signal.aborted || turnBudget !== undefined) break;
        if (!checkBeforeTurn()) break;
        turn = await promptForHandoff(session, next, turnSignal);
        usage = addUsage(usage, turn.usage);
        pendingUsage = usage;
      }
      const entry: UsageEntry = {
        at: new Date().toISOString(),
        sessionId: raw.id,
        agent: call.agent,
        role: call.role,
        model,
        step: call.step,
        kind: call.kind ?? "step",
        ...(call.attempt === undefined ? {} : { attempt: call.attempt }),
        usage,
      };
      // Intake runs before the change id exists; `intake` records its entry under the id.
      if (call.changeId !== "intake") {
        await recordUsage(this.root, call.changeId, entry);
        // Stop counting it as pending only once the entry is in the ledger, so a parallel
        // budget check still sees the spend while recordUsage waits on the usage lock.
        this.#pendingSpends.delete(pendingKey);
        if (this.bound)
          this.#events.emit("usage.delta", {
            step: call.step,
            agent: call.agent,
            role: call.role,
            model,
            usage,
          });
        if (turnBudget === undefined) {
          const post = this.#checkBudgetFor(call, this.#inFlightPending(), taskId);
          if (post !== undefined) turnBudget = post;
        }
      }
      const outcome = turnBudget === undefined ? turn.outcome : "interrupted";
      const problem =
        turnBudget === undefined ? turn.problem : new BudgetExceededError(turnBudget).message;
      appendLog(
        this.root,
        call.changeId,
        {
          kind: "session",
          session: raw.id,
          agent: call.agent,
          model,
          title: call.title,
          outcome,
          usage,
          ...(problem ? { problem } : {}),
        },
        { redact: this.config.logs.redact },
      );
      finish(outcome, usage, problem);
      // Intake has no run id yet: return the interrupted result so intake can create the run,
      // record the usage under its resolved id and let the budget check pause it.
      if (turnBudget !== undefined && call.changeId !== "intake") {
        await this.#handleBudgetExceeded(call, turnBudget);
        throw new BudgetExceededError(turnBudget);
      }
      return {
        ...(turn.handoff ? { handoff: turn.handoff } : {}),
        ...(problem ? { problem } : {}),
        outcome,
        usage,
        sessionId: raw.id,
        model,
      };
    } catch (err) {
      if (!finished) finish("failed", ZERO_USAGE, err instanceof Error ? err.message : String(err));
      throw err;
    } finally {
      this.#pendingSpends.delete(pendingKey);
    }
  }

  /**
   * Session activity as events. A failed tool call has no slot for its error in
   * `agent.activity`, so it travels as the pre-rendered line the terminal printed before.
   */
  #activity(step: string, activity: SessionActivity): void {
    if (!this.bound) {
      this.progress.activity(step, activity);
      return;
    }
    switch (activity.kind) {
      case "step-started":
        this.#events.emit("agent.activity", { step, detail: "", kind: "step-started" });
        return;
      case "step-done":
        this.#events.emit("agent.activity", {
          step,
          detail: "",
          kind: "step-done",
          usage: activity.usage,
        });
        return;
      case "retry":
        this.#events.emit("agent.retry", {
          step,
          ...(activity.reason === undefined ? {} : { reason: activity.reason }),
        });
        return;
      case "tool":
        this.#events.emit("agent.activity", {
          step,
          detail: describeTool(activity.tool, activity.input),
          kind: "tool",
        });
        return;
      case "tool-done":
        if (activity.status === "failed") {
          this.#events.emit("progress.line", {
            level: "normal",
            text: failedToolLine(step, activity.tool, activity.error),
          });
          return;
        }
        this.#events.emit("agent.activity", {
          step,
          detail: activity.tool,
          kind: "tool-done",
          status: "ok",
        });
        return;
      default: {
        const unhandled: never = activity;
        throw new Error(`unhandled session activity: ${String(unhandled)}`);
      }
    }
  }
}
