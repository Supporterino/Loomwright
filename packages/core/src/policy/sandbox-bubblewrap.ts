import { existsSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { scrubList } from "../runtime/credentials.ts";
import { realPathOf } from "./realpath.ts";
import type { SandboxBackend, SandboxPolicy } from "./sandbox.ts";
import { findOnPath } from "./sandbox-lookup.ts";
import { collectMaskPaths, type MaskDirEntry, maskHostFrom } from "./sandbox-mask.ts";
import { resolveMountOverrides } from "./sandbox-mounts.ts";

/**
 * Bubblewrap (`bwrap`) backend for Linux agent shells and gates (ADR-0065). It builds a new
 * mount namespace with only the policy's writable paths and read-only system/toolchain roots;
 * `$HOME` and host `/tmp` are never mounted as such.
 */

export const BWRAP_FALLBACK = "/usr/bin/bwrap";

/** Host system roots mounted read-only, in this order. */
const SYSTEM_RO_BINDS = ["/usr", "/bin", "/sbin", "/lib", "/lib64", "/etc", "/opt"] as const;

/** Host toolchain roots mounted read-only when the policy names a home directory. */
const TOOLCHAIN_RO_SUBPATHS = [
  ".bun",
  ".rustup",
  ".cargo/bin",
  ".cargo/registry",
  ".cargo/git",
  ".nvm",
  ".local/share/mise",
  ".local/bin",
  ".pyenv",
  "go/bin",
  "go/pkg/mod",
] as const;

/** `scrubList()` plus the SSH agent socket: no agent program may see these. */
const UNSET_ENV = [...new Set([...scrubList(), "SSH_AUTH_SOCK"])].sort();

export type BubblewrapDirEntry = MaskDirEntry;

export interface BubblewrapArgvOptions {
  /** The `bwrap` executable; defaults to PATH lookup, then `/usr/bin/bwrap`. */
  readonly bwrapPath?: string;
  /** Environment for PATH lookup and the existing `GIT_CONFIG_COUNT`. */
  readonly env?: NodeJS.ProcessEnv;
  /** Injectable host filesystem for deterministic argv tests. */
  readonly exists?: (path: string) => boolean;
  readonly isDirectory?: (path: string) => boolean;
  readonly readdir?: (path: string) => readonly BubblewrapDirEntry[];
  readonly realpath?: (path: string) => string;
}

interface Mount {
  readonly mode: "ro" | "rw";
  readonly path: string;
}

const normPath = (path: string): string => resolve(path);

const isStrictAncestor = (parent: string, child: string): boolean => {
  const rel = relative(parent, child);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
};

/**
 * Directories bwrap creates inside its private `/tmp` tmpfs as mount parents. They must be
 * made read-only after mounting so commands cannot write siblings of the writable mounts.
 * Directories inside another mount (for example a worktree) keep their host permissions.
 */
function privateTmpParents(mountPoints: readonly string[]): string[] {
  const mounts = new Set(mountPoints.map(normPath));
  const parents = new Set<string>();
  for (const mount of mounts) {
    if (!isStrictAncestor("/tmp", mount)) continue;
    const parts = relative("/tmp", mount).split("/");
    let current = "/tmp";
    for (let index = 0; index < parts.length - 1; index++) {
      current = join(current, parts[index] ?? "");
      if (mounts.has(current)) break;
      parents.add(current);
    }
  }
  return [...parents].sort();
}

/** Resolve `bwrap` from PATH, then fall back to `/usr/bin/bwrap`; undefined when absent. */
export function resolveBwrapPath(
  env: NodeJS.ProcessEnv = process.env,
  exists: (path: string) => boolean = existsSync,
): string | undefined {
  return (
    findOnPath("bwrap", env, exists, "linux") ??
    (exists(BWRAP_FALLBACK) ? BWRAP_FALLBACK : undefined)
  );
}

/** Bubblewrap runs only on Linux with a `bwrap` executable. */
export function detectBwrap(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  exists: (path: string) => boolean = existsSync,
): boolean {
  return platform === "linux" && resolveBwrapPath(env, exists) !== undefined;
}

function gitConfigCount(env: NodeJS.ProcessEnv): number {
  const raw = env.GIT_CONFIG_COUNT;
  if (raw === undefined || !/^\d+$/.test(raw)) return 0;
  const count = Number(raw);
  return Number.isSafeInteger(count) ? count : 0;
}

/** Build the `bwrap` argv for `command` under `policy`; pure, never spawns anything. */
export function bubblewrapArgv(
  command: readonly string[],
  policy: SandboxPolicy,
  options: BubblewrapArgvOptions = {},
): string[] {
  const host = maskHostFrom(options);
  const env = options.env ?? process.env;
  const bwrapPath = options.bwrapPath ?? resolveBwrapPath(env, host.exists) ?? BWRAP_FALLBACK;
  const home = policy.home === undefined ? undefined : normPath(policy.home);
  const realpath = options.realpath ?? realPathOf;
  const realMounts = new Map<string, string>();
  const realMountOf = (path: string): string => {
    const cached = realMounts.get(path);
    if (cached !== undefined) return cached;
    const real = normPath(realpath(path));
    realMounts.set(path, real);
    return real;
  };
  /**
   * A destination under an existing mount can already exist there as a host symlink, and
   * bwrap refuses to mount on a symlink destination. Resolve such paths to their target
   * inside a mounted root, or skip them when the target escapes every mount.
   */
  const resolveNested = (path: string, current: readonly Mount[]): string | undefined => {
    if (!current.some((mount) => isStrictAncestor(mount.path, path))) return path;
    const real = normPath(realpath(path));
    if (real === path) return path;
    for (const mount of current) {
      const realMount = realMountOf(mount.path);
      if (!isStrictAncestor(realMount, real)) continue;
      return resolve(mount.path, relative(realMount, real));
    }
    return undefined;
  };

  const mounts: Mount[] = [];
  const seenMounts = new Set<string>();
  const addMount = (mode: Mount["mode"], raw: string): void => {
    const candidate = normPath(raw);
    // shortcut: an absent readOnly path inside a rw worktree gets no read-only bind because
    // mounting a missing destination creates a placeholder in the worktree; a sandboxed
    // command can create it. Upgrade to a read-only placeholder mount if bwrap can reserve
    // absent paths off-host.
    if (!host.exists(candidate)) return;
    const path = resolveNested(candidate, mounts);
    if (path === undefined) return;
    const key = `${mode}:${path}`;
    if (seenMounts.has(key)) return;
    seenMounts.add(key);
    mounts.push({ mode, path });
  };

  for (const path of SYSTEM_RO_BINDS) addMount("ro", path);
  if (home !== undefined) {
    for (const sub of TOOLCHAIN_RO_SUBPATHS) addMount("ro", join(home, sub));
  }
  const overrides = resolveMountOverrides(policy, host);
  const readOnly = overrides.readOnly;
  const writablePaths = policy.writable.map(normPath);
  for (const path of readOnly) {
    if (writablePaths.some((writable) => isStrictAncestor(normPath(path), writable)))
      addMount("ro", path);
  }
  for (const path of policy.writable) addMount("rw", path);
  for (const path of overrides.promoted) addMount("rw", path);
  for (const path of readOnly) addMount("ro", path);
  for (const path of policy.writableInside ?? []) addMount("rw", path);

  const masked: { path: string; directory: boolean }[] = [];
  const maskedPaths = new Set<string>();
  for (const raw of collectMaskPaths(policy, mounts, host)) {
    const path = resolveNested(normPath(raw), mounts);
    if (path === undefined || maskedPaths.has(path)) continue;
    maskedPaths.add(path);
    masked.push({ path, directory: host.isDirectory(path) });
  }

  const argv: string[] = [
    bwrapPath,
    "--die-with-parent",
    "--unshare-pid",
    "--unshare-ipc",
    "--unshare-uts",
    "--proc",
    "/proc",
    "--dev",
    "/dev",
    "--tmpfs",
    "/tmp",
  ];
  for (const mount of mounts) {
    if (mount.mode === "ro") argv.push("--ro-bind", mount.path, mount.path);
    else argv.push("--bind", mount.path, mount.path);
  }
  for (const mask of masked) {
    if (mask.directory) argv.push("--tmpfs", mask.path);
    else argv.push("--ro-bind", "/dev/null", mask.path);
  }
  const mountPoints = [...mounts.map((mount) => mount.path), ...masked.map((mask) => mask.path)];
  for (const parent of privateTmpParents(mountPoints)) {
    argv.push("--chmod", "0555", parent);
  }
  argv.push("--remount-ro", "/", "--cap-drop", "ALL");
  if (policy.network === "deny") argv.push("--unshare-net");
  for (const name of UNSET_ENV) argv.push("--unsetenv", name);
  const count = gitConfigCount(env);
  argv.push(
    "--setenv",
    "GIT_ASKPASS",
    "/bin/false",
    "--setenv",
    "SSH_ASKPASS",
    "/bin/false",
    "--setenv",
    "GIT_TERMINAL_PROMPT",
    "0",
    "--setenv",
    "GIT_CONFIG_COUNT",
    String(count + 1),
    "--setenv",
    `GIT_CONFIG_KEY_${count}`,
    "credential.helper",
    "--setenv",
    `GIT_CONFIG_VALUE_${count}`,
    "",
    "--",
    ...command,
  );
  return argv;
}

/** Linux bubblewrap (`bwrap`): mount and namespace confinement with explicit writable mounts. */
export const bubblewrapBackend: SandboxBackend = {
  id: "bubblewrap",
  detect: () => detectBwrap(),
  wrap: (command, policy, env) => {
    // Resolve bwrap from the factory's PATH, never the child environment the command runs with.
    const bwrapPath = resolveBwrapPath(process.env, existsSync) ?? BWRAP_FALLBACK;
    return bubblewrapArgv(command, policy, { bwrapPath, ...(env === undefined ? {} : { env }) });
  },
  describe: (policy) => {
    const network =
      policy.network === "deny" ? "network namespace unshared (--unshare-net)" : "network allowed";
    return (
      "Linux bubblewrap (bwrap): mount namespace confinement with PID, IPC and UTS namespaces; " +
      `private /tmp; read-only system and toolchain binds; writable mounts only from the policy; ` +
      `${network}; read-denied masks; git credential helpers and SSH disabled`
    );
  },
};
