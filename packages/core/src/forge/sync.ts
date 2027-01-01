import { join } from "node:path";
import { type FactoryConfig, forgeSettings } from "../config/schema.ts";
import { PreconditionError } from "../errors.ts";
import { openStandaloneEvents } from "../events/standalone.ts";
import type { ExecOptions, ExecResult } from "../exec.ts";
import { findProvisionalBump, type RepointOutcome, repoint } from "../git/pointers.ts";
import { createGitHubProvider, type ForgeTransport } from "./index.ts";
import type { ForgeChangeState, ForgeProvider } from "./provider.ts";
import { type ForgeRepoState, type ForgeState, loadForgeState, saveForgeState } from "./state.ts";

export interface SyncOptions {
  /** Report PR states without running repoint. */
  readonly noRepoint?: boolean;
  /** Provider to use; defaults to the configured provider. */
  readonly provider?: ForgeProvider;
  /** Environment read for the agent markers and auth; defaults to `process.env`. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Default-provider options (used only when `provider` is absent). */
  readonly transport?: ForgeTransport;
  readonly baseUrl?: string;
  readonly token?: string | (() => string | Promise<string>);
  readonly ghBin?: string;
  readonly exec?: (command: readonly string[], options: ExecOptions) => Promise<ExecResult>;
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
  if (options.provider !== undefined) return options.provider;
  return createGitHubProvider({
    auth: config.forge.auth ?? "gh-cli",
    ...(options.baseUrl === undefined ? {} : { baseUrl: options.baseUrl }),
    ...(options.transport === undefined ? {} : { transport: options.transport }),
    ...(options.token === undefined ? {} : { token: options.token }),
    ...(options.env === undefined ? {} : { env: options.env }),
    ...(options.ghBin === undefined ? {} : { ghBin: options.ghBin }),
    ...(options.exec === undefined ? {} : { exec: options.exec }),
  });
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
  const first = submodules[0];
  if (first === undefined) return {};
  if (submodules.some(([, pr]) => pr.state !== "merged")) return {};
  if (options.noRepoint === true) return { repointSkipped: "--no-repoint" };
  const bump = await findProvisionalBump(root, id);
  if (bump === undefined) {
    return { repointSkipped: `no provisional pointer bump found for ${id}` };
  }
  const [firstName, firstPr] = first;
  const remote = firstPr.remote === "" ? forgeSettings(config, firstName).remote : firstPr.remote;
  return { repoint: await repoint(root, config, id, { remote }) };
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
