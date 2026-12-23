import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { FactoryConfig } from "@loomwright/core/config/schema";
import { ExitCode } from "@loomwright/core/exit-codes";
import { cacheEnv, installDeps } from "@loomwright/core/gates/install";
import { runGates } from "@loomwright/core/gates/run";
import { selectSandboxBackend } from "@loomwright/core/policy/sandbox";
import {
  createInitialisedSubmoduleFixture,
  createSingleRepoFixture,
  type Fixture,
  fixtureGit,
} from "../../../test/fixtures/workspaces.ts";
import { cli, gitOut } from "../../../test/helpers.ts";

const M = "a/b";
function singleConfig(
  overrides: Record<string, string>,
  security?: Record<string, unknown>,
): FactoryConfig {
  const input = {
    schemaVersion: 2,
    layout: "single",
    repos: [{ name: "app", path: ".", languages: ["typescript"] }],
    models: { orchestrator: M, architect: M, reviewer: M, implementer: M, tester: M, explorer: M },
    gates: { overrides: { app: overrides } },
    ...(security === undefined ? {} : { security }),
  };
  return FactoryConfig.parse(input);
}

const hasBwrap =
  process.platform === "linux" && selectSandboxBackend("bubblewrap").backend !== undefined;
const hasSeatbelt =
  process.platform === "darwin" && selectSandboxBackend("macos").backend !== undefined;
const hasGo = Bun.which("go") !== null;
/** A real backend this host can run a gate under, when this suite itself is not nested. */
const gateSandbox =
  process.env.AI_FACTORY_SANDBOX === "wrapped"
    ? undefined
    : hasSeatbelt
      ? "macos"
      : hasBwrap
        ? "bubblewrap"
        : undefined;

describe("runGates (single repo, override commands)", () => {
  let fx: Fixture;
  let base: string;
  beforeEach(async () => {
    fx = await createSingleRepoFixture();
    base = await gitOut(fx.root, "rev-parse", "HEAD");
    // The agent's uncommitted work.
    writeFileSync(
      join(fx.root, "src/sum.ts"),
      "export const sum = (a: number, b: number) => a + b;\n",
    );
  });
  afterEach(() => fx.cleanup());

  const run = (overrides: Record<string, string>, security?: Record<string, unknown>) => {
    const config = singleConfig(overrides, security);
    const repo = config.repos[0];
    if (repo === undefined) throw new Error("no repo");
    return runGates({
      root: fx.root,
      config,
      repo,
      worktree: fx.root,
      mode: "task",
      base,
    });
  };

  test("passes, fails with compacted output, and skips tests after a failure", async () => {
    const ok = await run({
      format: "true",
      lint: "true",
      types: "true",
      testAffected: "echo testing {files}",
    });
    expect(ok.passed).toBe(true);
    expect(ok.changed).toEqual(["src/sum.ts"]);
    expect(ok.results.map((r) => `${r.type}:${r.status}`)).toEqual([
      "format:pass",
      "lint:pass",
      "types:pass",
      "testAffected:pass",
    ]);

    const bad = await run({
      format: "true",
      lint: "printf 'src/sum.ts:1:7 error  prefer function declaration\\n' >&2; exit 1",
      types: "true",
      testAffected: "true",
    });
    expect(bad.passed).toBe(false);
    const lint = bad.results.find((r) => r.type === "lint");
    expect(lint?.status).toBe("fail");
    expect(lint?.output).toBe("src/sum.ts:1:7 error  prefer function declaration");
    expect(bad.results.find((r) => r.type === "testAffected")?.status).toBe("skipped");
  });

  test("gate output is redacted before it reaches prompts and reports (audit S16)", async () => {
    const report = await run({
      format: "true",
      lint: "echo 'push to https://ci:hunter2secret@git.example.com failed' >&2; echo ghp_abcdefghijklmnopqrstuvwxyz0123456789 >&2; exit 1",
      types: "true",
      testAffected: "true",
    });
    const lint = report.results.find((r) => r.type === "lint")?.output ?? "";
    expect(lint).toContain("[REDACTED:credentials]");
    expect(lint).toContain("[REDACTED:github-token]");
    expect(lint).not.toContain("hunter2secret");
  });

  test("a gate that modifies files fails as not check-only and is undone", async () => {
    const agentWork = readFileSync(join(fx.root, "src/sum.ts"), "utf8");
    const report = await run({
      format: "echo '// reformatted' >> src/sum.ts; echo junk > new.txt; echo x >> src/sum.test.ts",
      lint: "true",
      types: "true",
      testAffected: "true",
    });
    const format = report.results.find((r) => r.type === "format");
    expect(format?.status).toBe("not-check-only");
    expect(format?.modified).toEqual(["new.txt", "src/sum.test.ts", "src/sum.ts"]);
    expect(format?.output).toContain("gate is not check-only");
    // The agent's work is back exactly; the clean file and the new file are restored too.
    expect(readFileSync(join(fx.root, "src/sum.ts"), "utf8")).toBe(agentWork);
    expect(existsSync(join(fx.root, "new.txt"))).toBe(false);
    expect(await gitOut(fx.root, "status", "--porcelain")).toBe("M src/sum.ts");
  });

  test("a gate that only refreshes a lockfile passes and keeps it", async () => {
    const report = await run({
      format: "mkdir -p src-tauri && printf 'lock\\n' > src-tauri/Cargo.lock",
      lint: "true",
      types: "true",
      testAffected: "true",
    });
    const format = report.results.find((r) => r.type === "format");
    expect(report.passed).toBe(true);
    expect(format?.status).toBe("pass");
    expect(format?.regenerated).toEqual(["src-tauri/Cargo.lock"]);
    expect(format?.output).toContain("stale lockfile regenerated: src-tauri/Cargo.lock");
    expect(readFileSync(join(fx.root, "src-tauri/Cargo.lock"), "utf8")).toBe("lock\n");
  });

  test("a gate that edits code too is not check-only; the lockfile still stays", async () => {
    const agentWork = readFileSync(join(fx.root, "src/sum.ts"), "utf8");
    const report = await run({
      format: "printf 'lock\\n' > Cargo.lock; echo '// reformatted' >> src/sum.ts",
      lint: "true",
      types: "true",
      testAffected: "true",
    });
    const format = report.results.find((r) => r.type === "format");
    expect(format?.status).toBe("not-check-only");
    expect(format?.modified).toEqual(["src/sum.ts"]);
    expect(format?.regenerated).toEqual(["Cargo.lock"]);
    expect(format?.output).toContain("stale lockfile regenerated: Cargo.lock");
    expect(readFileSync(join(fx.root, "Cargo.lock"), "utf8")).toBe("lock\n");
    expect(readFileSync(join(fx.root, "src/sum.ts"), "utf8")).toBe(agentWork);
  });

  test("a failing gate keeps the regenerated lockfile and reports the failure", async () => {
    const report = await run({
      format: "printf 'lock\\n' > Cargo.lock; echo 'type error' >&2; exit 1",
      lint: "true",
      types: "true",
      testAffected: "true",
    });
    const format = report.results.find((r) => r.type === "format");
    expect(format?.status).toBe("fail");
    expect(format?.output).toContain("type error");
    expect(format?.output).toContain("stale lockfile regenerated: Cargo.lock");
    expect(format?.regenerated).toEqual(["Cargo.lock"]);
    expect(readFileSync(join(fx.root, "Cargo.lock"), "utf8")).toBe("lock\n");
  });

  test("full mode restores a stale lockfile so the checkout stays clean", async () => {
    const config = singleConfig({
      format: "printf 'lock\\n' > Cargo.lock",
      lint: "skip",
      types: "skip",
      test: "skip",
      testAffected: "skip",
    });
    const repo = config.repos[0];
    if (repo === undefined) throw new Error("no repo");
    const report = await runGates({
      root: fx.root,
      config,
      repo,
      worktree: fx.root,
      mode: "full",
      base,
    });
    const format = report.results.find((r) => r.type === "format");
    expect(format?.status).toBe("not-check-only");
    expect(format?.modified).toEqual(["Cargo.lock"]);
    expect(format?.output).toContain(
      "stale lockfile: Cargo.lock (restored; regenerate and commit it with the manifest)",
    );
    expect(existsSync(join(fx.root, "Cargo.lock"))).toBe(false);
  });

  test("gates run without credentials, with pushes blocked, and (macOS) sandboxed", async () => {
    process.env.ANTHROPIC_API_KEY = "sk-test";
    const saved = process.env.AI_FACTORY_SANDBOX;
    // A gate that wrapped this suite passes the marker down: keep it, since macOS cannot nest
    // sandbox-exec. Otherwise force the profile this test asserts.
    const inherited = saved === "wrapped";
    const profile = process.platform === "darwin" && !inherited;
    if (profile) process.env.AI_FACTORY_SANDBOX = "seatbelt";
    mkdirSync(join(fx.root, ".factory"), { recursive: true });
    try {
      const report = await run({
        format: `test "$LOOMWRIGHT_AGENT" = 1 && test "$AI_FACTORY_AGENT" = 1 && test -z "$ANTHROPIC_API_KEY"`,
        lint: "git config --get-regexp '^url\\.loomwright-push-blocked' >/dev/null",
        types: profile
          ? "! touch .factory/gate-was-here"
          : inherited
            ? 'test "$AI_FACTORY_SANDBOX" = off'
            : "true",
        testAffected: "true",
      });
      expect(report.results.map((r) => [r.type, r.status])).toEqual([
        ["format", "pass"],
        ["lint", "pass"],
        ["types", "pass"],
        ["testAffected", "pass"],
      ]);
      expect(existsSync(join(fx.root, ".factory/gate-was-here"))).toBe(false);
    } finally {
      delete process.env.ANTHROPIC_API_KEY;
      if (saved === undefined) delete process.env.AI_FACTORY_SANDBOX;
      else process.env.AI_FACTORY_SANDBOX = saved;
    }
  });

  test.skipIf(process.platform !== "darwin")(
    "a gate that is already inside a profile is not wrapped again",
    async () => {
      const saved = process.env.AI_FACTORY_SANDBOX;
      // Inside a wrapped gate the outer profile is the only one this run may use.
      const inherited = saved === "wrapped";
      try {
        process.env.AI_FACTORY_SANDBOX = "wrapped";
        const unwrapped = await run({
          format: 'test "$AI_FACTORY_SANDBOX" = off',
          lint: "skip",
          types: "skip",
          test: "skip",
          testAffected: "skip",
        });
        expect(unwrapped.results.find((r) => r.type === "format")?.status).toBe("pass");

        if (!inherited) {
          process.env.AI_FACTORY_SANDBOX = "seatbelt";
          const wrapped = await run({
            format: 'test "$AI_FACTORY_SANDBOX" = wrapped',
            lint: "skip",
            types: "skip",
            test: "skip",
            testAffected: "skip",
          });
          expect(wrapped.results.find((r) => r.type === "format")?.status).toBe("pass");
        }
      } finally {
        if (saved === undefined) delete process.env.AI_FACTORY_SANDBOX;
        else process.env.AI_FACTORY_SANDBOX = saved;
      }
    },
  );

  // scenario: failed sandboxed gates gain the hint
  test.skipIf(gateSandbox === undefined)(
    "scenario: failed sandboxed gates gain the hint",
    async () => {
      const saved = process.env.AI_FACTORY_SANDBOX;
      try {
        process.env.AI_FACTORY_SANDBOX = "seatbelt";
        const report = await run(
          {
            format: "printf 'touch: Operation not permitted\\n' >&2; exit 1",
            lint: "skip",
            types: "skip",
            test: "skip",
            testAffected: "skip",
          },
          { sandbox: gateSandbox },
        );
        const format = report.results.find((r) => r.type === "format");
        expect(format?.status).toBe("fail");
        expect(format?.output).toContain("Operation not permitted");
        expect(format?.output).toContain("docs/guide/troubleshooting.md");
        expect(format?.output).toContain("ADR-0065");
      } finally {
        if (saved === undefined) delete process.env.AI_FACTORY_SANDBOX;
        else process.env.AI_FACTORY_SANDBOX = saved;
      }
    },
  );

  // scenario: failed sandboxed gates gain the hint
  test("scenario: failed sandboxed gates gain the hint only when sandboxed", async () => {
    const saved = process.env.AI_FACTORY_SANDBOX;
    try {
      for (const marker of ["off", "wrapped"] as const) {
        process.env.AI_FACTORY_SANDBOX = marker;
        const report = await run(
          {
            format: "printf 'touch: Operation not permitted\\n' >&2; exit 1",
            lint: "skip",
            types: "skip",
            test: "skip",
            testAffected: "skip",
          },
          { sandbox: gateSandbox ?? "auto" },
        );
        const format = report.results.find((r) => r.type === "format");
        expect(format?.status, marker).toBe("fail");
        expect(format?.output).toContain("Operation not permitted");
        expect(format?.output).not.toContain("docs/guide/troubleshooting.md");
        expect(format?.output).not.toContain("ADR-0065");
      }
    } finally {
      if (saved === undefined) delete process.env.AI_FACTORY_SANDBOX;
      else process.env.AI_FACTORY_SANDBOX = saved;
    }
  });

  // scenario: failed sandboxed gates gain the hint
  test.skipIf(gateSandbox === undefined)(
    "scenario: failed sandboxed gates gain the hint only for denials",
    async () => {
      const saved = process.env.AI_FACTORY_SANDBOX;
      try {
        process.env.AI_FACTORY_SANDBOX = "seatbelt";
        const report = await run(
          {
            format: "printf 'type error\\n' >&2; exit 1",
            lint: "skip",
            types: "skip",
            test: "skip",
            testAffected: "skip",
          },
          { sandbox: gateSandbox },
        );
        const format = report.results.find((r) => r.type === "format");
        expect(format?.status).toBe("fail");
        expect(format?.output).toContain("type error");
        expect(format?.output).not.toContain("docs/guide/troubleshooting.md");
        expect(format?.output).not.toContain("ADR-0065");
      } finally {
        if (saved === undefined) delete process.env.AI_FACTORY_SANDBOX;
        else process.env.AI_FACTORY_SANDBOX = saved;
      }
    },
  );

  // scenario: a gate that is already inside a profile is not wrapped again
  test("scenario: a gate that is already inside a profile is not wrapped again under every backend", async () => {
    const saved = process.env.AI_FACTORY_SANDBOX;
    try {
      process.env.AI_FACTORY_SANDBOX = "wrapped";
      for (const sandbox of ["auto", "macos", "bubblewrap", "docker", "podman"]) {
        const report = await run(
          {
            format:
              'test "$AI_FACTORY_SANDBOX" = off && test "$AI_FACTORY_SANDBOX_NETWORK" = deny && test "$AI_FACTORY_SANDBOX_IMAGE" = custom/image:1',
            lint: "skip",
            types: "skip",
            test: "skip",
            testAffected: "skip",
          },
          { sandbox, network: "deny", container: { image: "custom/image:1" } },
        );
        expect(report.results.find((r) => r.type === "format")?.status, sandbox).toBe("pass");
      }
    } finally {
      if (saved === undefined) delete process.env.AI_FACTORY_SANDBOX;
      else process.env.AI_FACTORY_SANDBOX = saved;
    }
  });

  // scenario: gates and bench accept scripts are wrapped by the selected backend
  test.skipIf(!hasBwrap)(
    "scenario: gates and bench accept scripts are wrapped by the selected backend (bubblewrap)",
    async () => {
      const saved = process.env.AI_FACTORY_SANDBOX;
      mkdirSync(join(fx.root, ".factory"), { recursive: true });
      try {
        process.env.AI_FACTORY_SANDBOX = "bubblewrap";
        const report = await run(
          {
            format:
              'test "$AI_FACTORY_SANDBOX" = wrapped && test "$AI_FACTORY_SANDBOX_NETWORK" = allow && ! touch .factory/gate-was-here',
            lint: "skip",
            types: "skip",
            test: "skip",
            testAffected: "skip",
          },
          { sandbox: "bubblewrap", network: "allow" },
        );
        expect(report.results.find((r) => r.type === "format")?.status).toBe("pass");
        expect(existsSync(join(fx.root, ".factory/gate-was-here"))).toBe(false);
      } finally {
        if (saved === undefined) delete process.env.AI_FACTORY_SANDBOX;
        else process.env.AI_FACTORY_SANDBOX = saved;
      }
    },
  );

  test("a gate that commits is undone too", async () => {
    const head = await gitOut(fx.root, "rev-parse", "HEAD");
    const report = await run({
      format: "git commit -qam sneaky",
      lint: "true",
      types: "true",
      testAffected: "true",
    });
    // Sandboxed (macOS) the commit cannot even be written; elsewhere it is undone.
    expect(["not-check-only", "fail"]).toContain(
      report.results.find((r) => r.type === "format")?.status ?? "",
    );
    expect(await gitOut(fx.root, "rev-parse", "HEAD")).toBe(head);
    expect(await gitOut(fx.root, "status", "--porcelain")).toBe("M src/sum.ts");
  });

  test("timeouts fail the gate", async () => {
    const report = await runGates({
      root: fx.root,
      config: singleConfig({
        format: "sleep 5",
        lint: "skip",
        types: "skip",
        testAffected: "skip",
      }),
      repo:
        singleConfig({}).repos[0] ??
        (() => {
          throw new Error("no repo");
        })(),
      worktree: fx.root,
      mode: "task",
      base,
      timeoutMs: 200,
    });
    expect(report.results.map((r) => r.status)).toEqual([
      "timeout",
      "skipped",
      "skipped",
      "skipped",
    ]);
  });
});

describe("ai-factory gate (submodules)", () => {
  let fx: Fixture;
  beforeEach(async () => {
    fx = await createInitialisedSubmoduleFixture(["init"]);
  });
  afterEach(() => fx.cleanup());

  async function setOverrides(repo: string, overrides: Record<string, string>): Promise<void> {
    const file = join(fx.root, "factory.config.jsonc");
    const text = readFileSync(file, "utf8").replace(
      /"overrides": \{[^\n]*\}/,
      `"overrides": ${JSON.stringify({ [repo]: overrides })}`,
    );
    writeFileSync(file, text);
  }

  test("requires the change branch", async () => {
    const run = await cli(fx.root, "gate", "add-x", "--repo", "backend");
    expect(run.code).toBe(ExitCode.Precondition);
    expect(run.err).toContain("not change/add-x");
  });

  test("gates a task worktree against change/<id>, JSON output and exit codes", async () => {
    await setOverrides("backend", {
      format: "true",
      lint: "true",
      types: "true",
      testAffected: "test -f {files}",
    });
    const backend = join(fx.root, "repos/backend");
    await fixtureGit(backend, "switch", "-q", "-c", "change/add-x");
    const wt = join(fx.root, ".factory/worktrees/add-x/backend/1.1");
    await fixtureGit(
      backend,
      "worktree",
      "add",
      "-q",
      "-b",
      "change/add-x--1.1",
      wt,
      "change/add-x",
    );
    writeFileSync(join(wt, "x.go"), "package main\n");

    const run = await cli(fx.root, "gate", "add-x", "--task", "1.1", "--json");
    expect(run.code).toBe(ExitCode.Ok);
    const json = JSON.parse(run.out) as {
      passed: boolean;
      reports: { repo: string; mode: string; changed: string[] }[];
    };
    expect(json.passed).toBe(true);
    expect(json.reports[0]).toMatchObject({ repo: "backend", mode: "task", changed: ["x.go"] });

    await setOverrides("backend", {
      format: "true",
      lint: "exit 3",
      types: "true",
      testAffected: "true",
    });
    const failed = await cli(fx.root, "gate", "add-x", "--task", "1.1");
    expect(failed.code).toBe(ExitCode.GateFailed);
    expect(failed.out).toContain("✗ lint exit 3");
  });

  test.skipIf(!hasGo)(
    "real Go gates on the backend: full suite, then a formatting failure",
    async () => {
      await setOverrides("backend", { lint: "skip" });
      const backend = join(fx.root, "repos/backend");
      await fixtureGit(backend, "switch", "-q", "-c", "change/go");

      const full = await cli(fx.root, "gate", "go", "--repo", "backend", "--full");
      expect(full.out).toContain("✓ format");
      expect(full.out).toContain("✓ types go vet ./...");
      expect(full.out).toContain("✓ test go test -race ./...");
      expect(full.code).toBe(ExitCode.Ok);

      writeFileSync(join(backend, "bad.go"), "package main\nfunc   bad( ) {}\n");
      const task = await cli(fx.root, "gate", "go", "--repo", "backend", "--json");
      const report = (
        JSON.parse(task.out) as {
          reports: { results: { type: string; status: string; output: string }[] }[];
        }
      ).reports[0];
      expect(report?.results.find((r) => r.type === "format")).toMatchObject({ status: "fail" });
      expect(report?.results.find((r) => r.type === "format")?.output).toContain("bad.go");
      expect(task.code).toBe(ExitCode.GateFailed);
      // The shared Go caches live under .factory/cache.
      expect(existsSync(join(fx.root, ".factory/cache/go/build"))).toBe(true);
    },
    120_000,
  );

  test.skipIf(!hasGo)(
    "worktree installs run from the lockfile with shared caches",
    async () => {
      const backend = join(fx.root, "repos/backend");
      const repo = {
        name: "backend",
        path: "repos/backend",
        role: "code" as const,
        languages: ["go" as const],
      };
      expect(await installDeps(fx.root, backend, repo)).toEqual([
        { dir: ".", status: "skipped", detail: "no lockfile for Go (go.sum)", durationMs: 0 },
      ]);
      writeFileSync(join(backend, "go.sum"), "");
      const [step] = await installDeps(fx.root, backend, repo);
      expect(step).toMatchObject({ dir: ".", command: "go mod download", status: "ok" });
      expect(existsSync(join(fx.root, ".factory/cache/go/mod"))).toBe(true);
    },
    120_000,
  );
});

interface GateRunResult {
  readonly type: string;
  readonly cwd: string;
  readonly status: string;
  readonly output: string;
  readonly exitCode?: number | null;
}

interface GateRunReport {
  readonly results: readonly GateRunResult[];
}

interface GateRunOutput {
  readonly reports: readonly GateRunReport[];
}

describe("Go full-mode format gate (single layout)", () => {
  let fx: Fixture;
  beforeEach(async () => {
    fx = await createSingleRepoFixture();
    writeFileSync(join(fx.root, ".gitignore"), ".factory/\n");
    writeFileSync(join(fx.root, "go.mod"), "module example.com/app\n\ngo 1.23\n");
    writeFileSync(join(fx.root, "main.go"), "package main\n\nfunc main() {}\n");
    writeFileSync(
      join(fx.root, "factory.config.jsonc"),
      JSON.stringify({
        schemaVersion: 4,
        layout: "single",
        repos: [{ name: "app", path: ".", languages: ["go"], defaultBranch: "main" }],
        models: {
          orchestrator: M,
          architect: M,
          reviewer: M,
          implementer: M,
          tester: M,
          explorer: M,
        },
        gates: { overrides: { app: { lint: "skip", types: "skip", test: "skip" } } },
      }),
    );
    await fixtureGit(fx.root, "switch", "-q", "-c", "change/go");
  });
  afterEach(() => fx.cleanup());

  function plant(rel: string, content: string): void {
    const abs = join(fx.root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }

  async function fullGate(): Promise<{ code: number; report: GateRunReport }> {
    const run = await cli(fx.root, "gate", "go", "--repo", "app", "--full", "--json");
    const parsed = JSON.parse(run.out) as GateRunOutput;
    const report = parsed.reports[0];
    if (report === undefined) throw new Error(`gate printed no report: ${run.out}${run.err}`);
    return { code: run.code, report };
  }

  function formatAt(report: GateRunReport, cwd = "."): GateRunResult {
    const result = report.results.find((r) => r.type === "format" && r.cwd === cwd);
    if (result === undefined) {
      throw new Error(`no format gate at ${cwd}: ${JSON.stringify(report.results)}`);
    }
    return result;
  }

  test.skipIf(!hasGo)(
    "Scenario: Unformatted downloaded module is ignored",
    async () => {
      plant(
        ".factory/cache/go/mod/github.com/example/dep/dep.go",
        "package dep\nfunc   dep( ) {}\n",
      );
      const { code, report } = await fullGate();
      const format = formatAt(report);
      expect(code).toBe(ExitCode.Ok);
      expect(format.status).toBe("pass");
      expect(format.output).not.toContain("needs gofmt:");
    },
    60_000,
  );

  test.skipIf(!hasGo)(
    "Scenario: testdata and dot directories are ignored",
    async () => {
      plant("testdata/legacy.go", "package legacy\nfunc   legacy( ) {}\n");
      plant(".hidden/dep.go", "package dep\nfunc   dep( ) {}\n");
      const { code, report } = await fullGate();
      const format = formatAt(report);
      expect(code).toBe(ExitCode.Ok);
      expect(format.status).toBe("pass");
      expect(format.output).not.toContain("needs gofmt:");
    },
    60_000,
  );

  test.skipIf(!hasGo)(
    "Scenario: Each Go module target checks its own packages",
    async () => {
      plant("tools/go.mod", "module example.com/tools\n\ngo 1.23\n");
      plant("tools/gen.go", "package main\nfunc   gen( ) {}\n");
      const { code, report } = await fullGate();
      const rootFormat = formatAt(report, ".");
      const toolsFormat = formatAt(report, "tools");
      expect(code).toBe(ExitCode.GateFailed);
      expect(rootFormat.status).toBe("pass");
      expect(rootFormat.output).not.toContain("needs gofmt:");
      expect(toolsFormat.status).toBe("fail");
      expect(toolsFormat.output).toContain("needs gofmt:");
      expect(toolsFormat.output).toContain("tools/gen.go");
    },
    60_000,
  );

  test.skipIf(!hasGo)(
    "Scenario: Unformatted repository file fails with needs gofmt",
    async () => {
      plant("main.go", "package main\nfunc   main( ) {}\n");
      plant(
        ".factory/cache/go/mod/github.com/example/dep/dep.go",
        "package dep\nfunc   dep( ) {}\n",
      );
      const { code, report } = await fullGate();
      const format = formatAt(report);
      expect(code).toBe(ExitCode.GateFailed);
      expect(format.status).toBe("fail");
      expect(format.output).toContain("needs gofmt:");
      expect(format.output).toContain("main.go");
      expect(format.output).not.toContain(".factory/cache/go/mod");
    },
    60_000,
  );

  test.skipIf(!hasGo)(
    "Go full-mode format gate checks package test files",
    async () => {
      plant("main_test.go", "package main\nfunc   helper( ) {}\n");
      const { code, report } = await fullGate();
      const format = formatAt(report);
      expect(code).toBe(ExitCode.GateFailed);
      expect(format.status).toBe("fail");
      expect(format.output).toContain("needs gofmt:");
      expect(format.output).toContain("main_test.go");
    },
    60_000,
  );

  test.skipIf(!hasGo)(
    "Scenario: go list failure fails the gate",
    async () => {
      plant("go.mod", "this is not a go.mod\n");
      const { code, report } = await fullGate();
      const format = formatAt(report);
      expect(code).toBe(ExitCode.GateFailed);
      expect(format.status).toBe("fail");
      expect(format.exitCode).not.toBe(0);
    },
    60_000,
  );

  test.skipIf(!hasGo)(
    "Go format gate passes when the workspace path contains spaces",
    async () => {
      const spaced = join(fx.base, "My Projects", "app");
      mkdirSync(dirname(spaced), { recursive: true });
      cpSync(fx.root, spaced, { recursive: true });
      const run = await cli(spaced, "gate", "go", "--repo", "app", "--full", "--json");
      const parsed = JSON.parse(run.out) as GateRunOutput;
      const report = parsed.reports[0];
      if (report === undefined) throw new Error(`gate printed no report: ${run.out}${run.err}`);
      const format = formatAt(report);
      expect(run.code).toBe(ExitCode.Ok);
      expect(format.status).toBe("pass");
      expect(format.output).not.toContain("needs gofmt:");
    },
    60_000,
  );

  test.skipIf(!hasGo)(
    "Scenario: Downloaded modules remain under the workspace cache",
    async () => {
      plant("go.sum", "");
      const repo = { name: "app", path: ".", role: "code" as const, languages: ["go" as const] };
      const [step] = await installDeps(fx.root, fx.root, repo);
      expect(step).toMatchObject({ dir: ".", command: "go mod download", status: "ok" });
      expect(existsSync(join(fx.root, ".factory/cache/go/mod"))).toBe(true);
      const env = cacheEnv(fx.root, "app");
      expect(env.GOMODCACHE).toBe(join(fx.root, ".factory/cache/go/mod"));
      expect(env.GOCACHE).toBe(join(fx.root, ".factory/cache/go/build"));
      plant(
        ".factory/cache/go/mod/github.com/example/dep/dep.go",
        "package dep\nfunc   dep( ) {}\n",
      );
      const { code, report } = await fullGate();
      const format = formatAt(report);
      expect(code).toBe(ExitCode.Ok);
      expect(format.status).toBe("pass");
      expect(format.output).not.toContain("needs gofmt:");
    },
    60_000,
  );
});
