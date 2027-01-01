import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  createInitialisedSubmoduleFixture,
  type Fixture,
  fixtureGit,
} from "../../../test/fixtures/workspaces.ts";
import { loadConfig, parseConfigText } from "../src/config/load.ts";
import type { FactoryConfig } from "../src/config/schema.ts";
import { artifactSteps, type SyncStep, triggeredSteps } from "../src/crossrepo/steps.ts";
import { applyMoved, applySync, type StepResult, syncStep } from "../src/crossrepo/sync.ts";
import { repoMergeQueue } from "../src/git/merge-queue.ts";
import { bumpPointers, repoint } from "../src/git/pointers.ts";
import { newRun, type RunState, TaskState } from "../src/state/run.ts";

const M = "anthropic/claude-sonnet-5-5";
const ID = "x";
const CONTRACT = "contracts/openapi.yaml";

const artifact = {
  name: "engine-tgz",
  provider: "engine",
  build: "cat version.txt > engine-1.0.0.tgz",
  output: "*.tgz",
  consumers: [{ repo: "server", to: "vendor", after: "touch .installed" }],
};

function makeConfig(extra: Record<string, unknown> = {}): FactoryConfig {
  return parseConfigText(
    JSON.stringify({
      schemaVersion: 4,
      layout: "submodules",
      repos: [
        { name: "ai", path: ".", role: "orchestration", languages: [] },
        { name: "engine", path: "repos/engine", languages: ["typescript"] },
        { name: "server", path: "repos/server", languages: ["typescript"] },
      ],
      models: {
        orchestrator: M,
        architect: M,
        reviewer: M,
        implementer: M,
        tester: M,
        explorer: M,
      },
      crossRepoArtifacts: [artifact],
      contracts: [
        {
          kind: "openapi",
          provider: "engine",
          path: CONTRACT,
          consumers: ["server"],
          pin: { server: { to: CONTRACT } },
        },
      ],
      ...extra,
    }),
    "factory.config.jsonc",
  );
}

const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

async function initRepo(dir: string, files: Record<string, string>): Promise<void> {
  mkdirSync(dir, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), content);
  }
  await fixtureGit(dir, "init", "-q", "-b", "main");
  await fixtureGit(dir, "add", "-A");
  await fixtureGit(dir, "commit", "-q", "-m", "chore: initial commit");
  await fixtureGit(dir, "checkout", "-q", "-b", `change/${ID}`);
}

async function setup(): Promise<{ root: string; engine: string; server: string; run: RunState }> {
  const root = mkdtempSync(join(tmpdir(), "crossrepo-sync-"));
  roots.push(root);
  const engine = join(root, "repos/engine");
  const server = join(root, "repos/server");
  await initRepo(engine, { "version.txt": "v1\n", [CONTRACT]: "openapi: 3.0.3\r\n\x00bytes\n" });
  await initRepo(server, { "README.md": "server\n" });
  return { root, engine, server, run: newRun(ID, "req") };
}

async function moveProvider(engine: string, version: string): Promise<void> {
  writeFileSync(join(engine, "version.txt"), version);
  await fixtureGit(engine, "commit", "-q", "-am", "feat: bump");
}

const head = (dir: string): Promise<string> => fixtureGit(dir, "rev-parse", `change/${ID}`);

function synced(result: StepResult): Extract<StepResult, { status: "synced" }> {
  if (result.status !== "synced") throw new Error(`expected synced, got ${JSON.stringify(result)}`);
  return result;
}

function stepOf(config: FactoryConfig, key: string): SyncStep {
  const step = artifactSteps(config).find((s) => s.key === key);
  if (step === undefined) throw new Error(`no step ${key}`);
  return step;
}

describe("artifact sync engine", () => {
  test("Consumer task sees the vendored tarball: commit with trailers, after ran in the worktree", async () => {
    const { root, engine, server, run } = await setup();
    const config = makeConfig();
    const providerHead = await head(engine);
    const result = synced(
      await syncStep({ root, config, id: ID, step: stepOf(config, "engine-tgz"), run }),
    );

    expect(result.providerHead).toBe(providerHead);
    expect(result.changed).toBe(true);
    const [consumer] = result.consumers;
    expect(consumer?.repo).toBe("server");
    expect(consumer?.changed).toBe(true);
    expect(consumer?.head).toBe(await head(server));
    expect(consumer?.commit).toBe(await head(server));
    expect(consumer?.paths).toEqual([".installed", "vendor/engine-1.0.0.tgz"]);
    expect(readFileSync(join(server, "vendor/engine-1.0.0.tgz"), "utf8")).toBe("v1\n");

    const body = await fixtureGit(server, "log", "-1", "--format=%B");
    expect(body).toContain("Change-Id: x");
    expect(body).toContain("Artifact: engine-tgz");
    expect(await fixtureGit(server, "branch", "--list", "change/x--*")).toBe("");
  });

  test("Unchanged output makes no commit: same head is skipped, a forced run reports changed false", async () => {
    const { root, server, run } = await setup();
    const config = makeConfig();
    const step = stepOf(config, "engine-tgz");
    const first = synced(await syncStep({ root, config, id: ID, step, run }));
    applySync(run, first);

    const again = await syncStep({ root, config, id: ID, step, run });
    expect(again).toEqual({
      status: "skipped",
      key: "engine-tgz",
      providerHead: first.providerHead,
    });

    const before = await head(server);
    const forced = synced(await syncStep({ root, config, id: ID, step, run, force: true }));
    expect(forced.changed).toBe(false);
    expect(forced.consumers[0]?.changed).toBe(false);
    expect(forced.consumers[0]?.commit).toBeUndefined();
    expect(await head(server)).toBe(before);
  });

  test("Re-sync when the provider branch moves clears gatesPassed and the full-suite result", async () => {
    const { root, engine, server, run } = await setup();
    const config = makeConfig();
    const step = stepOf(config, "engine-tgz");
    const task = (id: string, status: "running" | "merged", gatesPassed: boolean): TaskState =>
      TaskState.parse({
        id,
        title: id,
        repo: "server",
        deps: [],
        touches: [],
        status,
        gatesPassed,
      });
    run.tasks.push(
      task("1", "running", true),
      task("2", "merged", true),
      task("3", "running", false),
    );
    run.fullSuite.server = { passed: true, output: "ok" };
    run.fullSuite.engine = { passed: true, output: "ok" };
    applySync(run, synced(await syncStep({ root, config, id: ID, step, run })));
    // The first sync already re-syncs the server, so set the state up again for the move.
    run.tasks[0] = task("1", "running", true);
    run.fullSuite.server = { passed: true, output: "ok" };

    await moveProvider(engine, "v2\n");
    const second = synced(await syncStep({ root, config, id: ID, step, run }));
    expect(second.changed).toBe(true);
    const cleared = applySync(run, second);

    expect(cleared).toEqual(["1"]);
    expect(run.tasks.map((t) => t.gatesPassed)).toEqual([false, true, false]);
    expect(run.tasks[0]?.history.at(-1)?.event).toBe("artifact re-sync");
    expect(run.fullSuite.server).toBeUndefined();
    expect(run.fullSuite.engine).toBeDefined();
    expect(run.artifacts["engine-tgz"]?.providerHead).toBe(second.providerHead);
    expect(run.artifacts["engine-tgz"]?.consumers.server).toBe(await head(server));
    expect(readFileSync(join(server, "vendor/engine-1.0.0.tgz"), "utf8")).toBe("v2\n");
  });

  test("Pinned contract is copied byte-identical to the consumer", async () => {
    const { root, engine, server, run } = await setup();
    const config = makeConfig();
    const step = artifactSteps(config).find((s) => s.kind === "pin");
    if (step === undefined) throw new Error("no pin step");
    expect(step.key).toBe(`pin:openapi:engine:${CONTRACT}:server`);
    expect(step.when).toEqual([CONTRACT]);

    const result = synced(await syncStep({ root, config, id: ID, step, run }));
    expect(result.consumers[0]?.paths).toEqual([CONTRACT]);
    expect(readFileSync(join(server, CONTRACT)).equals(readFileSync(join(engine, CONTRACT)))).toBe(
      true,
    );
    expect(await fixtureGit(server, "log", "-1", "--format=%B")).toContain(
      `Artifact: ${step.name}`,
    );
  });

  test("Failing build moves no consumer branch and leaves no temp worktrees", async () => {
    const { root, engine, server, run } = await setup();
    const config = makeConfig({
      crossRepoArtifacts: [{ ...artifact, build: "echo boom >&2; exit 3" }],
    });
    const before = await head(server);
    const result = await syncStep({
      root,
      config,
      id: ID,
      step: stepOf(config, "engine-tgz"),
      run,
    });

    expect(result).toMatchObject({
      status: "failed",
      key: "engine-tgz",
      command: "echo boom >&2; exit 3",
      exitCode: 3,
    });
    expect(result.status === "failed" && result.output).toContain("boom");
    expect(await head(server)).toBe(before);
    for (const dir of [engine, server]) {
      expect((await fixtureGit(dir, "worktree", "list")).split("\n")).toHaveLength(1);
    }
  });

  test("A failing after command moves no consumer branch", async () => {
    const { root, server, run } = await setup();
    const config = makeConfig({
      crossRepoArtifacts: [
        { ...artifact, consumers: [{ repo: "server", to: "vendor", after: "exit 4" }] },
      ],
    });
    const before = await head(server);
    const result = await syncStep({
      root,
      config,
      id: ID,
      step: stepOf(config, "engine-tgz"),
      run,
    });
    expect(result).toMatchObject({ status: "failed", command: "exit 4", exitCode: 4 });
    expect(await head(server)).toBe(before);
    expect((await fixtureGit(server, "worktree", "list")).split("\n")).toHaveLength(1);
  });

  test("Two consumers: a conflict on the second reports the first as moved and applyMoved clears it", async () => {
    const { root, server, run } = await setup();
    const web = join(root, "repos/web");
    await initRepo(web, { "README.md": "web\n" });
    const config = makeConfig({
      repos: [
        { name: "ai", path: ".", role: "orchestration", languages: [] },
        { name: "engine", path: "repos/engine", languages: ["typescript"] },
        { name: "server", path: "repos/server", languages: ["typescript"] },
        { name: "web", path: "repos/web", languages: ["typescript"] },
      ],
      crossRepoArtifacts: [
        {
          ...artifact,
          consumers: [
            { repo: "server", to: "vendor" },
            { repo: "web", to: "vendor" },
          ],
        },
      ],
    });
    run.tasks.push(
      TaskState.parse({
        id: "1",
        title: "1",
        repo: "server",
        deps: [],
        touches: [],
        status: "running",
        gatesPassed: true,
      }),
    );
    run.fullSuite.server = { passed: true, output: "ok" };

    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    // Hold web's merge queue so its fast-forward waits, then land a conflicting vendored file.
    const merge = repoMergeQueue.run("web", async () => {
      await held;
      mkdirSync(join(web, "vendor"), { recursive: true });
      writeFileSync(join(web, "vendor/engine-1.0.0.tgz"), "other\n");
      await fixtureGit(web, "add", "-A");
      await fixtureGit(web, "commit", "-q", "-m", "feat: own vendored file");
    });
    const sync = syncStep({ root, config, id: ID, step: stepOf(config, "engine-tgz"), run });
    for (let i = 0; i < 200; i++) {
      const log = await fixtureGit(
        web,
        "log",
        "-1",
        "--format=%s",
        "change/x--artifact-engine-tgz",
      ).catch(() => "");
      if (log.startsWith("chore(artifacts)")) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    release();
    await merge;
    const result = await sync;

    if (result.status !== "failed") throw new Error(`expected failed, got ${result.status}`);
    expect(result.moved?.map((c) => [c.repo, c.changed, c.commit])).toEqual([
      ["server", true, await head(server)],
    ]);
    expect(result.moved?.[0]?.head).toBe(await head(server));

    const cleared = applyMoved(run, result.key, result.moved ?? []);
    expect(cleared).toEqual(["1"]);
    expect(run.tasks[0]?.gatesPassed).toBe(false);
    expect(run.fullSuite.server).toBeUndefined();
    // Not recorded as synced, so the next sync retries.
    expect(run.artifacts["engine-tgz"]).toBeUndefined();
  });

  test("A build whose output glob matches nothing fails", async () => {
    const { root, run } = await setup();
    const config = makeConfig({ crossRepoArtifacts: [{ ...artifact, output: "*.zip" }] });
    const result = await syncStep({
      root,
      config,
      id: ID,
      step: stepOf(config, "engine-tgz"),
      run,
    });
    expect(result.status).toBe("failed");
    expect(result.status === "failed" && result.output).toContain("matched nothing");
  });
});

describe("artifact sync under parallel runs", () => {
  test("A task merge landing during the sync is rebased over, not failed", async () => {
    const { root, server, run } = await setup();
    const config = makeConfig();
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    // A consumer task merge in flight: the sync's fast-forward has to wait behind it.
    const merge = repoMergeQueue.run("server", async () => {
      await held;
      writeFileSync(join(server, "task.txt"), "task\n");
      await fixtureGit(server, "add", "-A");
      await fixtureGit(server, "commit", "-q", "-m", "feat: task merged");
    });
    const sync = syncStep({ root, config, id: ID, step: stepOf(config, "engine-tgz"), run });
    for (let i = 0; i < 200; i++) {
      const log = await fixtureGit(
        server,
        "log",
        "-1",
        "--format=%s",
        "change/x--artifact-engine-tgz",
      ).catch(() => "");
      if (log.startsWith("chore(artifacts)")) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    release();
    await merge;
    const result = synced(await sync);

    expect(result.consumers[0]?.changed).toBe(true);
    expect(await fixtureGit(server, "log", "--format=%s", `change/${ID}`)).toBe(
      [
        "chore(artifacts): sync engine-tgz from engine",
        "feat: task merged",
        "chore: initial commit",
      ].join("\n"),
    );
    expect(readFileSync(join(server, "task.txt"), "utf8")).toBe("task\n");
  });

  test("Two syncs of one step started together do not delete each other's worktree", async () => {
    const { root, server, run } = await setup();
    const config = makeConfig();
    const step = stepOf(config, "engine-tgz");
    const [a, b] = await Promise.all([
      syncStep({ root, config, id: ID, step, run, force: true }),
      syncStep({ root, config, id: ID, step, run, force: true }),
    ]);
    expect(synced(a).changed).toBe(true);
    expect(synced(b).changed).toBe(false);
    expect(readFileSync(join(server, "vendor/engine-1.0.0.tgz"), "utf8")).toBe("v1\n");
  });
});

describe("artifact sync run snapshot", () => {
  test("A queued sync skips when the run is read after the wait and shows the head synced", async () => {
    const { root, server, run } = await setup();
    const config = makeConfig();
    const step = stepOf(config, "engine-tgz");
    const first = syncStep({ root, config, id: ID, step, run });
    // The caller's snapshot is stale (no sync yet); only the getter sees the finished sync.
    let live = newRun(ID, "req");
    const second = syncStep({ root, config, id: ID, step, run: () => live });
    const done = synced(await first);
    live = newRun(ID, "req");
    applySync(live, done);
    const result = await second;
    expect(result.status).toBe("skipped");
    expect(await fixtureGit(server, "log", "--format=%s", `change/${ID}`)).toBe(
      ["chore(artifacts): sync engine-tgz from engine", "chore: initial commit"].join("\n"),
    );
  });
});

describe("triggeredSteps", () => {
  const config = makeConfig({
    crossRepoArtifacts: [
      artifact,
      { ...artifact, name: "docs-tgz", when: { changed: ["docs/**"] } },
    ],
  });
  const steps = artifactSteps(config);

  test("when.changed defaults to ** and matches anything", () => {
    const keys = triggeredSteps(steps, "engine", ["src/a.ts"]).map((s) => s.key);
    expect(keys).toEqual(["engine-tgz"]);
  });

  test("a specific glob filters, and pins trigger on the contract path", () => {
    const keys = triggeredSteps(steps, "engine", ["docs/a.md", CONTRACT]).map((s) => s.key);
    expect(keys).toEqual(["engine-tgz", "docs-tgz", `pin:openapi:engine:${CONTRACT}:server`]);
    expect(triggeredSteps(steps, "server", ["docs/a.md"])).toEqual([]);
  });
});

describe("repoint with an optional remote", () => {
  interface Prepared {
    readonly fx: Fixture;
    readonly config: FactoryConfig;
    readonly merge: string;
  }

  async function prepare(useUpstream: boolean): Promise<Prepared> {
    const fx = await createInitialisedSubmoduleFixture(["init", "--no-graph"]);
    const config = loadConfig(fx.root).config;
    const backend = config.repos.find((repo) => repo.name === "backend");
    if (backend === undefined) throw new Error("backend repo missing");
    const dir = join(fx.root, backend.path);
    const originUrl = await fixtureGit(dir, "remote", "get-url", "origin");
    writeFileSync(join(dir, "change.txt"), "change\n");
    await fixtureGit(dir, "add", "-A");
    await fixtureGit(dir, "commit", "-q", "-m", "feat: backend change");
    const human = join(fx.base, "human-backend");
    await fixtureGit(fx.base, "clone", "-q", originUrl, human);
    await fixtureGit(human, "fetch", "-q", dir, "HEAD:review");
    await fixtureGit(human, "merge", "-q", "--no-ff", "-m", "Merge backend", "review");
    await fixtureGit(human, "push", "-q", "origin", "main");
    const merge = await fixtureGit(human, "rev-parse", "HEAD");
    await fixtureGit(dir, "remote", "add", "upstream", originUrl);
    if (useUpstream) {
      const empty = join(fx.base, "empty-backend.git");
      await fixtureGit(fx.base, "init", "-q", "--bare", empty);
      await fixtureGit(dir, "remote", "set-url", "origin", empty);
    }
    await bumpPointers(fx.root, ID, [backend]);
    return { fx, config, merge };
  }

  async function repointWith(prepared: Prepared, remote?: string) {
    return remote === undefined
      ? repoint(prepared.fx.root, prepared.config, ID)
      : repoint(prepared.fx.root, prepared.config, ID, { remote });
  }

  test("repoint accepts an optional remote", async () => {
    const prepared = await prepare(true);
    try {
      const outcome = await repointWith(prepared, "upstream");
      expect(outcome.commit).toBeDefined();
      expect(outcome.results.find((result) => result.repo === "backend")).toMatchObject({
        status: "repointed",
        method: "merge-commit",
        to: prepared.merge,
      });
      expect(await fixtureGit(prepared.fx.root, "log", "-1", "--format=%s")).toBe(
        `chore(submodules): repoint ${ID}`,
      );
    } finally {
      prepared.fx.cleanup();
    }
  });

  test("repoint accepts a per-repo remote map", async () => {
    const prepared = await prepare(true);
    try {
      // `remote` would fail (origin is empty here); the map entry wins for backend.
      const outcome = await repoint(prepared.fx.root, prepared.config, ID, {
        remote: "origin",
        remotes: { backend: "upstream" },
      });
      expect(outcome.commit).toBeDefined();
      expect(outcome.results.find((result) => result.repo === "backend")).toMatchObject({
        status: "repointed",
        method: "merge-commit",
        to: prepared.merge,
      });
    } finally {
      prepared.fx.cleanup();
    }
  });

  test("repoint still defaults to origin", async () => {
    const prepared = await prepare(false);
    try {
      const outcome = await repointWith(prepared);
      expect(outcome.commit).toBeDefined();
      expect(outcome.results.find((result) => result.repo === "backend")).toMatchObject({
        status: "repointed",
        method: "merge-commit",
        to: prepared.merge,
      });
    } finally {
      prepared.fx.cleanup();
    }
  });
});
