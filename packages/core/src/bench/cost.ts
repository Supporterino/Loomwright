import { ROLES, type Role } from "../config/schema.ts";
import type { Usage } from "../runtime/types.ts";
import { formatTokens } from "../usage/usage.ts";
import { type BenchConfig, modelForRole } from "./config.ts";

export interface RoleEstimate {
  readonly role: Role;
  readonly model: string;
  readonly share: number;
  /** Total over all runs for this role. */
  readonly tokens: number;
  /** Null when the model is unpriced. */
  readonly usd: number | null;
}

export interface CostEstimate {
  /** tasks.length × repeat. */
  readonly runs: number;
  readonly tokens: number;
  /** Only roles with share > 0, in ROLES order. */
  readonly byRole: readonly RoleEstimate[];
  /** Sum of the priced roles only. */
  readonly usd: number;
  /** Distinct unpriced model ids, sorted. */
  readonly unpriced: readonly string[];
  /** Distinct unpriced ids over every pinned model (all ROLES, per-repo overrides), sorted. */
  readonly unpricedPinned: readonly string[];
}

export function estimateCost(
  config: BenchConfig,
  tasks: readonly { readonly expectedTasks: number }[],
  repeat: number,
): CostEstimate {
  const { baseTokens, tokensPerTask, roleShare, outputRatio } = config.estimate;
  let perRepeat = 0;
  for (const task of tasks) perRepeat += baseTokens + task.expectedTasks * tokensPerTask;
  const tokens = perRepeat * repeat;

  const byRole: RoleEstimate[] = [];
  const unpriced = new Set<string>();
  let usd = 0;
  for (const role of ROLES) {
    const share = roleShare[role] ?? 0;
    if (share <= 0) continue;
    const model = modelForRole(config, role);
    const roleTokens = tokens * share;
    const price = config.prices[model];
    let roleUsd: number | null = null;
    if (price === undefined) {
      unpriced.add(model);
    } else {
      const output = roleTokens * outputRatio;
      const input = roleTokens * (1 - outputRatio);
      roleUsd = (input * price.input + output * price.output) / 1e6;
      usd += roleUsd;
    }
    byRole.push({ role, model, share, tokens: roleTokens, usd: roleUsd });
  }
  const pinned = new Set<string>(ROLES.map((role) => modelForRole(config, role)));
  for (const byRoleModels of Object.values(config.models.repos)) {
    for (const model of Object.values(byRoleModels)) if (model !== undefined) pinned.add(model);
  }
  return {
    runs: tasks.length * repeat,
    tokens,
    byRole,
    usd,
    unpriced: [...unpriced].sort(),
    unpricedPinned: [...pinned].filter((model) => config.prices[model] === undefined).sort(),
  };
}

export function formatEstimate(e: CostEstimate): string[] {
  const lines = [
    `bench run: ${e.runs} run(s), ~${formatTokens(e.tokens)} tokens, ~$${e.usd.toFixed(2)}`,
  ];
  for (const r of e.byRole) {
    const cost = r.usd === null ? "unpriced" : `$${r.usd.toFixed(2)}`;
    lines.push(`  ${r.role} ${r.model}: ~${formatTokens(r.tokens)} tokens, ${cost}`);
  }
  if (e.unpricedPinned.length > 0) {
    lines.push(`unpriced models (not in the total): ${e.unpricedPinned.join(", ")}`);
  }
  return lines;
}

export interface ActualCost {
  readonly costUsd: number;
  readonly costSource: "reported" | "priced" | "unpriced";
}

/**
 * USD for one model's usage. Decision: no cache discount (cache reads/writes bill as input) and
 * reasoning tokens bill as output.
 */
export function priceUsage(usage: Usage, price: { input: number; output: number }): number {
  const input = usage.input + usage.cacheRead + usage.cacheWrite;
  const output = usage.output + usage.reasoning;
  return (input * price.input + output * price.output) / 1e6;
}

/** The ledger's reported cost when positive, else priced from the bench prices. */
export function actualCost(
  byModel: Readonly<Record<string, Usage>>,
  prices: BenchConfig["prices"],
): ActualCost {
  const usages = Object.entries(byModel);
  const reported = usages.reduce((sum, [, usage]) => sum + usage.cost, 0);
  if (reported > 0) return { costUsd: reported, costSource: "reported" };

  let costUsd = 0;
  let costSource: ActualCost["costSource"] = "priced";
  for (const [model, usage] of usages) {
    const price = prices[model];
    if (price !== undefined) {
      costUsd += priceUsage(usage, price);
    } else if (
      usage.input + usage.output + usage.reasoning + usage.cacheRead + usage.cacheWrite >
      0
    ) {
      costSource = "unpriced";
    }
  }
  return { costUsd, costSource };
}
