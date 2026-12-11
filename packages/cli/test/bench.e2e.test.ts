import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { ResultDocument } from "@loomwright/core/bench/result";
import { ExitCode } from "@loomwright/core/exit-codes";
import { readFactoryEnv } from "@loomwright/core/legacy-names";
import { FACTORY_VERSION } from "@loomwright/core/version";
import { type StubServer, startStubModel } from "../../../test/fixtures/stub-model.ts";
import { stubTeam, type TeamPlan } from "../../../test/fixtures/stub-team.ts";
import { createSingleRepoFixture, type Fixture } from "../../../test/fixtures/workspaces.ts";
import { runCli } from "../src/main.ts";

/**
 * Opt-in: `bench run --task ts-paginate-fix --yes` through the real opencode binary with the
 * stub model server and an isolated HOME. It asserts the plumbing (result file valid,
 * environment recorded, temp dir removed), not the task outcome. No real model, no network.
 * Run with LOOMWRIGHT_E2E=1 (and opencode installed).
 */
const REAL_OPENCODE = Bun.which("opencode") ?? join(homedir(), ".opencode/bin/opencode");
const enabled = readFactoryEnv(process.env, "E2E") === "1" && existsSync(REAL_OPENCODE);

const CHANGE = "add-helper";
/** The stub model's plan: one task in the single-repo fixture. Outcome is not asserted. */
const TEAM: TeamPlan = {
  changeId: CHANGE,
  summary: "Add a helper",
  repos: ["app"],
  spec: {
    [`openspec/changes/${CHANGE}/proposal.md`]:
      "## Why\nA caller needs the helper.\n\n## What Changes\n- Add `double(n)`\n\n## Impact\n- Repo `app` only\n",
    [`openspec/changes/${CHANGE}/design.md`]:
      "## Context\nOne small pure function.\n\n## Decisions\n- One file.\n",
    [`openspec/changes/${CHANGE}/specs/helper/spec.md`]:
      "## ADDED Requirements\n\n### Requirement: Double\nThe package SHALL export `double(n)`.\n\n#### Scenario: Double a number\n- **WHEN** `double(2)` is called\n- **THEN** it returns `4`\n",
    [`openspec/changes/${CHANGE}/tasks.md`]:
      "## 1. app\n\n- [ ] 1.1 Add the double helper\n  - repo: app\n  - deps: none\n  - touches: src/double.ts\n",
  },
  tasks: { "1.1": { "src/double.ts": "export const double = (n: number): number => n * 2;\n" } },
};

const TASK = "ts-paginate-fix";
const MODEL = "stub/claude-stub";
const ENV_KEYS = [
  "HOME",
  "TMPDIR",
  "LOOMWRIGHT_OPENCODE_BIN",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_STATE_HOME",
  "XDG_CACHE_HOME",
] as const;

describe.skipIf(!enabled)("bench run against real opencode and the stub model", () => {
  let fx: Fixture;
  let stub: StubServer;
  let benchDir: string;
  let tmpRoot: string;
  const saved = new Map<string, string | undefined>();

  beforeAll(async () => {
    for (const key of ENV_KEYS) saved.set(key, process.env[key]);
    stub = startStubModel(stubTeam(TEAM));
    fx = await createSingleRepoFixture();

    const home = join(fx.base, "home");
    mkdirSync(join(home, ".config", "opencode"), { recursive: true });
    writeFileSync(
      join(home, ".config", "opencode", "opencode.jsonc"),
      JSON.stringify({
        providers: {
          stub: {
            package: "@opencode/ai/providers/anthropic-compatible",
            settings: { baseURL: stub.baseURL, apiKey: "stub" },
            models: { "claude-stub": { limit: { context: 200000, output: 8000 } } },
          },
        },
      }),
    );

    // A bench dir pinned to the stub model: the shipped config's real models are not used.
    benchDir = join(fx.base, "bench");
    mkdirSync(join(benchDir, "tasks"), { recursive: true });
    cpSync(
      join(import.meta.dir, "../../core/test/bench/tasks", TASK),
      join(benchDir, "tasks", TASK),
      { recursive: true },
    );
    writeFileSync(
      join(benchDir, "bench.config.jsonc"),
      JSON.stringify({
        schemaVersion: 1,
        models: Object.fromEntries(
          ["orchestrator", "architect", "reviewer", "implementer", "tester", "explorer"].map(
            (role) => [role, MODEL],
          ),
        ),
        prices: { [MODEL]: { input: 0, output: 0 } },
        estimate: {
          baseTokens: 1000,
          tokensPerTask: 1000,
          roleShare: { implementer: 1 },
          outputRatio: 0.5,
        },
        suites: { golden: [TASK] },
      }),
    );

    tmpRoot = join(fx.base, "tmp");
    mkdirSync(tmpRoot, { recursive: true });
    process.env.LOOMWRIGHT_OPENCODE_BIN = REAL_OPENCODE;
    process.env.HOME = home;
    process.env.TMPDIR = tmpRoot;
    for (const key of ["XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME"])
      delete process.env[key];
  }, 120_000);

  afterAll(() => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    stub?.stop();
    fx?.cleanup();
  }, 120_000);

  test("writes a schema-valid result with the environment and removes the temp workspace", async () => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runCli(["bench", "run", "--task", TASK, "--yes", "--dir", benchDir], {
      cwd: fx.root,
      out: (t) => out.push(t),
      err: (t) => err.push(t),
    });
    if (code !== ExitCode.Ok) console.error(err.join("\n"));
    expect(code).toBe(ExitCode.Ok);

    const resultDir = join(fx.root, "docs", "bench");
    const files = readdirSync(resultDir);
    const jsonFiles = files.filter((f) => f.endsWith("-golden.json"));
    expect(jsonFiles).toHaveLength(1);
    expect(files.filter((f) => f.endsWith("-golden.md"))).toHaveLength(1);

    const doc = ResultDocument.parse(
      JSON.parse(readFileSync(join(resultDir, jsonFiles[0] ?? ""), "utf8")),
    );
    expect(doc.schemaVersion).toBe(1);
    expect(doc.complete).toBe(true);
    expect(doc.tasks.map((t) => t.id)).toEqual([TASK]);
    expect(doc.tasks[0]?.runs).toHaveLength(1);

    expect(doc.environment.loomwright.version).toBe(FACTORY_VERSION);
    expect(doc.environment.opencode).not.toBe("unavailable");
    expect(doc.environment.models.implementer).toBe(MODEL);
    expect(doc.environment.repeat).toBe(1);

    expect(readdirSync(tmpRoot).filter((e) => e.startsWith("loomwright-bench-"))).toEqual([]);
    expect(stub.requests.length).toBeGreaterThan(0);
  }, 600_000);
});
