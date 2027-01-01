import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  createInitialisedSingleRepoFixture,
  createInitialisedSubmoduleFixture,
  type Fixture,
  fixtureGit,
  writeFiles,
} from "../../../test/fixtures/workspaces.ts";
import { gitOut } from "../../../test/helpers.ts";
import { loadConfig } from "../src/config/load.ts";
import type { FactoryConfig, RepoConfig } from "../src/config/schema.ts";
import { PreconditionError } from "../src/errors.ts";
import { RunEvent, type RunEventType } from "../src/events/protocol.ts";
import { ExitCode } from "../src/exit-codes.ts";
import {
  type ForgeChangeState,
  type ForgeChangeStateInput,
  type ForgeProvider,
  type ForgeRepoState,
  loadForgeState,
  saveForgeState,
} from "../src/forge/index.ts";
import { syncForge } from "../src/forge/sync.ts";
import { bumpPointers, PROVISIONAL_SUBJECT } from "../src/git/pointers.ts";

const ID = "h1";

interface FakeForge {
  readonly provider: ForgeProvider;
  readonly calls: ForgeChangeStateInput[];
}

function fakeProvider(states: Readonly<Record<string, ForgeChangeState>>): FakeForge {
  const calls: ForgeChangeStateInput[] = [];
  const provider: ForgeProvider = {
    async pushBranch() {
      throw new Error("unexpected pushBranch");
    },
    async openChange() {
      throw new Error("unexpected openChange");
    },
    async getChangeState(input) {
      calls.push(input);
      return states[input.repo] ?? "open";
    },
    async updateDescription() {
      throw new Error("unexpected updateDescription");
    },
    async listMergedSince() {
      throw new Error("unexpected listMergedSince");
    },
  };
  return { provider, calls };
}

function storedPr(repo: string, number: number, remote = "origin"): ForgeRepoState {
  return {
    remote,
    branch: `change/${ID}`,
    base: "main",
    number,
    url: `https://github.com/acme/${repo}/pull/${number}`,
    state: "open",
    draft: true,
  };
}

function saveStored(root: string, repos: Record<string, ForgeRepoState>): void {
  saveForgeState(root, {
    version: 1,
    change: ID,
    provider: "github",
    repos,
  });
}

function renamedConfig(config: FactoryConfig, renames: ReadonlyMap<string, string>): FactoryConfig {
  return {
    ...config,
    repos: config.repos.map((repo) => {
      const name = renames.get(repo.name);
      return name === undefined ? repo : { ...repo, name };
    }),
  };
}

function readEvents(root: string): RunEventType[] {
  const file = join(root, ".factory", "events", `${ID}.jsonl`);
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => RunEvent.parse(JSON.parse(line)));
}

function mergedEvents(
  events: readonly RunEventType[],
): Extract<RunEventType, { type: "forge.pr.merged" }>[] {
  return events.filter(
    (event): event is Extract<RunEventType, { type: "forge.pr.merged" }> =>
      event.type === "forge.pr.merged",
  );
}

async function refusal(promise: Promise<unknown>): Promise<PreconditionError> {
  let caught: unknown;
  try {
    await promise;
  } catch (err: unknown) {
    caught = err;
  }
  if (!(caught instanceof PreconditionError)) {
    throw new Error(`expected PreconditionError, got ${String(caught)}`);
  }
  return caught;
}

/**
 * Commits in the submodule, merges that commit upstream through a human clone (a merge commit,
 * so repoint moves the pointer) and adds an `upstream` remote pointing at the same bare repo.
 * With `breakOrigin`, `origin` is pointed at an empty bare repo to prove which remote repoint
 * fetched.
 */
function mergedCommit(merges: ReadonlyMap<string, string>, name: string): string {
  const sha = merges.get(name);
  if (sha === undefined) throw new Error(`no merge commit for ${name}`);
  return sha;
}

async function mergeSubmoduleUpstream(
  fx: Fixture,
  repo: RepoConfig,
  options: { breakOrigin?: boolean } = {},
): Promise<string> {
  const dir = join(fx.root, repo.path);
  const originUrl = await gitOut(dir, "remote", "get-url", "origin");
  writeFiles(dir, { "change.txt": `${repo.name}\n` });
  await fixtureGit(dir, "add", "-A");
  await fixtureGit(dir, "commit", "-q", "-m", `feat: ${repo.name}`);
  const human = join(fx.base, `human-${repo.name}`);
  await fixtureGit(fx.base, "clone", "-q", originUrl, human);
  await fixtureGit(human, "fetch", "-q", dir, "HEAD:review");
  await fixtureGit(human, "merge", "-q", "--no-ff", "-m", `Merge ${repo.name}`, "review");
  await fixtureGit(human, "push", "-q", "origin", "main");
  const merge = await gitOut(human, "rev-parse", "HEAD");
  await fixtureGit(dir, "remote", "add", "upstream", originUrl);
  if (options.breakOrigin === true) {
    const empty = join(fx.base, `empty-${repo.name}.git`);
    await fixtureGit(fx.base, "init", "-q", "--bare", empty);
    await fixtureGit(dir, "remote", "set-url", "origin", empty);
  }
  return merge;
}

describe("forge sync", () => {
  let fx: Fixture | undefined;
  afterEach(() => {
    fx?.cleanup();
    fx = undefined;
  });

  test("scenario: Sync reports mixed states", async () => {
    fx = await createInitialisedSubmoduleFixture(["init", "--no-graph"]);
    const renames = new Map([
      ["backend", "api"],
      ["frontend", "web"],
    ]);
    const config = renamedConfig(loadConfig(fx.root).config, renames);
    saveStored(fx.root, {
      api: storedPr("api", 11, "upstream"),
      web: storedPr("web", 3),
    });
    const headBefore = await gitOut(fx.root, "rev-parse", "HEAD");
    const fake = fakeProvider({ api: "merged", web: "open" });

    const outcome = await syncForge(fx.root, config, ID, {
      provider: fake.provider,
      env: {},
    });

    expect(outcome.repos).toEqual([
      {
        repo: "api",
        number: 11,
        url: "https://github.com/acme/api/pull/11",
        state: "merged",
      },
      {
        repo: "web",
        number: 3,
        url: "https://github.com/acme/web/pull/3",
        state: "open",
      },
    ]);
    expect(outcome.allMerged).toBe(false);
    expect(outcome.repoint).toBeUndefined();
    expect(outcome.repointSkipped).toBeUndefined();

    const stored = loadForgeState(fx.root, ID);
    expect(stored?.repos.api).toEqual({
      ...storedPr("api", 11, "upstream"),
      state: "merged",
    });
    expect(stored?.repos.web?.state).toBe("open");

    expect(fake.calls).toHaveLength(2);
    const apiCall = fake.calls.find((call) => call.repo === "api");
    expect(apiCall).toMatchObject({
      repo: "api",
      dir: join(fx.root, "repos/backend"),
      remote: "upstream",
      number: 11,
    });

    const events = mergedEvents(readEvents(fx.root));
    expect(events).toHaveLength(1);
    expect(events[0]?.data).toMatchObject({
      repo: "api",
      number: 11,
      url: "https://github.com/acme/api/pull/11",
    });
    expect(await gitOut(fx.root, "rev-parse", "HEAD")).toBe(headBefore);
  });

  test("scenario: Sync before publish", async () => {
    fx = await createInitialisedSingleRepoFixture(["init", "--no-graph"]);
    const config = loadConfig(fx.root).config;
    const fake = fakeProvider({ app: "merged" });
    const error = await refusal(syncForge(fx.root, config, ID, { provider: fake.provider }));
    expect(error.exitCode).toBe(ExitCode.Precondition);
    expect(error.message).toContain(`loomwright publish ${ID}`);
    expect(fake.calls).toHaveLength(0);
    expect(existsSync(join(fx.root, ".factory", "events", `${ID}.jsonl`))).toBe(false);
  });

  test("scenario: Sync emits merged once", async () => {
    fx = await createInitialisedSingleRepoFixture(["init", "--no-graph"]);
    const config = loadConfig(fx.root).config;
    saveStored(fx.root, { app: storedPr("app", 12) });
    const fake = fakeProvider({ app: "merged" });

    const first = await syncForge(fx.root, config, ID, { provider: fake.provider });
    expect(first.allMerged).toBe(true);
    expect(first.repos[0]?.state).toBe("merged");
    expect(first.repoint).toBeUndefined();
    expect(first.repointSkipped).toBeUndefined();
    expect(mergedEvents(readEvents(fx.root))).toHaveLength(1);

    const second = await syncForge(fx.root, config, ID, { provider: fake.provider });
    expect(second.allMerged).toBe(true);
    expect(second.repos[0]?.state).toBe("merged");
    const events = mergedEvents(readEvents(fx.root));
    expect(events).toHaveLength(1);
    expect(events[0]?.data).toEqual({
      repo: "app",
      number: 12,
      url: "https://github.com/acme/app/pull/12",
    });
    expect(loadForgeState(fx.root, ID)?.repos.app?.state).toBe("merged");
  });

  test("sync outcome has the JSON shape", async () => {
    fx = await createInitialisedSingleRepoFixture(["init", "--no-graph"]);
    const config = loadConfig(fx.root).config;
    saveStored(fx.root, { app: storedPr("app", 12) });
    const fake = fakeProvider({ app: "merged" });
    const outcome = await syncForge(fx.root, config, ID, { provider: fake.provider });
    expect(Object.keys(outcome).sort()).toEqual(["allMerged", "repos"]);
    expect(outcome.repos).toEqual([
      {
        repo: "app",
        number: 12,
        url: "https://github.com/acme/app/pull/12",
        state: "merged",
      },
    ]);
    expect(typeof outcome.allMerged).toBe("boolean");
  });

  test("scenario: All submodule PRs merged runs repoint", async () => {
    fx = await createInitialisedSubmoduleFixture(["init", "--no-graph"]);
    const renames = new Map([
      ["backend", "api"],
      ["frontend", "web"],
      ["deploy", "chart"],
    ]);
    const config = renamedConfig(loadConfig(fx.root).config, renames);
    const submodules = config.repos.filter((repo) => repo.path !== ".");
    const merged = new Map<string, string>();
    for (const repo of submodules) {
      merged.set(repo.name, await mergeSubmoduleUpstream(fx, repo, { breakOrigin: true }));
    }
    await bumpPointers(fx.root, ID, submodules);
    saveStored(fx.root, {
      api: storedPr("api", 11, "upstream"),
      web: storedPr("web", 12, "upstream"),
      chart: storedPr("chart", 13, "upstream"),
      ai: storedPr("ai", 14),
    });
    const fake = fakeProvider({
      api: "merged",
      web: "merged",
      chart: "merged",
      ai: "open",
    });

    const outcome = await syncForge(fx.root, config, ID, {
      provider: fake.provider,
      env: {},
    });

    expect(outcome.allMerged).toBe(false);
    expect(outcome.repos.find((repo) => repo.repo === "ai")?.state).toBe("open");
    const repointOutcome = outcome.repoint;
    if (repointOutcome === undefined) throw new Error("expected repoint to run");
    expect(repointOutcome.commit).toBeDefined();
    for (const name of ["api", "web", "chart"]) {
      const result = repointOutcome.results.find((entry) => entry.repo === name);
      expect(result).toMatchObject({
        status: "repointed",
        method: "merge-commit",
        to: merged.get(name),
      });
    }
    expect(await gitOut(fx.root, "log", "-1", "--format=%s")).toBe(
      `chore(submodules): repoint ${ID}`,
    );
    expect(await gitOut(fx.root, "rev-parse", "HEAD:repos/backend")).toBe(
      mergedCommit(merged, "api"),
    );
    expect(await gitOut(fx.root, "rev-parse", "HEAD:repos/frontend")).toBe(
      mergedCommit(merged, "web"),
    );
    expect(await gitOut(fx.root, "rev-parse", "HEAD:repos/deploy")).toBe(
      mergedCommit(merged, "chart"),
    );

    const events = mergedEvents(readEvents(fx.root));
    expect(events.map((event) => event.data.repo).sort()).toEqual(["api", "chart", "web"]);
    const stored = loadForgeState(fx.root, ID);
    expect(stored?.repos.api?.state).toBe("merged");
    expect(stored?.repos.web?.state).toBe("merged");
    expect(stored?.repos.chart?.state).toBe("merged");
    expect(stored?.repos.ai?.state).toBe("open");
  });

  test("repoint fetches each submodule from its own forge remote", async () => {
    fx = await createInitialisedSubmoduleFixture(["init", "--no-graph"]);
    const renames = new Map([
      ["backend", "server"],
      ["frontend", "web"],
    ]);
    const config = renamedConfig(loadConfig(fx.root).config, renames);
    const submodules = config.repos.filter((repo) => repo.name === "server" || repo.name === "web");
    const merged = new Map<string, string>();
    for (const repo of submodules) {
      merged.set(
        repo.name,
        await mergeSubmoduleUpstream(fx, repo, { breakOrigin: repo.name === "server" }),
      );
    }
    // web's upstream is empty while its origin holds the merge: a shared remote would fail.
    const web = submodules.find((repo) => repo.name === "web");
    if (web === undefined) throw new Error("web repo missing");
    const emptyUpstream = join(fx.base, "empty-web-upstream.git");
    await fixtureGit(fx.base, "init", "-q", "--bare", emptyUpstream);
    await fixtureGit(join(fx.root, web.path), "remote", "set-url", "upstream", emptyUpstream);
    await bumpPointers(fx.root, ID, submodules);
    saveStored(fx.root, {
      server: storedPr("server", 11, "upstream"),
      web: storedPr("web", 12, "origin"),
    });
    const fake = fakeProvider({ server: "merged", web: "merged" });

    const outcome = await syncForge(fx.root, config, ID, {
      provider: fake.provider,
      env: {},
    });

    const repointOutcome = outcome.repoint;
    if (repointOutcome === undefined) throw new Error("expected repoint to run");
    for (const name of ["server", "web"]) {
      expect(repointOutcome.results.find((entry) => entry.repo === name)).toMatchObject({
        status: "repointed",
        method: "merge-commit",
        to: merged.get(name),
      });
    }
  });

  test("scenario: --no-repoint only reports", async () => {
    fx = await createInitialisedSubmoduleFixture(["init", "--no-graph"]);
    const config = loadConfig(fx.root).config;
    const backend = config.repos.find((repo) => repo.name === "backend");
    if (backend === undefined) throw new Error("backend repo missing");
    writeFiles(join(fx.root, backend.path), { "change.txt": "change\n" });
    await fixtureGit(join(fx.root, backend.path), "add", "-A");
    await fixtureGit(join(fx.root, backend.path), "commit", "-q", "-m", "feat: backend");
    await bumpPointers(fx.root, ID, [backend]);
    const headBefore = await gitOut(fx.root, "rev-parse", "HEAD");
    saveStored(fx.root, {
      backend: storedPr("backend", 11),
      ai: storedPr("ai", 12),
    });
    const fake = fakeProvider({ backend: "merged", ai: "open" });

    const outcome = await syncForge(fx.root, config, ID, {
      provider: fake.provider,
      noRepoint: true,
      env: {},
    });

    expect(outcome.repoint).toBeUndefined();
    expect(outcome.repointSkipped).toBe("--no-repoint");
    expect(await gitOut(fx.root, "rev-parse", "HEAD")).toBe(headBefore);
    expect(await gitOut(fx.root, "log", "-1", "--format=%s")).toBe(PROVISIONAL_SUBJECT(ID));
    expect(loadForgeState(fx.root, ID)?.repos.backend?.state).toBe("merged");
    expect(loadForgeState(fx.root, ID)?.repos.ai?.state).toBe("open");
  });
});
