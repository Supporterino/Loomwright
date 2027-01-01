import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  bareRepo,
  createSingleRepoFixture,
  FIXTURE_GIT_ENV,
  type Fixture,
  fixtureGit,
  writeFiles,
} from "../../../test/fixtures/workspaces.ts";
import { cli, gitOut } from "../../../test/helpers.ts";
import { setJsonc } from "../src/config/jsonc.ts";
import { loadConfig } from "../src/config/load.ts";
import { CONFIG_SCHEMA_VERSION } from "../src/config/schema.ts";
import { git } from "../src/exec.ts";
import { ExitCode } from "../src/exit-codes.ts";
import { installPrePush } from "../src/git/hooks.ts";
import {
  SANDBOX_HOME_READ_DENY,
  type SandboxPolicy,
  seatbeltProfile,
} from "../src/policy/sandbox.ts";
import { checkShell, type ShellContext } from "../src/policy/shell.ts";
import { agentProcessEnv, scrubList } from "../src/runtime/credentials.ts";
import { newRun, saveRun, TaskState } from "../src/state/run.ts";

const ID = "h1";
const REPO_ROOT = join(import.meta.dir, "../../..");
const PLUGIN_BUNDLE = join(REPO_ROOT, "templates", "plugin", "factory-plugin.txt");
const POLICY_DIR = join(REPO_ROOT, "packages", "core", "src", "policy");
const PLUGIN_SRC_DIR = join(REPO_ROOT, "packages", "core", "src", "plugin");

const MODEL = "anthropic/claude-sonnet-5-5";
const MINIMAL_CONFIG = {
  schemaVersion: CONFIG_SCHEMA_VERSION,
  layout: "single",
  repos: [{ name: "app", path: ".", languages: ["typescript"] }],
  models: {
    orchestrator: MODEL,
    architect: MODEL,
    reviewer: MODEL,
    implementer: MODEL,
    tester: MODEL,
    explorer: MODEL,
  },
  forge: { enabled: true },
} as const;

const FORGE_TOKENS = ["GH_TOKEN", "GITHUB_TOKEN", "GITLAB_TOKEN", "GL_TOKEN", "BITBUCKET_TOKEN"];
const PUSH_REF = `refs/heads/change/${ID}:refs/heads/change/${ID}`;

const savedEnv = {
  LOOMWRIGHT_AGENT: process.env.LOOMWRIGHT_AGENT,
  AI_FACTORY_AGENT: process.env.AI_FACTORY_AGENT,
};

function restoreEnv(): void {
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}

function writeForgeConfig(root: string): void {
  writeFiles(root, { "factory.config.jsonc": JSON.stringify(MINIMAL_CONFIG) });
}

function filesUnder(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) filesUnder(abs, out);
    else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name)) out.push(abs);
  }
  return out;
}

describe("forge guard proofs", () => {
  let fx: Fixture;
  beforeEach(async () => {
    fx = await createSingleRepoFixture();
  });
  afterEach(() => {
    restoreEnv();
    fx.cleanup();
  });

  async function changeRepo(): Promise<string> {
    const remote = await bareRepo(fx.base, "app", {});
    await fixtureGit(fx.root, "remote", "add", "origin", remote);
    await fixtureGit(fx.root, "switch", "-q", "-c", `change/${ID}`);
    writeFileSync(join(fx.root, "src/probe.ts"), "export const probe = 1;\n");
    await fixtureGit(fx.root, "add", "-A");
    await fixtureGit(fx.root, "commit", "-q", "-m", "feat: probe");
    expect((await installPrePush(fx.root)).status).toBe("installed");
    return remote;
  }

  const push = (env: Readonly<Record<string, string>> = {}) =>
    git(["push", "origin", PUSH_REF], {
      cwd: fx.root,
      env: { ...FIXTURE_GIT_ENV, ...env },
    });

  // scenario: the hook allows the human push
  test("scenario: the hook allows the human push", async () => {
    const remote = await changeRepo();
    const result = await push();
    expect(result.code).toBe(0);
    expect(await gitOut(remote, "branch", "--list", `change/${ID}`)).not.toBe("");
  });

  // scenario: the hook still blocks an agent push
  test("scenario: the hook still blocks an agent push", async () => {
    const remote = await changeRepo();
    for (const marker of ["LOOMWRIGHT_AGENT", "AI_FACTORY_AGENT"] as const) {
      const result = await push({ [marker]: "1" });
      expect(result.code).not.toBe(0);
      expect(result.stderr).toContain("pushes are blocked for agents");
      expect(await gitOut(remote, "branch", "--list", `change/${ID}`)).toBe("");
    }
  });

  const shellContext = (): ShellContext => ({
    cwd: fx.root,
    root: fx.root,
    env: { HOME: "/Users/dev", TMPDIR: "/var/folders/xy/T" },
    readFile: () => undefined,
    exists: () => false,
  });

  // scenario: gh is still blocked with forge enabled
  test("scenario: gh is still blocked with forge enabled", () => {
    writeForgeConfig(fx.root);
    expect(loadConfig(fx.root).config.forge.enabled).toBe(true);
    const ctx = shellContext();
    for (const cmd of ["gh pr create --fill", "gh api repos/o/r/pulls"]) {
      const verdict = checkShell(cmd, ctx);
      expect(verdict.allowed).toBe(false);
      if (!verdict.allowed) expect(verdict.reason).toContain("gh");
    }
  });

  // scenario: git push is still blocked with forge enabled
  test("scenario: git push is still blocked with forge enabled", () => {
    writeForgeConfig(fx.root);
    const ctx = shellContext();
    for (const cmd of [
      "git push",
      `git push origin change/${ID}`,
      `git push upstream refs/heads/change/${ID}:refs/heads/change/${ID}`,
    ]) {
      const verdict = checkShell(cmd, ctx);
      expect(verdict.allowed).toBe(false);
      if (!verdict.allowed) expect(verdict.reason).toContain("git push");
    }
  });

  // scenario: the shell guard is unchanged
  test("scenario: the shell guard is unchanged", () => {
    writeForgeConfig(fx.root);
    expect(loadConfig(fx.root).config.forge.enabled).toBe(true);
    const ctx = shellContext();
    const commands = ["git push", "gh pr create --fill", "glab mr create"];
    const withForge = commands.map((cmd) => checkShell(cmd, ctx));
    for (const verdict of withForge) expect(verdict.allowed).toBe(false);

    writeFiles(fx.root, {
      "factory.config.jsonc": JSON.stringify({ ...MINIMAL_CONFIG, forge: { enabled: false } }),
    });
    expect(loadConfig(fx.root).config.forge.enabled).toBe(false);
    expect(commands.map((cmd) => checkShell(cmd, ctx))).toEqual(withForge);
  });

  // scenario: sandbox and env scrub are unchanged
  test("scenario: sandbox and env scrub are unchanged", () => {
    writeForgeConfig(fx.root);
    expect(loadConfig(fx.root).config.forge.enabled).toBe(true);
    const home = join(fx.base, "home");
    const policy: SandboxPolicy = {
      workspace: fx.root,
      writable: [join(fx.root, ".factory/worktrees")],
      home,
      network: "allow",
      envPassthrough: ["PATH"],
      readDenied: [join(home, ".config/gh")],
    };
    const profile = seatbeltProfile(policy);
    expect(profile).toMatch(/\(deny file-read\*[^\n]*\.config\/gh/);
    expect(SANDBOX_HOME_READ_DENY).toContain(".config/gh");

    const scrub = scrubList();
    for (const name of FORGE_TOKENS) expect(scrub).toContain(name);
    const env = agentProcessEnv({
      PATH: "/usr/bin:/bin",
      GH_TOKEN: "x",
      GITHUB_TOKEN: "y",
      GITLAB_TOKEN: "z",
      GL_TOKEN: "g",
      BITBUCKET_TOKEN: "b",
    });
    for (const name of FORGE_TOKENS) expect(Object.hasOwn(env, name)).toBe(false);
    expect(env.LOOMWRIGHT_AGENT).toBe("1");
  });

  // scenario: the plugin bundle is unchanged
  test("scenario: the plugin bundle is unchanged", () => {
    const bundle = readFileSync(PLUGIN_BUNDLE, "utf8");
    expect(bundle.startsWith("// Loomwright opencode plugin")).toBe(true);
    for (const marker of [
      "loomwright-forge",
      "forge.published",
      "forge.pr.opened",
      "forge.pr.merged",
      "pushBranch",
    ]) {
      expect(bundle).not.toContain(marker);
    }
  });

  // scenario: the plugin bundle is untouched
  test("scenario: the plugin bundle is untouched", () => {
    const files = [...filesUnder(POLICY_DIR), ...filesUnder(PLUGIN_SRC_DIR)];
    expect(files.length).toBeGreaterThan(0);
    const mentioningForge = files.filter((file) => /forge/i.test(readFileSync(file, "utf8")));
    expect(mentioningForge).toEqual([]);
    expect(existsSync(PLUGIN_BUNDLE)).toBe(true);
  });

  // scenario: publish refuses without relying on the guard
  test.skipIf(!existsSync(join(REPO_ROOT, "packages/cli/src/commands/publish.ts")))(
    "scenario: publish refuses without relying on the guard",
    async () => {
      const init = await cli(fx.root, "init", "--no-graph");
      expect(init.code).toBe(ExitCode.Ok);
      const base = await gitOut(fx.root, "rev-parse", "HEAD");
      await fixtureGit(fx.root, "switch", "-q", "-c", `change/${ID}`);
      writeFileSync(join(fx.root, "src/published.ts"), "export const published = true;\n");
      await fixtureGit(fx.root, "add", "-A");
      await fixtureGit(fx.root, "commit", "-q", "-m", "feat: publish the change");
      const tip = await gitOut(fx.root, "rev-parse", "HEAD");
      await fixtureGit(fx.root, "branch", `change/${ID}--1.1`, tip);
      await fixtureGit(fx.root, "switch", "-q", "main");
      const configPath = join(fx.root, "factory.config.jsonc");
      writeFileSync(
        configPath,
        setJsonc(readFileSync(configPath, "utf8"), ["forge"], { enabled: true }),
      );
      await fixtureGit(fx.root, "commit", "-q", "-am", "chore: enable forge");
      const remote = await bareRepo(fx.base, "app", {});
      await fixtureGit(fx.root, "remote", "add", "origin", remote);
      const state = newRun(ID, "Publish the change", "done");
      state.tasks = [
        TaskState.parse({
          id: "1.1",
          title: "Publish the change",
          repo: "app",
          deps: [],
          touches: ["**"],
          status: "merged",
        }),
      ];
      state.branches = { app: { branch: `change/${ID}`, base } };
      saveRun(fx.root, state);
      writeFiles(fx.root, { ".factory/reports/h1.md": "# Publish the change\n\nDone.\n" });
      const saved = process.env.LOOMWRIGHT_AGENT;
      process.env.LOOMWRIGHT_AGENT = "1";
      try {
        const run = await cli(fx.root, "publish", ID);
        expect(run.code).toBe(ExitCode.Precondition);
        expect(`${run.out}\n${run.err}`).toMatch(/human shell/i);
        expect(await gitOut(remote, "branch", "--list", `change/${ID}`)).toBe("");
      } finally {
        if (saved === undefined) delete process.env.LOOMWRIGHT_AGENT;
        else process.env.LOOMWRIGHT_AGENT = saved;
      }
    },
  );
});
