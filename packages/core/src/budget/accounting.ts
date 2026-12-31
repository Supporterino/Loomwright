import { loadConfig } from "../config/load.ts";
import type { FactoryConfig } from "../config/schema.ts";
import { addUsage, type Usage, ZERO_USAGE } from "../runtime/types.ts";
import { loadRun, type RunState } from "../state/run.ts";
import { effectivePrices, type Price, priceFor, priceUsage } from "../usage/pricing.ts";
import { loadUsageOrArtifact, totalTokens, type UsageEntry } from "../usage/usage.ts";

/**
 * Token and cost accounting over the append-only usage ledger. It keeps no cached totals:
 * every call reads `.factory/usage/<id>.json`, so a crash and resume reconstruct exact sums.
 */

export type BudgetScope = "change" | "task" | "quick";
export type BudgetLimit = "tokens" | "cost";

export interface Spend {
  readonly tokens: number;
  readonly cost: number;
  readonly usage: Usage;
}

export interface Accounting {
  readonly change: Spend;
  readonly byTask: Record<string, Spend>;
  readonly byRole: Record<string, Spend>;
  readonly byModel: Record<string, Spend>;
  /** Sorted distinct model ids that needed a price and had none. */
  readonly unpriced: readonly string[];
}

export interface EntryCost {
  readonly cost: number;
  /** True when the entry had a positive reported cost or a matching price. */
  readonly priced: boolean;
}

export interface BudgetSpent {
  readonly tokens: number;
  readonly cost: number;
}

export interface BudgetCap {
  readonly maxTokens?: number;
  readonly maxCost?: number;
}

export interface BudgetPercent {
  readonly tokens?: number;
  readonly cost?: number;
}

export interface BudgetFigures {
  readonly spent: BudgetSpent;
  readonly cap: BudgetCap;
  readonly percent: BudgetPercent;
  /** True when any effective cap's spend has reached `warnAt` of that cap. */
  readonly warning: boolean;
  readonly pausedReason: "budget" | null;
}

export interface RunBudgetStatus {
  readonly change: BudgetFigures;
  readonly tasks: Record<string, BudgetFigures>;
}

/** The part of the workspace config budget figures and status need. */
export interface BudgetConfig {
  readonly tokens: Pick<FactoryConfig["tokens"], "budgets" | "prices">;
}

const FALLBACK_BUDGET_CONFIG: BudgetConfig = {
  tokens: { budgets: { warnAt: 0.8 }, prices: {} },
};

/** One entry's effective USD cost: reported cost first, else a price for its model. */
export function entryCost(entry: UsageEntry, prices: Readonly<Record<string, Price>>): EntryCost {
  if (entry.usage.cost > 0) return { cost: entry.usage.cost, priced: true };
  const price = priceFor(entry.model, prices);
  if (price === undefined) return { cost: 0, priced: false };
  return { cost: priceUsage(entry.usage, price), priced: true };
}

function configuredPrices(root: string): Record<string, Price> {
  try {
    return effectivePrices(loadConfig(root).config.tokens.prices);
  } catch {
    // No readable config (temp workspace or pre-init): built-in prices only.
    return effectivePrices();
  }
}

interface Totals {
  usage: Usage;
  cost: number;
}

const bump = (map: Record<string, Totals>, key: string, usage: Usage, cost: number): void => {
  const prev = map[key] ?? { usage: ZERO_USAGE, cost: 0 };
  map[key] = { usage: addUsage(prev.usage, usage), cost: prev.cost + cost };
};

const toSpend = (totals: Totals): Spend => ({
  tokens: totalTokens(totals.usage),
  cost: totals.cost,
  usage: totals.usage,
});

const toSpendMap = (map: Record<string, Totals>): Record<string, Spend> => {
  const out: Record<string, Spend> = {};
  for (const [key, totals] of Object.entries(map)) out[key] = toSpend(totals);
  return out;
};

/**
 * Derives change, task, role and model totals from the change's usage ledger (local, else the
 * committed snapshot). When `prices` is omitted, built-in prices merged with the workspace
 * config's overrides are used.
 */
export function accountUsage(
  root: string,
  id: string,
  prices?: Readonly<Record<string, Price>>,
): Accounting {
  const effective = prices ?? configuredPrices(root);
  const ledger = loadUsageOrArtifact(root, id);
  let change: Totals = { usage: ZERO_USAGE, cost: 0 };
  const byTask: Record<string, Totals> = {};
  const byRole: Record<string, Totals> = {};
  const byModel: Record<string, Totals> = {};
  const unpriced = new Set<string>();

  for (const entry of ledger.entries) {
    const { cost, priced } = entryCost(entry, effective);
    if (!priced) unpriced.add(entry.model);
    change = { usage: addUsage(change.usage, entry.usage), cost: change.cost + cost };
    bump(byTask, entry.step, entry.usage, cost);
    bump(byRole, entry.role ?? entry.agent, entry.usage, cost);
    bump(byModel, entry.model, entry.usage, cost);
  }

  return {
    change: toSpend(change),
    byTask: toSpendMap(byTask),
    byRole: toSpendMap(byRole),
    byModel: toSpendMap(byModel),
    unpriced: [...unpriced].sort(),
  };
}

interface MutableCaps {
  maxTokens?: number;
  maxCost?: number;
}

interface CapsInput {
  readonly maxTokens?: number | undefined;
  readonly maxCost?: number | undefined;
}

function copyCaps(source?: CapsInput): MutableCaps {
  const caps: MutableCaps = {};
  if (source?.maxTokens !== undefined) caps.maxTokens = source.maxTokens;
  if (source?.maxCost !== undefined) caps.maxCost = source.maxCost;
  return caps;
}

/** Effective change caps: config plus the run's one-off max-cost and raised limits. */
function changeCaps(config: BudgetConfig, run?: RunState): MutableCaps {
  const caps = copyCaps(config.tokens.budgets.change);
  const override = run?.budgetOverride;
  if (override?.maxCost !== undefined && !override.raiseCost) caps.maxCost = override.maxCost;
  if (override?.raiseTokens) delete caps.maxTokens;
  if (override?.raiseCost) delete caps.maxCost;
  return caps;
}

function budgetFigures(
  spend: Spend,
  caps: CapsInput | undefined,
  warnAt: number,
  pausedReason: "budget" | null,
): BudgetFigures {
  const cap: MutableCaps = {};
  if (caps?.maxTokens !== undefined) cap.maxTokens = caps.maxTokens;
  if (caps?.maxCost !== undefined) cap.maxCost = caps.maxCost;
  const percent: { tokens?: number; cost?: number } = {};
  if (caps?.maxTokens !== undefined)
    percent.tokens = Math.round((spend.tokens / caps.maxTokens) * 100);
  if (caps?.maxCost !== undefined) percent.cost = Math.round((spend.cost / caps.maxCost) * 100);
  const warning =
    (caps?.maxTokens !== undefined && spend.tokens >= warnAt * caps.maxTokens) ||
    (caps?.maxCost !== undefined && spend.cost >= warnAt * caps.maxCost);
  return {
    spent: { tokens: spend.tokens, cost: spend.cost },
    cap: {
      ...(cap.maxTokens === undefined ? {} : { maxTokens: cap.maxTokens }),
      ...(cap.maxCost === undefined ? {} : { maxCost: cap.maxCost }),
    },
    percent,
    warning,
    pausedReason,
  };
}

/**
 * Effective spend, caps, percentages and warning/pause markers for one change and its tasks.
 * Overrides in run state count; the configured caps are never modified.
 */
export function runBudgetStatus(
  root: string,
  id: string,
  config?: BudgetConfig,
  run?: RunState,
): RunBudgetStatus {
  const effective = config ?? FALLBACK_BUDGET_CONFIG;
  const state = run ?? loadRun(root, id);
  const warnAt = effective.tokens.budgets.warnAt;
  const accounting = accountUsage(root, id, effectivePrices(effective.tokens.prices));
  const tasks: Record<string, BudgetFigures> = {};
  for (const task of state?.tasks ?? []) {
    const spend = accounting.byTask[task.id];
    if (spend === undefined) continue;
    tasks[task.id] = budgetFigures(spend, effective.tokens.budgets.task, warnAt, null);
  }
  return {
    change: budgetFigures(
      accounting.change,
      changeCaps(effective, state),
      warnAt,
      state?.pausedReason === "budget" ? "budget" : null,
    ),
    tasks,
  };
}
