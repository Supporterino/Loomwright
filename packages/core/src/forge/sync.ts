import { join } from "node:path";
import { type FactoryConfig, forgeSettings } from "../config/schema.ts";
import { PreconditionError } from "../errors.ts";
import { openStandaloneEvents } from "../events/standalone.ts";
import { findProvisionalBump, type RepointOutcome, repoint } from "../git/pointers.ts";
import type { ForgeChangeState, ForgeProvider } from "./provider.ts";
import { defaultForgeProvider, type ForgeProviderOptions } from "./publish.ts";
import { type ForgeRepoState, type ForgeState, loadForgeState, saveForgeState } from "./state.ts";

export interface SyncOptions extends ForgeProviderOptions {
  /** Report PR states without running repoint. */
  readonly noRepoint?: boolean;
  /** Provider to use; defaults to the factory registered by `index.ts`. */
  readonly provider?: ForgeProvider;
}

export interface SyncRepoResult {
  readonly repo: string;
  readonly number: number;
  readonly url: string;
  readonly state: ForgeChangeState;
}

export interface SyncOutcome {
  readonly repos: readonly SyncRepoResult[];
  readonly allMerged: boolean;
  readonly repoint?: RepointOutcome;
  /** Why repoint did not run, when it was otherwise eligible. */
  readonly repointSkipped?: string;
}

function providerFor(config: FactoryConfig, options: SyncOptions): ForgeProvider {
  return options.provider ?? defaultForgeProvider(config, options);
}

function repoDir(root: string, config: FactoryConfig, id: string, name: string): string {
  const repo = config.repos.find((candidate) => candidate.name === name);
  if (repo === undefined) {
    throw new PreconditionError(`cannot sync ${id}: repo ${name} is not in factory.config.jsonc`, [
      "restore the repo entry or delete .factory/forge/<id>.json",
    ]);
  }
  return repo.path === "." ? root : join(root, repo.path);
}

interface RepointDecision {
  readonly repoint?: RepointOutcome;
  readonly repointSkipped?: string;
}

async function maybeRepoint(
  root: string,
  config: FactoryConfig,
  id: string,
  repos: Readonly<Record<string, ForgeRepoState>>,
  options: SyncOptions,
): Promise<RepointDecision> {
  if (config.layout !== "submodules") return {};
  const submodules: Array<readonly [string, ForgeRepoState]> = [];
  for (const [name, pr] of Object.entries(repos)) {
    const repo = config.repos.find((candidate) => candidate.name === name);
    if (repo === undefined || repo.path === ".") continue;
    submodules.push([name, pr]);
  }
  if (submodules.length === 0) return {};
  if (submodules.some(([, pr]) => pr.state !== "merged")) return {};
  if (options.noRepoint === true) return { repointSkipped: "--no-repoint" };
  const bump = await findProvisionalBump(root, id);
  if (bump === undefined) {
    return { repointSkipped: `no provisional pointer bump found for ${id}` };
  }
  const remotes: Record<string, string> = {};
  for (const [name, pr] of submodules) {
    remotes[name] = pr.remote === "" ? forgeSettings(config, name).remote : pr.remote;
  }
  return { repoint: await repoint(root, config, id, { remotes }) };
}

/**
 * `loomwright forge sync <id>`: refreshes every stored PR state, emits `forge.pr.merged` for
 * newly merged PRs and, when every submodule PR is merged, runs `repoint` for the forge remote.
 */
export async function syncForge(
  root: string,
  config: FactoryConfig,
  id: string,
  options: SyncOptions = {},
): Promise<SyncOutcome> {
  const state = loadForgeState(root, id);
  if (state === undefined) {
    throw new PreconditionError(
      `cannot sync ${id}: no forge state found — run \`loomwright publish ${id}\` first`,
      [`run \`loomwright publish ${id}\` to open the pull requests`],
    );
  }
  const provider = providerFor(config, options);
  const results: SyncRepoResult[] = [];
  const repos: Record<string, ForgeRepoState> = {};
  const newlyMerged: { repo: string; number: number; url: string }[] = [];
  for (const [name, entry] of Object.entries(state.repos)) {
    const dir = repoDir(root, config, id, name);
    const observed = await provider.getChangeState({
      repo: name,
      dir,
      remote: entry.remote,
      number: entry.number,
    });
    repos[name] = { ...entry, state: observed };
    results.push({ repo: name, number: entry.number, url: entry.url, state: observed });
    if (entry.state !== "merged" && observed === "merged") {
      newlyMerged.push({ repo: name, number: entry.number, url: entry.url });
    }
  }
  const nextState: ForgeState = { ...state, repos };
  if (JSON.stringify(state) !== JSON.stringify(nextState)) saveForgeState(root, nextState);
  if (newlyMerged.length > 0) {
    const events = openStandaloneEvents(root, id, "done");
    try {
      for (const merged of newlyMerged) events.emit("forge.pr.merged", merged);
    } finally {
      events.close();
    }
  }
  const allMerged = Object.values(repos).every((pr) => pr.state === "merged");
  const decision = await maybeRepoint(root, config, id, repos, options);
  return { repos: results, allMerged, ...decision };
}
