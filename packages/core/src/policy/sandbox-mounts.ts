import { basename, dirname, isAbsolute, relative, resolve } from "node:path";
import type { SandboxPolicy } from "./sandbox.ts";
import type { MaskHost } from "./sandbox-mask.ts";

/** Shared mount adjustments for backends that cannot bind paths that do not exist yet. */

export interface MountOverrides {
  /** Read-only parents promoted to writable so a missing child (git's index.lock) can be created. */
  readonly promoted: readonly string[];
  /** Policy read-only paths with promoted parents removed and their existing siblings protected. */
  readonly readOnly: readonly string[];
}

const isStrictAncestor = (parent: string, child: string): boolean => {
  const rel = relative(parent, child);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
};

export interface MissingReadOnlyPath {
  readonly path: string;
  readonly directory: boolean;
}

/** Protected paths without a file-like name are directories (tmpfs); dotted names are files. */
function looksLikeDirectory(path: string): boolean {
  const name = basename(path);
  if (name === ".git" || name === ".gitmodules") return false;
  return !name.includes(".", 1);
}

/**
 * Missing `readOnly` paths inside a mounted writable path would otherwise be creatable through
 * the rw bind. Backends reserve them with an empty read-only placeholder mask.
 * shortcut: the absent mount target is created by the runtime inside the rw bind; upgrade if a
 * backend can reserve absent paths without touching the host.
 */
export function missingReadOnlyPaths(
  policy: SandboxPolicy,
  host: MaskHost,
  writable: readonly string[],
): MissingReadOnlyPath[] {
  const writablePaths = writable.map((path) => resolve(path));
  if (writablePaths.length === 0) return [];
  const missing: MissingReadOnlyPath[] = [];
  const seen = new Set<string>();
  for (const raw of policy.readOnly ?? []) {
    const path = resolve(raw);
    if (seen.has(path) || host.exists(path)) continue;
    if (!writablePaths.some((parent) => isStrictAncestor(parent, path))) continue;
    seen.add(path);
    missing.push({ path, directory: looksLikeDirectory(path) });
  }
  return missing;
}

/**
 * A missing writableInside child of a read-only directory (git's `.git/index.lock`) cannot be
 * bind-mounted. Promote its existing parent to writable and keep that parent's other existing
 * children read-only (`.git/refs`, `.git/config`, `.git/hooks`).
 * shortcut: new files directly in the promoted parent become creatable; upgrade to per-file
 * mounts if a backend can bind paths that do not exist yet.
 */
export function resolveMountOverrides(policy: SandboxPolicy, host: MaskHost): MountOverrides {
  const readOnly = (policy.readOnly ?? []).map((path) => resolve(path));
  const readOnlySet = new Set(readOnly);
  const writable = policy.writable.map((path) => resolve(path));
  const writableInside = (policy.writableInside ?? []).map((path) => resolve(path));
  const promoted: string[] = [];
  for (const path of writableInside) {
    if (host.exists(path)) continue;
    const parent = dirname(path);
    if (!readOnlySet.has(parent) || !host.exists(parent) || promoted.includes(parent)) continue;
    promoted.push(parent);
  }
  if (promoted.length === 0) return { promoted: [], readOnly };

  const protectedPaths: string[] = [];
  for (const parent of promoted) {
    const entries = [...host.readdir(parent)].sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    );
    for (const entry of entries) {
      const child = resolve(parent, entry.name);
      const covered = [...writableInside, ...writable].some(
        (candidate) => candidate === child || isStrictAncestor(child, candidate),
      );
      if (!covered) protectedPaths.push(child);
    }
  }

  const promotedSet = new Set(promoted);
  const adjusted: string[] = [];
  const seen = new Set<string>();
  const add = (path: string): void => {
    if (seen.has(path) || promotedSet.has(path)) return;
    seen.add(path);
    adjusted.push(path);
  };
  for (const path of readOnly) add(path);
  for (const path of protectedPaths) add(path);
  return { promoted, readOnly: adjusted };
}
