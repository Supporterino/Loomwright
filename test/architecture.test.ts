import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join, posix, relative, sep } from "node:path";
import {
  Command,
  emptySnapshot,
  PROTOCOL_VERSION,
  RunEvent,
  type RunSnapshot,
  reduce,
} from "@loomwright/protocol";

export interface ImportEdge {
  /** Repo-relative POSIX path. */
  file: string;
  specifier: string;
}

export interface Violation {
  file: string;
  specifier: string;
  rule: string;
  message: string;
}

type PackageName = "cli" | "core" | "protocol" | "tui";

const repoRoot = join(import.meta.dir, "..");
const skippedDirectories = new Set(["node_modules", "dist", "graphify-out"]);
// Test files at the 1.1 baseline: the move keeps them all and adds this suite.
const BASELINE_TEST_FILES = 52;
// Declarations per test file at the same baseline: a moved file keeps its cases.
// Keyed by basename because the move changes directories; renaming a file updates its row.
const BASELINE_TEST_CASES: Record<string, number> = {
  "adopt.test.ts": 9,
  "artifacts.test.ts": 6,
  "auth-sync.test.ts": 9,
  "clarify.test.ts": 8,
  "cli-usage.test.ts": 3,
  "completion.test.ts": 13,
  "config.test.ts": 16,
  "context-v3.test.ts": 13,
  "contract-gate.test.ts": 6,
  "contracts.test.ts": 8,
  "detect-command.test.ts": 10,
  "detect-units.test.ts": 6,
  "detect.test.ts": 4,
  "docs.test.ts": 10,
  "doctor.test.ts": 8,
  "gaps.test.ts": 5,
  "gates-extra.test.ts": 4,
  "gates-resolve.test.ts": 21,
  "gates-run.test.ts": 12,
  "git.test.ts": 14,
  "graph.test.ts": 6,
  "handoff.test.ts": 3,
  "hardening.test.ts": 5,
  "hooks.test.ts": 5,
  "init.test.ts": 17,
  "land.test.ts": 7,
  "managed.test.ts": 2,
  "opencode-activity.test.ts": 1,
  "opencode-runtime.e2e.test.ts": 2,
  "opencode-runtime.test.ts": 2,
  "pipeline-approval-queue.test.ts": 6,
  "pipeline-progress.test.ts": 9,
  "pipeline-recovery.test.ts": 6,
  "pipeline-retries.test.ts": 6,
  "pipeline-submodules.test.ts": 5,
  "plugin.test.ts": 21,
  "policy-lists.test.ts": 7,
  "policy-lockfiles.test.ts": 11,
  "ponytail.test.ts": 14,
  "progress.test.ts": 9,
  "quick.test.ts": 3,
  "rate-limit.test.ts": 4,
  "rebrand.test.ts": 8,
  "release-notes.test.ts": 3,
  "release-scripts.test.ts": 6,
  "render.test.ts": 12,
  "review-loop.test.ts": 6,
  "reword-findings.test.ts": 8,
  "reword-queued-cli.test.ts": 7,
  "reword-queued-run.test.ts": 3,
  "reword-queued.test.ts": 7,
  "reword-reapprove.test.ts": 5,
  "reword-validator-feedback.test.ts": 6,
  "sandbox.test.ts": 5,
  "scheduler.test.ts": 22,
  "shell-policy.test.ts": 6,
  "state-commands.test.ts": 6,
  "tasks.test.ts": 10,
  "update.test.ts": 12,
  "usage.test.ts": 3,
  "workspace-usage.test.ts": 9,
};
// shortcut: a skipIf/if condition supports one level of nested parentheses, extend if deeper.
const TEST_DECLARATION =
  /^\s*(?:test|it)(?:\.(?:each|skip|only|todo|concurrent|failing)|\.(?:skipIf|if)\((?:[^()]|\([^()]*\))*\))*\s*\(/gm;

function declaredTests(source: string): number {
  return source.match(TEST_DECLARATION)?.length ?? 0;
}

function toRepoPath(absolute: string): string {
  return relative(repoRoot, absolute).split(sep).join("/");
}

function packageOf(file: string): PackageName | undefined {
  const match = /^packages\/([^/]+)\//.exec(file);
  const name = match?.[1];
  if (name === "cli" || name === "core" || name === "protocol" || name === "tui") return name;
  return undefined;
}

function ownedPackage(specifier: string): PackageName | undefined {
  const match = /^@loomwright\/(cli|core|protocol|tui)(?:\/|$)/.exec(specifier);
  const name = match?.[1];
  if (name === "cli" || name === "core" || name === "protocol" || name === "tui") return name;
  return undefined;
}

function isTestFile(file: string): boolean {
  return /^packages\/[^/]+\/test\//.test(file);
}

/** Text assets under root `templates/` that packages may import across the boundary. */
function isTemplateTextAsset(resolved: string): boolean {
  if (!resolved.startsWith("templates/")) return false;
  // The ponytail add-on ships its license as a text asset without an extension.
  if (posix.basename(resolved) === "LICENSE") return true;
  const extension = posix.extname(resolved).toLowerCase();
  return extension === ".md" || extension === ".txt";
}

/** Shared root `test/` support a package test may import: setup, helpers and fixtures. */
function isRootTestSupport(resolved: string): boolean {
  return (
    resolved === "test/setup.ts" ||
    resolved === "test/helpers.ts" ||
    resolved.startsWith("test/fixtures/")
  );
}

function forbiddenRule(from: PackageName, to: PackageName): string | undefined {
  if (from === to) return undefined;
  switch (from) {
    case "cli":
      return to === "protocol" ? "cli-to-protocol" : undefined;
    case "core":
      if (to === "cli") return "core-to-cli";
      return to === "tui" ? "core-to-tui" : undefined;
    case "protocol":
      return `protocol-to-${to}`;
    case "tui":
      return to === "cli" ? "tui-to-cli" : undefined;
    default: {
      const unhandled: never = from;
      throw new Error(`unhandled package: ${String(unhandled)}`);
    }
  }
}

/** Extracts every static or dynamic module specifier from a source file. */
export function importSpecifiers(source: string): string[] {
  const specifiers = new Set<string>();
  const patterns = [
    /\bfrom\s*["']([^"']+)["']/g,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
    /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
    /\bimport\s*["']([^"']+)["']/g,
  ];
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) {
      const specifier = match[1];
      if (specifier !== undefined) specifiers.add(specifier);
    }
  }
  return [...specifiers];
}

/** Pure dependency-rule checker: cli → core → protocol, no relative escapes. */
export function checkImports(files: readonly ImportEdge[]): Violation[] {
  const violations: Violation[] = [];
  for (const { file, specifier } of files) {
    const from = packageOf(file);
    if (from === undefined) continue;

    if (specifier.startsWith("./") || specifier.startsWith("../")) {
      const resolved = posix.normalize(posix.join(posix.dirname(file), specifier));
      const insidePackage = resolved.startsWith(`packages/${from}/`);
      const rootTemplates = isTemplateTextAsset(resolved);
      // Shared fixtures and setup stay at the root, so package tests may reach those only.
      const rootTestAssets = isTestFile(file) && isRootTestSupport(resolved);
      if (insidePackage || rootTemplates || rootTestAssets) continue;
      violations.push({
        file,
        specifier,
        rule: "escape",
        message: `${file} imports ${specifier}, which resolves outside packages/${from}/`,
      });
      continue;
    }

    const to = ownedPackage(specifier);
    if (to === undefined) continue;
    const rule = forbiddenRule(from, to);
    if (rule === undefined) continue;
    violations.push({
      file,
      specifier,
      rule,
      message: `${file} imports ${specifier}: ${from} may not depend on ${to}`,
    });
  }
  return violations;
}

function isBoundaryTest(file: string): boolean {
  return (
    /(?:^|\/)(?:test|tests|__tests__)\//.test(file) || /\.(?:test|spec)\.(?:ts|tsx)$/.test(file)
  );
}

/** Only the adapter tree and the neutral registry seam may import adapter modules. */
function isAdapterOrRegistrySeam(file: string): boolean {
  return (
    file.startsWith("packages/core/src/runtime/adapters/") ||
    file === "packages/core/src/runtime/registry.ts"
  );
}

function resolvesToOpencodeSpecific(target: string): boolean {
  return (
    /^packages\/core\/src\/runtime\/adapters(?:\/|$)/.test(target) ||
    /^packages\/core\/src\/runtime\/opencode(?:[./-]|$)/.test(target) ||
    /^packages\/core\/src\/runtime\/auth(?:[./-]|$)/.test(target) ||
    /^packages\/core\/src\/opencode-features(?:[./-]|$)/.test(target)
  );
}

function boundaryTarget(file: string, specifier: string): string | undefined {
  if (specifier.startsWith("./") || specifier.startsWith("../")) {
    return posix.normalize(posix.join(posix.dirname(file), specifier));
  }
  if (specifier.startsWith("@loomwright/core/")) {
    return `packages/core/src/${specifier.slice("@loomwright/core/".length)}`;
  }
  return undefined;
}

/**
 * No non-adapter, non-test source outside the registry seam may import the
 * opencode adapter, opencode-specific runtime modules or the feature floors.
 */
export function checkRuntimeBoundary(files: readonly ImportEdge[]): Violation[] {
  const violations: Violation[] = [];
  for (const { file, specifier } of files) {
    if (isBoundaryTest(file) || isAdapterOrRegistrySeam(file)) continue;
    const target = boundaryTarget(file, specifier);
    if (target === undefined || !resolvesToOpencodeSpecific(target)) continue;
    violations.push({
      file,
      specifier,
      rule: "runtime-boundary",
      message: `${file} imports ${specifier}, which is opencode-specific and forbidden across the runtime boundary`,
    });
  }
  return violations;
}

function typescriptFiles(directory: string, found: string[] = []): string[] {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (skippedDirectories.has(entry.name)) continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      typescriptFiles(path, found);
    } else if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) {
      found.push(path);
    }
  }
  return found;
}

function edgesOf(files: readonly string[]): ImportEdge[] {
  return files.flatMap((absolute) => {
    const file = toRepoPath(absolute);
    const source = readFileSync(absolute, "utf8");
    return importSpecifiers(source).map((specifier) => ({ file, specifier }));
  });
}

describe("dependency rule", () => {
  test("allowed edges are accepted", () => {
    const edges: ImportEdge[] = [
      { file: "packages/cli/src/main.ts", specifier: "@loomwright/core/policy" },
      { file: "packages/core/src/runtime/opencode.ts", specifier: "@loomwright/protocol" },
      { file: "packages/tui/src/entry.tsx", specifier: "@loomwright/core/factory" },
      { file: "packages/tui/src/entry.tsx", specifier: "@loomwright/protocol" },
      { file: "packages/cli/src/commands/tui.ts", specifier: "@loomwright/tui/strings" },
    ];
    expect(checkImports(edges)).toEqual([]);
  });

  test("core importing cli is rejected", () => {
    const violations = checkImports([
      { file: "packages/core/src/x.ts", specifier: "@loomwright/cli/main" },
    ]);
    expect(violations.map((violation) => violation.rule)).toEqual(["core-to-cli"]);
  });

  test("the TUI may not reach the CLI or the engine", () => {
    expect(
      checkImports([{ file: "packages/tui/src/entry.tsx", specifier: "@loomwright/cli/main" }]).map(
        (violation) => violation.rule,
      ),
    ).toEqual(["tui-to-cli"]);
    expect(
      checkImports([{ file: "packages/core/src/x.ts", specifier: "@loomwright/tui/entry" }]).map(
        (violation) => violation.rule,
      ),
    ).toEqual(["core-to-tui"]);
    expect(
      checkImports([
        { file: "packages/protocol/src/index.ts", specifier: "@loomwright/tui/entry" },
      ]).map((violation) => violation.rule),
    ).toEqual(["protocol-to-tui"]);
  });

  test("protocol importing core is rejected", () => {
    const violations = checkImports([
      { file: "packages/protocol/src/index.ts", specifier: "@loomwright/core/errors" },
    ]);
    expect(violations.map((violation) => violation.rule)).toEqual(["protocol-to-core"]);
  });

  test("cli importing protocol directly is rejected", () => {
    const violations = checkImports([
      { file: "packages/cli/src/x.ts", specifier: "@loomwright/protocol" },
    ]);
    expect(violations.map((violation) => violation.rule)).toEqual(["cli-to-protocol"]);
  });

  test("a relative import that escapes its package is rejected", () => {
    const violations = checkImports([
      { file: "packages/core/src/x.ts", specifier: "../../../cli/src/main.ts" },
    ]);
    expect(violations.map((violation) => violation.rule)).toEqual(["escape"]);
  });

  test("root templates text imports are allowed", () => {
    const edges: ImportEdge[] = [
      {
        file: "packages/core/src/render/workspace.ts",
        specifier: "../../../../templates/agents/architect.md",
      },
    ];
    expect(checkImports(edges)).toEqual([]);
  });

  test("a non-text import from root templates is rejected", () => {
    const violations = checkImports([
      { file: "packages/core/src/x.ts", specifier: "../../../templates/x.ts" },
    ]);
    expect(violations.map((violation) => violation.rule)).toEqual(["escape"]);
  });

  test("package tests may reach the shared root test support", () => {
    const allowed = checkImports([
      {
        file: "packages/cli/test/completion.test.ts",
        specifier: "../../../test/fixtures/workspaces.ts",
      },
    ]);
    expect(allowed).toEqual([]);

    const escaped = checkImports([
      {
        file: "packages/cli/src/completion.ts",
        specifier: "../../../test/fixtures/workspaces.ts",
      },
    ]);
    expect(escaped.map((violation) => violation.rule)).toEqual(["escape"]);
  });

  test("package tests may not reach another root suite", () => {
    const violations = checkImports([
      { file: "packages/cli/test/x.test.ts", specifier: "../../../test/docs.test.ts" },
    ]);
    expect(violations.map((violation) => violation.rule)).toEqual(["escape"]);
  });

  test("the real tree obeys the rule", () => {
    const edges = edgesOf(typescriptFiles(join(repoRoot, "packages")));
    expect(checkImports(edges)).toEqual([]);
  });
});

describe("the runtime dependency boundary", () => {
  const orchestrationDirectories = ["pipeline", "scheduler", "gates", "state", "usage", "events"];

  test("the real tree passes the boundary scan", () => {
    const files = typescriptFiles(join(repoRoot, "packages"));
    expect(checkRuntimeBoundary(edgesOf(files))).toEqual([]);
  });

  test("TUI only sees normalised run events", () => {
    const edges = edgesOf(typescriptFiles(join(repoRoot, "packages/tui/src")));
    expect(checkRuntimeBoundary(edges)).toEqual([]);
    expect(
      checkRuntimeBoundary([
        {
          file: "packages/tui/src/entry.tsx",
          specifier: "@loomwright/core/runtime/adapters/opencode/index.ts",
        },
      ]).map((violation) => violation.rule),
    ).toEqual(["runtime-boundary"]);
  });

  test("a synthetic violation fails", () => {
    const violations = checkRuntimeBoundary([
      {
        file: "packages/core/src/pipeline/x.ts",
        specifier: "../runtime/adapters/opencode/index.ts",
      },
      {
        file: "packages/tui/src/entry.tsx",
        specifier: "@loomwright/core/runtime/adapters/opencode/index.ts",
      },
    ]);
    expect(violations).toHaveLength(2);
    expect(violations[0]).toMatchObject({
      file: "packages/core/src/pipeline/x.ts",
      specifier: "../runtime/adapters/opencode/index.ts",
      rule: "runtime-boundary",
    });
    expect(violations[0]?.message).toContain("packages/core/src/pipeline/x.ts");
    expect(violations[0]?.message).toContain("../runtime/adapters/opencode/index.ts");
    expect(violations[1]).toMatchObject({
      file: "packages/tui/src/entry.tsx",
      specifier: "@loomwright/core/runtime/adapters/opencode/index.ts",
      rule: "runtime-boundary",
    });
  });

  test("every orchestration directory and opencode-specific module is blocked", () => {
    const violations = checkRuntimeBoundary([
      ...orchestrationDirectories.map((directory) => ({
        file: `packages/core/src/${directory}/x.ts`,
        specifier: "../runtime/adapters/opencode/index.ts",
      })),
      { file: "packages/core/src/pipeline/x.ts", specifier: "../runtime/opencode.ts" },
      { file: "packages/core/src/pipeline/x.ts", specifier: "../runtime/opencode" },
      { file: "packages/core/src/pipeline/x.ts", specifier: "../runtime/auth.ts" },
      { file: "packages/core/src/pipeline/x.ts", specifier: "../runtime/auth" },
      { file: "packages/core/src/pipeline/x.ts", specifier: "../opencode-features.ts" },
      {
        file: "packages/tui/src/model/status.ts",
        specifier: "@loomwright/core/opencode-features",
      },
    ]);
    expect(violations).toHaveLength(orchestrationDirectories.length + 6);
    for (const violation of violations) {
      expect(violation.rule).toBe("runtime-boundary");
      expect(violation.message).toContain(violation.file);
      expect(violation.message).toContain(violation.specifier);
    }
  });

  test("neutral seams, the adapter, composition roots and tests are allowed", () => {
    expect(
      checkRuntimeBoundary([
        { file: "packages/core/src/pipeline/x.ts", specifier: "../runtime/types.ts" },
        { file: "packages/core/src/pipeline/x.ts", specifier: "../runtime/handoff.ts" },
        { file: "packages/core/src/pipeline/x.ts", specifier: "../runtime/rate-limit.ts" },
        { file: "packages/core/src/pipeline/x.ts", specifier: "../runtime/registry.ts" },
        {
          file: "packages/core/src/runtime/registry.ts",
          specifier: "./adapters/opencode/index.ts",
        },
        {
          file: "packages/core/src/runtime/adapters/opencode/index.ts",
          specifier: "./auth.ts",
        },
        { file: "packages/core/src/factory.ts", specifier: "./runtime/registry.ts" },
        {
          file: "packages/cli/src/main.ts",
          specifier: "@loomwright/core/runtime/registry.ts",
        },
        {
          file: "packages/core/test/opencode-adapter.test.ts",
          specifier: "../src/runtime/adapters/opencode/index.ts",
        },
        {
          file: "test/opencode-runtime.test.ts",
          specifier: "@loomwright/core/runtime/adapters/opencode/index.ts",
        },
      ]),
    ).toEqual([]);
  });

  test("adapter imports outside orchestration and the registry seam are blocked", () => {
    const violations = checkRuntimeBoundary([
      {
        file: "packages/core/src/doctor/doctor.ts",
        specifier: "../runtime/adapters/opencode/index.ts",
      },
      {
        file: "packages/cli/src/commands/init.ts",
        specifier: "@loomwright/core/runtime/adapters/opencode/index.ts",
      },
      {
        file: "packages/cli/src/main.ts",
        specifier: "@loomwright/core/runtime/adapters/opencode/index.ts",
      },
      { file: "packages/core/src/factory.ts", specifier: "./runtime/adapters/opencode/index.ts" },
    ]);
    expect(violations).toHaveLength(4);
    for (const violation of violations) {
      expect(violation.rule).toBe("runtime-boundary");
    }
  });
});

describe("the declaration counter", () => {
  const gate = 'readFactoryEnv(process.env, "STRESS") !== "1"';

  test("a skipIf test is counted", () => {
    const source = ['test("a", () => {});', `test.skipIf(${gate})("b", () => {});`].join("\n");
    expect(declaredTests(source)).toBe(2);
  });

  test("an it.skipIf test is counted", () => {
    expect(declaredTests(`it.skipIf(${gate})("c", () => {});`)).toBe(1);
  });

  test("existing forms still count once each", () => {
    const source = [
      'test("x", () => {});',
      'test.each([[1], [2]])("y %p", () => {});',
      'it.skip("z", () => {});',
    ].join("\n");
    expect(declaredTests(source)).toBe(3);
  });

  test("a skipIf test with the old simple gate is still counted", () => {
    const old = 'process.env.AI_FACTORY_STRESS !== "1"';
    expect(declaredTests(`test.skipIf(${old})("e", () => {});`)).toBe(1);
  });

  test("describe.skipIf is not counted", () => {
    expect(declaredTests(`describe.skipIf(${gate})("d", () => {});`)).toBe(0);
  });
});

describe("tests follow the packages", () => {
  test("moved tests sit with their package", () => {
    for (const file of [
      "packages/core/test/tasks.test.ts",
      "packages/core/test/gates-resolve.test.ts",
      "packages/cli/test/cli-usage.test.ts",
      "packages/cli/test/completion.test.ts",
    ]) {
      expect(existsSync(join(repoRoot, file))).toBe(true);
    }
    expect(existsSync(join(repoRoot, "src"))).toBe(false);
  });

  test("shared fixtures and setup stay at the root", () => {
    for (const file of ["test/setup.ts", "test/helpers.ts", "test/fixtures/workspaces.ts"]) {
      expect(existsSync(join(repoRoot, file))).toBe(true);
    }
    expect(readFileSync(join(repoRoot, "bunfig.toml"), "utf8")).toContain(
      'preload = ["./test/setup.ts"]',
    );
    const testFiles = [
      ...typescriptFiles(join(repoRoot, "test")),
      ...typescriptFiles(join(repoRoot, "packages")),
    ].filter((file) => file.endsWith(".test.ts"));
    expect(testFiles.length).toBeGreaterThanOrEqual(BASELINE_TEST_FILES);

    const declared = new Map<string, number>();
    for (const file of testFiles) {
      declared.set(basename(file), declaredTests(readFileSync(file, "utf8")));
    }
    const shortfalls = Object.entries(BASELINE_TEST_CASES)
      .filter(([file, minimum]) => (declared.get(file) ?? 0) < minimum)
      .map(([file, minimum]) => `${file}: ${declared.get(file) ?? 0} < ${minimum}`);
    expect(shortfalls).toEqual([]);

    const baselineTotal = Object.values(BASELINE_TEST_CASES).reduce((sum, n) => sum + n, 0);
    const total = [...declared.values()].reduce((sum, n) => sum + n, 0);
    expect(total).toBeGreaterThanOrEqual(baselineTotal);
  });
});

describe("the architecture baseline follows the split", () => {
  const rows = (prefix: string): number[] =>
    Object.entries(BASELINE_TEST_CASES)
      .filter(([file]) => file.startsWith(prefix))
      .map(([, count]) => count);
  const sum = (counts: number[]): number => counts.reduce((total, n) => total + n, 0);

  test("the old pipeline and reword rows are replaced by one row per new file", () => {
    expect(BASELINE_TEST_CASES).not.toHaveProperty("pipeline.test.ts");
    expect(BASELINE_TEST_CASES).not.toHaveProperty("reword.test.ts");
    for (const prefix of ["pipeline-", "reword-"]) {
      const onDisk = readdirSync(join(repoRoot, "packages/cli/test")).filter(
        (f) => f.startsWith(prefix) && f.endsWith(".test.ts"),
      );
      for (const file of onDisk) expect(BASELINE_TEST_CASES, file).toHaveProperty([file]);
    }
  });

  test("the new rows add up to at least the old counts", () => {
    expect(sum(rows("pipeline-"))).toBeGreaterThanOrEqual(28);
    expect(sum(rows("reword-"))).toBeGreaterThanOrEqual(11);
  });
});

describe("the TUI status and control seams", () => {
  const entry = readFileSync(join(repoRoot, "packages/tui/src/entry.tsx"), "utf8");
  const DEFINITIONS = /^\s*(?:export\s+)?(?:async\s+)?(?:function|interface|type|const)\s+(\w+)/gm;
  const defined = new Set([...entry.matchAll(DEFINITIONS)].map((match) => match[1]));

  test("the entry is a shell", () => {
    for (const symbol of [
      "performControl",
      "createResumeGuard",
      "createLandGuard",
      "startResume",
      "startLand",
      "startReword",
      "createStatusSource",
      "UiData",
    ]) {
      expect(defined.has(symbol), symbol).toBe(false);
    }
    expect(entry.split("\n").length).toBeLessThanOrEqual(1600);
  });

  test("the controllers are testable without Ink", () => {
    for (const file of ["packages/tui/src/model/status.ts", "packages/tui/src/model/controls.ts"]) {
      const text = readFileSync(join(repoRoot, file), "utf8");
      expect(text).not.toMatch(/from "(ink|react)"/);
    }
  });
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readManifest(path: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(readFileSync(join(repoRoot, path), "utf8"));
  if (!isRecord(parsed)) throw new Error(`${path} is not a JSON object`);
  return parsed;
}

describe("monorepo layout", () => {
  test("the root manifest declares the workspaces and publishes nothing", () => {
    const root = readManifest("package.json");
    expect(root.private).toBe(true);
    expect(root.workspaces).toEqual(["packages/*"]);
    expect(root).not.toHaveProperty("bin");
    expect(root).not.toHaveProperty("files");
    expect(root).not.toHaveProperty("publishConfig");
  });

  test("the three package identities are correct", () => {
    const protocol = readManifest("packages/protocol/package.json");
    const core = readManifest("packages/core/package.json");
    const cli = readManifest("packages/cli/package.json");
    expect([protocol.name, core.name, cli.name]).toEqual([
      "@loomwright/protocol",
      "@loomwright/core",
      "@loomwright/cli",
    ]);
    expect(protocol.private).toBe(true);
    expect(core.private).toBe(true);
    expect(cli.private).toBeUndefined();
  });

  test("core exposes subpath exports", async () => {
    const core = readManifest("packages/core/package.json");
    if (!isRecord(core.exports)) throw new Error("packages/core/package.json has no exports map");
    const pattern = core.exports["./*"];
    expect(pattern).toBe("./src/*.ts");
    if (typeof pattern !== "string") throw new Error("core exports lacks the ./* pattern");

    // `@loomwright/core/policy/permissions` resolves straight to its module; no barrel is needed.
    const target = pattern.replace("*", "policy/permissions");
    expect(existsSync(join(repoRoot, "packages/core", target))).toBe(true);
    expect(existsSync(join(repoRoot, "packages/core/src/index.ts"))).toBe(false);
    const permissions: unknown = await import("@loomwright/core/policy/permissions");
    expect(isRecord(permissions) && typeof permissions.ruleEffect === "function").toBe(true);
  });

  test("protocol is a versioned skeleton with no engine imports", () => {
    expect(PROTOCOL_VERSION).toBe(1);
    expect(typeof RunEvent.parse).toBe("function");
    expect(typeof reduce).toBe("function");
    expect(typeof emptySnapshot).toBe("function");
    expect(Command).toBeDefined();

    // The root export also carries the snapshot type, and the initial value it describes.
    const snapshot: RunSnapshot = emptySnapshot("add-health");
    expect(snapshot).toMatchObject({ runId: "add-health", lastSeq: 0, phase: null });

    const edges = edgesOf(typescriptFiles(join(repoRoot, "packages/protocol/src")));
    expect(checkImports(edges)).toEqual([]);
    // The protocol leaf may import zod and nothing else from outside its own tree.
    for (const edge of edges.filter((edge) => !edge.specifier.startsWith("."))) {
      expect(edge.specifier).toBe("zod");
    }
  });

  test("the TUI package is a private workspace with subpath exports", () => {
    const tui = readManifest("packages/tui/package.json");
    expect(tui.name).toBe("@loomwright/tui");
    expect(tui.private).toBe(true);
    expect(tui.type).toBe("module");

    if (!isRecord(tui.exports)) throw new Error("packages/tui/package.json has no exports map");
    expect(tui.exports["./entry"]).toBe("./src/entry.tsx");
    const pattern = tui.exports["./*"];
    expect(pattern).toBe("./src/*.ts");
    if (typeof pattern !== "string") throw new Error("tui exports lacks the ./* pattern");
    const strings = pattern.replace("*", "strings");
    expect(existsSync(join(repoRoot, "packages/tui", strings))).toBe(true);

    if (!isRecord(tui.dependencies)) throw new Error("packages/tui/package.json has no deps");
    expect(tui.dependencies).toMatchObject({
      "@loomwright/core": "workspace:*",
      "@loomwright/protocol": "workspace:*",
      ink: "6.4.0",
      react: "19.3.1",
    });

    for (const manifest of ["packages/core/package.json", "packages/protocol/package.json"]) {
      const dependencies = readManifest(manifest).dependencies;
      expect(isRecord(dependencies) ? dependencies["@loomwright/tui"] : undefined).toBeUndefined();
    }
  });

  test("ADR-0047 records the terminal UI", () => {
    const adr = readFileSync(join(repoRoot, "docs/decisions/0047-tui.md"), "utf8");
    expect(adr.startsWith("# 0047 — ")).toBe(true);
    expect(adr).toContain("## Context");
    expect(adr).toContain("## Decision");
    expect(adr).toContain("## Consequences");
    expect(adr).toContain("Ink");
    expect(adr).toContain("6.4.0");
    expect(adr).toContain("19.3.1");
    expect(adr).not.toContain("Loomwright");
    expect(readFileSync(join(repoRoot, "docs/decisions/README.md"), "utf8")).toContain(
      "| [0047](0047-tui.md)",
    );
  });
});

describe("the runtime port change evidence", () => {
  test("scenario: opencode modules exist only in the adapter", () => {
    const adapter = "packages/core/src/runtime/adapters/opencode/";
    for (const moved of [
      "packages/core/src/runtime/opencode.ts",
      "packages/core/src/runtime/auth.ts",
      "packages/core/src/opencode-features.ts",
    ]) {
      expect(existsSync(join(repoRoot, moved)), moved).toBe(false);
    }
    const sourceFiles = typescriptFiles(join(repoRoot, "packages/core/src")).map((file) =>
      toRepoPath(file),
    );
    for (const file of sourceFiles) {
      // forge/auth.ts resolves forge tokens; the adapter guard is about the opencode client.
      if (basename(file) === "auth.ts" && file.startsWith("packages/core/src/forge/")) continue;
      if (["opencode.ts", "auth.ts", "opencode-features.ts"].includes(basename(file))) {
        expect(file.startsWith(adapter), file).toBe(true);
      }
    }
    const workspace = readFileSync(join(repoRoot, "packages/core/src/render/workspace.ts"), "utf8");
    expect(workspace).toContain('path: ".opencode/plugins/factory.js"');
    const entry = readFileSync(join(repoRoot, "packages/core/src/plugin/entry.ts"), "utf8");
    expect(entry).toContain('id: "ai-factory"');
    const env = readFileSync(
      join(repoRoot, "packages/core/src/runtime/adapters/opencode/env.ts"),
      "utf8",
    );
    expect(env).toContain("AI_FACTORY_SCRUB");
  });

  test("scenario: the gate and baselines pass", () => {
    expect(PROTOCOL_VERSION).toBe(1);
    const manifest = readManifest("package.json");
    if (!isRecord(manifest.scripts)) throw new Error("package.json has no scripts map");
    expect(manifest.scripts.check).toBe("biome check . && tsc --noEmit && bun run test");
    expect(manifest.scripts["format:check"]).toBe("biome format .");
    expect(manifest.scripts.lint).toBe("biome check .");
    expect(manifest.scripts.typecheck).toBe("tsc --noEmit");
    expect(manifest.scripts.test).toContain("bun test");
    const pluginTest = readFileSync(join(repoRoot, "test/plugin.test.ts"), "utf8");
    expect(pluginTest).toContain("the regenerated bundle is committed and a root build matches it");
  });

  test("scenario: only expected tests are modified", () => {
    const testFiles = [
      ...typescriptFiles(join(repoRoot, "test")),
      ...typescriptFiles(join(repoRoot, "packages")),
    ].filter((file) => file.endsWith(".test.ts"));
    const declared = new Map(
      testFiles.map((file) => [basename(file), declaredTests(readFileSync(file, "utf8"))]),
    );
    for (const [file, minimum] of Object.entries(BASELINE_TEST_CASES)) {
      expect(declared.get(file) ?? 0, file).toBeGreaterThanOrEqual(minimum);
    }
    expect(readFileSync(join(repoRoot, "packages/core/test/context-v3.test.ts"), "utf8")).toContain(
      'kind: "opencode"',
    );
    expect(
      readFileSync(join(repoRoot, "packages/core/test/runtime-port.test.ts"), "utf8"),
    ).toContain("StubRuntime");
    expect(
      readFileSync(join(repoRoot, "packages/core/test/opencode-runtime.test.ts"), "utf8"),
    ).toContain("runtime/adapters/opencode");
  });
});
