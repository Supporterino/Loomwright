import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { FactoryConfig, Language } from "../config/schema.ts";
import { PROFILES, type Profile } from "../profiles/index.ts";
import { writeJsonAtomic } from "../state/files.ts";

/**
 * Definitions a change runs on (§10): taken at `approve` (again at activation if missing), so
 * an `update --force` while it waits or runs does not change them (audit P18). Agents are also
 * fixed by the change's own branch, which `update` never commits to (audit P17).
 * - Agents: copied into `.factory/worktrees/<id>/.opencode/agents/`. opencode prefers the
 *   closest `.opencode/agents` to a session's directory (verified with 2.1.2 and 2.2.0), so
 *   every task session in the change's worktrees keeps its original prompts and permissions.
 * - Gates: the config's gate settings and every profile's gate table, in the run folder.
 */

export interface GateSnapshot {
  readonly factoryVersion: string;
  readonly gates: FactoryConfig["gates"];
  readonly tables: Record<Language, Profile["gates"]>;
}

const gateFile = (root: string, id: string): string =>
  join(root, ".factory", "runs", id, "snapshot", "gates.json");

export function snapshotDefinitions(
  root: string,
  id: string,
  config: FactoryConfig,
  factoryVersion: string,
  /** Approval replaces an older snapshot; activation only fills a missing one. */
  replace = false,
): void {
  const snapshotRoot = join(root, ".factory", "worktrees", id, ".opencode");
  const agents = join(root, ".opencode", "agents");
  const target = join(snapshotRoot, "agents");
  const skills = join(root, ".opencode", "skills");
  const skillTarget = join(snapshotRoot, "skills");
  if (replace) {
    rmSync(snapshotRoot, { recursive: true, force: true });
    rmSync(gateFile(root, id), { force: true });
  }
  if (existsSync(agents) && !existsSync(target)) {
    mkdirSync(target, { recursive: true });
    cpSync(agents, target, { recursive: true });
  }
  // The skills the change was approved with, including project skills it imports.
  if (existsSync(skills) && !existsSync(skillTarget)) {
    mkdirSync(skillTarget, { recursive: true });
    cpSync(skills, skillTarget, { recursive: true });
  }
  if (!existsSync(gateFile(root, id))) {
    writeJsonAtomic(gateFile(root, id), buildGateSnapshot(config, factoryVersion));
  }
}

export function buildGateSnapshot(config: FactoryConfig, factoryVersion: string): GateSnapshot {
  const tables = Object.fromEntries(
    (Object.keys(PROFILES) as Language[]).map((l) => [l, PROFILES[l].gates]),
  ) as Record<Language, Profile["gates"]>;
  return { factoryVersion, gates: config.gates, tables };
}

type Plain = Record<string, unknown>;
const isPlain = (v: unknown): v is Plain =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** JSON with object keys sorted, so equal values serialise equally. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    isPlain(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v,
  );
}

export function gateSnapshotHash(s: GateSnapshot): string {
  return createHash("sha256").update(canonical(s)).digest("hex");
}

/** Dotted paths of the leaves (non-objects, arrays included) that differ. */
function diffPaths(a: unknown, b: unknown, path: string): string[] {
  if (isPlain(a) && isPlain(b)) {
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
    return keys.flatMap((k) => diffPaths(a[k], b[k], `${path}.${k}`));
  }
  return canonical(a) === canonical(b) ? [] : [path];
}

export function refreshGateSnapshot(
  root: string,
  id: string,
  config: FactoryConfig,
  factoryVersion: string,
): { oldHash: string; newHash: string; changed: string[] } {
  const old = loadGateSnapshot(root, id);
  // The old snapshot's version records the run's version; keep it.
  const next = buildGateSnapshot(config, old?.factoryVersion ?? factoryVersion);
  writeJsonAtomic(gateFile(root, id), next);
  const changed = (["gates", "tables"] as const).flatMap((k) => diffPaths(old?.[k], next[k], k));
  return {
    oldHash: old === undefined ? "" : gateSnapshotHash(old),
    newHash: gateSnapshotHash(next),
    changed,
  };
}

/** Top-level keys of `gates` that differ from the snapshot; [] without a snapshot. */
export function gateDrift(root: string, id: string, config: FactoryConfig): string[] {
  const old = loadGateSnapshot(root, id);
  if (old === undefined) return [];
  const a: Plain = { ...old.gates };
  const b: Plain = { ...config.gates };
  return [...new Set([...Object.keys(a), ...Object.keys(b)])]
    .filter((k) => canonical(a[k]) !== canonical(b[k]))
    .sort();
}

export function loadGateSnapshot(root: string, id: string): GateSnapshot | undefined {
  const file = gateFile(root, id);
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as GateSnapshot) : undefined;
}

/**
 * At close: drop the agent snapshot and the change's worktree folders once no task
 * worktree is left in them. The gate snapshot stays with the run as a record.
 */
export function dropAgentSnapshot(root: string, id: string): void {
  const dir = join(root, ".factory", "worktrees", id);
  rmSync(join(dir, ".opencode"), { recursive: true, force: true });
  if (!existsSync(dir)) return;
  for (const repo of readdirSync(dir)) {
    const repoDir = join(dir, repo);
    if (readdirSync(repoDir).length === 0) rmSync(repoDir, { recursive: true });
  }
  if (readdirSync(dir).length === 0) rmSync(dir, { recursive: true });
}
