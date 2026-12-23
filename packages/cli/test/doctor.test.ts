import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { DoctorReport } from "@loomwright/core/doctor/doctor";
import { gateExecutables } from "@loomwright/core/doctor/doctor";
import { ExitCode } from "@loomwright/core/exit-codes";
import { readLock } from "@loomwright/core/lock/lock";
import { detectSandboxAvailability, selectSandboxBackend } from "@loomwright/core/policy/sandbox";
import { claimActive } from "@loomwright/core/state/active";
import {
  createInitialisedSingleRepoFixture,
  createInitialisedSubmoduleFixture,
  createSingleRepoFixture,
  createSubmoduleFixture,
  type Fixture,
  fixtureGit,
} from "../../../test/fixtures/workspaces.ts";
import { cli, gitOut } from "../../../test/helpers.ts";
import { runCli } from "../src/main.ts";

const AUTO_SANDBOX = selectSandboxBackend(
  "auto",
  process.platform,
  detectSandboxAvailability(process.platform, process.env, existsSync),
).backend;

describe("gateExecutables", () => {
  test("finds the programs a gate command runs, not builtins, keywords or variables", () => {
    expect(gateExecutables("npm run --silent lint")).toEqual(["npm"]);
    expect(
      gateExecutables('out="$(gofmt -l .)"; [ -z "$out" ] || { echo "needs gofmt:"; exit 1; }'),
    ).toEqual(["gofmt"]);
    expect(
      gateExecutables(
        'for c in charts/app; do helm template "$c" | kubeconform -strict || exit 1; done',
      ),
    ).toEqual(["helm", "kubeconform"]);
    expect(gateExecutables("FOO=1 ./bin/check && true")).toEqual(["./bin/check"]);
    expect(gateExecutables("echo 'unterminated")).toEqual([]);
  });

  test("Loop with continue: reserved words and special builtins are not executables", () => {
    expect(gateExecutables("for f in a b; do test -f $f || continue; done")).toEqual([]);
    expect(gateExecutables("case $x in a) echo;; esac")).toEqual([]);
    expect(gateExecutables('. ./env.sh && eval "$X"')).toEqual([]);
    expect(gateExecutables("while read l; do shift; done")).toEqual([]);
    expect(gateExecutables("if true; then :; elif false; then mytool; fi")).toEqual(["mytool"]);
  });

  test("Real missing tool still reported inside shell keywords", () => {
    expect(gateExecutables("if true; then not-a-real-linter-xyz; fi")).toEqual([
      "not-a-real-linter-xyz",
    ]);
  });
});

describe("doctor", () => {
  let fx: Fixture;
  afterEach(() => fx.cleanup());

  const passAll = {
    format: "true",
    lint: "true",
    types: "true",
    test: "true",
    testAffected: "true",
  };
  async function installed(
    make: () => Promise<Fixture>,
    overrides: Record<string, unknown>,
  ): Promise<string> {
    // The initialised variants replace create-then-init; the config edit below runs after init as before.
    fx = await (make === createSubmoduleFixture
      ? createInitialisedSubmoduleFixture(["init", "--no-graph"])
      : createInitialisedSingleRepoFixture(["init", "--no-graph"]));
    const file = join(fx.root, "factory.config.jsonc");
    writeFileSync(
      file,
      readFileSync(file, "utf8").replace(
        '"overrides": {}',
        `"overrides": ${JSON.stringify(overrides)}`,
      ),
    );
    await fixtureGit(fx.root, "commit", "-q", "-am", "chore: gate overrides");
    return fx.root;
  }
  async function report(root: string): Promise<DoctorReport> {
    const res = await cli(root, "doctor", "--json");
    return JSON.parse(res.out) as DoctorReport;
  }
  const find = (r: DoctorReport, name: string) => r.checks.find((c) => c.name === name);

  async function enableMcpRoles(root: string): Promise<void> {
    const file = join(root, "factory.config.jsonc");
    writeFileSync(
      file,
      readFileSync(file, "utf8").replace(
        '"mcp": { "roles": {} }',
        '"mcp": { "roles": { "implementer": ["mantine_*"] } }',
      ),
    );
    await fixtureGit(root, "commit", "-q", "-am", "chore: mcp roles");
  }

  async function setSandbox(root: string, setting: string): Promise<void> {
    const file = join(root, "factory.config.jsonc");
    writeFileSync(
      file,
      readFileSync(file, "utf8").replace(
        /"sandbox": "[^"]*"/,
        `"sandbox": ${JSON.stringify(setting)}`,
      ),
    );
    await fixtureGit(root, "commit", "-q", "-am", `chore: sandbox ${setting}`);
  }

  /** Point the opencode tool at a stub for `version`, answering `--version` and `models`. */
  async function asOpencode(version: string, run: () => Promise<void>): Promise<void> {
    const script = join(fx.base, `opencode-${version}`);
    writeFileSync(
      script,
      `#!/bin/sh
case "$1" in
  models) printf '%s\\n' anthropic/claude-haiku-5-5 anthropic/claude-opus-5-5 anthropic/claude-sonnet-5-5 ;;
  *) echo "opencode v${version}" ;;
esac
`,
    );
    chmodSync(script, 0o755);
    const saved = process.env.AI_FACTORY_OPENCODE_BIN;
    process.env.AI_FACTORY_OPENCODE_BIN = script;
    try {
      await run();
    } finally {
      if (saved === undefined) delete process.env.AI_FACTORY_OPENCODE_BIN;
      else process.env.AI_FACTORY_OPENCODE_BIN = saved;
    }
  }

  /** Point the openspec tool at a stub for `version`; doctor only asks it for `--version`. */
  async function asOpenspec(version: string, run: () => Promise<void>): Promise<void> {
    const script = join(fx.base, `openspec-${version}`);
    writeFileSync(script, `#!/bin/sh\necho "openspec ${version}"\n`);
    chmodSync(script, 0o755);
    const saved = process.env.AI_FACTORY_OPENSPEC_BIN;
    process.env.AI_FACTORY_OPENSPEC_BIN = script;
    try {
      await run();
    } finally {
      if (saved === undefined) delete process.env.AI_FACTORY_OPENSPEC_BIN;
      else process.env.AI_FACTORY_OPENSPEC_BIN = saved;
    }
  }

  /**
   * Point opencode at a stub that exports one anthropic credential and fails `auth import`
   * without reading stdin.
   */
  async function asOpencodeFailingImport(run: () => Promise<void>): Promise<void> {
    const credential = join(fx.base, "credentials.json");
    writeFileSync(
      credential,
      JSON.stringify([
        {
          id: "cred-1",
          integrationID: "anthropic",
          label: "anthropic",
          active: true,
          value: { type: "key", key: "sk-ant-test" },
        },
      ]),
    );
    const script = join(fx.base, "opencode-failing-import");
    writeFileSync(
      script,
      `#!/bin/sh
case "$1" in
  auth)
    case "$2" in
      export) cat '${credential}' ;;
      import) exit 2 ;;
    esac
    ;;
  models) printf '%s\\n' anthropic/claude-haiku-5-5 anthropic/claude-opus-5-5 anthropic/claude-sonnet-5-5 ;;
  *) echo "opencode v2.2.0" ;;
esac
`,
    );
    chmodSync(script, 0o755);
    const saved = process.env.AI_FACTORY_OPENCODE_BIN;
    process.env.AI_FACTORY_OPENCODE_BIN = script;
    try {
      await run();
    } finally {
      if (saved === undefined) delete process.env.AI_FACTORY_OPENCODE_BIN;
      else process.env.AI_FACTORY_OPENCODE_BIN = saved;
    }
  }

  test("reports an import that exits before reading stdin as a warning", async () => {
    const root = await installed(createSingleRepoFixture, { app: passAll });
    await asOpencodeFailingImport(async () => {
      const res = await cli(root, "doctor", "--json");
      expect(res.code).toBe(ExitCode.Ok);
      const json = JSON.parse(res.out) as DoctorReport;
      const check = find(json, "import");
      expect(check).toMatchObject({ status: "warn" });
      expect(check?.detail).toContain("could not import");
      expect(res.err).not.toContain("EPIPE");
      expect(find(json, "stored")).toMatchObject({
        status: "ok",
        detail: "1 credential(s) for anthropic",
      });
      expect(find(json, "reviewer")).toMatchObject({
        status: "ok",
        detail: "anthropic/claude-opus-5-5",
      });
    });
  });

  test("reports the import warning when models listing also fails", async () => {
    const root = await installed(createSingleRepoFixture, { app: passAll });
    const credential = join(fx.base, "credentials.json");
    writeFileSync(
      credential,
      JSON.stringify([
        {
          id: "cred-1",
          integrationID: "anthropic",
          label: "anthropic",
          active: true,
          value: { type: "key", key: "sk-ant-test" },
        },
      ]),
    );
    const script = join(fx.base, "opencode-failing-import-and-models");
    writeFileSync(
      script,
      `#!/bin/sh
case "$1" in
  auth)
    case "$2" in
      export) cat '${credential}' ;;
      import) echo "import failed" >&2; exit 2 ;;
    esac
    ;;
  models) echo "models failed" >&2; exit 2 ;;
  *) echo "opencode v2.2.0" ;;
esac
`,
    );
    chmodSync(script, 0o755);
    const saved = process.env.AI_FACTORY_OPENCODE_BIN;
    process.env.AI_FACTORY_OPENCODE_BIN = script;
    try {
      const res = await cli(root, "doctor", "--json");
      expect(res.code).toBe(ExitCode.Ok);
      const json = JSON.parse(res.out) as DoctorReport;
      expect(find(json, "import")).toMatchObject({ status: "warn" });
      expect(find(json, "import")?.detail).toContain("could not import");
      expect(find(json, "models")).toMatchObject({ status: "warn" });
      expect(find(json, "models")?.detail).toContain("could not list opencode's models");
    } finally {
      if (saved === undefined) delete process.env.AI_FACTORY_OPENCODE_BIN;
      else process.env.AI_FACTORY_OPENCODE_BIN = saved;
    }
  });

  test("reports corrupt run files and a corrupt active lock (audit P15)", async () => {
    const root = await installed(createSingleRepoFixture, { app: passAll });
    mkdirSync(join(root, ".factory/runs"), { recursive: true });
    writeFileSync(join(root, ".factory/runs/broken.json"), "{not json");
    writeFileSync(join(root, ".factory/active.lock"), '{"changeId": 3}');
    const res = await cli(root, "doctor", "--json");
    expect(res.err).toBe("");
    const json = JSON.parse(res.out) as DoctorReport;
    expect(find(json, "active")).toMatchObject({ status: "fail" });
    expect(find(json, "active")?.detail).toContain(".factory/active.lock is corrupt");
    expect(find(json, "run broken")).toMatchObject({ status: "fail" });
  });

  test.skipIf(process.platform !== "darwin")(
    "doctor reports the configured setting, not the nesting state",
    async () => {
      const root = await installed(createSingleRepoFixture, { app: passAll });
      const saved = process.env.AI_FACTORY_SANDBOX;
      process.env.AI_FACTORY_SANDBOX = "wrapped";
      try {
        expect(find(await report(root), "sandbox")).toMatchObject({ status: "ok" });
      } finally {
        if (saved === undefined) delete process.env.AI_FACTORY_SANDBOX;
        else process.env.AI_FACTORY_SANDBOX = saved;
      }
    },
  );

  test.skipIf(AUTO_SANDBOX === undefined)(
    "scenario: doctor names the active backend and enforcement",
    async () => {
      const root = await installed(createSingleRepoFixture, { app: passAll });
      const json = await report(root);
      const sandbox = find(json, "sandbox");
      expect(sandbox).toMatchObject({ status: "ok", section: "security" });
      const expected = process.platform === "darwin" ? "macOS sandbox-exec" : "bubblewrap";
      expect(sandbox?.detail).toContain(expected);
      expect(sandbox?.detail).toContain("writes");
      expect(sandbox?.detail).toContain("credential");
      expect(sandbox?.detail).toMatch(/network/i);
    },
  );

  test("scenario: doctor warns without a backend", async () => {
    const root = await installed(createSingleRepoFixture, { app: passAll });
    await setSandbox(root, "off");
    const off = find(await report(root), "sandbox");
    expect(off).toMatchObject({ status: "warn", section: "security" });
    expect(off?.detail).toContain("off");
    expect(off?.detail).toContain("unsandboxed");
    expect(off?.fix).toContain("security.sandbox");
    expect(find(await report(root), "sandbox self-test")).toBeUndefined();

    const missing = process.platform === "darwin" ? "bubblewrap" : "macos";
    await setSandbox(root, missing);
    const warn = find(await report(root), "sandbox");
    expect(warn).toMatchObject({ status: "warn", section: "security" });
    expect(warn?.detail).toContain(missing);
    expect(warn?.fix).toBeDefined();
    expect(warn?.fix).not.toBe("");
    expect(find(await report(root), "sandbox self-test")).toBeUndefined();
  });

  test.skipIf(AUTO_SANDBOX === undefined)("scenario: nested self-test is skipped", async () => {
    const root = await installed(createSingleRepoFixture, { app: passAll });
    const saved = process.env.AI_FACTORY_SANDBOX;
    process.env.AI_FACTORY_SANDBOX = "wrapped";
    try {
      const json = await report(root);
      expect(find(json, "sandbox")).toMatchObject({ status: "ok" });
      const selfTest = find(json, "sandbox self-test");
      expect(selfTest).toMatchObject({ status: "warn", section: "security" });
      expect(selfTest?.detail).toContain("nesting prevents");
    } finally {
      if (saved === undefined) delete process.env.AI_FACTORY_SANDBOX;
      else process.env.AI_FACTORY_SANDBOX = saved;
    }
  });

  test("warns about proxy variables and checks the graphify env (audit C)", async () => {
    const root = await installed(createSingleRepoFixture, { app: passAll });
    process.env.HTTPS_PROXY = "http://proxy.example:3128";
    try {
      const json = await report(root);
      expect(find(json, "proxy")).toMatchObject({ status: "warn" });
      expect(find(json, "graphify env")).toMatchObject({ status: "ok" });
    } finally {
      delete process.env.HTTPS_PROXY;
    }
    expect(find(await report(root), "proxy")).toBeUndefined();
  });

  test("warns when tsc runs without strict (audit G8)", async () => {
    const root = await installed(createSingleRepoFixture, { app: passAll });
    writeFileSync(
      join(root, "tsconfig.json"),
      JSON.stringify({ compilerOptions: { noEmit: true } }),
    );
    await fixtureGit(root, "commit", "-q", "-am", "chore: loose tsconfig");
    const json = await report(root);
    expect(find(json, "app strict")).toMatchObject({ status: "warn" });
    writeFileSync(
      join(root, "tsconfig.json"),
      '{\n  // comments are fine\n  "compilerOptions": { "strict": true }\n}\n',
    );
    await fixtureGit(root, "commit", "-q", "-am", "chore: strict");
    expect(find(await report(root), "app strict")).toBeUndefined();
  });

  const writePackage = (root: string, scripts: Record<string, string>): void => {
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify(
        { name: "app", private: true, scripts, devDependencies: { typescript: "5.9.3" } },
        null,
        2,
      ),
    );
  };

  test("does not warn about a script replaced by an override", async () => {
    const root = await installed(createSingleRepoFixture, {
      app: { ...passAll, lint: "biome check ." },
    });
    writePackage(root, {
      lint: "biome check --fix .",
      typecheck: "tsc --noEmit",
      test: "bun test",
    });
    await fixtureGit(root, "commit", "-q", "-am", "chore: writing lint script");
    const json = await report(root);
    expect(find(json, "app lint script")).toBeUndefined();
    expect(json.gates.find((g) => g.repo === "app" && g.type === "lint")).toMatchObject({
      source: "override",
      command: "biome check .",
    });
  });

  test("still warns about a writing script without an override", async () => {
    const root = await installed(createSingleRepoFixture, {
      app: { format: "true", types: "true", test: "true", testAffected: "true" },
    });
    writePackage(root, {
      lint: "biome check --fix .",
      typecheck: "tsc --noEmit",
      test: "bun test",
    });
    await fixtureGit(root, "commit", "-q", "-am", "chore: writing lint script");
    const check = find(await report(root), "app lint script");
    expect(check).toMatchObject({ status: "warn" });
    expect(check?.detail).toContain("`lint`");
    expect(check?.detail).toContain("biome check --fix .");
    expect(check?.fix).toContain("gates.overrides.app.lint");
    expect(check?.fix).toContain("replaces the script lookup");
  });

  test("doctor reports an unreadable package.json instead of hiding the gate script", async () => {
    const root = await installed(createSingleRepoFixture, {
      app: { format: "true", types: "true", test: "true", testAffected: "true" },
    });
    writeFileSync(join(root, "package.json"), '{ "scripts": { ');
    await fixtureGit(root, "commit", "-q", "-am", "chore: broken package.json");
    const check = find(await report(root), "app lint script");
    expect(check).toMatchObject({ status: "warn" });
    expect(check?.detail).toContain("package.json");
  });

  test("does not warn about a skipped script", async () => {
    const root = await installed(createSingleRepoFixture, {
      app: { ...passAll, lint: "skip" },
    });
    writePackage(root, {
      lint: "biome check --fix .",
      typecheck: "tsc --noEmit",
      test: "bun test",
    });
    await fixtureGit(root, "commit", "-q", "-am", "chore: writing lint script");
    const json = await report(root);
    expect(find(json, "app lint script")).toBeUndefined();
    expect(json.gates.find((g) => g.repo === "app" && g.type === "lint")?.problem).toContain(
      "skip: gates.overrides.app.lint",
    );
  });

  test("scopes an override to its gate type", async () => {
    const root = await installed(createSingleRepoFixture, {
      app: { format: "skip", types: "true", test: "true", testAffected: "true" },
    });
    writePackage(root, {
      "format:check": "biome format --write .",
      lint: "biome check --fix .",
      typecheck: "tsc --noEmit",
      test: "bun test",
    });
    await fixtureGit(root, "commit", "-q", "-am", "chore: writing scripts");
    const json = await report(root);
    expect(find(json, "app format script")).toBeUndefined();
    expect(find(json, "app lint script")).toMatchObject({ status: "warn" });
  });

  test("doctor suggests the new command: a healthy install passes, with the resolved gate table", async () => {
    const root = await installed(createSingleRepoFixture, { app: passAll });
    const res = await cli(root, "doctor");
    expect(res.code).toBe(ExitCode.Ok);
    expect(res.out).toContain("✓ AI repo pre-push hook: installed");
    expect(res.out).toContain("✓ reviewer: anthropic/claude-opus-5-5");
    expect(res.out).toContain("! graph: not built yet");
    expect(res.out).toMatch(/app format\s+true {2}\(override\)/);
    expect(res.out).toContain("0 problem(s)");

    const json = await report(root);
    expect(json.gates.map((g) => g.type)).toEqual(["format", "lint", "types", "test"]);
    expect(json.checks.filter((c) => c.status === "fail")).toEqual([]);
    // The graph was skipped, so the fix hint points at the new command.
    expect(find(json, "graph")).toMatchObject({ status: "warn", fix: "loomwright graph" });
    expect(find(json, "stored")?.detail).toContain("using environment variables only");
  });

  test("reports committed records and warns when the directory is gitignored", async () => {
    const root = await installed(createSingleRepoFixture, { app: passAll });
    expect(find(await report(root), "records")?.detail).toContain("local");

    const file = join(root, "factory.config.jsonc");
    writeFileSync(file, readFileSync(file, "utf8").replace('"mode": "local"', '"mode": "git"'));
    await fixtureGit(root, "commit", "-q", "-am", "chore: artifacts git");
    expect(find(await report(root), "records")?.status).toBe("warn"); // directory missing

    mkdirSync(join(root, "factory-records/reports"), { recursive: true });
    writeFileSync(join(root, "factory-records/reports/add-x.md"), "# add-x\n");
    await fixtureGit(root, "add", "-A");
    await fixtureGit(root, "commit", "-q", "-m", "docs(factory): record add-x");
    const ok = find(await report(root), "records");
    expect(ok?.status).toBe("ok");
    expect(ok?.detail).toContain("1 file(s)");

    writeFileSync(
      join(root, ".gitignore"),
      `${readFileSync(join(root, ".gitignore"), "utf8")}factory-records/\n`,
    );
    const ignored = find(await report(root), "records");
    expect(ignored?.status).toBe("warn");
    expect(ignored?.detail).toContain("gitignored");
  });

  test("Loop with continue and a real missing tool in doctor output", async () => {
    const loop = "for f in a b; do test -f $f || continue; done";
    let root = await installed(createSingleRepoFixture, { app: { ...passAll, lint: loop } });
    expect((await cli(root, "doctor")).out).not.toContain("not found:");
    await fx.cleanup();
    root = await installed(createSingleRepoFixture, {
      app: { ...passAll, lint: "if true; then not-a-real-linter-xyz; fi" },
    });
    expect((await cli(root, "doctor")).out).toContain("not found: not-a-real-linter-xyz");
  });

  test("reports missing gates, toolchains, hooks, models, drift and stale state", async () => {
    const root = await installed(createSingleRepoFixture, {
      app: { ...passAll, lint: "not-a-real-linter-xyz .", format: "skip" },
    });
    const file = join(root, "factory.config.jsonc");
    writeFileSync(
      file,
      readFileSync(file, "utf8").replace(
        '"reviewer": "anthropic/claude-opus-5-5"',
        '"reviewer": "nowhere/model-x"',
      ),
    );
    await fixtureGit(root, "commit", "-q", "-am", "chore: model");
    rmSync(join(root, ".git/hooks/pre-push"));
    const lockFile = join(root, "factory.lock.json");
    writeFileSync(
      lockFile,
      readFileSync(lockFile, "utf8").replace(
        /"factoryVersion": "[^"]+"/,
        '"factoryVersion": "0.0.1"',
      ),
    );
    writeFileSync(join(root, "scratch.txt"), "wip\n");
    await claimActive(root, "ghost", 2 ** 22 + 17);
    await cli(root, "graph");

    const res = await cli(root, "doctor");
    expect(res.code).toBe(ExitCode.Precondition);
    const json = await report(root);
    expect(json.checks.filter((c) => c.fix?.includes("ai-factory"))).toEqual([]);
    expect(find(json, "app toolchain")).toMatchObject({
      status: "fail",
      detail: "not found: not-a-real-linter-xyz",
    });
    expect(find(json, "AI repo pre-push hook")).toMatchObject({
      status: "fail",
      detail: "missing",
    });
    expect(find(json, "reviewer")).toMatchObject({
      status: "fail",
      detail: "nowhere/model-x is not available to opencode",
    });
    expect(find(json, "factory")).toMatchObject({ status: "warn", fix: "loomwright update" });
    expect(find(json, "AI repo working tree")).toMatchObject({ status: "warn" });
    expect(find(json, "active")).toMatchObject({ status: "warn", fix: "loomwright resume ghost" });
    expect(find(json, "graph")).toMatchObject({ status: "ok" });
    expect(json.gates.find((g) => g.type === "format")?.problem).toContain("skip");

    // Factory commits leave the graph fresh; a code commit makes it stale.
    await fixtureGit(root, "commit", "-q", "--allow-empty", "-m", "chore: nothing");
    expect(find(await report(root), "graph")).toMatchObject({ status: "ok" });
    writeFileSync(join(root, "src/more.ts"), "export const more = 1;\n");
    await fixtureGit(root, "add", "src/more.ts");
    await fixtureGit(root, "commit", "-q", "-m", "feat: more");
    expect(find(await report(root), "graph")).toMatchObject({
      status: "warn",
      fix: "loomwright graph",
    });
    expect(find(await report(root), "graph")?.detail).toContain("src/more.ts");

    // An edited managed file is reported as kept, a stale one as drift.
    writeFileSync(join(root, ".opencode/agents/tester.md"), "mine\n");
    const edited = await report(root);
    expect(find(edited, "your edits")?.detail).toContain(".opencode/agents/tester.md");
    writeFileSync(join(root, ".opencode/plugins/factory.js"), "export default {};\n");
    expect(find(await report(root), "guard plugin")).toMatchObject({ status: "fail" });
  });

  test("scenario: doctor output is unchanged", async () => {
    const root = await installed(createSingleRepoFixture, { app: passAll });
    const credential = join(fx.base, "credentials.json");
    writeFileSync(
      credential,
      JSON.stringify([
        {
          id: "cred-1",
          integrationID: "anthropic",
          label: "anthropic",
          active: true,
          value: { type: "key", key: "sk-ant-test" },
        },
      ]),
    );
    const dbFile = join(fx.base, "doctor-db.txt");
    const script = join(fx.base, "opencode-doctor-parity");
    writeFileSync(
      script,
      `#!/bin/sh
case "$1" in
  auth)
    case "$2" in
      export) cat '${credential}' ;;
      import) printf '%s' "$OPENCODE_DB" > '${dbFile}'; exit 2 ;;
      *) exit 2 ;;
    esac
    ;;
  models) printf '%s\\n' anthropic/claude-haiku-5-5 anthropic/claude-opus-5-5 anthropic/claude-sonnet-5-5 ;;
  *) echo "opencode v2.2.0" ;;
esac
`,
    );
    chmodSync(script, 0o755);
    const saved = process.env.AI_FACTORY_OPENCODE_BIN;
    process.env.AI_FACTORY_OPENCODE_BIN = script;
    try {
      const res = await cli(root, "doctor", "--json");
      expect(res.code).toBe(ExitCode.Ok);
      const json = JSON.parse(res.out) as DoctorReport;
      expect(find(json, "stored")).toMatchObject({
        status: "ok",
        detail: "1 credential(s) for anthropic",
      });
      expect(find(json, "reviewer")).toMatchObject({
        status: "ok",
        detail: "anthropic/claude-opus-5-5",
      });
      expect(find(json, "import")).toMatchObject({ status: "warn" });
      expect(find(json, "import")?.detail).toContain("could not import");
      const tempDb = readFileSync(dbFile, "utf8");
      expect(tempDb).toContain("loomwright-doctor-");
      expect(existsSync(dirname(tempDb))).toBe(false);
      expect(existsSync(join(root, ".factory", "opencode", "opencode.db"))).toBe(false);
    } finally {
      if (saved === undefined) delete process.env.AI_FACTORY_OPENCODE_BIN;
      else process.env.AI_FACTORY_OPENCODE_BIN = saved;
    }
  });

  test("scenario: init, update, sync and doctor floors are unchanged", async () => {
    const root = await installed(createSingleRepoFixture, { app: passAll });
    expect(readLock(root)?.tools.opencode.min).toBe("2.1.2");
    await enableMcpRoles(root);

    await asOpencode("2.2.0", async () => {
      const stale = find(await report(root), "opencode");
      expect(stale).toMatchObject({ status: "warn", fix: "loomwright update" });
      expect(stale?.detail).toContain("2.1.2");
      expect(stale?.detail).toContain("2.2.0");
      expect(stale?.detail).toContain("mcp.roles");
    });

    await asOpencode("2.1.2", async () => {
      const json = await report(root);
      expect(find(json, "opencode")).toMatchObject({ status: "fail" });
      expect(find(json, "opencode")?.detail).toContain("mcp.roles");
      expect(find(json, "opencode")?.fix).toContain("@opencode/cli@2.2.0");
      expect((await cli(root, "doctor")).code).toBe(ExitCode.Precondition);

      const head = await gitOut(root, "rev-parse", "HEAD");
      const initRun = await cli(root, "init");
      expect(initRun.code).toBe(ExitCode.Precondition);
      expect(initRun.err).toContain("mcp.roles");
      expect(initRun.err).toContain("@opencode/cli@2.2.0");
      expect(readLock(root)?.tools.opencode.min).toBe("2.1.2");
      expect(await gitOut(root, "rev-parse", "HEAD")).toBe(head);

      const updateRun = await cli(root, "update");
      expect(updateRun.code).toBe(ExitCode.Ok);
      expect(updateRun.out).toContain("warning: opencode");
      expect(updateRun.out).toContain("mcp.roles");
      expect(updateRun.out).toContain("@opencode/cli@2.2.0");
      expect(readLock(root)?.tools.opencode.min).toBe("2.2.0");
      expect(readLock(root)?.tools.opencode.maxExclusive).toBe("3.0.0");
    });
  });

  test("doctor fails an unmet feature floor", async () => {
    const root = await installed(createSingleRepoFixture, { app: passAll });
    await enableMcpRoles(root);
    await asOpencode("2.1.2", async () => {
      const json = await report(root);
      expect(find(json, "opencode")).toMatchObject({ status: "fail" });
      expect(find(json, "opencode")?.detail).toContain("mcp.roles");
      expect(find(json, "opencode")?.fix).toContain("@opencode/cli@2.2.0");
      expect((await cli(root, "doctor")).code).toBe(ExitCode.Precondition);
    });
  });

  test("a 2.x install is accepted: doctor reports openspec 2.2.0 as ok", async () => {
    const root = await installed(createSingleRepoFixture, { app: passAll });
    await asOpenspec("2.2.0", async () => {
      const check = find(await report(root), "openspec");
      expect(check).toMatchObject({ status: "ok" });
      expect(check?.detail).toContain("2.2.0");
      expect(check?.detail).toContain(">= 1.10.0");
      expect(check?.detail).toContain("< 3.0.0");
      expect(check?.detail).toContain("tested 2.2.0");
    });
  });

  test("3.0.0 is the next breaking gate: doctor fails openspec 3.0.0", async () => {
    const root = await installed(createSingleRepoFixture, { app: passAll });
    await asOpenspec("3.0.0", async () => {
      const check = find(await report(root), "openspec");
      expect(check).toMatchObject({ status: "fail" });
      expect(check?.detail).toContain("newer than supported");
      expect(check?.detail).toContain("< 3.0.0");
    });
  });

  test("a 1.x install still passes: doctor reports openspec 1.14.3 as ok", async () => {
    const root = await installed(createSingleRepoFixture, { app: passAll });
    await asOpenspec("1.14.3", async () => {
      expect(find(await report(root), "openspec")).toMatchObject({ status: "ok" });
    });
  });

  test("doctor warns about a stale lock", async () => {
    const root = await installed(createSingleRepoFixture, { app: passAll });
    await enableMcpRoles(root);
    await asOpencode("2.2.0", async () => {
      const check = find(await report(root), "opencode");
      expect(check).toMatchObject({ status: "warn", fix: "loomwright update" });
      expect(check?.detail).toContain("2.1.2");
      expect(check?.detail).toContain("2.2.0");
      expect(check?.detail).toContain("mcp.roles");
    });
  });

  test("doctor keeps the base floor for a config without the feature", async () => {
    const root = await installed(createSingleRepoFixture, { app: passAll });
    await asOpencode("2.1.2", async () => {
      const check = find(await report(root), "opencode");
      expect(check).toMatchObject({ status: "ok" });
      expect(check?.detail).toContain("2.1.2");
    });
  });

  test("3.0.0 fails with or without the feature", async () => {
    const root = await installed(createSingleRepoFixture, { app: passAll });
    await asOpencode("3.0.0", async () => {
      const check = find(await report(root), "opencode");
      expect(check).toMatchObject({ status: "fail" });
      expect(check?.detail).toContain("newer than supported");
      expect(check?.detail).toContain("< 3.0.0");
    });
    await enableMcpRoles(root);
    await asOpencode("3.0.0", async () => {
      const check = find(await report(root), "opencode");
      expect(check).toMatchObject({ status: "fail" });
      expect(check?.detail).toContain("newer than supported");
      expect(check?.detail).toContain("< 3.0.0");
    });
  });

  test("offers to initialise missing submodules", async () => {
    const root = await installed(createSubmoduleFixture, {
      backend: passAll,
      frontend: passAll,
      deploy: passAll,
    });
    await fixtureGit(root, "submodule", "deinit", "-q", "-f", "repos/deploy");
    const res = await cli(root, "doctor", "--json");
    const json = JSON.parse(res.out) as DoctorReport;
    expect(json.uninitialised).toEqual(["repos/deploy"]);
    expect(find(json, "repos/deploy")).toMatchObject({
      status: "warn",
      fix: "git submodule update --init repos/deploy",
    });

    const out: string[] = [];
    const questions: string[] = [];
    const code = await runCli(["doctor"], {
      cwd: root,
      out: (t) => out.push(t),
      err: (t) => out.push(t),
      confirm: async (q) => {
        questions.push(q);
        return true;
      },
    });
    expect(questions[0]).toContain("repos/deploy");
    expect(out.join("\n")).toContain("initialised repos/deploy");
    expect(await gitOut(join(root, "repos/deploy"), "rev-parse", "--is-inside-work-tree")).toBe(
      "true",
    );
    // Its hooks live in .git/modules and survived the deinit.
    expect(code).toBe(ExitCode.Ok);
    expect(out.join("\n")).toContain("✓ deploy pre-push hook: installed");
    // Init now also asks openspec for its version, so the submodule fixture needs headroom over 5s.
  }, 30_000);
});
