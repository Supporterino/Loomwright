import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "@loomwright/core/config/load";
import { ExitCode } from "@loomwright/core/exit-codes";
import { resetForgeAuthCache } from "@loomwright/core/forge/auth";
import { loadForgeState, saveForgeState } from "@loomwright/core/forge/state";
import { bumpPointers, PROVISIONAL_SUBJECT } from "@loomwright/core/git/pointers";
import {
  createInitialisedSingleRepoFixture,
  createInitialisedSubmoduleFixture,
  type Fixture,
  fixtureGit,
  writeFiles,
} from "../../../test/fixtures/workspaces.ts";
import { cli, gitOut } from "../../../test/helpers.ts";

const ID = "h1";
const GH_STUB = join(import.meta.dir, "../../../test/fixtures/bin/gh");
const originalFetch = globalThis.fetch;

type PullState = "open" | "merged" | "closed";

function fakeFetch(numberStates: Readonly<Record<number, PullState>>): void {
  const fake = async (
    input: Parameters<typeof fetch>[0],
    _init?: Parameters<typeof fetch>[1],
  ): Promise<Response> => {
    const raw =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(raw);
    const match = /^\/repos\/[^/]+\/[^/]+\/pulls\/(\d+)$/.exec(url.pathname);
    const number = match?.[1] === undefined ? Number.NaN : Number(match[1]);
    if (match === null || Number.isNaN(number)) {
      return new Response(JSON.stringify({ message: "not found" }), {
        status: 404,
        headers: { "content-type": "application/json" },
      });
    }
    const state = numberStates[number] ?? "open";
    return new Response(
      JSON.stringify({
        number,
        html_url: `https://github.com/acme/repo/pull/${number}`,
        state: state === "merged" ? "closed" : state,
        merged: state === "merged",
        merged_at: state === "merged" ? "2027-01-01T00:00:00Z" : null,
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };
  globalThis.fetch = Object.assign(fake, { preconnect: originalFetch.preconnect });
}

function storedPr(repo: string, number: number, state: PullState = "open") {
  return {
    remote: "origin",
    branch: `change/${ID}`,
    base: "main",
    number,
    url: `https://github.com/acme/${repo}/pull/${number}`,
    state,
    draft: true,
  };
}

async function saveState(root: string, repos: Record<string, ReturnType<typeof storedPr>>) {
  saveForgeState(root, {
    version: 1,
    change: ID,
    provider: "github",
    repos,
  });
}

async function setGitHubOrigin(dir: string, repo: string): Promise<void> {
  const url = `https://github.com/acme/${repo}.git`;
  const remotes = await gitOut(dir, "remote");
  if (remotes.split("\n").includes("origin")) {
    await fixtureGit(dir, "remote", "set-url", "origin", url);
  } else {
    await fixtureGit(dir, "remote", "add", "origin", url);
  }
}

describe("forge sync CLI", () => {
  let fx: Fixture | undefined;
  beforeEach(() => {
    process.env.LOOMWRIGHT_GH_BIN = GH_STUB;
    resetForgeAuthCache();
  });
  afterEach(() => {
    fx?.cleanup();
    fx = undefined;
    globalThis.fetch = originalFetch;
    delete process.env.LOOMWRIGHT_GH_BIN;
    resetForgeAuthCache();
  });

  test("scenario: Sync reports mixed states", async () => {
    fx = await createInitialisedSubmoduleFixture(["init", "--no-graph"]);
    await setGitHubOrigin(fx.root, "ai");
    for (const name of ["backend", "frontend"]) {
      await setGitHubOrigin(join(fx.root, `repos/${name}`), name);
    }
    await saveState(fx.root, {
      backend: storedPr("backend", 11),
      frontend: storedPr("frontend", 3),
    });
    fakeFetch({ 11: "merged", 3: "open" });

    const run = await cli(fx.root, "forge", "sync", ID);
    expect(run.code).toBe(ExitCode.Precondition);
    expect(run.out).toContain("backend #11 merged https://github.com/acme/backend/pull/11");
    expect(run.out).toContain("frontend #3 open https://github.com/acme/frontend/pull/3");
    expect(loadForgeState(fx.root, ID)?.repos.backend?.state).toBe("merged");
    expect(loadForgeState(fx.root, ID)?.repos.frontend?.state).toBe("open");
  });

  test("an all-merged change exits 0", async () => {
    fx = await createInitialisedSingleRepoFixture(["init", "--no-graph"]);
    await setGitHubOrigin(fx.root, "app");
    await saveState(fx.root, { app: storedPr("app", 12) });
    fakeFetch({ 12: "merged" });

    const run = await cli(fx.root, "forge", "sync", ID);
    expect(run.code).toBe(ExitCode.Ok);
    expect(run.out).toContain("app #12 merged https://github.com/acme/app/pull/12");
    expect(loadForgeState(fx.root, ID)?.repos.app?.state).toBe("merged");
  });

  test("scenario: --json is machine readable", async () => {
    fx = await createInitialisedSingleRepoFixture(["init", "--no-graph"]);
    await setGitHubOrigin(fx.root, "app");
    await saveState(fx.root, { app: storedPr("app", 12) });
    fakeFetch({ 12: "merged" });

    const run = await cli(fx.root, "forge", "sync", ID, "--json");
    expect(run.code).toBe(ExitCode.Ok);
    expect(run.out.trim().startsWith("{")).toBe(true);
    expect(run.out.trim().endsWith("}")).toBe(true);
    const parsed: unknown = JSON.parse(run.out);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
      throw new Error("expected one JSON object");
    expect(Reflect.get(parsed, "allMerged")).toBe(true);
    const repos: unknown = Reflect.get(parsed, "repos");
    if (!Array.isArray(repos)) throw new Error("expected repos");
    expect(repos).toEqual([
      {
        repo: "app",
        number: 12,
        url: "https://github.com/acme/app/pull/12",
        state: "merged",
      },
    ]);
  });

  test("scenario: Sync before publish", async () => {
    fx = await createInitialisedSingleRepoFixture(["init", "--no-graph"]);
    const run = await cli(fx.root, "forge", "sync", ID);
    expect(run.code).toBe(ExitCode.Precondition);
    expect(run.err).toContain(`loomwright publish ${ID}`);
    expect(existsSync(join(fx.root, ".factory", "forge", `${ID}.json`))).toBe(false);
  });

  test("scenario: --no-repoint only reports", async () => {
    fx = await createInitialisedSubmoduleFixture(["init", "--no-graph"]);
    const config = loadConfig(fx.root).config;
    const submodules = config.repos.filter((repo) => repo.path !== ".");
    await setGitHubOrigin(fx.root, "ai");
    for (const repo of submodules) {
      const dir = join(fx.root, repo.path);
      await setGitHubOrigin(dir, repo.name);
      writeFiles(dir, { "change.txt": `${repo.name}\n` });
      await fixtureGit(dir, "add", "-A");
      await fixtureGit(dir, "commit", "-q", "-m", `feat: ${repo.name}`);
    }
    await bumpPointers(fx.root, ID, submodules);
    const headBefore = await gitOut(fx.root, "rev-parse", "HEAD");
    await saveState(fx.root, {
      backend: storedPr("backend", 11),
      frontend: storedPr("frontend", 12),
      deploy: storedPr("deploy", 13),
      ai: storedPr("ai", 14),
    });
    fakeFetch({ 11: "merged", 12: "merged", 13: "merged", 14: "open" });

    const run = await cli(fx.root, "forge", "sync", ID, "--no-repoint");
    expect(run.code).toBe(ExitCode.Precondition);
    expect(run.out).toContain("repoint skipped: --no-repoint");
    expect(await gitOut(fx.root, "rev-parse", "HEAD")).toBe(headBefore);
    expect(await gitOut(fx.root, "log", "-1", "--format=%s")).toBe(PROVISIONAL_SUBJECT(ID));
    const stored = loadForgeState(fx.root, ID);
    expect(stored?.repos.backend?.state).toBe("merged");
    expect(stored?.repos.frontend?.state).toBe("merged");
    expect(stored?.repos.deploy?.state).toBe("merged");
    expect(stored?.repos.ai?.state).toBe("open");
  });

  test("forge --help documents the command and flags", async () => {
    fx = await createInitialisedSingleRepoFixture(["init", "--no-graph"]);
    const help = await cli(fx.root, "forge", "--help");
    expect(help.code).toBe(ExitCode.Ok);
    expect(help.out).toContain("Usage: loomwright forge sync");
    expect(help.out).toContain("--no-repoint");
    expect(help.out).toContain("--json");
    expect(help.out).toContain(`loomwright publish <change-id>`);
    const rootHelp = await cli(fx.root, "--help");
    expect(rootHelp.out).toContain("forge");
  });

  test("importing the forge command alone registers the default forge provider", () => {
    const root = join(import.meta.dir, "../../..");
    const script = `
      const { defaultForgeProvider } = await import("./packages/core/src/forge/publish.ts");
      const { FactoryConfig } = await import("./packages/core/src/config/schema.ts");
      await import("./packages/cli/src/commands/forge.ts");
      const config = FactoryConfig.parse({
        schemaVersion: 5,
        layout: "single",
        repos: [{ name: "app", path: ".", languages: ["typescript"] }],
        models: { orchestrator: "a/b", architect: "a/b", reviewer: "a/b", implementer: "a/b", tester: "a/b", explorer: "a/b" },
      });
      console.log(typeof defaultForgeProvider(config, { token: "test" }).openChange);
    `;
    const run = spawnSync(process.execPath, ["-e", script], { cwd: root, encoding: "utf8" });
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    expect(run.stdout).toContain("function");
  });
});
