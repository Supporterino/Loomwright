import { loadConfig } from "../config/load.ts";
import { addUsage, type Usage, ZERO_USAGE } from "../runtime/types.ts";
import { effectivePrices, type Price, priceFor, priceUsage } from "../usage/pricing.ts";
import { loadUsage, totalTokens, type UsageEntry } from "../usage/usage.ts";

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
 * Derives change, task, role and model totals from the change's usage ledger. When `prices`
 * is omitted, built-in prices merged with the workspace config's overrides are used.
 */
export function accountUsage(
  root: string,
  id: string,
  prices?: Readonly<Record<string, Price>>,
): Accounting {
  const effective = prices ?? configuredPrices(root);
  const ledger = loadUsage(root, id);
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
