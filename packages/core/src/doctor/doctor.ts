import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { delimiter, extname, join } from "node:path";
import { committedRecords } from "../artifacts/export.ts";
import { ARTIFACTS_DIR } from "../artifacts/paths.ts";
import { allInstructionPaths } from "../config/instructions.ts";

import { parseJsonc } from "../config/jsonc.ts";
import { loadConfig } from "../config/load.ts";
import {
  type FactoryConfig,
  GATE_TYPES,
  type GateType,
  modelEntries,
  type RepoConfig,
} from "../config/schema.ts";
import { FactoryError } from "../errors.ts";
import { git } from "../exec.ts";
import { type ResolvedGate, resolveGates } from "../gates/resolve.ts";
import { worktreeFiles } from "../gates/targets.ts";
import { prePushState } from "../git/hooks.ts";
import { dirtyPaths } from "../git/repo.ts";
import { graphRebuildReason, graphStatus } from "../graph/graph.ts";
import { buildLock, type Lock, readLock } from "../lock/lock.ts";
import { unadoptedChanges } from "../openspec/changes.ts";
import {
  detectSandboxAvailability,
  effectiveNetwork,
  type SandboxAvailability,
  type SandboxBackend,
  type SandboxPolicy,
  type SandboxSelection,
  type SandboxSetting,
  selectSandboxBackend,
} from "../policy/sandbox.ts";
import { containerBackend } from "../policy/sandbox-container.ts";
import { parseScript, type Script } from "../policy/shell-parse.ts";
import { PROFILES } from "../profiles/index.ts";
import { credentialProviders } from "../runtime/credentials.ts";
import { checkRuntimeTool, createRuntime, runtimeRequirement } from "../runtime/registry.ts";
import { driverAlive, readActive, readQueue } from "../state/active.ts";
import { readOrCorrupt } from "../state/files.ts";
import { scanRuns } from "../state/run.ts";
import { checkTool, checkTools, compareVersions, type ToolName, toolEnv } from "../tools.ts";
import { effectivePrices, priceFor } from "../usage/pricing.ts";
import { FACTORY_VERSION, runVersion } from "../version.ts";
import { GRAPHIFY, OPENCODE } from "../versions.ts";
import { INSTALL_PATHS, planWorkspace } from "../workspace/sync.ts";
import { prismaTypedSqlWarnings } from "./prisma.ts";
import { runSandboxSelfTest, type SandboxSelfTestResult } from "./sandbox-selftest.ts";
import { checkCommitSigning } from "./signing.ts";

/**
 * `loomwright doctor` (§5): read-only checks of everything a run depends on. Each check is
 * ok, a warning (works, but worth fixing) or a failure (a run would fail or be unsafe).
 */

export type CheckStatus = "ok" | "warn" | "fail";

export interface Check {
  readonly section: string;
  readonly name: string;
  readonly status: CheckStatus;
  readonly detail: string;
  readonly fix?: string;
}

export interface GateRow {
  readonly repo: string;
  readonly type: GateType;
  readonly name?: string;
  readonly cwd: string;
  readonly command?: string;
  readonly source?: ResolvedGate["source"];
  readonly problem?: string;
}

export interface DoctorReport {
  readonly checks: Check[];
  readonly gates: GateRow[];
  /** Uninitialised submodule paths (`doctor` offers to initialise them). */
  readonly uninitialised: string[];
}

/** Shell builtins: not executables to look up. */
const SHELL_BUILTINS = new Set([
  "[",
  "test",
  "echo",
  "exit",
  "true",
  "false",
  "cd",
  "set",
  "export",
  ":",
  "printf",
  "for",
  "continue",
  "break",
  "return",
  "shift",
  "case",
  "esac",
  "in",
  "eval",
  "exec",
  "source",
  ".",
  "unset",
  "trap",
  "wait",
  "read",
  "local",
  "readonly",
  "times",
  "umask",
  "alias",
  "unalias",
  "command",
  "type",
  "hash",
  "getopts",
  "select",
  "function",
  "[[",
]);
/** Keywords that may precede a command word (`do cmd`, `then cmd`, `{ cmd; }`). */
const SHELL_KEYWORDS = new Set([
  "do",
  "done",
  "then",
  "else",
  "elif",
  "fi",
  "if",
  "while",
  "until",
  "!",
  "{",
  "}",
]);

function commandNames(script: Script, out: Set<string>): void {
  for (const pipeline of script.pipelines) {
    for (const cmd of pipeline.commands) {
      if (cmd.kind === "subshell") {
        commandNames(cmd.script, out);
        continue;
      }
      for (const sub of cmd.substitutions) commandNames(sub, out);
      const name = cmd.words.find((w) => !SHELL_KEYWORDS.has(w));
      // `for x in …` headers, builtins, variables and placeholders are not programs.
      if (
        name === undefined ||
        SHELL_BUILTINS.has(name) ||
        name.startsWith("$") ||
        name.includes("{")
      )
        continue;
      out.add(name);
    }
  }
}

/** Executables a gate command runs (best effort; unparsable commands yield none). */
export function gateExecutables(command: string): string[] {
  const out = new Set<string>();
  try {
    commandNames(parseScript(command), out);
  } catch {
    // An unparsable gate command yields no executables.
    return [];
  }
  return [...out];
}

function onPath(name: string, dirs: readonly string[]): boolean {
  if (name.includes("/")) return dirs.some((d) => existsSync(join(d, name)));
  return dirs.some((d) => d !== "" && existsSync(join(d, name)));
}

function dirSize(path: string): number {
  let total = 0;
  const stack = [path];
  while (stack.length > 0) {
    const dir = stack.pop() as string;
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      // A directory that vanished mid-walk contributes no entries.
      continue;
    }
    for (const name of entries) {
      const child = join(dir, name);
      const st = lstatSync(child, { throwIfNoEntry: false });
      if (st === undefined || st.isSymbolicLink()) continue;
      if (st.isDirectory()) stack.push(child);
      else total += st.size;
    }
  }
  return total;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ["KiB", "MiB", "GiB", "TiB"];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v < 10 ? 1 : 0)} ${units[i]}`;
}

class Checks {
  readonly list: Check[] = [];
  constructor(private section: string) {}
  in(section: string): this {
    this.section = section;
    return this;
  }
  add(status: CheckStatus, name: string, detail: string, fix?: string): void {
    this.list.push({ section: this.section, name, status, detail, ...(fix ? { fix } : {}) });
  }
}

const GUARD_PLUGIN = ".opencode/plugins/factory.js";

/** The tool pins this factory version writes into a lock. */
const CURRENT_PINS = buildLock({}).tools;

const range = (pin: Lock["tools"]["git"]): string =>
  `>= ${pin.min}${pin.maxExclusive ? ` < ${pin.maxExclusive}` : ""}`;

async function checkToolsAndLock(
  c: Checks,
  root: string,
  lock: Lock | undefined,
  config: FactoryConfig | undefined,
): Promise<void> {
  c.in("tools");
  const requirement = config === undefined ? undefined : runtimeRequirement(config);
  const floor =
    requirement !== undefined && compareVersions(requirement.min, OPENCODE.min) > 0
      ? requirement.min
      : OPENCODE.min;
  const names: ToolName[] = ["git", "opencode", "openspec", "graphify"];
  const tools = await Promise.all(
    names.map((name) =>
      name === "opencode" && config !== undefined
        ? checkRuntimeTool({ root, config })
        : checkTool(name, root, name === "opencode" ? requirement : undefined),
    ),
  );
  for (const t of tools) {
    if (!t.ok) {
      c.add("fail", t.tool, t.problem, t.fix);
      continue;
    }
    const pin = lock?.tools[t.tool];
    const installed = lock?.tools.openspec.installed;
    if (t.tool === "openspec" && installed !== undefined && installed !== t.version) {
      c.add(
        "warn",
        "openspec version",
        `${t.version} is installed; the lock records ${installed}`,
        "loomwright update",
      );
    }
    const outsideLock =
      pin !== undefined &&
      (compareVersions(t.version, pin.min) < 0 ||
        (pin.maxExclusive !== undefined && compareVersions(t.version, pin.maxExclusive) >= 0));
    const staleFloor =
      t.tool === "opencode" &&
      pin !== undefined &&
      !outsideLock &&
      compareVersions(pin.min, floor) < 0;
    if (pin !== undefined && outsideLock) {
      c.add(
        "warn",
        t.tool,
        `${t.version} is outside the lock's range (${range(pin)})`,
        "loomwright update --tools",
      );
    } else if (staleFloor) {
      c.add(
        "warn",
        t.tool,
        `${t.version}; the lock's floor is ${pin.min}, this config needs ${floor}${
          requirement === undefined ? "" : ` (${requirement.reason})`
        }`,
        "loomwright update",
      );
    } else if (pin !== undefined && pin.tested !== CURRENT_PINS[t.tool].tested) {
      c.add(
        "warn",
        t.tool,
        `${t.version}; the lock pins tested ${pin.tested}, this factory ${CURRENT_PINS[t.tool].tested}`,
        "loomwright update --tools",
      );
    } else {
      c.add(
        "ok",
        t.tool,
        pin ? `${t.version} (lock ${range(pin)}, tested ${pin.tested})` : t.version,
      );
    }
  }
  if (lock === undefined) return;
  const cmp = compareVersions(lock.factoryVersion, FACTORY_VERSION);
  if (cmp < 0) {
    c.add(
      "warn",
      "factory",
      `installed by ${lock.factoryVersion}, this is ${FACTORY_VERSION}`,
      "loomwright update",
    );
  } else if (cmp > 0) {
    c.add(
      "fail",
      "factory",
      `installed by ${lock.factoryVersion}, newer than this ${FACTORY_VERSION}`,
      runVersion(lock.factoryVersion),
    );
  } else {
    c.add("ok", "factory", FACTORY_VERSION);
  }
}

function checkManaged(c: Checks, root: string, config: FactoryConfig): void {
  c.in("install");
  try {
    const plan = planWorkspace(root, config);
    const by = (a: string): string[] => plan.filter((p) => p.action === a).map((p) => p.path);
    const stale = [...by("update"), ...by("create"), ...by("overwrite"), ...by("remove")];
    const edited = [...by("keep-user-edit"), ...by("keep-removed-edit")];
    const deleted = by("keep-deleted");
    if (stale.length > 0) {
      c.add(
        "warn",
        "managed files",
        `${stale.length} differ from this factory's templates: ${stale.slice(0, 5).join(", ")}${stale.length > 5 ? ", …" : ""}`,
        "loomwright update (or loomwright detect --apply after repo changes)",
      );
    } else {
      c.add("ok", "managed files", `${plan.length} up to date`);
    }
    // The guard plugin enforces the safety rules: an edited copy is not trusted (ADR-0018).
    if (edited.includes(GUARD_PLUGIN) || deleted.includes(GUARD_PLUGIN)) {
      c.add(
        "fail",
        "guard plugin",
        `${GUARD_PLUGIN} differs from the rendered plugin`,
        "loomwright update --restore (after moving your changes elsewhere)",
      );
    }
    const yours = edited.filter((p) => p !== GUARD_PLUGIN);
    if (yours.length > 0)
      c.add("ok", "your edits", `kept and merged on update: ${yours.join(", ")}`);
    if (deleted.length > 0)
      c.add("ok", "deleted by you", `${deleted.join(", ")} (update --restore recreates them)`);
  } catch (err) {
    if (!(err instanceof FactoryError)) throw err;
    c.add("fail", "managed files", [err.message, ...err.details].join("; "));
  }
}

async function checkRepos(
  c: Checks,
  root: string,
  config: FactoryConfig,
  uninitialised: string[],
): Promise<RepoConfig[]> {
  c.in("repos");
  const ready: RepoConfig[] = [];
  if (config.layout === "submodules") {
    const res = await git(["submodule", "status"], { cwd: root });
    for (const line of res.stdout.split("\n").filter((l) => l.trim() !== "")) {
      const path = line.slice(1).trim().split(/\s+/)[1] ?? "";
      if (line.startsWith("-")) {
        uninitialised.push(path);
        c.add("warn", path, "submodule not initialised", `git submodule update --init ${path}`);
      } else if (line.startsWith("U")) {
        c.add("fail", path, "submodule has merge conflicts", `resolve them in ${path}`);
      } else if (line.startsWith("+")) {
        c.add("ok", path, "checked out at a different commit than the AI repo records");
      }
    }
  }
  const checkouts = [{ name: "AI repo", dir: root }];
  for (const repo of config.repos) {
    const dir = join(root, repo.path);
    if (repo.path === ".") {
      ready.push(repo);
      continue;
    }
    if (!existsSync(join(dir, ".git"))) {
      if (!uninitialised.includes(repo.path))
        c.add("warn", repo.name, `${repo.path} is not a git checkout`);
      continue;
    }
    ready.push(repo);
    checkouts.push({ name: repo.name, dir });
  }
  for (const { name, dir } of checkouts) {
    const dirty = await dirtyPaths(dir);
    c.add(
      dirty.length > 0 ? "warn" : "ok",
      `${name} working tree`,
      dirty.length > 0
        ? `${dirty.length} uncommitted path(s): ${dirty.slice(0, 3).join(", ")}${dirty.length > 3 ? ", …" : ""}`
        : "clean",
      dirty.length > 0 ? "commit or stash before `approve` and `update`" : undefined,
    );
    const hook = await prePushState(dir);
    if (hook === "installed") c.add("ok", `${name} pre-push hook`, "installed");
    else if (hook === "foreign-hooks-path")
      c.add(
        "warn",
        `${name} pre-push hook`,
        "core.hooksPath points outside .git; agents are still blocked by their git environment",
      );
    else
      c.add(
        "fail",
        `${name} pre-push hook`,
        hook,
        "loomwright init (reinstalls hooks, idempotent)",
      );
  }
  return ready;
}

type ScriptLookup =
  | { readonly kind: "body"; readonly body: string }
  | { readonly kind: "absent" }
  | { readonly kind: "unreadable"; readonly error: string };

function errnoOf(err: unknown): unknown {
  return typeof err === "object" && err !== null && "code" in err ? err.code : undefined;
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function packageScript(dir: string, name: string): ScriptLookup {
  let text: string;
  try {
    text = readFileSync(join(dir, "package.json"), "utf8");
  } catch (err: unknown) {
    // A missing package.json is normal outside Node; any other read error is worth reporting.
    return errnoOf(err) === "ENOENT"
      ? { kind: "absent" }
      : { kind: "unreadable", error: messageOf(err) };
  }
  try {
    const pkg = JSON.parse(text) as { scripts?: Record<string, unknown> };
    const value = pkg.scripts?.[name];
    return typeof value === "string" ? { kind: "body", body: value } : { kind: "absent" };
  } catch (err: unknown) {
    return { kind: "unreadable", error: messageOf(err) };
  }
}

const WRITE_FLAG = /(^|\s)(--write|--fix|--apply|-w)(\s|$)/;

function checkWriteModeScripts(
  c: Checks,
  root: string,
  config: FactoryConfig,
  repos: readonly RepoConfig[],
): void {
  c.in("gates");
  for (const repo of repos.filter((r) => r.role === "code")) {
    const dir = join(root, repo.path);
    for (const type of GATE_TYPES) {
      const name = config.gates.scripts[type];
      if (name === undefined) continue;
      // An override (a command or "skip") replaces the script lookup entirely.
      if (config.gates.overrides[repo.name]?.[type] !== undefined) continue;
      const script = packageScript(dir, name);
      if (script.kind === "unreadable") {
        c.add(
          "warn",
          `${repo.name} ${type} script`,
          `package.json cannot be read (${script.error}); the gate script cannot be checked`,
          "fix the JSON in package.json",
        );
        continue;
      }
      if (script.kind === "body" && WRITE_FLAG.test(script.body)) {
        c.add(
          "warn",
          `${repo.name} ${type} script`,
          `\`${name}\` writes files: ${script.body}`,
          `set gates.overrides.${repo.name}.${type} to a check-only variant (it replaces the script lookup), or point gates.scripts.${type} at a check-only variant`,
        );
      }
    }
  }
}

function checkGates(
  c: Checks,
  root: string,
  config: FactoryConfig,
  repos: readonly RepoConfig[],
): GateRow[] {
  c.in("gates");
  const rows: GateRow[] = [];
  const pathDirs = (process.env.PATH ?? "").split(delimiter);
  for (const repo of repos.filter((r) => r.role === "code")) {
    const dir = join(root, repo.path);
    const plan = resolveGates({
      config,
      repo,
      worktree: dir,
      mode: "full",
      base: "HEAD",
      changed: [],
      files: worktreeFiles(dir),
    });
    const missingTools = new Set<string>();
    for (const g of plan.gates) {
      rows.push({
        repo: repo.name,
        type: g.type,
        ...(g.name === undefined ? {} : { name: g.name }),
        cwd: g.cwd,
        command: g.command,
        source: g.source,
      });
      const dirs = [...g.binDirs.map((b) => join(dir, g.cwd, b)), join(dir, g.cwd), ...pathDirs];
      for (const exe of gateExecutables(g.command)) if (!onPath(exe, dirs)) missingTools.add(exe);
    }
    for (const g of plan.missing)
      rows.push({ repo: repo.name, type: g.type, cwd: g.cwd, problem: g.reason });
    for (const g of plan.skipped)
      rows.push({ repo: repo.name, type: g.type, cwd: g.cwd, problem: g.reason });
    if (plan.missing.length > 0) {
      c.add(
        "fail",
        repo.name,
        `no command for ${plan.missing.map((g) => g.type).join(", ")}`,
        `add a script (gates.scripts) or gates.overrides.${repo.name}`,
      );
    }
    if (missingTools.size > 0) {
      c.add(
        "fail",
        `${repo.name} toolchain`,
        `not found: ${[...missingTools].sort().join(", ")}`,
        "install them, or run the repo's install step (node_modules/.bin, .venv/bin count)",
      );
    }
    const loose = looseTsconfig(dir, plan.gates);
    if (loose !== undefined)
      c.add(
        "warn",
        `${repo.name} strict`,
        `${loose} does not enable "strict": the types gate checks only what the project's config enforces`,
        `set "compilerOptions": { "strict": true } in ${loose}`,
      );
    if (plan.missing.length === 0 && missingTools.size === 0) {
      c.add("ok", repo.name, `${plan.gates.length} gate command(s) resolved, toolchain present`);
    }
  }
  return rows;
}

/**
 * The tsconfig next to the types gate, when it does not turn on `strict` (audit G8). The
 * gate keeps the project's own settings (forcing `--strict` would fail every task on old
 * code); doctor says so instead. A config that `extends` another is not second-guessed.
 */
function looseTsconfig(dir: string, gates: readonly ResolvedGate[]): string | undefined {
  // The types gate of a TypeScript project, directly `tsc` or a script that runs it.
  const gate = gates.find((g) => g.type === "types");
  if (gate === undefined || /--strict\b/.test(gate.command)) return undefined;
  const rel = join(gate.cwd, "tsconfig.json");
  let text: string;
  try {
    text = readFileSync(join(dir, rel), "utf8");
  } catch {
    // An unreadable tsconfig is not second-guessed.
    return undefined;
  }
  const tsconfig = parseJsonc(text).value as
    | { extends?: unknown; compilerOptions?: { strict?: unknown } }
    | undefined;
  if (tsconfig === undefined || tsconfig.extends !== undefined) return undefined;
  return tsconfig.compilerOptions?.strict === true ? undefined : rel;
}

function checkContext(c: Checks, root: string, config: FactoryConfig): void {
  c.in("context");
  const paths = allInstructionPaths(config);
  const missing = paths.filter((p) => !existsSync(join(root, p)));
  if (missing.length > 0)
    c.add(
      "warn",
      "instructions",
      `missing: ${missing.join(", ")}`,
      "create the files or remove them from instructions",
    );
  else c.add("ok", "instructions", `${paths.length} path(s) injected into sessions`);

  const names = [
    ...Object.values(config.skills.roles).flat(),
    ...Object.values(config.skills.repos).flat(),
  ];
  if (names.length > 0) {
    const found = new Set<string>();
    for (const source of config.skills.sources) {
      const dir = join(root, source);
      if (!existsSync(dir)) continue;
      try {
        for (const name of readdirSync(dir)) {
          const skill = join(dir, name, "SKILL.md");
          if (existsSync(skill)) found.add(name);
        }
      } catch {
        // A source that is a file, not a directory, is reported by the missing check below.
      }
    }
    const unknown = [...new Set(names)].filter((n) => !found.has(n));
    if (unknown.length > 0)
      c.add(
        "warn",
        "skills",
        `not found in ${config.skills.sources.join(", ")}: ${unknown.join(", ")}`,
        "add the skill under .opencode/skills/ or remove it from skills.roles",
      );
    else c.add("ok", "skills", `${new Set(names).size} skill(s) configured`);
  }
  const legacy = join(root, ".factory", "legacy");
  if (existsSync(legacy)) {
    const stamps = readdirSync(legacy).sort();
    c.add("ok", "legacy setup", `${stamps.length} archived set(s) under .factory/legacy/`);
  }
}

function checkRelease(c: Checks, root: string, config: FactoryConfig): void {
  c.in("release");
  if (!config.release.detect) {
    c.add("ok", "release", "detection disabled");
    return;
  }
  const found: string[] = [];
  for (const file of [
    ".release-please-config.json",
    ".goreleaser.yaml",
    ".goreleaser.yml",
    ".changeset/config.json",
    ".github/workflows",
    ".gitlab-ci.yml",
  ]) {
    if (existsSync(join(root, file))) found.push(file);
  }
  for (const repo of config.repos.filter((r) => r.path !== ".")) {
    for (const file of ["release-please-config.json", ".goreleaser.yaml", ".gitlab-ci.yml"]) {
      if (existsSync(join(root, repo.path, file))) found.push(`${repo.path}/${file}`);
    }
  }
  if (found.length === 0) c.add("ok", "release", "no release tooling detected");
  else
    c.add(
      "ok",
      "release",
      `detected ${found.join(", ")}; commits stay local and the factory does not edit release workflows`,
    );
}

async function checkArtifacts(c: Checks, root: string, config: FactoryConfig): Promise<void> {
  c.in("artifacts");
  if (config.artifacts.mode === "local") {
    c.add("ok", "records", "local (reports, approvals and usage stay in .factory/)");
    return;
  }
  const kinds = (["reports", "approvals", "usage"] as const).filter((k) => config.artifacts[k]);
  if (kinds.length === 0) {
    c.add("warn", "records", "artifacts.mode is git but every kind is disabled");
    return;
  }
  if (!existsSync(join(root, ARTIFACTS_DIR))) {
    c.add(
      "warn",
      "records",
      `${ARTIFACTS_DIR}/ does not exist yet`,
      "loomwright artifacts sync --all",
    );
    return;
  }
  // --no-index: a tracked record must not hide an ignore rule that would drop new ones.
  const ignored =
    (await git(["check-ignore", "-q", "--no-index", ARTIFACTS_DIR], { cwd: root })).code === 0;
  if (ignored) {
    c.add(
      "warn",
      "records",
      `${ARTIFACTS_DIR}/ is gitignored, so records will not travel`,
      `remove the ignore rule or set artifacts.mode to "local"`,
    );
    return;
  }
  const count = committedRecords(root);
  const dirty = (
    await git(["status", "--porcelain", "--", ARTIFACTS_DIR], { cwd: root })
  ).stdout.trim();
  if (dirty !== "") {
    c.add(
      "warn",
      "records",
      `${count} file(s) in ${ARTIFACTS_DIR}/, some uncommitted`,
      "commit them, or run `loomwright artifacts sync <id>`",
    );
    return;
  }
  c.add("ok", "records", `${count} file(s) in ${ARTIFACTS_DIR}/ (${kinds.join(", ")})`);
}

function checkCaches(c: Checks, root: string): void {
  c.in("caches");
  const factory = join(root, ".factory");
  for (const [name, path] of [
    ["dependency caches", join(factory, "cache")],
    ["worktrees", join(factory, "worktrees")],
    ["logs", join(factory, "logs")],
    ["backups", join(factory, "backups")],
  ] as const) {
    if (!existsSync(path)) continue;
    c.add("ok", name, formatBytes(dirSize(path)));
  }
}

/** Warns for each configured model (roles, overrides, agents, fallback) without a price. */
export function checkBudgetPrices(c: CheckSink, config: FactoryConfig): void {
  c.in("budget");
  const uses = new Map<string, string[]>();
  const add = (model: string, where: string) => {
    const list = uses.get(model);
    if (list === undefined) uses.set(model, [where]);
    else list.push(where);
  };
  for (const [where, model] of modelEntries(config)) add(model, where);
  for (const model of config.models.fallback) add(model, "fallback");
  for (const agent of config.agents) {
    if (agent.model !== undefined) add(agent.model, `agent ${agent.id}`);
  }
  const prices = effectivePrices(config.tokens.prices);
  for (const [model, where] of [...uses.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (priceFor(model, prices) !== undefined) continue;
    c.add(
      "warn",
      "unpriced model",
      `${model} has no built-in or configured price (used by ${where.join(", ")})`,
      `add tokens.prices["${model}"] with input/output rates or choose a priced model`,
    );
  }
}

async function checkModels(c: Checks, root: string, config: FactoryConfig): Promise<void> {
  c.in("credentials");
  const configured = modelEntries(config);
  const providers = credentialProviders(config);
  const runtime = createRuntime({ root, config, changeId: "doctor" });
  const credentials = await runtime.listCredentials();
  if (!credentials.ok) {
    c.add(
      "warn",
      "stored",
      credentials.problem,
      "check `opencode auth export`, or export the provider key",
    );
  } else {
    const stored = credentials.credentials;
    const found = [...new Set(stored.map((entry) => entry.provider))];
    if (stored.length === 0)
      c.add("ok", "stored", `none for ${providers.join(", ")}; using environment variables only`);
    else c.add("ok", "stored", `${stored.length} credential(s) for ${found.join(", ")}`);
  }

  // Same curated environment as the server the pipeline starts (credentials of named
  // providers only), with a throwaway database so doctor stays read-only. The adapter
  // imports stored credentials into that database exactly as the runtime imports its own.
  const models = await runtime.listModels();
  if (models.warning !== undefined) c.add("warn", "import", models.warning);
  if (!models.ok) {
    c.in("models");
    c.add("warn", "models", models.problem);
    return;
  }
  c.in("models");
  const available = new Set(models.models);
  for (const [role, model] of configured) {
    const id = model.split("#")[0] ?? model;
    if (available.has(id)) c.add("ok", role, model);
    else
      c.add(
        "fail",
        role,
        `${model} is not available to opencode`,
        `set the provider's credentials (env or \`opencode auth login\`) or change the model in factory.config.jsonc`,
      );
  }
}

/** Source extensions of all profiles: what the graph indexes without an LLM backend. */
const CODE_EXTENSIONS = new Set(Object.values(PROFILES).flatMap((p) => p.extensions));

async function checkGraph(
  c: Checks,
  root: string,
  config: FactoryConfig,
  lock: Lock | undefined,
): Promise<void> {
  c.in("graph");
  const status = graphStatus(root);
  if (status.state === "missing") {
    c.add("warn", "graph", "not built yet", "loomwright graph");
    return;
  }
  if (
    status.state === "unsupported" ||
    (lock && lock.graph.schemaVersion !== GRAPHIFY.graphSchemaVersion)
  ) {
    c.add(
      "fail",
      "graph",
      "format differs from what this factory reads",
      "loomwright update --tools",
    );
    return;
  }
  const [graphify] = await checkTools(["graphify"], root);
  const drift = graphRebuildReason(status, graphify?.version);
  if (drift !== undefined) {
    c.add("warn", "graph", drift, "loomwright graph --full");
    return;
  }
  const age = `${Math.round(status.ageMs / 60_000)} min old`;
  const built = status.builtAtCommit;
  if (built === undefined) {
    c.add("ok", "graph", age);
    return;
  }
  // Graphify keeps built_at_commit when nothing it indexes changed, so only code changes
  // (and moved submodule pointers) since that commit make the graph stale.
  const diff = await git(["diff", "--name-only", `${built}..HEAD`], { cwd: root });
  if (diff.code !== 0) {
    c.add(
      "warn",
      "graph",
      `${age}, built at an unknown commit (${built.slice(0, 12)})`,
      "loomwright graph --full",
    );
    return;
  }
  const submodules = new Set(config.repos.filter((r) => r.path !== ".").map((r) => r.path));
  const stale = diff.stdout
    .split("\n")
    .filter((f) => f !== "" && !f.startsWith("openspec/"))
    .filter((f) => !INSTALL_PATHS.some((p) => f === p || f.startsWith(`${p}/`)))
    .filter((f) => submodules.has(f) || CODE_EXTENSIONS.has(extname(f)));
  if (stale.length > 0) {
    c.add(
      "warn",
      "graph",
      `${age}; ${stale.length} code path(s) changed since it was built: ${stale.slice(0, 3).join(", ")}${stale.length > 3 ? ", …" : ""}`,
      "loomwright graph",
    );
  } else {
    c.add(
      "ok",
      "graph",
      `${age}, no code changes since it was built${status.meta ? ` (${status.meta.nodes} nodes)` : ""}`,
    );
  }
}

function checkChanges(c: Checks, root: string): void {
  c.in("changes");
  const lock = readOrCorrupt(() => readActive(root));
  const queued = readOrCorrupt(() => readQueue(root));
  const active = lock.value;
  const queue = queued.value?.entries.map((e) => e.changeId) ?? [];
  if (lock.corrupt) c.add("fail", "active", lock.corrupt.message, lock.corrupt.fix);
  else if (active === undefined) c.add("ok", "active", "none");
  else if (driverAlive(active)) c.add("ok", "active", `${active.changeId} (running)`);
  else
    c.add(
      "warn",
      "active",
      `${active.changeId} holds the lock but nothing is driving it`,
      `loomwright resume ${active.changeId}`,
    );
  if (queued.corrupt) c.add("fail", "queue", queued.corrupt.message, queued.corrupt.fix);
  else if (queue.length > 0) c.add("ok", "queue", queue.join(", "));
  const scan = scanRuns(root);
  for (const bad of scan.corrupt) c.add("fail", `run ${bad.id}`, bad.error.message, bad.error.fix);
  // A workspace that already has OpenSpec changes but no factory run is being adopted.
  const pending = unadoptedChanges(root);
  if (scan.runs.length === 0 && pending.length > 0)
    c.add(
      "warn",
      "unadopted",
      `${pending.length} pending OpenSpec change${pending.length === 1 ? "" : "s"}: ${pending
        .slice(0, 5)
        .map((change) => change.id)
        .join(", ")}${pending.length > 5 ? ", …" : ""}`,
      "loomwright adopt --all",
    );
}

/** Proxy variables seen applied to a 127.0.0.1 provider (docs/research/opencode-e2e.md). */
const PROXY_VARS = [
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "http_proxy",
  "https_proxy",
  "all_proxy",
];

function checkEnvironment(c: Checks, env: NodeJS.ProcessEnv): void {
  c.in("environment");
  const proxies = PROXY_VARS.filter((v) => (env[v] ?? "") !== "");
  if (proxies.length > 0)
    c.add(
      "warn",
      "proxy",
      `${proxies.join(", ")} set: opencode was seen sending local (127.0.0.1) provider traffic through a proxy despite NO_PROXY`,
      "unset them for loomwright runs if a local provider fails",
    );
  // Graphify must never refresh files in $HOME or call an LLM backend (tooling.md G9).
  const graphify = toolEnv("graphify");
  if (graphify.GRAPHIFY_NO_AUTO_REFRESH === "1" && graphify.GRAPHIFY_BACKEND === "none")
    c.add("ok", "graphify env", "no auto-refresh, no LLM backend");
  else
    c.add("fail", "graphify env", "graphify runs without its safety variables", "report this bug");
}

/** The sink `checkSandbox` reports into; `Checks` implements it. */
export interface CheckSink {
  in(section: string): unknown;
  add(status: CheckStatus, name: string, detail: string, fix?: string): void;
}

export interface SandboxCheckOptions {
  /** Workspace root used when describing the active policy. */
  readonly root?: string;
  readonly platform?: NodeJS.Platform;
  readonly env?: NodeJS.ProcessEnv;
  readonly availability?: SandboxAvailability;
  /** Injectable selection for tests; defaults to `selectSandboxBackend`. */
  readonly selectBackend?: (
    setting: SandboxSetting,
    platform: NodeJS.Platform,
    availability: SandboxAvailability,
  ) => SandboxSelection;
  /** Injectable self-test for tests; defaults to `runSandboxSelfTest`. */
  readonly selfTest?: (
    backend: SandboxBackend,
    config: FactoryConfig,
  ) => Promise<SandboxSelfTestResult>;
}

function sandboxUnavailableFix(setting: SandboxSetting, platform: NodeJS.Platform): string {
  if (platform === "win32") {
    switch (setting) {
      case "docker":
      case "podman":
        return "run on macOS or Linux; the container backends need POSIX host paths";
      case "off":
      case "auto":
      case "macos":
      case "bubblewrap":
        return "Windows has no sandbox backend; agent shells fall back to the parser and edit-scope check";
      default: {
        const unhandled: never = setting;
        throw new Error(`unhandled sandbox setting: ${String(unhandled)}`);
      }
    }
  }
  switch (setting) {
    case "off":
      return 'set security.sandbox to "auto" (or "macos", "bubblewrap", "docker", "podman")';
    case "auto":
      if (platform === "darwin")
        return "restore /usr/bin/sandbox-exec, or set security.sandbox to an available backend";
      if (platform === "linux")
        return "install bubblewrap (bwrap), or set security.sandbox to an available backend";
      return 'set security.sandbox to "docker" or "podman" (or run on macOS/Linux where auto works)';
    case "macos":
      return platform === "darwin"
        ? "restore /usr/bin/sandbox-exec, or set security.sandbox to an available backend"
        : 'run on macOS, or set security.sandbox to "auto" or an available backend';
    case "bubblewrap":
      return platform === "linux"
        ? "install bubblewrap (bwrap), or set security.sandbox to an available backend"
        : 'run on Linux, or set security.sandbox to "auto" or an available backend';
    case "docker":
      return "install docker and put it on PATH";
    case "podman":
      return "install podman and put it on PATH";
    default: {
      const unhandled: never = setting;
      throw new Error(`unhandled sandbox setting: ${String(unhandled)}`);
    }
  }
}

export async function checkSandbox(
  c: CheckSink,
  config: FactoryConfig,
  options: SandboxCheckOptions = {},
): Promise<void> {
  c.in("security");
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const root = options.root ?? process.cwd();
  const availability = options.availability ?? detectSandboxAvailability(platform, env, existsSync);
  // Selection reads only the workspace setting: ignore the process nesting marker.
  const selection = (options.selectBackend ?? selectSandboxBackend)(
    config.security.sandbox,
    platform,
    availability,
  );
  const selected = selection.backend;
  if (selected === undefined) {
    const reason =
      selection.reason ?? `security.sandbox is "${config.security.sandbox}": no backend selected`;
    const detail =
      config.security.sandbox === "off"
        ? `${reason}; agent shells and gates run unsandboxed`
        : reason;
    c.add("warn", "sandbox", detail, sandboxUnavailableFix(config.security.sandbox, platform));
    c.in("install");
    return;
  }
  // The selected container runs the configured image, not the schema default.
  const backend =
    selected.id === "docker" || selected.id === "podman"
      ? containerBackend(selected.id, { image: config.security.container.image })
      : selected;
  const policy: SandboxPolicy = {
    workspace: root,
    writable: [root],
    network: effectiveNetwork(config.security.network, "shell"),
    denySecretReads: true,
  };
  const network = policy.network ?? "allow";
  const enforcement =
    backend.id === "macos"
      ? "writes, credential paths and git helpers are enforced; security.network is not enforced on macOS"
      : `writes and credential paths are enforced; network ${network === "deny" ? "denied" : "allowed"}`;
  let described: string;
  try {
    described = backend.describe(policy);
  } catch (err: unknown) {
    c.add(
      "warn",
      "sandbox",
      `container backend configuration is invalid: ${messageOf(err)}`,
      "fix security.container.image",
    );
    c.in("install");
    return;
  }
  c.add("ok", "sandbox", `agent shells and gates run under ${described}; ${enforcement}`);

  const selfTest =
    options.selfTest ??
    ((chosen: SandboxBackend, cfg: FactoryConfig) =>
      runSandboxSelfTest(chosen, { env, image: cfg.security.container.image }));
  const result = await selfTest(backend, config);
  c.add(result.status, "sandbox self-test", result.detail, result.fix);
  c.in("install");
}

export async function runDoctor(root: string): Promise<DoctorReport> {
  const c = new Checks("tools");
  const lock = readLock(root);
  let config: FactoryConfig | undefined;
  let configFailure: FactoryError | undefined;
  if (lock !== undefined) {
    try {
      config = loadConfig(root).config;
    } catch (err) {
      if (!(err instanceof FactoryError)) throw err;
      configFailure = err;
    }
  }
  await checkToolsAndLock(c, root, lock, config);
  const uninitialised: string[] = [];
  c.in("install");
  if (lock === undefined) {
    c.add("fail", "install", "loomwright is not installed here", "loomwright init");
    return { checks: c.list, gates: [], uninitialised };
  }
  if (config === undefined) {
    c.add(
      "fail",
      "config",
      configFailure?.message ?? "config could not be read",
      configFailure?.details.join("; ") || undefined,
    );
    return { checks: c.list, gates: [], uninitialised };
  }
  c.add("ok", "config", `schemaVersion ${config.schemaVersion}, layout ${config.layout}`);
  await checkSandbox(c, config, { root });
  checkEnvironment(c, process.env);
  const signing = await checkCommitSigning(root, config);
  c.in("tools").add(signing.status, "commit signing", signing.detail, signing.fix);
  c.in("install");
  checkManaged(c, root, config);
  const repos = await checkRepos(c, root, config, uninitialised);
  checkWriteModeScripts(c, root, config, repos);
  const gates = checkGates(c, root, config, repos);
  c.in("gates");
  for (const w of prismaTypedSqlWarnings(root, config))
    c.add("warn", `${w.repo} prisma`, w.detail, w.fix);
  checkContext(c, root, config);
  checkRelease(c, root, config);
  await checkArtifacts(c, root, config);
  checkCaches(c, root);
  checkBudgetPrices(c, config);
  await checkModels(c, root, config);
  await checkGraph(c, root, config, lock);
  checkChanges(c, root);
  return { checks: c.list, gates, uninitialised };
}
