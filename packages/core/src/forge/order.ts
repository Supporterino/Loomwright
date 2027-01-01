import type { FactoryConfig, RepoConfig } from "../config/schema.ts";
import { reposFor } from "../git/change-repos.ts";
import type { RunState } from "../state/run.ts";

const configOrder = (config: FactoryConfig): Map<string, number> =>
  new Map(config.repos.map((repo, index) => [repo.name, index]));

const byConfigOrder = (config: FactoryConfig) => {
  const order = configOrder(config);
  return (a: RepoConfig, b: RepoConfig): number =>
    (order.get(a.name) ?? Number.MAX_SAFE_INTEGER) - (order.get(b.name) ?? Number.MAX_SAFE_INTEGER);
};

/**
 * Topologically orders touched repos by `config.contracts` (provider before consumer),
 * tie-breaking on config repo order and always placing the AI repo last. A contract cycle
 * falls back to config repo order with the AI repo last.
 */
export function orderRepoList(
  repos: readonly RepoConfig[],
  config: FactoryConfig,
): readonly RepoConfig[] {
  const compare = byConfigOrder(config);
  const ai = repos.filter((repo) => repo.path === ".");
  const candidates = repos.filter((repo) => repo.path !== ".");
  const names = new Set(candidates.map((repo) => repo.name));
  const edges = new Map<string, Set<string>>();
  const incoming = new Map<string, number>();
  for (const repo of candidates) {
    edges.set(repo.name, new Set());
    incoming.set(repo.name, 0);
  }
  for (const contract of config.contracts) {
    if (!names.has(contract.provider)) continue;
    for (const consumer of contract.consumers) {
      if (consumer === contract.provider || !names.has(consumer)) continue;
      const from = edges.get(contract.provider);
      if (from === undefined || from.has(consumer)) continue;
      from.add(consumer);
      incoming.set(consumer, (incoming.get(consumer) ?? 0) + 1);
    }
  }

  const remaining = new Set(candidates.map((repo) => repo.name));
  const orderedNames: string[] = [];
  let cycle = false;
  while (remaining.size > 0) {
    const ready = [...remaining]
      .filter((name) => (incoming.get(name) ?? 0) === 0)
      .sort((a, b) => {
        const aRepo = candidates.find((repo) => repo.name === a);
        const bRepo = candidates.find((repo) => repo.name === b);
        if (aRepo === undefined || bRepo === undefined) return 0;
        return compare(aRepo, bRepo);
      });
    const next = ready[0];
    if (next === undefined) {
      cycle = true;
      break;
    }
    remaining.delete(next);
    orderedNames.push(next);
    for (const consumer of edges.get(next) ?? []) {
      incoming.set(consumer, (incoming.get(consumer) ?? 1) - 1);
    }
  }

  if (cycle) return [...[...candidates].sort(compare), ...ai];

  const byName = new Map(candidates.map((repo) => [repo.name, repo]));
  const ordered: RepoConfig[] = [];
  for (const name of orderedNames) {
    const repo = byName.get(name);
    if (repo !== undefined) ordered.push(repo);
  }
  return [...ordered, ...ai];
}

/** The repos a change touched, ordered for publishing. */
export function orderRepos(config: FactoryConfig, run: RunState): readonly RepoConfig[] {
  return orderRepoList(reposFor(config, run), config);
}
