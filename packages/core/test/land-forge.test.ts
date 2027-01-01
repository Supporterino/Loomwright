import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  createInitialisedSingleRepoFixture,
  type Fixture,
  fixtureGit,
  writeFiles,
} from "../../../test/fixtures/workspaces.ts";
import { gitOut } from "../../../test/helpers.ts";
import { loadConfig } from "../src/config/load.ts";
import { PreconditionError } from "../src/errors.ts";
import { ExitCode } from "../src/exit-codes.ts";
import { FORGE_STATE_VERSION, type ForgeState, saveForgeState } from "../src/forge/state.ts";
import { changeBranch } from "../src/git/repo.ts";
import { landChange } from "../src/pipeline/land.ts";
import { newRun, saveRun, TaskState } from "../src/state/run.ts";

const ID = "h1";
const FORGE_FILE = `.factory/forge/${ID}.json`;

async function doneChange(fx: Fixture): Promise<string> {
  const base = await gitOut(fx.root, "rev-parse", "HEAD");
  await fixtureGit(fx.root, "switch", "-q", "-c", changeBranch(ID));
  writeFileSync(join(fx.root, "src/landed.ts"), "export const landed = true;\n");
  await fixtureGit(fx.root, "add", "-A");
  await fixtureGit(fx.root, "commit", "-q", "-m", "feat: land the change");
  const tip = await gitOut(fx.root, "rev-parse", "HEAD");
  await fixtureGit(fx.root, "branch", `${changeBranch(ID)}--1.1`, tip);
  await fixtureGit(fx.root, "switch", "-q", "main");
  const run = newRun(ID, "Land the change", "done");
  run.tasks = [
    TaskState.parse({
      id: "1.1",
      title: "Land the change",
      repo: "app",
      deps: [],
      touches: ["**"],
      status: "merged",
    }),
  ];
  run.branches = { app: { branch: changeBranch(ID), base } };
  saveRun(fx.root, run);
  writeFiles(fx.root, {
    ".factory/context/h1/1.1.md": "context",
    ".factory/approvals/h1.json": "{}",
    ".factory/runs/h1/snapshot/gates.json": "{}",
    ".factory/reports/h1.md": "done report",
    ".factory/logs/h1/2026.jsonl": '{"kind":"tool"}\n',
    ".factory/usage/h1.json": JSON.stringify({ version: 1, changeId: ID, entries: [] }),
  });
  return base;
}

function withForge(fx: Fixture, enabled: boolean) {
  const { config } = loadConfig(fx.root);
  return { ...config, forge: { ...config.forge, enabled } };
}

function forgeState(state: "open" | "merged" | "closed"): ForgeState {
  return {
    version: FORGE_STATE_VERSION,
    change: ID,
    provider: "github",
    repos: {
      server: {
        remote: "origin",
        branch: `change/${ID}`,
        base: "main",
        number: 12,
        url: "https://github.com/o/server/pull/12",
        state,
        draft: true,
      },
    },
  };
}

async function refusal(promise: Promise<unknown>): Promise<PreconditionError> {
  let caught: unknown;
  try {
    await promise;
  } catch (err: unknown) {
    caught = err;
  }
  if (!(caught instanceof PreconditionError))
    throw new Error(`expected PreconditionError, got ${String(caught)}`);
  return caught;
}

describe("land with forge state", () => {
  let fx: Fixture;
  beforeEach(async () => {
    // scenario: forge state store on a single-repo workspace
    fx = await createInitialisedSingleRepoFixture(["init", "--no-graph"]);
  });
  afterEach(() => fx.cleanup());

  test("An open pull request refuses land", async () => {
    await doneChange(fx);
    saveForgeState(fx.root, forgeState("open"));
    const error = await refusal(landChange(fx.root, withForge(fx, true), ID));
    expect(error.exitCode).toBe(ExitCode.Precondition);
    const text = `${error.message}\n${error.details.join("\n")}`;
    expect(text).toContain("#12");
    expect(text).toContain("server");
    expect(text).toContain("forge sync");
    expect(text).toContain("--local");
    expect(existsSync(join(fx.root, "src/landed.ts"))).toBe(false);
    expect(
      await gitOut(fx.root, "rev-parse", "--verify", "--quiet", `refs/heads/${changeBranch(ID)}`),
    ).not.toBe("");
    expect(existsSync(join(fx.root, `.factory/runs/${ID}.json`))).toBe(true);
    expect(existsSync(join(fx.root, FORGE_FILE))).toBe(true);
  });

  test("--local merges anyway", async () => {
    await doneChange(fx);
    saveForgeState(fx.root, forgeState("open"));
    const outcome = await landChange(fx.root, withForge(fx, true), ID, { local: true });
    expect(outcome.repos[0]?.status).not.toBe("missing");
    expect(existsSync(join(fx.root, "src/landed.ts"))).toBe(true);
    expect(
      await gitOut(fx.root, "rev-parse", "--verify", "--quiet", `refs/heads/${changeBranch(ID)}`),
    ).toBe("");
    expect(existsSync(join(fx.root, `.factory/runs/${ID}.json`))).toBe(false);
    expect(existsSync(join(fx.root, ".factory/context/h1"))).toBe(false);
    expect(existsSync(join(fx.root, ".factory/approvals/h1.json"))).toBe(false);
  });

  test("Merged pull requests do not block", async () => {
    await doneChange(fx);
    saveForgeState(fx.root, forgeState("merged"));
    const outcome = await landChange(fx.root, withForge(fx, true), ID);
    expect(outcome.repos[0]?.status).not.toBe("missing");
    expect(existsSync(join(fx.root, "src/landed.ts"))).toBe(true);
  });

  test("Forge enabled but never published", async () => {
    await doneChange(fx);
    const outcome = await landChange(fx.root, withForge(fx, true), ID);
    expect(outcome.repos[0]?.status).not.toBe("missing");
    expect(existsSync(join(fx.root, "src/landed.ts"))).toBe(true);
    expect(outcome.kept).not.toContain(FORGE_FILE);
  });

  test("A dry run reports the refusal too", async () => {
    await doneChange(fx);
    saveForgeState(fx.root, forgeState("open"));
    const error = await refusal(landChange(fx.root, withForge(fx, true), ID, { dryRun: true }));
    expect(error.exitCode).toBe(ExitCode.Precondition);
    expect(`${error.message}\n${error.details.join("\n")}`).toContain("--local");
    expect(existsSync(join(fx.root, "src/landed.ts"))).toBe(false);
    expect(existsSync(join(fx.root, `.factory/runs/${ID}.json`))).toBe(true);
  });

  test("Land keeps the forge state", async () => {
    await doneChange(fx);
    saveForgeState(fx.root, forgeState("open"));
    const plan = await landChange(fx.root, withForge(fx, true), ID, { dryRun: true, local: true });
    expect(plan.kept).toContain(FORGE_FILE);
    const outcome = await landChange(fx.root, withForge(fx, true), ID, { local: true });
    expect(outcome.kept).toContain(FORGE_FILE);
    expect(outcome.cleaned).not.toContain(FORGE_FILE);
    expect(existsSync(join(fx.root, FORGE_FILE))).toBe(true);
  });

  test("Forge disabled lands despite a stored open pull request", async () => {
    await doneChange(fx);
    saveForgeState(fx.root, forgeState("open"));
    const outcome = await landChange(fx.root, withForge(fx, false), ID);
    expect(outcome.repos[0]?.status).not.toBe("missing");
    expect(existsSync(join(fx.root, "src/landed.ts"))).toBe(true);
  });
});
