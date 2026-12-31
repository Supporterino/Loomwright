import { AsyncLocalStorage } from "node:async_hooks";
import type { FactoryConfig } from "../config/schema.ts";
import { CommitTimeoutError } from "../errors.ts";
import type { Usage } from "../runtime/types.ts";
import type { RunState } from "../state/run.ts";
import { effectivePrices, type Price, priceFor, priceUsage } from "../usage/pricing.ts";
import { totalTokens } from "../usage/usage.ts";
import {
  type Accounting,
  accountUsage,
  type BudgetConfig,
  type BudgetLimit,
  type BudgetScope,
  type Spend,
} from "./accounting.ts";

export type { BudgetLimit, BudgetScope } from "./accounting.ts";

/** Token and cost caps for one budget scope. */
export interface ScopeCaps {
  readonly maxTokens?: number;
  readonly maxCost?: number;
}

/** The effective budgets for one pipeline invocation (config + run state + one-off flags). */
export interface EffectiveCaps {
  readonly mode: "report" | "warn" | "enforce";
  readonly warnAt: number;
  readonly change?: ScopeCaps;
  readonly task?: ScopeCaps;
  readonly quick?: ScopeCaps;
  /** A one-off `--max-cost` on `run` enforces the change cost cap even in report mode. */
  readonly overrideChangeCost: boolean;
  /** A one-off `--max-cost` on `quick` enforces the quick cost cap even in report mode. */
  readonly overrideQuickCost: boolean;
}

/** One-off command-line cap overrides, applied on top of config and run state. */
export interface OneOffBudget {
  readonly maxCost?: number;
  readonly scope?: "change" | "quick";
}

export interface BudgetExceeded {
  readonly scope: BudgetScope;
  readonly limit: BudgetLimit;
  readonly spent: number;
  readonly cap: number;
  readonly step?: string;
  readonly task?: string;
}

export interface BudgetWarning extends BudgetExceeded {
  readonly warnAt: number;
}

export interface BudgetCheck {
  readonly warnings?: readonly BudgetWarning[];
  readonly exceeded?: BudgetExceeded;
}

export interface BudgetCheckInput {
  readonly scope: BudgetScope;
  readonly accounting: Accounting;
  readonly caps: EffectiveCaps;
  /** Usage of concurrent calls not yet in the append-only ledger. */
  readonly pending?: Spend;
  /** In-flight usage of the active task only; defaults to `pending` for task checks. */
  readonly taskPending?: Spend;
  readonly step?: string;
  /**
   * Task id to check against `budgets.task` for non-task scopes; omitted falls back to the
   * active task, `undefined` disables the task check.
   */
  readonly task?: string | undefined;
}

function copyCaps(source?: {
  readonly maxTokens?: number | undefined;
  readonly maxCost?: number | undefined;
}): { maxTokens?: number; maxCost?: number } {
  const caps: { maxTokens?: number; maxCost?: number } = {};
  if (source?.maxTokens !== undefined) caps.maxTokens = source.maxTokens;
  if (source?.maxCost !== undefined) caps.maxCost = source.maxCost;
  return caps;
}

/** Effective change caps: config plus the run's one-off max-cost and raised limits. */
export function resolveChangeCaps(config: BudgetConfig, run?: RunState): ScopeCaps {
  const change = copyCaps(config.tokens.budgets.change);
  const override = run?.budgetOverride;
  if (override?.maxCost !== undefined && !override.raiseCost) change.maxCost = override.maxCost;
  if (override?.raiseTokens) delete change.maxTokens;
  if (override?.raiseCost) delete change.maxCost;
  return change;
}

/**
 * Merges config caps, run-state overrides/raises and one-off flags. A one-off max-cost enables
 * cost enforcement for its scope even when the workspace mode is `"report"`.
 */
export function resolveCaps(
  config: FactoryConfig,
  run?: RunState,
  oneOff?: OneOffBudget,
): EffectiveCaps {
  const budgets = config.tokens.budgets;
  const resolvedChange = resolveChangeCaps(config, run);
  const change =
    oneOff?.maxCost !== undefined && (oneOff.scope ?? "change") === "change"
      ? { ...resolvedChange, maxCost: oneOff.maxCost }
      : resolvedChange;
  const quick = copyCaps(budgets.quick);
  const override = run?.budgetOverride;
  if (oneOff?.maxCost !== undefined && oneOff.scope === "quick") quick.maxCost = oneOff.maxCost;
  const overrideQuickCost = oneOff?.scope === "quick" && oneOff.maxCost !== undefined;
  const task = copyCaps(budgets.task);
  return {
    mode: config.tokens.mode,
    warnAt: budgets.warnAt,
    change,
    ...(task.maxTokens === undefined && task.maxCost === undefined ? {} : { task }),
    quick,
    overrideChangeCost:
      (oneOff?.maxCost !== undefined && (oneOff.scope ?? "change") === "change") ||
      (override?.maxCost !== undefined && !override.raiseCost),
    overrideQuickCost,
  };
}

/** Whether one limit is off, warns only, or interrupts at its cap. */
export function limitMode(
  caps: EffectiveCaps,
  scope: BudgetScope,
  limit: BudgetLimit,
): "off" | "warn" | "enforce" {
  if (limit === "cost") {
    if (scope === "change" && caps.overrideChangeCost) return "enforce";
    if (scope === "quick" && caps.overrideQuickCost) return "enforce";
  }
  return caps.mode === "report" ? "off" : caps.mode;
}

/** Spend of an in-turn usage update, using reported cost first and then the model price. */
export function spendOfUsage(
  usage: Usage,
  model: string,
  prices: Readonly<Record<string, Price>>,
): Spend {
  const reported = usage.cost > 0 ? usage.cost : undefined;
  const price = reported === undefined ? priceFor(model, prices) : undefined;
  const cost = reported ?? (price === undefined ? 0 : priceUsage(usage, price));
  return { tokens: totalTokens(usage), cost, usage };
}

const addSpend = (base: Spend, extra?: Spend): Spend => ({
  tokens: base.tokens + (extra?.tokens ?? 0),
  cost: base.cost + (extra?.cost ?? 0),
  usage: base.usage,
});

function spendFor(input: BudgetCheckInput, scope: BudgetScope): Spend {
  const base =
    scope === "task"
      ? (input.accounting.byTask[input.task ?? ""] ?? {
          tokens: 0,
          cost: 0,
          usage: input.accounting.change.usage,
        })
      : input.accounting.change;
  const pending = scope === "task" ? (input.taskPending ?? input.pending) : input.pending;
  return addSpend(base, pending);
}

function capsFor(caps: EffectiveCaps, scope: BudgetScope): ScopeCaps | undefined {
  if (scope === "change") return caps.change;
  if (scope === "task") return caps.task;
  return caps.quick;
}

const activeTask = new AsyncLocalStorage<string>();

/** The task id of the running attempt, or undefined outside a task attempt. */
export function activeTaskId(): string | undefined {
  return activeTask.getStore();
}

/**
 * Runs a task attempt's pipeline call so the shared budget checks also watch that task's cap
 * on pre-turn and in-turn usage updates (the call itself only names the step).
 */
export function withTaskBudget<T>(task: string, fn: () => Promise<T>): Promise<T> {
  return activeTask.run(task, fn);
}

function evaluateBudget(input: BudgetCheckInput, scope: BudgetScope): BudgetCheck {
  const { caps } = input;
  const limits = capsFor(caps, scope);
  if (limits === undefined) return {};
  const spend = spendFor(input, scope);
  const checks: {
    limit: BudgetLimit;
    spent: number;
    cap: number;
    warnAt: number;
    behavior: "off" | "warn" | "enforce";
  }[] = [];
  for (const limit of ["tokens", "cost"] as const) {
    const cap = limit === "tokens" ? limits.maxTokens : limits.maxCost;
    if (cap === undefined) continue;
    const behavior = limitMode(caps, scope, limit);
    if (behavior === "off") continue;
    checks.push({
      limit,
      spent: limit === "tokens" ? spend.tokens : spend.cost,
      cap,
      warnAt: caps.warnAt,
      behavior,
    });
  }
  const exceeded = checks.find((c) => c.behavior === "enforce" && c.spent > c.cap);
  const warnings = checks
    .filter((c) => c.spent >= c.warnAt * c.cap)
    .map((c) => ({
      scope,
      limit: c.limit,
      spent: c.spent,
      cap: c.cap,
      warnAt: c.warnAt,
      ...(input.step === undefined ? {} : { step: input.step }),
      ...(input.task === undefined ? {} : { task: input.task }),
    }));
  return {
    ...(exceeded === undefined
      ? {}
      : {
          exceeded: {
            scope,
            limit: exceeded.limit,
            spent: exceeded.spent,
            cap: exceeded.cap,
            ...(input.step === undefined ? {} : { step: input.step }),
            ...(input.task === undefined ? {} : { task: input.task }),
          },
        }),
    ...(warnings.length === 0 ? {} : { warnings }),
  };
}

/**
 * Compares one scope's spend with its configured caps. Report mode returns nothing; warn mode
 * only warns; enforce mode (or a one-off cost override) reports exceeded above the cap. During
 * a task attempt the task's cap is checked alongside the change's.
 */
export function checkBudget(input: BudgetCheckInput): BudgetCheck {
  if (input.scope === "task") return evaluateBudget(input, "task");
  const { task: explicitTask, ...rest } = input;
  const own = evaluateBudget(rest, input.scope);
  const taskId = "task" in input ? explicitTask : activeTaskId();
  if (taskId === undefined) return own;
  const task = evaluateBudget({ ...rest, task: taskId }, "task");
  const exceeded = own.exceeded ?? task.exceeded;
  const warnings = [...(own.warnings ?? []), ...(task.warnings ?? [])];
  return {
    ...(exceeded === undefined ? {} : { exceeded }),
    ...(warnings.length === 0 ? {} : { warnings }),
  };
}

/** Human reason naming the task cap and both figures. */
export function taskBudgetReason(task: string, exceeded: BudgetExceeded): string {
  const capKey = exceeded.limit === "cost" ? "maxCost" : "maxTokens";
  const amount = (value: number): string =>
    exceeded.limit === "cost" ? `$${value}` : `${Math.round(value)}`;
  return `task ${task} exceeded budgets.task.${capKey} (${amount(exceeded.spent)} > ${amount(exceeded.cap)})`;
}

export interface TaskBudgetViolation {
  readonly scope: "task";
  readonly limit: BudgetLimit;
  readonly spent: number;
  readonly cap: number;
  readonly task: string;
  readonly reason: string;
}

export interface TaskBudgetCheck {
  readonly warnings?: readonly BudgetWarning[];
  readonly exceeded?: TaskBudgetViolation;
}

export interface TaskBudgetCheckInput {
  readonly config: FactoryConfig;
  readonly run?: RunState;
  readonly root: string;
  readonly id: string;
  readonly task: string;
  /** Usage of the current turn not yet in the append-only ledger. */
  readonly pending?: Spend;
}

/** Checks one task's ledger spend against `budgets.task` (report mode never enforces). */
export function checkTaskBudget(input: TaskBudgetCheckInput): TaskBudgetCheck {
  const caps = resolveCaps(input.config, input.run);
  if (caps.task === undefined) return {};
  const accounting = accountUsage(
    input.root,
    input.id,
    effectivePrices(input.config.tokens.prices),
  );
  const check = checkBudget({
    scope: "task",
    accounting,
    caps,
    task: input.task,
    ...(input.pending === undefined ? {} : { pending: input.pending }),
  });
  const warnings = check.warnings ?? [];
  if (check.exceeded !== undefined) {
    return {
      ...(warnings.length === 0 ? {} : { warnings }),
      exceeded: {
        scope: "task",
        limit: check.exceeded.limit,
        spent: check.exceeded.spent,
        cap: check.exceeded.cap,
        task: input.task,
        reason: taskBudgetReason(input.task, check.exceeded),
      },
    };
  }
  return warnings.length === 0 ? {} : { warnings };
}

export function budgetAmount(limit: BudgetLimit, value: number): string {
  return limit === "cost" ? `$${value.toFixed(2)}` : `${Math.round(value)} tokens`;
}

export function budgetWarningLine(warning: BudgetWarning): string {
  const pct = warning.cap === 0 ? 100 : Math.round((warning.spent / warning.cap) * 100);
  return `! budget warning: ${warning.scope} ${warning.limit} ${budgetAmount(warning.limit, warning.spent)} of ${budgetAmount(warning.limit, warning.cap)} (${pct}%)`;
}

export function budgetExceededMessage(exceeded: BudgetExceeded): string {
  return `${exceeded.scope} ${exceeded.limit} cap exceeded: ${budgetAmount(exceeded.limit, exceeded.spent)} spent of ${budgetAmount(exceeded.limit, exceeded.cap)}`;
}

/**
 * A change-level cap was exceeded. Extends `CommitTimeoutError` so the scheduler's task runner
 * treats it like the other non-task-failure halt (task stays pending, no retry budget spent).
 */
export class BudgetExceededError extends CommitTimeoutError {
  constructor(readonly exceeded: BudgetExceeded) {
    super(exceeded.scope, {});
    this.name = "BudgetExceededError";
    this.message = budgetExceededMessage(exceeded);
  }
}
