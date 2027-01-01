import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { z } from "zod";
import type { FactoryConfig, RepoConfig } from "../config/schema.ts";
import { forgeSettings } from "../config/schema.ts";
import { FactoryError, PreconditionError } from "../errors.ts";
import { openStandaloneEvents } from "../events/standalone.ts";
import type { ExecOptions, ExecResult } from "../exec.ts";
import { baseBranch } from "../git/change-repos.ts";
import { AGENT_MARKER_ENV, LEGACY_AGENT_MARKER_ENV } from "../git/hooks.ts";
import { changeBranch } from "../git/repo.ts";
import { factoryDir, writeJsonAtomic } from "../state/files.ts";
import { loadRun, type RunState } from "../state/run.ts";
import { prBody, prTitle } from "./body.ts";
import { orderRepos } from "./order.ts";
import type { ForgeChangeRef, ForgeProvider } from "./provider.ts";
import {
  FORGE_STATE_VERSION,
  type ForgeRepoState,
  type ForgeState,
  loadForgeState,
  saveForgeState,
} from "./state.ts";

/** Transport seam for the default provider; tests inject a fake fetch. */
export type ForgeTransport = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

/** Options shared by publish and sync for the default forge provider. */
export interface ForgeProviderOptions {
  /** Environment read for the agent markers and auth; defaults to `process.env`. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Default-provider options (used only when `provider` is absent). */
  readonly transport?: ForgeTransport;
  readonly baseUrl?: string;
  readonly token?: string | (() => string | Promise<string>);
  readonly ghBin?: string;
  /** Command runner for the default provider's `pushBranch`; tests capture the argv. */
  readonly exec?: (command: readonly string[], options: ExecOptions) => Promise<ExecResult>;
}

export interface PublishOptions extends ForgeProviderOptions {
  /** Print the plan only: no push, API call, state write or event. */
  readonly dryRun?: boolean;
  /** Overrides the per-repo `forge.draft` setting when set (`--no-draft` passes false). */
  readonly draft?: boolean;
  /** Provider to use; defaults to the factory registered by `index.ts`. */
  readonly provider?: ForgeProvider;
}

export type PublishAction = "create" | "update" | "up-to-date";

export interface PublishRepoResult {
  readonly repo: string;
  readonly remote: string;
  readonly branch: string;
  readonly base: string;
  readonly draft: boolean;
  readonly action: PublishAction;
  readonly number?: number;
  readonly url?: string;
  readonly note?: string;
}

export interface PublishOutcome {
  readonly id: string;
  readonly provider: string;
  readonly dryRun: boolean;
  readonly repos: readonly PublishRepoResult[];
  readonly state: ForgeState;
  readonly upToDate: boolean;
}

type ProviderFactory = (config: FactoryConfig, options: ForgeProviderOptions) => ForgeProvider;

let defaultProviderFactory: ProviderFactory | undefined;

/** Wiring seam: `index.ts` registers the configured provider factory. */
export function setDefaultForgeProvider(factory: ProviderFactory): void {
  defaultProviderFactory = factory;
}

/** Resolves the registered default provider, throwing when no factory is wired. */
export function defaultForgeProvider(
  config: FactoryConfig,
  options: ForgeProviderOptions,
): ForgeProvider {
  const provider = defaultProviderFactory?.(config, options);
  if (provider === undefined) {
    throw new PreconditionError("no forge provider is available", [
      "import @loomwright/core/forge/index, or pass a provider",
    ]);
  }
  return provider;
}

const PublishedHashes = z.strictObject({
  version: z.literal(1),
  change: z.string(),
  repos: z.record(z.string(), z.strictObject({ digest: z.string().regex(/^[0-9a-f]{64}$/) })),
});
type PublishedHashes = z.infer<typeof PublishedHashes>;

const publishedFile = (root: string, id: string): string =>
  factoryDir(root, "forge", `${id}.published.json`);

const digestOf = (title: string, body: string): string =>
  createHash("sha256").update(`${title}\0${body}`, "utf8").digest("hex");

function loadPublishedHashes(root: string, id: string): PublishedHashes | undefined {
  const file = publishedFile(root, id);
  if (!existsSync(file)) return undefined;
  try {
    const parsed = PublishedHashes.safeParse(JSON.parse(readFileSync(file, "utf8")));
    return parsed.success ? parsed.data : undefined;
  } catch {
    // The digest cache is advisory; a malformed file simply makes the next publish update.
    return undefined;
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function errorDetails(err: unknown): readonly string[] {
  return err instanceof FactoryError ? err.details : [];
}

function agentMarker(env: Readonly<Record<string, string | undefined>>): string | undefined {
  for (const key of [AGENT_MARKER_ENV, LEGACY_AGENT_MARKER_ENV]) {
    const value = env[key];
    if (value !== undefined && value !== "") return key;
  }
  return undefined;
}

interface ValidatedContext {
  readonly run: RunState;
  readonly reportText: string;
  readonly state: ForgeState | undefined;
}

function validateContext(
  root: string,
  config: FactoryConfig,
  id: string,
  options: PublishOptions,
): ValidatedContext {
  if (config.forge.enabled !== true) {
    throw new PreconditionError(`cannot publish ${id}: forge.enabled is not true`, [
      'set `"forge": { "enabled": true }` in factory.config.jsonc',
    ]);
  }
  const env = options.env ?? process.env;
  const marker = agentMarker(env);
  if (marker !== undefined) {
    throw new PreconditionError(
      `cannot publish ${id}: publish runs from the human shell, not an agent context (${marker} is set)`,
      [`unset ${marker} and run publish from your terminal`],
    );
  }
  const run = loadRun(root, id);
  if (run === undefined) {
    throw new PreconditionError(
      `cannot publish ${id}: no run state found (phase is missing, expected "done")`,
      ["finish a change before publishing it"],
    );
  }
  if (run.phase !== "done") {
    throw new PreconditionError(
      `cannot publish ${id}: change is in phase "${run.phase}", not "done"`,
      ["finish the change before publishing it"],
    );
  }
  const reportFile =
    run.reportPath === undefined
      ? join(root, ".factory", "reports", `${id}.md`)
      : isAbsolute(run.reportPath)
        ? run.reportPath
        : resolve(root, run.reportPath);
  if (!existsSync(reportFile)) {
    throw new PreconditionError(`cannot publish ${id}: report file ${reportFile} does not exist`, [
      "finish the change so the final report is written, or set run.reportPath",
    ]);
  }
  let reportText: string;
  try {
    reportText = readFileSync(reportFile, "utf8");
  } catch (err) {
    throw new PreconditionError(`cannot publish ${id}: cannot read report file ${reportFile}`, [
      errorMessage(err),
    ]);
  }
  const state = loadForgeState(root, id);
  const merged = Object.entries(state?.repos ?? {}).filter(([, pr]) => pr.state === "merged");
  if (merged.length > 0) {
    const names = merged.map(([repo, pr]) => `${repo} #${pr.number} (${pr.url})`).join(", ");
    throw new PreconditionError(`cannot publish ${id}: pull request ${names} is already merged`, [
      `run \`loomwright forge sync ${id}\` to refresh state, or \`loomwright repoint ${id}\` for the pointer bump`,
    ]);
  }
  return { run, reportText, state };
}

interface PlannedRepo {
  readonly repo: RepoConfig;
  readonly dir: string;
  readonly remote: string;
  readonly branch: string;
  readonly base: string;
  readonly draft: boolean;
  readonly labels: readonly string[];
  readonly reviewers: readonly string[];
  readonly existing?: ForgeRepoState;
}

async function planRepos(
  root: string,
  config: FactoryConfig,
  id: string,
  run: RunState,
  state: ForgeState | undefined,
  options: PublishOptions,
): Promise<readonly PlannedRepo[]> {
  const plans: PlannedRepo[] = [];
  for (const repo of orderRepos(config, run)) {
    const settings = forgeSettings(config, repo.name);
    const dir = repo.path === "." ? root : join(root, repo.path);
    const branch = changeBranch(id);
    const base = settings.baseBranch ?? (await baseBranch(root, repo));
    const existing = state?.repos[repo.name];
    plans.push({
      repo,
      dir,
      remote: settings.remote,
      branch,
      base,
      draft: options.draft ?? settings.draft,
      labels: settings.labels,
      reviewers: settings.reviewers,
      ...(existing === undefined ? {} : { existing }),
    });
  }
  return plans;
}

function urlsFromState(state: ForgeState | undefined): Map<string, string> {
  const urls = new Map<string, string>();
  for (const [name, entry] of Object.entries(state?.repos ?? {})) urls.set(name, entry.url);
  return urls;
}

function siblingsFor(urls: ReadonlyMap<string, string>, self: string): Record<string, string> {
  const siblings: Record<string, string> = {};
  for (const [name, url] of urls) if (name !== self) siblings[name] = url;
  return siblings;
}

function draftNote(actual: boolean | undefined, desired: boolean): string | undefined {
  if (actual === undefined || actual === desired) return undefined;
  return `existing PR stays ${actual ? "draft" : "ready"} (draft is creation-time only)`;
}

function planResult(plan: PlannedRepo, action: PublishAction): PublishRepoResult {
  const existing = plan.existing;
  const note = draftNote(existing?.draft, plan.draft);
  return {
    repo: plan.repo.name,
    remote: plan.remote,
    branch: plan.branch,
    base: plan.base,
    draft: existing?.draft ?? plan.draft,
    action,
    ...(existing === undefined ? {} : { number: existing.number, url: existing.url }),
    ...(note === undefined ? {} : { note }),
  };
}

function dryRunResults(
  plans: readonly PlannedRepo[],
  state: ForgeState | undefined,
  hashes: PublishedHashes | undefined,
  reportText: string,
  id: string,
  title: string,
): readonly PublishRepoResult[] {
  const urls = urlsFromState(state);
  const allKnown = plans.every((plan) => urls.has(plan.repo.name));
  return plans.map((plan) => {
    if (plan.existing === undefined) return planResult(plan, "create");
    if (!allKnown) return planResult(plan, "update");
    const body = prBody(reportText, {
      change: id,
      repo: plan.repo.name,
      siblings: siblingsFor(urls, plan.repo.name),
    });
    const digest = digestOf(title, body);
    const previous = hashes?.repos[plan.repo.name]?.digest;
    const action: PublishAction =
      previous !== undefined && previous === digest ? "up-to-date" : "update";
    return planResult(plan, action);
  });
}

function pushFailure(id: string, plan: PlannedRepo, err: unknown): PreconditionError {
  return new PreconditionError(
    `cannot publish ${id}: push failed for ${plan.repo.name} (${plan.remote} ${plan.branch}): ${errorMessage(err)}`,
    [...errorDetails(err)],
  );
}

function plannedState(
  id: string,
  provider: string,
  previous: ForgeState | undefined,
  repos: Readonly<Record<string, ForgeRepoState>>,
): ForgeState {
  const entries: Record<string, ForgeRepoState> = {};
  for (const [name, entry] of Object.entries(previous?.repos ?? {})) {
    if (repos[name] === undefined) entries[name] = entry;
  }
  for (const [name, entry] of Object.entries(repos)) entries[name] = entry;
  return { version: FORGE_STATE_VERSION, change: id, provider, repos: entries };
}

function emitForgeEvents(
  root: string,
  id: string,
  provider: string,
  results: readonly PublishRepoResult[],
): void {
  const events = openStandaloneEvents(root, id, "done");
  try {
    events.emit("forge.published", {
      provider,
      repos: results.map((result) => ({
        repo: result.repo,
        remote: result.remote,
        branch: result.branch,
        ...(result.number === undefined ? {} : { number: result.number }),
        ...(result.url === undefined ? {} : { url: result.url }),
      })),
    });
    for (const result of results) {
      if (result.action !== "create") continue;
      if (result.number === undefined || result.url === undefined) continue;
      events.emit("forge.pr.opened", {
        repo: result.repo,
        number: result.number,
        url: result.url,
        draft: result.draft,
        base: result.base,
      });
    }
  } finally {
    events.close();
  }
}

/** Publishes a done change: pushes its branches, opens/updates PRs and cross-links them. */
export async function publishForge(
  root: string,
  config: FactoryConfig,
  id: string,
  options: PublishOptions = {},
): Promise<PublishOutcome> {
  const { run, reportText, state } = validateContext(root, config, id, options);
  const providerName = config.forge.provider ?? "github";
  const title = prTitle(reportText, id);
  const plans = await planRepos(root, config, id, run, state, options);
  const hashes = loadPublishedHashes(root, id);
  const dryRun = options.dryRun === true;

  if (dryRun) {
    const results = dryRunResults(plans, state, hashes, reportText, id, title);
    return {
      id,
      provider: providerName,
      dryRun: true,
      repos: results,
      state: plannedState(id, providerName, state, {}),
      upToDate: results.every((result) => result.action === "up-to-date"),
    };
  }

  const provider = options.provider ?? defaultForgeProvider(config, options);

  for (const plan of plans) {
    try {
      await provider.pushBranch({
        dir: plan.dir,
        remote: plan.remote,
        branch: plan.branch,
      });
    } catch (err) {
      throw pushFailure(id, plan, err);
    }
  }

  const urls = urlsFromState(state);
  const refs = new Map<string, ForgeChangeRef>();
  const sentBodies = new Map<string, string>();
  const created = new Set<string>();
  const actualDrafts = new Map<string, boolean>();
  const notes = new Map<string, string>();

  for (const plan of plans) {
    const name = plan.repo.name;
    const body = prBody(reportText, {
      change: id,
      repo: name,
      siblings: siblingsFor(urls, name),
    });
    const openDraft = plan.existing?.draft ?? plan.draft;
    const ref = await provider.openChange({
      repo: name,
      dir: plan.dir,
      remote: plan.remote,
      branch: plan.branch,
      base: plan.base,
      title,
      body,
      draft: openDraft,
      labels: plan.labels,
      reviewers: plan.reviewers,
    });
    refs.set(name, ref);
    sentBodies.set(name, body);
    urls.set(name, ref.url);
    if (plan.existing === undefined) created.add(name);
    const actual = ref.draft ?? openDraft;
    actualDrafts.set(name, actual);
    const note = draftNote(actual, plan.draft);
    if (note !== undefined) notes.set(name, note);
  }

  const results: PublishRepoResult[] = [];
  const entries: Record<string, ForgeRepoState> = {};
  const nextHashes: Record<string, { digest: string }> = { ...(hashes?.repos ?? {}) };

  for (const plan of plans) {
    const name = plan.repo.name;
    const ref = refs.get(name);
    if (ref === undefined) throw new Error(`publish: missing PR reference for ${name}`);
    const finalBody = prBody(reportText, {
      change: id,
      repo: name,
      siblings: siblingsFor(urls, name),
    });
    const digest = digestOf(title, finalBody);
    const previousDigest = hashes?.repos[name]?.digest;
    const existing = plan.existing !== undefined;
    const needsUpdate =
      sentBodies.get(name) !== finalBody ||
      (existing && (previousDigest === undefined || previousDigest !== digest));
    if (needsUpdate) {
      await provider.updateDescription({
        repo: name,
        dir: plan.dir,
        remote: plan.remote,
        number: ref.number,
        title,
        body: finalBody,
      });
    }
    const action: PublishAction = created.has(name)
      ? "create"
      : needsUpdate
        ? "update"
        : "up-to-date";
    const note = notes.get(name);
    const draft = actualDrafts.get(name) ?? plan.draft;
    results.push({
      repo: name,
      remote: plan.remote,
      branch: plan.branch,
      base: plan.base,
      draft,
      action,
      number: ref.number,
      url: ref.url,
      ...(note === undefined ? {} : { note }),
    });
    entries[name] = {
      remote: plan.remote,
      branch: plan.branch,
      base: plan.base,
      number: ref.number,
      url: ref.url,
      state: ref.state,
      draft,
    };
    nextHashes[name] = { digest };
  }

  const nextState = plannedState(id, providerName, state, entries);
  if (state === undefined || JSON.stringify(state) !== JSON.stringify(nextState)) {
    saveForgeState(root, nextState);
  }
  const nextHashState: PublishedHashes = {
    version: 1,
    change: id,
    repos: nextHashes,
  };
  if (hashes === undefined || JSON.stringify(hashes) !== JSON.stringify(nextHashState)) {
    writeJsonAtomic(publishedFile(root, id), nextHashState);
  }

  emitForgeEvents(root, id, providerName, results);

  return {
    id,
    provider: providerName,
    dryRun: false,
    repos: results,
    state: nextState,
    upToDate: results.every((result) => result.action === "up-to-date"),
  };
}
