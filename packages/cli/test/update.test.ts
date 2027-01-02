import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseJsonc } from "@loomwright/core/config/jsonc";
import { loadConfig } from "@loomwright/core/config/load";
import { DEFAULT_GRAPH_EXCLUDE } from "@loomwright/core/config/schema";
import { ExitCode } from "@loomwright/core/exit-codes";
import { readLock } from "@loomwright/core/lock/lock";
import {
  graphExcludeDefaults,
  V1_GRAPH_EXCLUDE,
} from "@loomwright/core/migrations/001-graph-exclude-defaults";
import { artifactsV4 } from "@loomwright/core/migrations/003-artifacts";
import { migrateConfigText } from "@loomwright/core/migrations/index";
import { claimActive, releaseActive } from "@loomwright/core/state/active";
import { loadRun } from "@loomwright/core/state/run";
import { FACTORY_VERSION } from "@loomwright/core/version";
import { factoryScript, type ScriptedTask } from "../../../test/fixtures/factory-script.ts";
import { ScriptedRuntime } from "../../../test/fixtures/scripted-runtime.ts";
import {
  createInitialisedSingleRepoFixture,
  type Fixture,
  fixtureGit,
} from "../../../test/fixtures/workspaces.ts";
import { cli, cliWith, gitOut, type Run } from "../../../test/helpers.ts";

const SNAPSHOT = JSON.parse(
  readFileSync(join(import.meta.dir, "../../../test/fixtures/install-0.1.0.json"), "utf8"),
) as {
  version: string;
  files: Record<string, string>;
};

describe("config migrations", () => {
  const v1 = `// my comment
{
  "schemaVersion": 1,
  "graph": { "exclude": ${JSON.stringify(V1_GRAPH_EXCLUDE)} }
}
`;

  test("001 replaces the old default excludes, keeps comments, bumps the version", () => {
    const out = graphExcludeDefaults.migrate(v1);
    expect(out).toContain("// my comment");
    expect(parseJsonc(out).value).toEqual({
      schemaVersion: 2,
      graph: { exclude: [...DEFAULT_GRAPH_EXCLUDE] },
    });
  });

  test("001 keeps a customised exclude list", () => {
    const custom = v1.replace('"graphify-out/**"', '"graphify-out/**", "legacy/**"');
    expect(
      (parseJsonc(graphExcludeDefaults.migrate(custom)).value as { graph: { exclude: string[] } })
        .graph.exclude,
    ).toContain("legacy/**");
  });

  test("003 adds the artifacts block and keeps records out of the graph", () => {
    const v3 = `{
  // keep this comment
  "schemaVersion": 3,
  "graph": { "exclude": ["**/node_modules/**"] }
}
`;
    const out = artifactsV4.migrate(v3);
    const value = parseJsonc(out).value as {
      schemaVersion: number;
      artifacts: Record<string, unknown>;
      graph: { exclude: string[] };
    };
    expect(value.schemaVersion).toBe(4);
    expect(value.artifacts).toEqual({
      mode: "local",
      reports: true,
      approvals: true,
      usage: true,
    });
    expect(value.graph.exclude).toEqual(["**/node_modules/**", "factory-records/**"]);
    expect(out).toContain("// keep this comment");

    const twice = artifactsV4.migrate(
      `{"schemaVersion": 3, "graph": { "exclude": ["factory-records/**"] }}`,
    );
    expect((parseJsonc(twice).value as { graph: { exclude: string[] } }).graph.exclude).toEqual([
      "factory-records/**",
    ]);
  });

  test("the runner applies pending migrations in order and refuses newer configs", () => {
    expect(migrateConfigText(v1)).toMatchObject({
      from: 1,
      to: 5,
      applied: [
        "001-graph-exclude-defaults",
        "002-config-v3",
        "003-artifacts",
        "004-token-budgets",
      ],
    });
    const current = migrateConfigText(migrateConfigText(v1).text);
    expect(current.applied).toEqual([]);
    expect(() => migrateConfigText('{ "schemaVersion": 99 }')).toThrow("newer than this factory");
  });
});

describe(`update from a ${SNAPSHOT.version} install`, () => {
  let base: string;
  let root: string;

  beforeEach(async () => {
    base = mkdtempSync(join(tmpdir(), "ai-factory-update-"));
    root = join(base, "app");
    for (const [rel, content] of Object.entries(SNAPSHOT.files)) {
      mkdirSync(dirname(join(root, rel)), { recursive: true });
      writeFileSync(join(root, rel), content);
    }
    await fixtureGit(root, "init", "-q", "-b", "main");
    await fixtureGit(root, "add", "-A");
    await fixtureGit(root, "commit", "-q", "-m", `chore(factory): init v${SNAPSHOT.version}`);
  });
  afterEach(() => rmSync(base, { recursive: true, force: true }));

  const read = (rel: string): string => readFileSync(join(root, rel), "utf8");
  const edit = (rel: string, f: (t: string) => string): void =>
    writeFileSync(join(root, rel), f(read(rel)));
  async function commit(message: string): Promise<void> {
    await fixtureGit(root, "add", "-A");
    await fixtureGit(root, "commit", "-q", "-m", message);
  }
  async function trackedContents(): Promise<Record<string, string>> {
    const files = (await gitOut(root, "ls-files")).split("\n");
    return Object.fromEntries(files.map((f) => [f, read(f)]));
  }

  test("the old config is refused until update migrates it", async () => {
    expect(() => loadConfig(root)).toThrow("uses config schemaVersion 1; this factory needs 5");
    const res = await cli(root, "detect");
    expect(res.err).toContain("run `loomwright update` to migrate it");
  });

  test("keeps your edits, migrates the config, regenerates agents, one commit, rollback restores exactly", async () => {
    edit("factory.config.jsonc", (t) => `// team note: models agreed on 2026-10-01\n${t}`);
    edit(".opencode/agents/tester.md", (t) =>
      t.replace("## Input\n", "## Input\n\nAlways run `bun test` before you finish.\n"),
    );
    edit(".opencode/agents/implementer-app.md", (t) =>
      t.replace(
        "# Role: implementer for repo `app`",
        "# Role: implementer for repo `app` (our team)",
      ),
    );
    edit("AGENTS.md", (t) => `${t}\n# House rules\nUse tabs.\n`);
    rmSync(join(root, ".opencode/standards/rust.md"));
    await commit("chore: customise the factory");
    const before = await trackedContents();
    const head = await gitOut(root, "rev-parse", "HEAD");

    const dry = await cli(root, "update", "--dry-run");
    expect(dry.code).toBe(ExitCode.Ok);
    expect(dry.out).toContain(`update ${SNAPSHOT.version} → ${FACTORY_VERSION}`);
    expect(dry.out).toContain("config migrations: 001-graph-exclude-defaults, 002-config-v3");
    expect(dry.out).toContain("merge with your edits: .opencode/agents/implementer-app.md");
    // JSON lists what changes, not every file's whole content (audit G9).
    const json = await cli(root, "update", "--dry-run", "--json");
    const plan = JSON.parse(json.out) as { changes: { path: string; action: string }[] };
    expect(plan.changes.some((c) => c.path === ".opencode/agents/implementer-app.md")).toBe(true);
    expect(json.out).not.toContain("# Role: implementer");
    expect(json.out.length).toBeLessThan(20_000);
    expect(await gitOut(root, "rev-parse", "HEAD")).toBe(head);
    expect(await gitOut(root, "status", "--porcelain")).toBe("");

    const run = await cli(root, "update");
    expect(run.err).toBe("");
    expect(run.code).toBe(ExitCode.Ok);
    expect(await gitOut(root, "log", "-1", "--format=%s")).toBe(
      `chore(factory): update to v${FACTORY_VERSION}`,
    );
    expect(await gitOut(root, "rev-parse", "HEAD~1")).toBe(head);
    expect(await gitOut(root, "status", "--porcelain")).toBe("");

    // User edits survive, new template text arrives, deletions are respected.
    expect(read(".opencode/agents/tester.md")).toContain(
      "Always run `bun test` before you finish.",
    );
    const impl = read(".opencode/agents/implementer-app.md");
    expect(impl).toContain("(our team)");
    expect(impl).toContain("When the task message is about merge conflicts");
    expect(existsSync(join(root, ".opencode/standards/rust.md"))).toBe(false);
    expect(read("AGENTS.md")).toContain("Query the workspace graph before reading files");
    expect(read("AGENTS.md")).toContain("# House rules\nUse tabs.");
    // Config migrated with comments intact; lock rewritten for this version.
    expect(read("factory.config.jsonc")).toContain("// team note: models agreed on 2026-10-01");
    const config = loadConfig(root).config;
    expect(config.schemaVersion).toBe(5);
    expect(config.graph.exclude).toContain("**/vendor/**");
    const lock = readLock(root);
    expect(lock?.factoryVersion).toBe(FACTORY_VERSION);
    expect(lock?.managed[".opencode/agents/implementer-app.md"]?.templateVersion).toBe(
      FACTORY_VERSION,
    );

    expect((await cli(root, "update")).out).toContain("already up to date");

    const rollback = await cli(root, "rollback");
    expect(rollback.code).toBe(ExitCode.Ok);
    expect(await trackedContents()).toEqual(before);
    expect(await gitOut(root, "status", "--porcelain")).toBe("");
  });

  // scenario: migration and completion happen in one update
  test("migration and completion happen in one update", async () => {
    edit("factory.config.jsonc", (t) => `// team note: agreed models\n${t}`);
    await commit("chore: customise the config");

    const dry = await cli(root, "update", "--dry-run");
    expect(dry.code).toBe(ExitCode.Ok);
    expect(dry.out).toContain(
      "config migrations: 001-graph-exclude-defaults, 002-config-v3, 003-artifacts",
    );
    expect(dry.out).toContain("update: factory.config.jsonc");

    const run = await cli(root, "update");
    expect(run.err).toBe("");
    expect(run.code).toBe(ExitCode.Ok);
    expect(run.out).toContain(
      "config migrations: 001-graph-exclude-defaults, 002-config-v3, 003-artifacts",
    );
    expect(run.out).toContain("update: factory.config.jsonc");
    expect(await gitOut(root, "show", "--name-only", "--format=", "HEAD")).toContain(
      "factory.config.jsonc",
    );

    const text = read("factory.config.jsonc");
    const config = loadConfig(root).config;
    expect(config.schemaVersion).toBe(5);
    expect(config.crossRepoArtifacts).toEqual([]);
    expect(config.openspec).toEqual({ nonBlockingWarnings: [] });
    expect(config.models.roles).toEqual({});
    expect(config.models.fallback).toEqual([]);
    expect(config.instructions.repos).toEqual({});
    expect(config.commits.sign).toBe("inherit");
    expect(text).toContain("// team note: agreed models");
    expect(text).toContain("// Build outputs one repo produces that other repos consume.");
    expect(config.graph.exclude).toContain("**/vendor/**");
  });

  test("a conflicting edit gets markers, nothing is committed, rollback restores", async () => {
    edit(".opencode/agents/implementer-app.md", (t) =>
      t.replace(
        "- On a retry, fix exactly what the gate output reports.",
        "- On a retry, fix exactly what the gate output reports, nothing more.",
      ),
    );
    await commit("chore: tweak retries");
    const head = await gitOut(root, "rev-parse", "HEAD");
    const before = await trackedContents();

    const run = await cli(root, "update");
    expect(run.code).toBe(ExitCode.Precondition);
    expect(run.err).toContain(".opencode/agents/implementer-app.md");
    expect(read(".opencode/agents/implementer-app.md")).toContain("<<<<<<< yours");
    expect(await gitOut(root, "rev-parse", "HEAD")).toBe(head);

    expect((await cli(root, "rollback")).out).toContain("nothing to commit");
    expect(await trackedContents()).toEqual(before);
    expect(await gitOut(root, "status", "--porcelain")).toBe("");
  });

  test("warns when detection differs from the config, without applying it (audit T)", async () => {
    writeFileSync(join(root, "go.mod"), "module example.com/app\n\ngo 1.22\n");
    writeFileSync(join(root, "main.go"), "package main\n\nfunc main() {}\n");
    await commit("chore: a Go tool");
    const dry = await cli(root, "update", "--dry-run");
    expect(dry.code).toBe(ExitCode.Ok);
    expect(dry.out).toContain(
      "detection differs from the config (not applied; see `loomwright detect`)",
    );
    expect(dry.out).toContain("go");
  });

  test("never commits onto a change branch, even forced (audit P17)", async () => {
    await claimActive(root, "add-x");
    await gitOut(root, "switch", "-q", "-c", "change/add-x");
    const refused = await cli(root, "update", "--force");
    expect(refused.code).toBe(ExitCode.Precondition);
    expect(refused.err).toContain("the AI repo is on change/add-x");
    expect(refused.err).toContain("git switch");
    expect((await cli(root, "update", "--force", "--dry-run")).code).toBe(ExitCode.Ok);
    expect(await gitOut(root, "log", "-1", "--format=%s")).not.toContain("chore(factory): update");
  });

  test("refuses while a change is in progress unless forced; --restore and --tools", async () => {
    await claimActive(root, "busy-change");
    const refused = await cli(root, "update");
    expect(refused.code).toBe(ExitCode.Precondition);
    expect(refused.err).toContain("changes in progress: busy-change");
    expect((await cli(root, "update", "--force")).code).toBe(ExitCode.Ok);
    await releaseActive(root, "busy-change");

    rmSync(join(root, ".opencode/standards/go.md"));
    await commit("chore: drop go standard");
    expect((await cli(root, "update")).code).toBe(ExitCode.Ok);
    expect(existsSync(join(root, ".opencode/standards/go.md"))).toBe(false);
    const restored = await cli(root, "update", "--restore");
    expect(restored.out).toContain("create: .opencode/standards/go.md");
    expect(existsSync(join(root, ".opencode/standards/go.md"))).toBe(true);

    edit("factory.lock.json", (t) => t.replace('"schemaVersion": 1', '"schemaVersion": 0'));
    await commit("chore: pretend an old graph format");
    const tools = await cli(root, "update", "--tools");
    expect(tools.code).toBe(ExitCode.Ok);
    expect(tools.out).toContain("tools: OpenSpec's opencode files regenerated");
    expect(tools.out).toContain("graph: rebuilt");
    expect(readLock(root)?.graph.schemaVersion).toBe(1);
  });
});

describe("compatibility surface", () => {
  test.each(["0.12.0", "1.0.0"])(
    "workspace formats are unchanged: a v%s install still updates",
    async (version) => {
      const snapshot = JSON.parse(
        readFileSync(
          join(import.meta.dir, `../../../test/fixtures/install-${version}.json`),
          "utf8",
        ),
      ) as { version: string; files: Record<string, string> };
      const base = mkdtempSync(join(tmpdir(), "loomwright-previous-"));
      const root = join(base, "app");
      try {
        for (const [rel, content] of Object.entries(snapshot.files)) {
          mkdirSync(dirname(join(root, rel)), { recursive: true });
          writeFileSync(join(root, rel), content);
        }
        await fixtureGit(root, "init", "-q", "-b", "main");
        await fixtureGit(root, "add", "-A");
        await fixtureGit(root, "commit", "-q", "-m", `chore(factory): init v${snapshot.version}`);
        const initial = await gitOut(root, "rev-parse", "HEAD");

        const run = await cli(root, "update");
        expect(run.err).toBe("");
        expect(run.code).toBe(ExitCode.Ok);
        expect(await gitOut(root, "rev-list", "--count", `${initial}..HEAD`)).toBe("1");
        expect(await gitOut(root, "log", "-1", "--format=%s")).toBe(
          `chore(factory): update to v${FACTORY_VERSION}`,
        );
        expect(await gitOut(root, "status", "--porcelain")).toBe("");

        // The persisted names do not move with the brand.
        expect(existsSync(join(root, "factory.lock.json"))).toBe(true);
        expect(readLock(root)?.factoryVersion).toBe(FACTORY_VERSION);
        expect(run.out).toContain(".factory/backups/");
        expect(existsSync(join(root, ".factory", "backups"))).toBe(true);
      } finally {
        rmSync(base, { recursive: true, force: true });
      }
    },
  );
});

describe("activation snapshot", () => {
  test("a resumed change keeps the agent and gate definitions it started with", async () => {
    const { createSingleRepoFixture } = await import("../../../test/fixtures/workspaces.ts");
    const fx = await createSingleRepoFixture();
    try {
      expect((await cli(fx.root, "init", "--no-graph")).code).toBe(ExitCode.Ok);
      const file = join(fx.root, "factory.config.jsonc");
      const pass = {
        format: "true",
        lint: "true",
        types: "true",
        test: "true",
        testAffected: "true",
      };
      writeFileSync(
        file,
        readFileSync(file, "utf8").replace(
          '"overrides": {}',
          `"overrides": ${JSON.stringify({ app: pass })}`,
        ),
      );
      await fixtureGit(fx.root, "commit", "-q", "-am", "chore: gates");
      const tasks: ScriptedTask[] = [
        {
          id: "1.1",
          title: "Add a helper",
          repo: "app",
          deps: [],
          touches: ["src/**"],
          file: "src/h.ts",
          content: "export const h = 1;\n",
        },
      ];
      let blocked = true;
      const runtime = new ScriptedRuntime(
        factoryScript({
          changeId: "snap-x",
          summary: "Helper",
          repos: ["app"],
          tasks,
          implement: () =>
            blocked
              ? { handoff: { status: "blocked", openQuestions: ["which file?"] } }
              : undefined,
        }),
      );
      await cliWith(runtime, fx.root, "run", "Helper");
      expect((await cliWith(runtime, fx.root, "approve", "snap-x")).code).toBe(ExitCode.Paused);
      expect(
        existsSync(join(fx.root, ".factory/worktrees/snap-x/.opencode/agents/implementer-app.md")),
      ).toBe(true);
      expect(existsSync(join(fx.root, ".factory/runs/snap-x/snapshot/gates.json"))).toBe(true);

      // The config changes under the paused change: its gates must not follow.
      writeFileSync(
        file,
        readFileSync(file, "utf8").replace('"testAffected":"true"', '"testAffected":"false"'),
      );
      expect(readFileSync(file, "utf8")).toContain('"testAffected":"false"');
      blocked = false;
      await cli(fx.root, "retry", "snap-x", "--task", "1.1");
      expect((await cliWith(runtime, fx.root, "resume", "snap-x")).code).toBe(ExitCode.Ok);
      expect(loadRun(fx.root, "snap-x")?.phase).toBe("done");
      // Closing drops the agent snapshot with the change's worktree folders.
      expect(existsSync(join(fx.root, ".factory/worktrees/snap-x"))).toBe(false);
    } finally {
      fx.cleanup();
    }
  }, 60_000);
});

describe("update and the opencode feature floor", () => {
  const fixtures: Fixture[] = [];

  afterEach(() => {
    for (const fixture of fixtures.splice(0)) fixture.cleanup();
  });

  /** A fresh install; `withRoles` turns on `mcp.roles`, which needs opencode 2.2.0. */
  async function freshInstall(withRoles: boolean): Promise<Fixture> {
    const fixture = await createInitialisedSingleRepoFixture(["init", "--no-graph"]);
    fixtures.push(fixture);
    expect(readLock(fixture.root)?.tools.opencode.min).toBe("2.1.2");
    if (!withRoles) return fixture;

    const file = join(fixture.root, "factory.config.jsonc");
    const text = readFileSync(file, "utf8");
    const enabled = text.replace(
      '"mcp": { "roles": {} }',
      '"mcp": { "roles": { "implementer": ["mantine_*"] } }',
    );
    expect(enabled).not.toBe(text);
    writeFileSync(file, enabled);
    await fixtureGit(fixture.root, "add", "-A");
    await fixtureGit(fixture.root, "commit", "-q", "-m", "chore: enable mcp roles");
    return fixture;
  }

  /** Runs `update` against a stub reporting `opencode v<version>`, restoring the env after. */
  async function updateWithOpencode(fixture: Fixture, version: string): Promise<Run> {
    const script = join(fixture.base, `opencode-${version}.sh`);
    writeFileSync(script, `#!/bin/sh\necho "opencode v${version}"\n`);
    chmodSync(script, 0o755);
    const saved = process.env.AI_FACTORY_OPENCODE_BIN;
    process.env.AI_FACTORY_OPENCODE_BIN = script;
    try {
      return await cli(fixture.root, "update");
    } finally {
      if (saved === undefined) delete process.env.AI_FACTORY_OPENCODE_BIN;
      else process.env.AI_FACTORY_OPENCODE_BIN = saved;
    }
  }

  test("update warns and continues when mcp.roles needs a newer opencode", async () => {
    const fixture = await freshInstall(true);
    const run = await updateWithOpencode(fixture, "2.1.2");
    expect(run.code).toBe(ExitCode.Ok);
    expect(run.out).toContain("warning: opencode");
    expect(run.out).toContain("mcp.roles");
    expect(run.out).toContain("npm install --global @opencode/cli@2.2.0");
    expect(await gitOut(fixture.root, "log", "-1", "--format=%s")).toBe(
      `chore(factory): update to v${FACTORY_VERSION}`,
    );
    expect(await gitOut(fixture.root, "status", "--porcelain")).toBe("");
  });

  test("the lock records the effective floor on the update path", async () => {
    const fixture = await freshInstall(true);
    expect((await updateWithOpencode(fixture, "2.1.2")).code).toBe(ExitCode.Ok);
    const lock = readLock(fixture.root);
    expect(lock?.tools.opencode.min).toBe("2.2.0");
    expect(lock?.tools.opencode.maxExclusive).toBe("3.0.0");
  });

  test("3.0.0 fails with or without the feature: update still only warns", async () => {
    for (const withRoles of [true, false]) {
      const fixture = await freshInstall(withRoles);
      const run = await updateWithOpencode(fixture, "3.0.0");
      expect(run.code).toBe(ExitCode.Ok);
      expect(run.out).toContain("warning: opencode");
      expect(run.out).toContain("newer than supported");
    }
  });

  test("an opencode at the floor records it without a warning", async () => {
    const fixture = await freshInstall(true);
    const run = await updateWithOpencode(fixture, "2.2.0");
    expect(run.code).toBe(ExitCode.Ok);
    expect(run.out).not.toContain("warning: opencode");
    expect(readLock(fixture.root)?.tools.opencode.min).toBe("2.2.0");
  });
});

const SNAPSHOT_1_0_0 = JSON.parse(
  readFileSync(join(import.meta.dir, "../../../test/fixtures/install-1.0.0.json"), "utf8"),
) as { version: string; files: Record<string, string> };

describe("update from a 1.0.0 install migrates the managed blocks", () => {
  const OLD_START = "<!-- ai-factory:start";
  const OLD_END = "<!-- ai-factory:end -->";
  const NEW_START = "<!-- loomwright:start";
  const NEW_END = "<!-- loomwright:end -->";
  const count = (text: string, needle: string): number => text.split(needle).length - 1;
  let base: string;
  let root: string;

  const read = (rel: string): string => readFileSync(join(root, rel), "utf8");
  async function install(prepare: (files: Record<string, string>) => void): Promise<void> {
    const files = { ...SNAPSHOT_1_0_0.files };
    prepare(files);
    for (const [rel, content] of Object.entries(files)) {
      mkdirSync(dirname(join(root, rel)), { recursive: true });
      writeFileSync(join(root, rel), content);
    }
    await fixtureGit(root, "init", "-q", "-b", "main");
    await fixtureGit(root, "add", "-A");
    await fixtureGit(root, "commit", "-q", "-m", "chore(factory): init v1.0.0");
  }

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), "loomwright-update-blocks-"));
    root = join(base, "app");
  });
  afterEach(() => rmSync(base, { recursive: true, force: true }));

  test("update migrates an old AGENTS.md block", async () => {
    let before = "";
    let after = "";
    await install((files) => {
      const block = files["AGENTS.md"] ?? "";
      const end = block.indexOf(OLD_END) + OLD_END.length;
      before = "# House rules\nUse tabs.\n\n";
      after = `${block.slice(end)}\n# Footer\n`;
      files["AGENTS.md"] = before + block.slice(0, end) + after;
    });
    const run = await cli(root, "update");
    expect(run.code).toBe(ExitCode.Ok);
    const text = read("AGENTS.md");
    expect(count(text, NEW_START)).toBe(1);
    expect(count(text, NEW_END)).toBe(1);
    expect(text).not.toContain(OLD_START);
    expect(text).not.toContain(OLD_END);
    expect(text.slice(0, text.indexOf(NEW_START))).toBe(before);
    expect(text.slice(text.indexOf(NEW_END) + NEW_END.length)).toBe(after);
  });

  test("update migrates an old .gitignore block", async () => {
    await install((files) => {
      files[".gitignore"] = `node_modules/\n\n${files[".gitignore"] ?? ""}`;
    });
    expect((await cli(root, "update")).code).toBe(ExitCode.Ok);
    const text = read(".gitignore");
    expect(text).toStartWith("node_modules/");
    expect(count(text, "# loomwright:start (managed)")).toBe(1);
    expect(count(text, "# loomwright:end")).toBe(1);
    expect(text).not.toContain("# ai-factory:start");
    expect(text).not.toContain("# ai-factory:end");
  });

  test("a second update after the migration is a no-op", async () => {
    await install(() => {});
    expect((await cli(root, "update")).code).toBe(ExitCode.Ok);
    const head = await gitOut(root, "rev-parse", "HEAD");
    expect((await cli(root, "update")).code).toBe(ExitCode.Ok);
    expect(await gitOut(root, "rev-parse", "HEAD")).toBe(head);
    expect(await gitOut(root, "status", "--porcelain")).toBe("");
  });

  test("a user-edited old block is kept", async () => {
    await install((files) => {
      files["AGENTS.md"] = (files["AGENTS.md"] ?? "").replace(
        OLD_END,
        `- Team rule: be nice.\n${OLD_END}`,
      );
    });
    const before = read("AGENTS.md");
    // A real update three-way merges the edit (ADR-0022); the plan and a dry run leave the file be.
    const dry = await cli(root, "update", "--dry-run", "--json");
    const plan = JSON.parse(dry.out) as { changes: { path: string; action: string }[] };
    expect(plan.changes.find((c) => c.path === "AGENTS.md")?.action).toBe("keep-user-edit");
    expect(read("AGENTS.md")).toBe(before);
  });

  test("a real update three-way merges a user-edited old block instead of overwriting it", async () => {
    let oldBlock = "";
    await install((files) => {
      const text = files["AGENTS.md"] ?? "";
      oldBlock = text.slice(0, text.indexOf(OLD_END) + OLD_END.length);
      files["AGENTS.md"] = text.replace(
        "\nRules for every agent:",
        "\n- Team rule: be nice.\n\nRules for every agent:",
      );
    });
    // A real install records the previous render as a git blob, the three-way merge base.
    const base = spawnSync("git", ["hash-object", "-w", "--stdin"], {
      cwd: root,
      input: oldBlock,
      encoding: "utf8",
    });
    const lock = JSON.parse(read("factory.lock.json")) as {
      managed: Record<string, { blob: string }>;
    };
    expect(base.stdout.trim()).toBe(lock.managed["AGENTS.md"]?.blob ?? "");
    const run = await cli(root, "update");
    expect(run.code).toBe(ExitCode.Ok);
    expect(run.out).toContain("merge with your edits: AGENTS.md");
    const text = read("AGENTS.md");
    expect(count(text, "- Team rule: be nice.")).toBe(1);
    expect(count(text, NEW_START)).toBe(1);
    expect(count(text, NEW_END)).toBe(1);
    expect(text).not.toContain(OLD_START);
    expect(text).not.toContain(OLD_END);
    expect(text).toContain('--graph "$LOOMWRIGHT_GRAPH"');
  });
});

describe("update completes the migrated config", () => {
  const PARTIAL_CONFIG = `// custom header
{
  "schemaVersion": 4,
  "layout": "single",
  "repos": [
    { "name": "app", "path": ".", "languages": ["typescript", "react"], "defaultBranch": "main" }
  ],
  // team models
  "models": {
    "orchestrator": "custom/orch",
    "architect": "custom/arch",
    "reviewer": "custom/rev",
    "implementer": "custom/impl",
    "tester": "custom/test",
    "explorer": "custom/explore"
  },
  "instructions": {
    "workspace": ["docs/team.md"]
  },
  "gates": {
    "maxRetries": 5,
    "overrides": {
      "app": { "test": "bun test custom" }
    }
  },
  "contracts": [],
  "agents": [],
  "routing": [],
  // team note
  "parallel": { "maxAgents": 9 },
  "commits": {
    "style": "gitmoji"
  },
  "workflow": {
    "reviewRounds": 3,
    "quick": { "enabled": false }
  },
  "unmanaged": ["custom/file.txt"]
}
`;

  const fixtures: Fixture[] = [];
  afterEach(() => {
    for (const fixture of fixtures.splice(0)) fixture.cleanup();
  });

  /** A current install whose config was replaced by a partial v4 config with custom values. */
  async function partialConfigWorkspace(): Promise<Fixture> {
    const fixture = await createInitialisedSingleRepoFixture(["init", "--no-graph"]);
    fixtures.push(fixture);
    writeFileSync(join(fixture.root, "factory.config.jsonc"), PARTIAL_CONFIG);
    await fixtureGit(fixture.root, "add", "-A");
    await fixtureGit(fixture.root, "commit", "-q", "-m", "chore: partial config");
    return fixture;
  }

  // scenario: update completes a current config with no migration
  test("update migrates and completes a v4 config", async () => {
    const fixture = await partialConfigWorkspace();
    const run = await cli(fixture.root, "update");
    expect(run.err).toBe("");
    expect(run.code).toBe(ExitCode.Ok);
    expect(run.out).toContain("config migrations: 004-token-budgets");
    expect(run.out).toContain("update: factory.config.jsonc");
    expect(await gitOut(fixture.root, "log", "-1", "--format=%s")).toBe(
      `chore(factory): update to v${FACTORY_VERSION}`,
    );
    expect(await gitOut(fixture.root, "show", "--name-only", "--format=", "HEAD")).toContain(
      "factory.config.jsonc",
    );
    expect(await gitOut(fixture.root, "status", "--porcelain")).toBe("");

    const text = readFileSync(join(fixture.root, "factory.config.jsonc"), "utf8");
    const config = loadConfig(fixture.root).config;
    expect(config.schemaVersion).toBe(5);
    expect(config.crossRepoArtifacts).toEqual([]);
    expect(config.openspec).toEqual({ nonBlockingWarnings: [] });
    expect(config.models.roles).toEqual({});
    expect(config.models.repos).toEqual({});
    expect(config.models.agents).toEqual({});
    expect(config.models.fallback).toEqual([]);
    expect(config.instructions.repos).toEqual({});
    expect(config.commits.sign).toBe("inherit");
    // Custom values, comments and arrays survive; missing comments are added.
    expect(config.models.orchestrator).toBe("custom/orch");
    expect(config.gates.maxRetries).toBe(5);
    expect(config.gates.overrides).toEqual({ app: { test: "bun test custom" } });
    expect(config.workflow.reviewRounds).toBe(3);
    expect(config.workflow.quick.enabled).toBe(false);
    expect(config.unmanaged).toEqual(["custom/file.txt"]);
    expect(text).toContain("// custom header");
    expect(text).toContain("// team models");
    expect(text).toContain("// team note");
    expect(text).toContain("// Build outputs one repo produces that other repos consume.");
    expect(text).toContain("// `openspec validate` warnings that must not block a run.");
    expect(text).toContain('"languages": ["typescript", "react"]');
    expect(text).toContain('"custom/file.txt"');
  });

  // scenario: dry-run reports the config update without writing
  test("dry-run reports the config update without writing", async () => {
    const fixture = await partialConfigWorkspace();
    const configPath = join(fixture.root, "factory.config.jsonc");
    const before = readFileSync(configPath, "utf8");
    const head = await gitOut(fixture.root, "rev-parse", "HEAD");

    const dry = await cli(fixture.root, "update", "--dry-run");
    expect(dry.code).toBe(ExitCode.Ok);
    expect(dry.out).toContain("update: factory.config.jsonc");
    expect(readFileSync(configPath, "utf8")).toBe(before);
    expect(await gitOut(fixture.root, "rev-parse", "HEAD")).toBe(head);
    expect(await gitOut(fixture.root, "status", "--porcelain")).toBe("");

    const json = await cli(fixture.root, "update", "--dry-run", "--json");
    expect(json.code).toBe(ExitCode.Ok);
    const plan = JSON.parse(json.out) as {
      changes: { path: string; action: string }[];
      touched: string[];
    };
    expect(plan.changes).toContainEqual({ path: "factory.config.jsonc", action: "update" });
    expect(plan.touched).toContain("factory.config.jsonc");
    expect(json.out).not.toContain("$schema");
    expect(json.out).not.toContain("crossRepoArtifacts");
    expect(json.out).not.toContain("// custom header");
    expect(readFileSync(configPath, "utf8")).toBe(before);
  });

  // scenario: rollback restores the pre-update config
  test("rollback restores the pre-update config", async () => {
    const fixture = await partialConfigWorkspace();
    const configPath = join(fixture.root, "factory.config.jsonc");
    const before = readFileSync(configPath, "utf8");

    const run = await cli(fixture.root, "update");
    expect(run.code).toBe(ExitCode.Ok);
    expect(readFileSync(configPath, "utf8")).not.toBe(before);

    const rollback = await cli(fixture.root, "rollback");
    expect(rollback.code).toBe(ExitCode.Ok);
    expect(readFileSync(configPath, "utf8")).toBe(before);
    expect(await gitOut(fixture.root, "status", "--porcelain")).toBe("");
  });

  // scenario: update on a complete config is a no-op
  test("update on a complete config is a no-op", async () => {
    const fixture = await partialConfigWorkspace();
    const configPath = join(fixture.root, "factory.config.jsonc");
    expect((await cli(fixture.root, "update")).code).toBe(ExitCode.Ok);

    const completed = readFileSync(configPath, "utf8");
    const head = await gitOut(fixture.root, "rev-parse", "HEAD");
    const second = await cli(fixture.root, "update");
    expect(second.code).toBe(ExitCode.Ok);
    expect(second.out).toContain("already up to date");
    expect(await gitOut(fixture.root, "rev-parse", "HEAD")).toBe(head);
    expect(readFileSync(configPath, "utf8")).toBe(completed);
    expect(await gitOut(fixture.root, "status", "--porcelain")).toBe("");
  });
});
