import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  createInitialisedSingleRepoFixture,
  createInitialisedSubmoduleFixture,
  type Fixture,
  writeFiles,
} from "../../../test/fixtures/workspaces.ts";
import { loadConfig } from "../src/config/load.ts";
import type { ContractConfig, FactoryConfig } from "../src/config/schema.ts";
import { PreconditionError } from "../src/errors.ts";
import type { RunEventType } from "../src/events/protocol.ts";
import { RunEvent } from "../src/events/protocol.ts";
import { ExitCode } from "../src/exit-codes.ts";
import {
  type ForgeChangeInput,
  type ForgeChangeRef,
  type ForgeDescriptionInput,
  type ForgeProvider,
  type ForgePushInput,
  type ForgeState,
  loadForgeState,
  parseForgeFooter,
  publishForge,
  saveForgeState,
} from "../src/forge/index.ts";
import { changeBranch } from "../src/git/repo.ts";
import { newRun, saveRun, TaskState } from "../src/state/run.ts";

const ID = "h1";

interface FakePr {
  ref: ForgeChangeRef;
  title: string;
  body: string;
}

interface FakeForge {
  readonly provider: ForgeProvider;
  readonly pushes: ForgePushInput[];
  readonly opens: ForgeChangeInput[];
  readonly updates: ForgeDescriptionInput[];
  readonly prs: Map<string, FakePr>;
}

function fakeForge(options: { rejectPush?: (input: ForgePushInput) => boolean } = {}): FakeForge {
  const pushes: ForgePushInput[] = [];
  const opens: ForgeChangeInput[] = [];
  const updates: ForgeDescriptionInput[] = [];
  const prs = new Map<string, FakePr>();
  let next = 1;
  const provider: ForgeProvider = {
    async pushBranch(input) {
      pushes.push(input);
      if (options.rejectPush?.(input) === true) {
        throw new PreconditionError(`git push to ${input.remote} failed for ${input.branch}`);
      }
    },
    async openChange(input) {
      opens.push(input);
      const existing = prs.get(input.repo);
      if (existing !== undefined) {
        const ref: ForgeChangeRef = {
          ...existing.ref,
          descriptionChanged: existing.title !== input.title || existing.body !== input.body,
        };
        return ref;
      }
      const number = next;
      next += 1;
      const ref: ForgeChangeRef = {
        repo: input.repo,
        number,
        url: `https://github.com/acme/${input.repo}/pull/${number}`,
        state: "open",
        draft: input.draft,
      };
      prs.set(input.repo, { ref, title: input.title, body: input.body });
      return { ...ref };
    },
    async getChangeState(input) {
      return prs.get(input.repo)?.ref.state ?? "open";
    },
    async updateDescription(input) {
      updates.push(input);
      const existing = prs.get(input.repo);
      if (existing !== undefined) {
        existing.title = input.title;
        existing.body = input.body;
      }
    },
    async listMergedSince() {
      return [];
    },
  };
  return { provider, pushes, opens, updates, prs };
}

function configForge(
  fx: Fixture,
  forge: Partial<FactoryConfig["forge"]> = {},
  transform: (config: FactoryConfig) => FactoryConfig = (config) => config,
): FactoryConfig {
  const loaded = loadConfig(fx.root).config;
  return transform({
    ...loaded,
    forge: { ...loaded.forge, enabled: true, ...forge },
  });
}

function markDone(
  root: string,
  repos: readonly string[],
  report: string,
  options: { id?: string; phase?: "done" | "implementing"; reportPath?: string } = {},
): void {
  const id = options.id ?? ID;
  const run = newRun(id, "Publish the change", options.phase ?? "done");
  run.tasks = repos.map((repo, index) =>
    TaskState.parse({
      id: `1.${index + 1}`,
      title: "Touch the repo",
      repo,
      deps: [],
      touches: ["**"],
      status: "merged",
    }),
  );
  run.branches = Object.fromEntries(
    repos.map((repo) => [repo, { branch: changeBranch(id), base: "base" }]),
  );
  if (options.reportPath !== undefined) run.reportPath = options.reportPath;
  saveRun(root, run);
  writeFiles(root, { [`.factory/reports/${id}.md`]: report });
}

function readEvents(root: string, id: string = ID): RunEventType[] {
  const file = join(root, ".factory", "events", `${id}.jsonl`);
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => RunEvent.parse(JSON.parse(line)));
}

function eventsOfType<T extends RunEventType["type"]>(
  events: readonly RunEventType[],
  type: T,
): Extract<RunEventType, { type: T }>[] {
  return events.filter((event): event is Extract<RunEventType, { type: T }> => event.type === type);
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

const report = "# Add health check\n\n## Summary\n\nAdds `/health`.\n";

describe("publish refusals", () => {
  let fx: Fixture;
  afterEach(() => fx.cleanup());

  test("scenario: The forge is disabled", async () => {
    fx = await createInitialisedSingleRepoFixture(["init", "--no-graph"]);
    const config = loadConfig(fx.root).config;
    markDone(fx.root, ["app"], report);
    const fake = fakeForge();
    const error = await refusal(
      publishForge(fx.root, { ...config, forge: { ...config.forge, enabled: false } }, ID, {
        provider: fake.provider,
      }),
    );
    expect(error.exitCode).toBe(ExitCode.Precondition);
    expect(error.message).toContain("forge.enabled");
    expect(fake.pushes).toHaveLength(0);
    expect(fake.opens).toHaveLength(0);
  });

  for (const marker of ["LOOMWRIGHT_AGENT", "AI_FACTORY_AGENT"]) {
    test(
      marker === "LOOMWRIGHT_AGENT"
        ? "scenario: An agent context is refused"
        : "scenario: The deprecated marker is refused too",
      async () => {
        fx = await createInitialisedSingleRepoFixture(["init", "--no-graph"]);
        const config = configForge(fx);
        markDone(fx.root, ["app"], report);
        const fake = fakeForge();
        const error = await refusal(
          publishForge(fx.root, config, ID, {
            provider: fake.provider,
            env: { [marker]: "1" },
          }),
        );
        expect(error.exitCode).toBe(ExitCode.Precondition);
        expect(error.message).toContain("human shell");
        expect(fake.pushes).toHaveLength(0);
        expect(fake.opens).toHaveLength(0);
      },
    );
  }

  test("scenario: A change that is not done", async () => {
    fx = await createInitialisedSingleRepoFixture(["init", "--no-graph"]);
    const config = configForge(fx);
    markDone(fx.root, ["app"], report, { phase: "implementing" });
    const fake = fakeForge();
    const error = await refusal(
      publishForge(fx.root, config, ID, { provider: fake.provider, env: {} }),
    );
    expect(error.exitCode).toBe(ExitCode.Precondition);
    expect(error.message).toContain("implementing");
    expect(fake.pushes).toHaveLength(0);
  });

  test("scenario: The missing report is refused before any push", async () => {
    fx = await createInitialisedSingleRepoFixture(["init", "--no-graph"]);
    const config = configForge(fx);
    markDone(fx.root, ["app"], report);
    rmSync(join(fx.root, ".factory", "reports", `${ID}.md`));
    const fake = fakeForge();
    const error = await refusal(
      publishForge(fx.root, config, ID, { provider: fake.provider, env: {} }),
    );
    expect(error.exitCode).toBe(ExitCode.Precondition);
    expect(error.message).toContain(`.factory/reports/${ID}.md`);
    expect(fake.pushes).toHaveLength(0);
    expect(fake.opens).toHaveLength(0);
  });

  test("a missing stored reportPath file is refused naming it", async () => {
    fx = await createInitialisedSingleRepoFixture(["init", "--no-graph"]);
    const config = configForge(fx);
    markDone(fx.root, ["app"], report, { reportPath: "notes/missing.md" });
    const fake = fakeForge();
    const error = await refusal(
      publishForge(fx.root, config, ID, { provider: fake.provider, env: {} }),
    );
    expect(error.exitCode).toBe(ExitCode.Precondition);
    expect(error.message).toContain(join(fx.root, "notes", "missing.md"));
    expect(fake.pushes).toHaveLength(0);
    expect(fake.opens).toHaveLength(0);
  });

  test("scenario: A merged PR blocks publishing", async () => {
    fx = await createInitialisedSingleRepoFixture(["init", "--no-graph"]);
    const config = configForge(fx);
    markDone(fx.root, ["server"], report);
    const state: ForgeState = {
      version: 1,
      change: ID,
      provider: "github",
      repos: {
        server: {
          remote: "origin",
          branch: changeBranch(ID),
          base: "main",
          number: 12,
          url: "https://github.com/acme/server/pull/12",
          state: "merged",
          draft: true,
        },
      },
    };
    saveForgeState(fx.root, state);
    const fake = fakeForge();
    const error = await refusal(
      publishForge(fx.root, config, ID, { provider: fake.provider, env: {} }),
    );
    expect(error.exitCode).toBe(ExitCode.Precondition);
    expect(error.message).toContain("server");
    expect(error.message).toContain("#12");
    expect(error.message).toContain("merged");
    expect(fake.pushes).toHaveLength(0);
    expect(fake.opens).toHaveLength(0);
  });
});

describe("publish orchestration", () => {
  let fx: Fixture;
  afterEach(() => fx.cleanup());

  test("scenario: A single-repo publish", async () => {
    fx = await createInitialisedSingleRepoFixture(["init", "--no-graph"]);
    const config = configForge(fx, { labels: ["factory"], reviewers: ["alice"] });
    markDone(fx.root, ["app"], report);
    const fake = fakeForge();
    const outcome = await publishForge(fx.root, config, ID, {
      provider: fake.provider,
      env: {},
    });
    expect(fake.pushes).toEqual([{ dir: fx.root, remote: "origin", branch: `change/${ID}` }]);
    expect(fake.opens).toHaveLength(1);
    const opened = fake.opens[0];
    if (opened === undefined) throw new Error("no openChange call");
    expect(opened.repo).toBe("app");
    expect(opened.remote).toBe("origin");
    expect(opened.base).toBe("main");
    expect(opened.draft).toBe(true);
    expect(opened.labels).toEqual(["factory"]);
    expect(opened.reviewers).toEqual(["alice"]);
    expect(opened.title).toBe("Add health check");
    expect(opened.body.startsWith(report)).toBe(true);
    expect(parseForgeFooter(opened.body)).toEqual({
      change: ID,
      repo: "app",
      siblings: {},
    });
    expect(outcome.repos[0]?.action).toBe("create");
    const stored = loadForgeState(fx.root, ID);
    expect(stored?.repos.app).toEqual({
      remote: "origin",
      branch: `change/${ID}`,
      base: "main",
      number: 1,
      url: "https://github.com/acme/app/pull/1",
      state: "open",
      draft: true,
    });
  });

  test("scenario: `--no-draft` creates a ready PR", async () => {
    fx = await createInitialisedSingleRepoFixture(["init", "--no-graph"]);
    const config = configForge(fx);
    markDone(fx.root, ["app"], report);
    const fake = fakeForge();
    const outcome = await publishForge(fx.root, config, ID, {
      provider: fake.provider,
      draft: false,
      env: {},
    });
    expect(fake.opens[0]?.draft).toBe(false);
    expect(outcome.repos[0]?.draft).toBe(false);
    expect(loadForgeState(fx.root, ID)?.repos.app?.draft).toBe(false);
  });

  test("scenario: A per-repo remote and base are used", async () => {
    fx = await createInitialisedSingleRepoFixture(["init", "--no-graph"]);
    const config = configForge(fx, {
      repos: { app: { remote: "upstream", baseBranch: "develop" } },
    });
    markDone(fx.root, ["app"], report);
    const fake = fakeForge();
    await publishForge(fx.root, config, ID, { provider: fake.provider, env: {} });
    expect(fake.pushes[0]).toEqual({
      dir: fx.root,
      remote: "upstream",
      branch: `change/${ID}`,
    });
    expect(fake.opens[0]?.remote).toBe("upstream");
    expect(fake.opens[0]?.base).toBe("develop");
    expect(loadForgeState(fx.root, ID)?.repos.app?.base).toBe("develop");
  });

  test("scenario: A failed push opens nothing", async () => {
    fx = await createInitialisedSubmoduleFixture(["init", "--no-graph"]);
    const loaded = loadConfig(fx.root).config;
    const reps = new Map([
      ["backend", "server"],
      ["frontend", "web"],
    ]);
    const repos = loaded.repos
      .filter((repo) => repo.name !== "deploy")
      .map((repo) => {
        const renamed = reps.get(repo.name);
        return renamed === undefined ? repo : { ...repo, name: renamed };
      });
    const config: FactoryConfig = { ...loaded, repos, forge: { ...loaded.forge, enabled: true } };
    markDone(fx.root, ["server", "web"], report);
    const fake = fakeForge({
      rejectPush: (input) => input.dir.endsWith("repos/backend"),
    });
    const error = await refusal(
      publishForge(fx.root, config, ID, { provider: fake.provider, env: {} }),
    );
    expect(error.exitCode).toBe(ExitCode.Precondition);
    expect(error.message).toContain("server");
    expect(fake.opens).toHaveLength(0);
    expect(fake.updates).toHaveLength(0);
  });

  test("scenario: Go, React and Helm open in order", async () => {
    fx = await createInitialisedSubmoduleFixture(["init", "--no-graph"]);
    const loaded = loadConfig(fx.root).config;
    const renamed = new Map([
      ["backend", "api"],
      ["frontend", "web"],
      ["deploy", "chart"],
    ]);
    const repos = loaded.repos.map((repo) => {
      const name = renamed.get(repo.name);
      return name === undefined ? repo : { ...repo, name };
    });
    const contracts: ContractConfig[] = [
      {
        kind: "openapi",
        provider: "api",
        path: "api/openapi.yaml",
        consumers: ["web"],
      },
      {
        kind: "helm-values",
        provider: "web",
        path: "charts/app/values.schema.json",
        consumers: ["chart"],
      },
    ];
    const config: FactoryConfig = {
      ...loaded,
      repos,
      contracts,
      forge: { ...loaded.forge, enabled: true },
    };
    markDone(fx.root, ["api", "web", "chart"], report);
    const fake = fakeForge();
    const outcome = await publishForge(fx.root, config, ID, {
      provider: fake.provider,
      env: {},
    });
    expect(fake.opens.map((opened) => opened.repo)).toEqual(["api", "web", "chart", "ai"]);
    expect(outcome.repos.map((repo) => repo.repo)).toEqual(["api", "web", "chart", "ai"]);
    const urls = new Map(outcome.repos.map((repo) => [repo.repo, repo.url]));
    for (const repo of ["api", "web", "chart", "ai"]) {
      const pr = fake.prs.get(repo);
      if (pr === undefined) throw new Error(`no PR for ${repo}`);
      const footer = parseForgeFooter(pr.body);
      const expected: Record<string, string> = {};
      for (const other of ["api", "web", "chart", "ai"]) {
        if (other === repo) continue;
        const url = urls.get(other);
        if (url === undefined) throw new Error(`no URL for ${other}`);
        expected[other] = url;
      }
      expect(footer).toEqual({ change: ID, repo, siblings: expected });
    }
  });

  test("scenario: A contract cycle falls back to config order", async () => {
    fx = await createInitialisedSubmoduleFixture(["init", "--no-graph"]);
    const loaded = loadConfig(fx.root).config;
    const contracts: ContractConfig[] = [
      { kind: "openapi", provider: "backend", path: "api/openapi.yaml", consumers: ["frontend"] },
      {
        kind: "openapi",
        provider: "frontend",
        path: "src/openapi.yaml",
        consumers: ["backend"],
      },
    ];
    const config: FactoryConfig = {
      ...loaded,
      contracts,
      forge: { ...loaded.forge, enabled: true },
    };
    markDone(fx.root, ["backend", "frontend"], report);
    const fake = fakeForge();
    const outcome = await publishForge(fx.root, config, ID, {
      provider: fake.provider,
      env: {},
    });
    expect(fake.opens.map((opened) => opened.repo)).toEqual(["backend", "frontend", "ai"]);
    expect(outcome.repos).toHaveLength(3);
  });

  test("scenario: Submodules precede the AI repo", async () => {
    fx = await createInitialisedSubmoduleFixture(["init", "--no-graph"]);
    const config = configForge(fx);
    markDone(fx.root, ["backend", "ai"], report);
    const fake = fakeForge();
    await publishForge(fx.root, config, ID, { provider: fake.provider, env: {} });
    expect(fake.opens.map((opened) => opened.repo)).toEqual(["backend", "ai"]);
  });

  test("scenario: Body and footer round-trip", async () => {
    fx = await createInitialisedSubmoduleFixture(["init", "--no-graph"]);
    const loaded = loadConfig(fx.root).config;
    const repos = loaded.repos.filter((repo) => repo.name !== "deploy");
    const config: FactoryConfig = { ...loaded, repos, forge: { ...loaded.forge, enabled: true } };
    markDone(fx.root, ["backend", "frontend"], report);
    const fake = fakeForge();
    await publishForge(fx.root, config, ID, { provider: fake.provider, env: {} });
    const web = fake.prs.get("frontend");
    const api = fake.prs.get("backend");
    const ai = fake.prs.get("ai");
    if (web === undefined || api === undefined || ai === undefined) {
      throw new Error("missing PRs");
    }
    expect(web.title).toBe("Add health check");
    expect(web.body.startsWith(report)).toBe(true);
    expect(parseForgeFooter(web.body)).toEqual({
      change: ID,
      repo: "frontend",
      siblings: { backend: api.ref.url, ai: ai.ref.url },
    });
  });

  test("a stored relative reportPath identifies the report", async () => {
    fx = await createInitialisedSingleRepoFixture(["init", "--no-graph"]);
    const config = configForge(fx);
    markDone(fx.root, ["app"], report, { reportPath: "notes/custom.md" });
    rmSync(join(fx.root, ".factory", "reports", `${ID}.md`));
    writeFiles(fx.root, { "notes/custom.md": "# Custom report\n\nCustom body.\n" });
    const fake = fakeForge();
    await publishForge(fx.root, config, ID, { provider: fake.provider, env: {} });
    expect(fake.opens[0]?.title).toBe("Custom report");
    expect(fake.opens[0]?.body.startsWith("# Custom report\n\nCustom body.\n")).toBe(true);
  });

  test("a stored absolute reportPath identifies the report", async () => {
    fx = await createInitialisedSingleRepoFixture(["init", "--no-graph"]);
    const config = configForge(fx);
    const absolute = join(fx.root, "absolute-report.md");
    writeFiles(fx.root, { "absolute-report.md": "# Absolute report\n\nAbsolute body.\n" });
    markDone(fx.root, ["app"], report, { reportPath: absolute });
    rmSync(join(fx.root, ".factory", "reports", `${ID}.md`));
    const fake = fakeForge();
    await publishForge(fx.root, config, ID, { provider: fake.provider, env: {} });
    expect(fake.opens[0]?.title).toBe("Absolute report");
    expect(fake.opens[0]?.body.startsWith("# Absolute report\n\nAbsolute body.\n")).toBe(true);
  });

  test("scenario: A report without a heading", async () => {
    fx = await createInitialisedSingleRepoFixture(["init", "--no-graph"]);
    const config = configForge(fx);
    markDone(fx.root, ["app"], "The report has no heading.\n");
    const fake = fakeForge();
    await publishForge(fx.root, config, ID, { provider: fake.provider, env: {} });
    expect(fake.opens[0]?.title).toBe(ID);
  });

  test("scenario: A second publish updates the one PR", async () => {
    fx = await createInitialisedSingleRepoFixture(["init", "--no-graph"]);
    const config = configForge(fx);
    markDone(fx.root, ["app"], report);
    const fake = fakeForge();
    await publishForge(fx.root, config, ID, { provider: fake.provider, env: {} });
    const before = fake.updates.length;
    writeFiles(fx.root, { [`.factory/reports/${ID}.md`]: "# Changed title\n\nNew report.\n" });
    const outcome = await publishForge(fx.root, config, ID, {
      provider: fake.provider,
      env: {},
    });
    expect(fake.prs.size).toBe(1);
    expect(fake.updates.length).toBe(before + 1);
    expect(fake.prs.get("app")?.title).toBe("Changed title");
    expect(fake.prs.get("app")?.body).toContain("New report.");
    expect(outcome.repos[0]?.action).toBe("update");
    expect(outcome.repos.filter((repo) => repo.action === "update")).toHaveLength(1);
  });

  test("a title-only change reported through descriptionChanged updates the PR", async () => {
    fx = await createInitialisedSingleRepoFixture(["init", "--no-graph"]);
    const config = configForge(fx);
    markDone(fx.root, ["app"], report);
    const fake = fakeForge();
    await publishForge(fx.root, config, ID, { provider: fake.provider, env: {} });
    const before = fake.updates.length;
    const existing = fake.prs.get("app");
    if (existing === undefined) throw new Error("expected the PR to exist");
    existing.title = "Stale title";
    const outcome = await publishForge(fx.root, config, ID, {
      provider: fake.provider,
      env: {},
    });
    expect(fake.updates.length).toBe(before + 1);
    expect(outcome.repos[0]?.action).toBe("update");
  });

  test("a provider that omits descriptionChanged still recognises an existing PR", async () => {
    fx = await createInitialisedSingleRepoFixture(["init", "--no-graph"]);
    const config = configForge(fx);
    markDone(fx.root, ["app"], report);
    const fake = fakeForge();
    await publishForge(fx.root, config, ID, { provider: fake.provider, env: {} });
    const provider: ForgeProvider = {
      ...fake.provider,
      async openChange(input) {
        fake.opens.push(input);
        const ref = fake.prs.get(input.repo)?.ref;
        if (ref === undefined) throw new Error("expected the PR to exist");
        return { ...ref };
      },
    };
    const outcome = await publishForge(fx.root, config, ID, { provider, env: {} });
    expect(outcome.repos[0]?.action).toBe("up-to-date");
    expect(outcome.repos[0]?.number).toBe(1);
  });

  test("scenario: An unchanged re-publish writes nothing", async () => {
    fx = await createInitialisedSingleRepoFixture(["init", "--no-graph"]);
    const config = configForge(fx);
    markDone(fx.root, ["app"], report);
    const fake = fakeForge();
    await publishForge(fx.root, config, ID, { provider: fake.provider, env: {} });
    const before = fake.updates.length;
    const outcome = await publishForge(fx.root, config, ID, {
      provider: fake.provider,
      env: {},
    });
    expect(fake.updates.length).toBe(before);
    expect(fake.prs.size).toBe(1);
    expect(outcome.upToDate).toBe(true);
    expect(outcome.repos[0]?.action).toBe("up-to-date");
    expect(existsSync(join(fx.root, ".factory", "forge", `${ID}.published.json`))).toBe(false);
  });

  test("A legacy digest file is ignored and left untouched", async () => {
    fx = await createInitialisedSingleRepoFixture(["init", "--no-graph"]);
    const config = configForge(fx);
    markDone(fx.root, ["app"], report);
    const fake = fakeForge();
    await publishForge(fx.root, config, ID, { provider: fake.provider, env: {} });
    const legacyFile = join(fx.root, ".factory", "forge", `${ID}.published.json`);
    const legacy = JSON.stringify({ version: 99, change: ID, repos: {} });
    writeFiles(fx.root, { [`.factory/forge/${ID}.published.json`]: legacy });
    const before = fake.updates.length;
    const outcome = await publishForge(fx.root, config, ID, {
      provider: fake.provider,
      env: {},
    });
    expect(fake.updates.length).toBe(before);
    expect(outcome.repos[0]?.action).toBe("up-to-date");
    expect(readFileSync(legacyFile, "utf8")).toBe(legacy);
  });

  test("scenario: A stale stored PR is replaced and opens a new PR", async () => {
    fx = await createInitialisedSingleRepoFixture(["init", "--no-graph"]);
    const config = configForge(fx);
    markDone(fx.root, ["app"], report);
    const fake = fakeForge();
    await publishForge(fx.root, config, ID, { provider: fake.provider, env: {} });
    fake.prs.delete("app");
    const before = eventsOfType(readEvents(fx.root), "forge.pr.opened").length;
    const outcome = await publishForge(fx.root, config, ID, { provider: fake.provider, env: {} });
    expect(outcome.repos[0]?.action).toBe("create");
    expect(outcome.repos[0]?.number).toBe(2);
    expect(eventsOfType(readEvents(fx.root), "forge.pr.opened")).toHaveLength(before + 1);
    expect(loadForgeState(fx.root, ID)?.repos.app?.number).toBe(2);
  });

  test("scenario: A missing state file recognises the existing PR", async () => {
    fx = await createInitialisedSingleRepoFixture(["init", "--no-graph"]);
    const config = configForge(fx);
    markDone(fx.root, ["app"], report);
    const fake = fakeForge();
    await publishForge(fx.root, config, ID, { provider: fake.provider, env: {} });
    rmSync(join(fx.root, ".factory", "forge", `${ID}.json`));
    writeFiles(fx.root, { [`.factory/reports/${ID}.md`]: "# Updated\n\nNew report.\n" });
    const before = eventsOfType(readEvents(fx.root), "forge.pr.opened").length;
    const outcome = await publishForge(fx.root, config, ID, { provider: fake.provider, env: {} });
    expect(outcome.repos[0]?.action).toBe("update");
    expect(eventsOfType(readEvents(fx.root), "forge.pr.opened")).toHaveLength(before);
    expect(loadForgeState(fx.root, ID)?.repos.app?.number).toBe(1);
  });

  test("scenario: A stale stored draft does not force --no-draft to draft", async () => {
    fx = await createInitialisedSingleRepoFixture(["init", "--no-graph"]);
    const config = configForge(fx);
    markDone(fx.root, ["app"], report);
    const fake = fakeForge();
    await publishForge(fx.root, config, ID, { provider: fake.provider, env: {} });
    fake.prs.delete("app");
    const outcome = await publishForge(fx.root, config, ID, {
      provider: fake.provider,
      draft: false,
      env: {},
    });
    expect(fake.opens.at(-1)?.draft).toBe(false);
    expect(outcome.repos[0]?.draft).toBe(false);
    expect(outcome.repos[0]?.note).toBeUndefined();
    expect(loadForgeState(fx.root, ID)?.repos.app?.draft).toBe(false);
  });

  test("scenario: A draft PR stays draft", async () => {
    fx = await createInitialisedSingleRepoFixture(["init", "--no-graph"]);
    const config = configForge(fx);
    markDone(fx.root, ["app"], report);
    const fake = fakeForge();
    await publishForge(fx.root, config, ID, { provider: fake.provider, env: {} });
    const outcome = await publishForge(fx.root, config, ID, {
      provider: fake.provider,
      draft: false,
      env: {},
    });
    expect(fake.prs.size).toBe(1);
    expect(fake.prs.get("app")?.ref.draft).toBe(true);
    expect(outcome.repos[0]?.draft).toBe(true);
    expect(outcome.repos[0]?.note).toContain("stays draft");
  });

  test("scenario: State is written for every repo", async () => {
    fx = await createInitialisedSubmoduleFixture(["init", "--no-graph"]);
    const loaded = loadConfig(fx.root).config;
    const repos = loaded.repos.filter((repo) => repo.name !== "deploy");
    const config: FactoryConfig = { ...loaded, repos, forge: { ...loaded.forge, enabled: true } };
    markDone(fx.root, ["backend", "frontend"], report);
    const fake = fakeForge();
    const outcome = await publishForge(fx.root, config, ID, {
      provider: fake.provider,
      env: {},
    });
    const stored = loadForgeState(fx.root, ID);
    if (stored === undefined) throw new Error("no forge state written");
    for (const repo of outcome.repos) {
      const number = repo.number;
      const url = repo.url;
      if (number === undefined || url === undefined) throw new Error(`no PR for ${repo.repo}`);
      expect(stored.repos[repo.repo]).toEqual({
        remote: "origin",
        branch: `change/${ID}`,
        base: repo.base,
        number,
        url,
        state: "open",
        draft: true,
      });
    }
    expect(stored.repos.backend).toBeDefined();
    expect(stored.repos.frontend).toBeDefined();
  });

  test("scenario: First publish emits the events", async () => {
    fx = await createInitialisedSubmoduleFixture(["init", "--no-graph"]);
    const loaded = loadConfig(fx.root).config;
    const repos = loaded.repos.filter((repo) => repo.name !== "deploy");
    const config: FactoryConfig = { ...loaded, repos, forge: { ...loaded.forge, enabled: true } };
    markDone(fx.root, ["backend", "frontend"], report);
    const fake = fakeForge();
    const outcome = await publishForge(fx.root, config, ID, {
      provider: fake.provider,
      env: {},
    });
    const events = readEvents(fx.root);
    const published = eventsOfType(events, "forge.published");
    expect(published).toHaveLength(1);
    expect(published[0]?.data.repos.map((repo) => repo.repo)).toEqual([
      "backend",
      "frontend",
      "ai",
    ]);
    const opened = eventsOfType(events, "forge.pr.opened");
    expect(opened).toHaveLength(outcome.repos.length);
    for (const repo of outcome.repos) {
      const event = opened.find((candidate) => candidate.data.repo === repo.repo);
      if (event === undefined) throw new Error(`no event for ${repo.repo}`);
      expect(event.data.number).toBe(repo.number ?? -1);
      expect(event.data.url).toBe(repo.url ?? "");
      expect(event.data.draft).toBe(true);
    }
  });

  test("scenario: A re-publish emits no new opened event", async () => {
    fx = await createInitialisedSingleRepoFixture(["init", "--no-graph"]);
    const config = configForge(fx);
    markDone(fx.root, ["app"], report);
    const fake = fakeForge();
    await publishForge(fx.root, config, ID, { provider: fake.provider, env: {} });
    const before = eventsOfType(readEvents(fx.root), "forge.pr.opened").length;
    writeFiles(fx.root, { [`.factory/reports/${ID}.md`]: "# Updated\n\nNew report.\n" });
    await publishForge(fx.root, config, ID, { provider: fake.provider, env: {} });
    const events = readEvents(fx.root);
    expect(eventsOfType(events, "forge.published")).toHaveLength(2);
    expect(eventsOfType(events, "forge.pr.opened")).toHaveLength(before);
  });

  test("scenario: Dry run prints the plan", async () => {
    fx = await createInitialisedSingleRepoFixture(["init", "--no-graph"]);
    const config = configForge(fx);
    markDone(fx.root, ["app"], report);
    const fake = fakeForge();
    const outcome = await publishForge(fx.root, config, ID, {
      provider: fake.provider,
      dryRun: true,
      env: {},
    });
    expect(outcome.repos).toEqual([
      {
        repo: "app",
        remote: "origin",
        branch: `change/${ID}`,
        base: "main",
        draft: true,
        action: "create",
      },
    ]);
    expect(fake.pushes).toHaveLength(0);
    expect(fake.opens).toHaveLength(0);
    expect(fake.updates).toHaveLength(0);
    expect(existsSync(join(fx.root, ".factory", "forge", `${ID}.json`))).toBe(false);
    expect(existsSync(join(fx.root, ".factory", "events", `${ID}.jsonl`))).toBe(false);
  });

  test("A dry run after publishing plans an update and writes nothing", async () => {
    fx = await createInitialisedSingleRepoFixture(["init", "--no-graph"]);
    const config = configForge(fx);
    markDone(fx.root, ["app"], report);
    const fake = fakeForge();
    await publishForge(fx.root, config, ID, { provider: fake.provider, env: {} });
    const before = readFileSync(join(fx.root, ".factory", "forge", `${ID}.json`), "utf8");
    writeFiles(fx.root, { [`.factory/reports/${ID}.md`]: "# Updated\n\nNew report.\n" });
    const calls = {
      pushes: fake.pushes.length,
      opens: fake.opens.length,
      updates: fake.updates.length,
    };
    const outcome = await publishForge(fx.root, config, ID, {
      provider: fake.provider,
      dryRun: true,
      env: {},
    });
    expect(outcome.repos[0]?.action).toBe("update");
    expect(fake.pushes.length).toBe(calls.pushes);
    expect(fake.opens.length).toBe(calls.opens);
    expect(fake.updates.length).toBe(calls.updates);
    expect(readFileSync(join(fx.root, ".factory", "forge", `${ID}.json`), "utf8")).toBe(before);
  });
});
