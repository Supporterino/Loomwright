import { existsSync, readdirSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { SandboxPolicy } from "./sandbox.ts";

/** Shared read-denied and workspace-secret masking for mount-based backends. */

export interface MaskDirEntry {
  readonly name: string;
  readonly directory: boolean;
  readonly symlink?: boolean;
}

export interface MaskHost {
  exists(path: string): boolean;
  isDirectory(path: string): boolean;
  readdir(path: string): readonly MaskDirEntry[];
}

/** Build a `MaskHost` from injectable host filesystem seams, swallowing lookup errors. */
export function maskHostFrom(
  options: {
    readonly exists?: (path: string) => boolean;
    readonly isDirectory?: (path: string) => boolean;
    readonly readdir?: (path: string) => readonly MaskDirEntry[];
  } = {},
): MaskHost {
  return {
    exists: options.exists ?? existsSync,
    isDirectory:
      options.isDirectory ??
      ((path) => {
        try {
          return statSync(path).isDirectory();
        } catch {
          // A missing or unreadable path is not a directory.
          return false;
        }
      }),
    readdir:
      options.readdir ??
      ((path) => {
        try {
          return readdirSync(path, { withFileTypes: true }).map((entry) => ({
            name: entry.name,
            directory: entry.isDirectory(),
            symlink: entry.isSymbolicLink(),
          }));
        } catch {
          // An unreadable directory exposes nothing.
          return [];
        }
      }),
  };
}

export interface MaskMount {
  readonly path: string;
}

const ENV_EXAMPLES = new Set(["example", "sample", "template", "dist", "defaults"]);
const SECRET_DIR = /(^|\/)\.factory\/opencode$/i;
const SKIP_SCAN_NAMES = new Set([
  ".git",
  "node_modules",
  "vendor",
  "target",
  "dist",
  "build",
  ".cache",
]);
const SKIP_SCAN_DIRS = new Set([
  ".factory/cache",
  ".factory/runs",
  ".factory/logs",
  ".factory/build",
  ".factory/worktrees",
]);

export function isSecretBasename(name: string): boolean {
  const lower = name.toLowerCase();
  if (lower === ".env") return true;
  if (lower.startsWith(".env.")) return !ENV_EXAMPLES.has(lower.slice(5));
  if (lower === ".netrc" || lower === ".git-credentials" || lower === ".pypirc") return true;
  if (/^id_(rsa|dsa|ecdsa|ed25519)/.test(lower)) return true;
  if (lower.includes("kubeconfig")) return true;
  return lower.endsWith(".tfstate") || lower.endsWith(".tfstate.backup");
}

/** Whether the workspace secret scan visits `path` (inside `root`, not in a skipped directory). */
export function workspaceScanCovers(root: string, path: string): boolean {
  const rel = relative(resolve(root), resolve(path));
  if (rel === "") return true;
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return false;
  let relPath = "";
  for (const part of rel.split(sep)) {
    relPath = relPath === "" ? part : `${relPath}/${part}`;
    if (SKIP_SCAN_NAMES.has(part) || SKIP_SCAN_DIRS.has(relPath)) return false;
  }
  return true;
}

export function collectSecretPaths(
  host: MaskHost,
  root: string,
  rel: string,
  add: (path: string) => void,
): void {
  const dir = rel === "" ? root : resolve(root, rel);
  const entries = [...host.readdir(dir)].sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  );
  for (const entry of entries) {
    const relPath = rel === "" ? entry.name : `${rel}/${entry.name}`;
    const path = resolve(root, relPath);
    if (SECRET_DIR.test(relPath)) {
      add(path);
      continue;
    }
    if (isSecretBasename(entry.name)) {
      add(path);
      continue;
    }
    if (!entry.directory || entry.symlink === true) continue;
    if (SKIP_SCAN_NAMES.has(entry.name) || SKIP_SCAN_DIRS.has(relPath)) continue;
    collectSecretPaths(host, root, relPath, add);
  }
}

export interface SecretScanHost extends MaskHost {
  /** Directory mtime in milliseconds; `null` when the directory is missing or unreadable. */
  mtimeMs(path: string): number | null;
}

export interface SecretScanCache {
  /** Secret paths under `root`, rescanned only when a scanned directory mtime changes. */
  scan(root: string): readonly string[];
}

interface ScannedDir {
  readonly path: string;
  readonly mtimeMs: number | null;
}

interface SecretScanEntry {
  readonly dirs: readonly ScannedDir[];
  readonly secrets: readonly string[];
}

/** Cache secret scans per root; a change to any visited directory's mtime invalidates it. */
export function createSecretScanCache(host: SecretScanHost): SecretScanCache {
  const entries = new Map<string, SecretScanEntry>();
  return {
    scan(root: string): readonly string[] {
      const resolved = resolve(root);
      const cached = entries.get(resolved);
      if (cached?.dirs.every((dir) => host.mtimeMs(dir.path) === dir.mtimeMs) === true) {
        return cached.secrets;
      }
      const dirs: ScannedDir[] = [];
      const secrets: string[] = [];
      const recording: MaskHost = {
        exists: (path) => host.exists(path),
        isDirectory: (path) => host.isDirectory(path),
        readdir: (path) => {
          const mtimeMs = host.mtimeMs(path);
          dirs.push({ path, mtimeMs });
          return host.readdir(path);
        },
      };
      collectSecretPaths(recording, resolved, "", (path) => {
        secrets.push(path);
      });
      entries.set(resolved, { dirs, secrets });
      return secrets;
    },
  };
}

/** Whether `path` is `parent` or below it; used to mask anything visible through a mount. */
function isUnder(path: string, parent: string): boolean {
  const rel = relative(resolve(parent), resolve(path));
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function isVisible(path: string, mounts: readonly MaskMount[]): boolean {
  return mounts.some((mount) => isUnder(path, mount.path) || isUnder(mount.path, path));
}

/** Paths to mask after mounts: visible `readDenied` plus secrets under writable roots. */
export function collectMaskPaths(
  policy: SandboxPolicy,
  mounts: readonly MaskMount[],
  host: MaskHost,
  secretRoots: readonly string[] = policy.writable,
): string[] {
  const normalizedMounts = mounts.map((mount) => ({ path: resolve(mount.path) }));
  const masked: string[] = [];
  const maskedSet = new Set<string>();
  const addMask = (raw: string): void => {
    const path = resolve(raw);
    if (maskedSet.has(path) || !host.exists(path)) return;
    maskedSet.add(path);
    masked.push(path);
  };
  for (const raw of policy.readDenied ?? []) {
    const path = resolve(raw);
    if (isVisible(path, normalizedMounts)) addMask(path);
  }
  if (policy.denySecretReads === true && policy.readDeniedScanned !== true) {
    for (const raw of secretRoots) {
      const root = resolve(raw);
      if (host.exists(root)) collectSecretPaths(host, root, "", addMask);
    }
  }
  return masked;
}
