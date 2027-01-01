import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setJsonc } from "@loomwright/core/config/jsonc";
import { ExitCode } from "@loomwright/core/exit-codes";
import { FORGE_STATE_VERSION, saveForgeState } from "@loomwright/core/forge/state";
import { changeBranch } from "@loomwright/core/git/repo";
import { newRun, saveRun, TaskState } from "@loomwright/core/state/run";
import {
  bareRepo,
  createInitialisedSingleRepoFixture,
  type Fixture,
  fixtureGit,
  writeFiles,
} from "../../../test/fixtures/workspaces.ts";
import { cli, gitOut } from "../../../test/helpers.ts";

const ID = "h1";
const REPORT = "# Add health check\n\n## Summary\n\nAdds `/health`.\n";

async function enableForge(fx: Fixture): Promise<void> {
  const file = join(fx.root, "factory.config.jsonc");
  writeFileSync(file, setJsonc(readFileSync(file, "utf8"), ["forge"], { enabled: true }));
}

function markDone(
  root: string,
  options: { phase?: "done" | "implementing"; report?: boolean } = {},
): void {
  const run = newRun(ID, "Publish the change", options.phase ?? "done");
  run.tasks = [
    TaskState.parse({
      id: "1.1",
      title: "Touch the repo",
      repo: "app",
      deps: [],
      touches: ["**"],
      status: "merged",
    }),
  ];
  run.branches = { app: { branch: changeBranch(ID), base: "main" } };
  saveRun(root, run);
  if (options.report !== false) writeFiles(root, { [`.factory/reports/${ID}.md`]: REPORT });
}

const forgeStatePath = (root: string): string => join(root, ".factory", "forge", `${ID}.json`);
const eventsPath = (root: string): string => join(root, ".factory", "events", `${ID}.jsonl`);

describe("publish", () => {
  let fx: Fixture;
  beforeEach(async () => {
    fx = await createInitialisedSingleRepoFixture(["init", "--no-graph"]);
  });
  afterEach(() => {
    delete process.env.LOOMWRIGHT_AGENT;
    delete process.env.AI_FACTORY_AGENT;
    fx.cleanup();
  });

  test("scenario: An agent context is refused", async () => {
    await enableForge(fx);
    markDone(fx.root);
    process.env.LOOMWRIGHT_AGENT = "1";
    const run = await cli(fx.root, "publish", ID);
    expect(run.code).toBe(ExitCode.Precondition);
    expect(run.err).toContain("human shell");
    expect(run.out).toBe("");
    expect(existsSync(forgeStatePath(fx.root))).toBe(false);
    expect(existsSync(eventsPath(fx.root))).toBe(false);
  });

  test("scenario: The deprecated marker is refused too", async () => {
    await enableForge(fx);
    markDone(fx.root);
    process.env.AI_FACTORY_AGENT = "1";
    const run = await cli(fx.root, "publish", ID);
    expect(run.code).toBe(ExitCode.Precondition);
    expect(run.err).toContain("human shell");
    expect(run.out).toBe("");
    expect(existsSync(forgeStatePath(fx.root))).toBe(false);
    expect(existsSync(eventsPath(fx.root))).toBe(false);
  });

  test("scenario: A change that is not done", async () => {
    await enableForge(fx);
    markDone(fx.root, { phase: "implementing" });
    const run = await cli(fx.root, "publish", ID);
    expect(run.code).toBe(ExitCode.Precondition);
    expect(run.err).toContain("implementing");
    expect(existsSync(forgeStatePath(fx.root))).toBe(false);
    expect(existsSync(eventsPath(fx.root))).toBe(false);
  });

  test("scenario: The forge is disabled", async () => {
    markDone(fx.root);
    const run = await cli(fx.root, "publish", ID);
    expect(run.code).toBe(ExitCode.Precondition);
    expect(run.err).toContain("forge.enabled");
    expect(existsSync(forgeStatePath(fx.root))).toBe(false);
    expect(existsSync(eventsPath(fx.root))).toBe(false);
  });

  test("scenario: The missing report is refused before any push", async () => {
    await enableForge(fx);
    markDone(fx.root, { report: false });
    const run = await cli(fx.root, "publish", ID);
    expect(run.code).toBe(ExitCode.Precondition);
    expect(run.err).toContain(`.factory/reports/${ID}.md`);
    expect(existsSync(forgeStatePath(fx.root))).toBe(false);
    expect(existsSync(eventsPath(fx.root))).toBe(false);
  });

  test("scenario: Dry run prints the plan", async () => {
    await enableForge(fx);
    markDone(fx.root);
    const remote = await bareRepo(fx.base, "app", {});
    await fixtureGit(fx.root, "remote", "add", "origin", remote);
    await fixtureGit(fx.root, "branch", changeBranch(ID));
    const localRefs = await gitOut(fx.root, "show-ref");
    const remoteRefs = await gitOut(fx.root, "ls-remote", "origin");

    const run = await cli(fx.root, "publish", ID, "--dry-run");
    expect(run.code).toBe(ExitCode.Ok);
    expect(run.out).toContain(`app origin change/${ID}`);
    expect(run.out).toContain("create PR");
    expect(run.out).toContain("dry run");

    expect(await gitOut(fx.root, "show-ref")).toBe(localRefs);
    expect(await gitOut(fx.root, "ls-remote", "origin")).toBe(remoteRefs);
    expect(existsSync(forgeStatePath(fx.root))).toBe(false);
    expect(existsSync(eventsPath(fx.root))).toBe(false);
  });

  test("a dry run plans an update for an existing PR", async () => {
    await enableForge(fx);
    markDone(fx.root);
    saveForgeState(fx.root, {
      version: FORGE_STATE_VERSION,
      change: ID,
      provider: "github",
      repos: {
        app: {
          remote: "origin",
          branch: changeBranch(ID),
          base: "main",
          number: 12,
          url: "https://github.com/acme/app/pull/12",
          state: "open",
          draft: true,
        },
      },
    });
    const before = readFileSync(forgeStatePath(fx.root), "utf8");
    const run = await cli(fx.root, "publish", ID, "--dry-run");
    expect(run.code).toBe(ExitCode.Ok);
    expect(run.out).toContain(
      `app origin change/${ID} → update PR #12 https://github.com/acme/app/pull/12`,
    );
    expect(readFileSync(forgeStatePath(fx.root), "utf8")).toBe(before);
  });

  test("scenario: Help and completion list publish", async () => {
    const rootHelp = await cli(fx.root, "--help");
    expect(rootHelp.code).toBe(ExitCode.Ok);
    expect(rootHelp.out).toContain("publish");

    const help = await cli(fx.root, "publish", "--help");
    expect(help.code).toBe(ExitCode.Ok);
    expect(help.out).toContain("Usage: loomwright publish");
    expect(help.out).toContain("--dry-run");
    expect(help.out).toContain("--no-draft");
    expect(help.out).toContain("--json");
  });

  test("--json prints one JSON object", async () => {
    await enableForge(fx);
    markDone(fx.root);
    const run = await cli(fx.root, "publish", ID, "--dry-run", "--json");
    expect(run.code).toBe(ExitCode.Ok);
    expect(run.out.trim().startsWith("{")).toBe(true);
    expect(run.out.trim().endsWith("}")).toBe(true);
    const parsed: unknown = JSON.parse(run.out);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
      throw new Error("expected one JSON object");
    expect(Reflect.get(parsed, "id")).toBe(ID);
    expect(Reflect.get(parsed, "dryRun")).toBe(true);
    expect(Array.isArray(Reflect.get(parsed, "repos"))).toBe(true);
  });

  test("--no-draft asks for ready pull requests", async () => {
    await enableForge(fx);
    markDone(fx.root);
    const run = await cli(fx.root, "publish", ID, "--dry-run", "--no-draft", "--json");
    expect(run.code).toBe(ExitCode.Ok);
    expect(repoDrafts(run.out)).toEqual([false]);
  });

  test("scenario: forge.draft false is not overridden by the CLI", async () => {
    await enableForge(fx);
    const file = join(fx.root, "factory.config.jsonc");
    writeFileSync(file, setJsonc(readFileSync(file, "utf8"), ["forge", "draft"], false));
    markDone(fx.root);
    const run = await cli(fx.root, "publish", ID, "--dry-run", "--json");
    expect(run.code).toBe(ExitCode.Ok);
    expect(repoDrafts(run.out)).toEqual([false]);
  });
});

function repoDrafts(out: string): unknown[] {
  const parsed: unknown = JSON.parse(out);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    throw new Error("expected one JSON object");
  const repos: unknown = Reflect.get(parsed, "repos");
  if (!Array.isArray(repos)) throw new Error("expected repos");
  return repos.map((repo: unknown) => {
    if (typeof repo !== "object" || repo === null) throw new Error("expected a repo result");
    return Reflect.get(repo, "draft");
  });
}
