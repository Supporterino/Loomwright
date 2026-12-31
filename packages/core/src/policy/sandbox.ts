import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { SANDBOX_HOME_READ_DENY } from "./sandbox-home-deny.ts";
import { SANDBOX_EXEC } from "./sandbox-macos.ts";
import {
  createSecretScanCache,
  type MaskHost,
  type SecretScanHost,
  workspaceScanCovers,
} from "./sandbox-mask.ts";
import { detectSandboxAvailability, selectSandboxBackend } from "./sandbox-select.ts";

/**
 * OS sandbox for code agents control: their shell commands and the gates (ADR-0026). The
 * shell parser judges what a command says; the sandbox enforces what any program it starts
 * may do, however it was written (Python, a script, a symlink trick).
 *
 * macOS: `sandbox-exec` with a Seatbelt profile (`sandbox-macos.ts`). Linux: `bwrap`
 * (`sandbox-bubblewrap.ts`). Docker and Podman containers are opt-in (`sandbox-container.ts`).
 */

export { SANDBOX_HOME_READ_DENY } from "./sandbox-home-deny.ts";
export { macosBackend, SANDBOX_EXEC, sandboxArgv, seatbeltProfile } from "./sandbox-macos.ts";
export type {
  NetworkSetting,
  SandboxAvailability,
  SandboxPhase,
  SandboxSelection,
} from "./sandbox-select.ts";
export {
  detectSandboxAvailability,
  effectiveNetwork,
  selectSandboxBackend,
} from "./sandbox-select.ts";

export type SandboxSetting = "auto" | "off" | "bubblewrap" | "docker" | "podman" | "macos";

/**
 * Whether to sandbox on this machine. `AI_FACTORY_SANDBOX` carries the state: `wrapped` means
 * the current command already runs inside a profile and cannot nest one, `off` means the
 * setting is disabled for this process (for example the opencode server's). Backend tokens
 * (`seatbelt`, `bubblewrap`, `docker`, `podman`) are not nesting markers; selection decides.
 */
export function sandboxEnabled(
  setting: SandboxSetting,
  platform: NodeJS.Platform = process.platform,
  exists: (p: string) => boolean = existsSync,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const marker = env.AI_FACTORY_SANDBOX;
  if (marker === "wrapped" || marker === "off") return false;
  const availability = detectSandboxAvailability(platform, env, exists);
  return selectSandboxBackend(setting, platform, availability, env).backend !== undefined;
}

export interface SandboxBackend {
  readonly id: "macos" | "bubblewrap" | "docker" | "podman";
  detect(): boolean;
  /**
   * The argv that runs `command` under this backend; pure, runs nothing. `env` is the
   * environment the wrapped command runs with, so injected entries append to its indices.
   */
  wrap(command: readonly string[], policy: SandboxPolicy, env?: NodeJS.ProcessEnv): string[];
  /** One line naming the backend and what it enforces for `policy`. */
  describe(policy: SandboxPolicy): string;
}

export interface SandboxPolicy {
  /** The workspace root: nothing in it is writable except `writable`. */
  readonly workspace: string;
  /** Directories the sandboxed programs may write (the session's worktree, caches, …). */
  readonly writable: readonly string[];
  /** Paths inside `writable` that stay read-only (factory files, `.git`). */
  readonly readOnly?: readonly string[];
  /** Paths inside `readOnly` that are writable again (git's index and objects, caches). */
  readonly writableInside?: readonly string[];
  /** Credential paths no sandboxed program may read. */
  readonly readDenied?: readonly string[];
  readonly home?: string;
  /** The effective network mode for this command. */
  readonly network?: "allow" | "deny";
  /** Environment variable names the sandbox may pass through. */
  readonly envPassthrough?: readonly string[];
  /** Working directory for the command; containers default to `writable[0] ?? workspace`. */
  readonly cwd?: string;
  /**
   * Directories prepended to the command PATH inside backends that keep their own PATH
   * (containers preserve the image PATH); native backends already receive them via `env`.
   */
  readonly pathPrepend?: readonly string[];
  /**
   * Agent shells: secret files in the workspace (`.env`, keys, `.netrc`) are unreadable, so
   * globs, recursive greps and scripts cannot reach them either (audit S11). Gates keep reading
   * them: test runners such as Vite load `.env` on their own.
   */
  readonly denySecretReads?: boolean;
  /**
   * `readDenied` already includes the workspace secret scan (credential paths and workspace
   * secrets), so mount backends skip walking the writable roots again.
   */
  readonly readDeniedScanned?: boolean;
}

const shQuote = (s: string): string => `'${s.replace(/'/g, "'\\''")}'`;

/** `argv` run under the profile. */
export function wrapShell(argv: readonly string[]): string {
  return `exec ${argv.map(shQuote).join(" ")}`;
}

/** A shell command line that runs `command` with `shell -c` under the profile. */
export function sandboxCommand(profile: string, shell: string, command: string): string {
  return `exec ${shQuote(SANDBOX_EXEC)} -p ${shQuote(profile)} ${shQuote(shell)} -c ${shQuote(command)}`;
}

interface GitDirs {
  readonly admin: string;
  readonly common: string;
}

/** Resolve a linked worktree's admin and common git dirs; undefined for a plain `.git` dir. */
function linkedGitDirs(worktree: string): GitDirs | undefined {
  const dotGit = join(worktree, ".git");
  let admin = dotGit;
  try {
    const text = readFileSync(dotGit, "utf8");
    const m = text.match(/^gitdir:\s*(.+)$/m);
    if (m?.[1]) admin = isAbsolute(m[1].trim()) ? m[1].trim() : resolve(worktree, m[1].trim());
  } catch {
    // `.git` is a directory (a plain checkout): its index and objects live there.
    return undefined;
  }
  let common = admin;
  try {
    const rel = readFileSync(join(admin, "commondir"), "utf8").trim();
    common = isAbsolute(rel) ? rel : resolve(admin, rel);
  } catch {
    // Not a linked worktree: the gitdir is the common dir.
  }
  return { admin, common };
}

/**
 * Git directories a worktree needs to write for `git status`/`git add`: its own admin dir
 * (`.git` file → gitdir) and the shared object store. Refs, config and hooks stay read-only.
 */
export function gitWritableDirs(worktree: string): string[] {
  const dotGit = join(worktree, ".git");
  const dirs = linkedGitDirs(worktree);
  if (dirs === undefined) {
    return [join(dotGit, "index"), join(dotGit, "index.lock"), join(dotGit, "objects")];
  }
  return [dirs.admin, join(dirs.common, "objects")];
}

/**
 * The shared git dir (HEAD, refs, config) a linked worktree must read; undefined when `.git`
 * is its own directory. Callers mount it read-only so git can resolve refs and config.
 */
export function gitCommonDir(worktree: string): string | undefined {
  const dirs = linkedGitDirs(worktree);
  return dirs !== undefined && dirs.common !== dirs.admin ? dirs.common : undefined;
}

/** Factory-owned paths inside a worktree (single-repo layout) that agents must not write. */
export function protectedInWorktree(worktree: string): string[] {
  return [
    ".git",
    ".opencode",
    ".agents/skills",
    ".factory",
    "factory-records",
    "AGENTS.md",
    "factory.config.jsonc",
    "factory.lock.json",
    "openspec/specs",
    ".gitmodules",
  ].map((p) => join(worktree, p));
}

/** Workspace secret candidates always named even when absent. */
const WORKSPACE_SECRET_ROOTS = [
  ".env",
  ".netrc",
  ".git-credentials",
  ".pypirc",
  "id_rsa",
  "id_dsa",
  "id_ecdsa",
  "id_ed25519",
  ".kube/config",
  ".factory/opencode",
] as const;

const scanHost: MaskHost = {
  exists: existsSync,
  isDirectory: (path) => {
    try {
      return statSync(path).isDirectory();
    } catch {
      // A missing or unreadable path is not a directory.
      return false;
    }
  },
  readdir: (path) => {
    try {
      return readdirSync(path, { withFileTypes: true }).map((entry) => ({
        name: entry.name,
        directory: entry.isDirectory(),
        symlink: entry.isSymbolicLink(),
      }));
    } catch {
      // A missing or unreadable directory exposes nothing.
      return [];
    }
  },
};

const secretScanCache = createSecretScanCache({
  exists: scanHost.exists,
  isDirectory: scanHost.isDirectory,
  readdir: scanHost.readdir,
  mtimeMs: (path) => {
    try {
      return statSync(path).mtimeMs;
    } catch {
      // A missing or unreadable directory is recorded as absent.
      return null;
    }
  },
} satisfies SecretScanHost);

/**
 * Paths no sandboxed program may read: `$HOME` credential paths plus workspace secret files
 * (agent shells only; example/template env files stay readable).
 */
export function sandboxReadDenied(
  workspace: string,
  home: string | undefined = process.env.HOME,
  includeWorkspaceSecrets = true,
  extraSecretRoots: readonly string[] = [],
): string[] {
  const denied: string[] = [];
  const add = (path: string): void => {
    if (!denied.includes(path)) denied.push(path);
  };
  if (home !== undefined) {
    for (const rel of SANDBOX_HOME_READ_DENY) add(join(home, rel));
  }
  if (includeWorkspaceSecrets) {
    for (const rel of WORKSPACE_SECRET_ROOTS) add(join(workspace, rel));
    for (const path of secretScanCache.scan(workspace)) add(path);
    for (const root of extraSecretRoots) {
      if (!workspaceScanCovers(workspace, root)) {
        for (const path of secretScanCache.scan(root)) add(path);
      }
    }
  }
  return denied;
}

/** Environment variable names the sandbox may pass through (caches and safe session vars). */
export const SANDBOX_ENV_PASSTHROUGH = [
  "npm_config_cache",
  "npm_config_store_dir",
  "BUN_INSTALL_CACHE_DIR",
  "YARN_CACHE_FOLDER",
  "UV_CACHE_DIR",
  "GOMODCACHE",
  "GOCACHE",
  "GOLANGCI_LINT_CACHE",
  "CARGO_TARGET_DIR",
  "PATH",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "LC_MESSAGES",
  "LC_NUMERIC",
  "LC_TIME",
  "LC_COLLATE",
  "LC_MONETARY",
  "TMPDIR",
  "CI",
  "NO_COLOR",
  "TERM",
] as const;

/** A mutable copy of the shared environment passthrough names for a policy. */
export function envPassthroughNames(): string[] {
  return [...SANDBOX_ENV_PASSTHROUGH];
}

/**
 * Values of the cache environment variables shared by agent shells, gates and installs;
 * creates each directory so sandbox mounts find it.
 */
export function cacheEnvFor(root: string, repoName: string): Record<string, string> {
  const cache = join(root, ".factory", "cache");
  const env = {
    npm_config_cache: join(cache, "npm"),
    npm_config_store_dir: join(cache, "pnpm-store"),
    BUN_INSTALL_CACHE_DIR: join(cache, "bun"),
    YARN_CACHE_FOLDER: join(cache, "yarn"),
    UV_CACHE_DIR: join(cache, "uv"),
    GOMODCACHE: join(cache, "go", "mod"),
    GOCACHE: join(cache, "go", "build"),
    GOLANGCI_LINT_CACHE: join(cache, "golangci-lint"),
    CARGO_TARGET_DIR: join(cache, "cargo-target", repoName),
  };
  for (const dir of Object.values(env)) mkdirSync(dir, { recursive: true });
  return env;
}

/** One shell-line `export NAME='value';` per entry, quoted for the shell. */
export function shellEnvExports(env: Readonly<Record<string, string>>): string {
  return Object.entries(env)
    .map(([name, value]) => `export ${name}=${shQuote(value)}; `)
    .join("");
}

export interface CheckoutPolicyOptions {
  /** Effective network mode for this command; defaults to `"allow"`. */
  readonly network?: "allow" | "deny";
  /** Agent shells deny workspace secret reads too; gates keep reading `.env` (default false). */
  readonly denySecretReads?: boolean;
  /**
   * Walk the workspace to add secret files to `readDenied` (mount backends); Seatbelt enforces
   * them with regex rules and never reads `readDenied`, so macOS shells skip the walk.
   */
  readonly scanWorkspaceSecrets?: boolean;
}

/**
 * The policy for programs working in one checkout (an agent's worktree, or a gate's): write
 * the checkout except factory files and `.git`, plus git's index/objects and `extra`.
 */
export function checkoutPolicy(
  workspace: string,
  dir: string,
  extra: readonly string[] = [],
  home: string | undefined = process.env.HOME,
  options: CheckoutPolicyOptions = {},
): SandboxPolicy {
  const denySecretReads = options.denySecretReads === true;
  const scan = denySecretReads && options.scanWorkspaceSecrets !== false;
  const commonGitDir = gitCommonDir(dir);
  return {
    workspace,
    writable: [dir],
    readOnly: [...protectedInWorktree(dir), ...(commonGitDir === undefined ? [] : [commonGitDir])],
    writableInside: [...gitWritableDirs(dir), ...extra],
    readDenied: sandboxReadDenied(workspace, home, scan, scan ? [dir] : []),
    ...(scan ? { readDeniedScanned: true } : {}),
    ...(home === undefined ? {} : { home }),
    network: options.network ?? "allow",
    envPassthrough: envPassthroughNames(),
    denySecretReads,
  };
}
