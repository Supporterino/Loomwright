import { existsSync, readdirSync, statSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";
import type { SandboxBackend, SandboxPolicy } from "./sandbox.ts";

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
  ".pyenv",
  "go/pkg/mod",
] as const;

/** Mirrors `scrubList()` in `runtime/credentials.ts`: no agent program may see these. */
const SCRUB_ENV = [
  "OPENCODE_PASSWORD",
  "OPENCODE_SERVER_PASSWORD",
  "OPENCODE_DB",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_BASE_URL",
  "OPENAI_API_KEY",
  "OPENAI_BASE_URL",
  "OPENAI_ORG_ID",
  "GOOGLE_GENERATIVE_AI_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "GOOGLE_CLOUD_PROJECT",
  "GOOGLE_CLOUD_LOCATION",
  "VERTEX_LOCATION",
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "AWS_REGION",
  "AWS_PROFILE",
  "AWS_BEARER_TOKEN_BEDROCK",
  "AZURE_API_KEY",
  "AZURE_RESOURCE_NAME",
  "AZURE_OPENAI_API_KEY",
  "AZURE_OPENAI_ENDPOINT",
  "OPENROUTER_API_KEY",
  "MISTRAL_API_KEY",
  "GROQ_API_KEY",
  "XAI_API_KEY",
  "DEEPSEEK_API_KEY",
  "GITLAB_TOKEN",
  "GITLAB_INSTANCE_URL",
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "GL_TOKEN",
  "BITBUCKET_TOKEN",
  "SSH_AUTH_SOCK",
] as const;

const UNSET_ENV = [...new Set(SCRUB_ENV)].sort();

const ENV_EXAMPLES = new Set(["example", "sample", "template", "dist", "defaults"]);
const SECRET_DIR = /(^|\/)\.factory\/opencode$/i;

export interface BubblewrapDirEntry {
  readonly name: string;
  readonly directory: boolean;
  readonly symlink?: boolean;
}

export interface BubblewrapArgvOptions {
  /** The `bwrap` executable; defaults to PATH lookup, then `/usr/bin/bwrap`. */
  readonly bwrapPath?: string;
  /** Environment for PATH lookup and the existing `GIT_CONFIG_COUNT`. */
  readonly env?: NodeJS.ProcessEnv;
  /** Injectable host filesystem for deterministic argv tests. */
  readonly exists?: (path: string) => boolean;
  readonly isDirectory?: (path: string) => boolean;
  readonly readdir?: (path: string) => readonly BubblewrapDirEntry[];
}

interface Host {
  exists(path: string): boolean;
  isDirectory(path: string): boolean;
  readdir(path: string): readonly BubblewrapDirEntry[];
}

interface Mount {
  readonly mode: "ro" | "rw";
  readonly path: string;
}

const normPath = (path: string): string => resolve(path);

/** Resolve `bwrap` from PATH, then fall back to `/usr/bin/bwrap`; undefined when absent. */
export function resolveBwrapPath(
  env: NodeJS.ProcessEnv = process.env,
  exists: (path: string) => boolean = existsSync,
): string | undefined {
  for (const dir of (env.PATH ?? "").split(delimiter)) {
    if (dir === "") continue;
    const candidate = join(dir, "bwrap");
    if (exists(candidate)) return candidate;
  }
  return exists(BWRAP_FALLBACK) ? BWRAP_FALLBACK : undefined;
}

/** Bubblewrap runs only on Linux with a `bwrap` executable. */
export function detectBwrap(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  exists: (path: string) => boolean = existsSync,
): boolean {
  return platform === "linux" && resolveBwrapPath(env, exists) !== undefined;
}

function hostOf(options: BubblewrapArgvOptions): Host {
  const exists = options.exists ?? existsSync;
  return {
    exists,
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

function gitConfigCount(env: NodeJS.ProcessEnv): number {
  const raw = env.GIT_CONFIG_COUNT;
  if (raw === undefined || !/^\d+$/.test(raw)) return 0;
  const count = Number(raw);
  return Number.isSafeInteger(count) ? count : 0;
}

function isSecretBasename(name: string): boolean {
  const lower = name.toLowerCase();
  if (lower === ".env") return true;
  if (lower.startsWith(".env.")) return !ENV_EXAMPLES.has(lower.slice(5));
  if (lower === ".netrc" || lower === ".git-credentials" || lower === ".pypirc") return true;
  if (/^id_(rsa|dsa|ecdsa|ed25519)/.test(lower)) return true;
  if (lower.includes("kubeconfig")) return true;
  return lower.endsWith(".tfstate") || lower.endsWith(".tfstate.backup");
}

function collectSecretPaths(
  host: Host,
  root: string,
  rel: string,
  add: (path: string) => void,
): void {
  const dir = rel === "" ? root : join(root, rel);
  const entries = [...host.readdir(dir)].sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  );
  for (const entry of entries) {
    const relPath = rel === "" ? entry.name : `${rel}/${entry.name}`;
    const path = join(root, relPath);
    if (SECRET_DIR.test(relPath)) {
      add(path);
      continue;
    }
    if (isSecretBasename(entry.name)) {
      add(path);
      continue;
    }
    if (!entry.directory || entry.symlink === true) continue;
    if (entry.name === "node_modules" || entry.name === ".git") continue;
    collectSecretPaths(host, root, relPath, add);
  }
}

/** Whether `path` is `parent` or below it; used to mask anything visible through a mount. */
function isUnder(path: string, parent: string): boolean {
  if (path === parent) return true;
  const prefix = parent.endsWith("/") ? parent : `${parent}/`;
  return path.startsWith(prefix);
}

function isVisible(path: string, mounts: readonly Mount[]): boolean {
  return mounts.some((mount) => isUnder(path, mount.path) || isUnder(mount.path, path));
}

/** Build the `bwrap` argv for `command` under `policy`; pure, never spawns anything. */
export function bubblewrapArgv(
  command: readonly string[],
  policy: SandboxPolicy,
  options: BubblewrapArgvOptions = {},
): string[] {
  const host = hostOf(options);
  const env = options.env ?? process.env;
  const bwrapPath = options.bwrapPath ?? resolveBwrapPath(env, host.exists) ?? BWRAP_FALLBACK;
  const home = policy.home === undefined ? undefined : normPath(policy.home);

  const mounts: Mount[] = [];
  const seenMounts = new Set<string>();
  const addMount = (mode: Mount["mode"], raw: string): void => {
    const path = normPath(raw);
    const key = `${mode}:${path}`;
    if (seenMounts.has(key) || !host.exists(path)) return;
    seenMounts.add(key);
    mounts.push({ mode, path });
  };

  for (const path of SYSTEM_RO_BINDS) addMount("ro", path);
  if (home !== undefined) {
    for (const sub of TOOLCHAIN_RO_SUBPATHS) addMount("ro", join(home, sub));
  }
  for (const path of policy.writable) addMount("rw", path);
  for (const path of policy.readOnly ?? []) addMount("ro", path);
  for (const path of policy.writableInside ?? []) addMount("rw", path);

  const masked: string[] = [];
  const maskedSet = new Set<string>();
  const addMask = (raw: string): void => {
    const path = normPath(raw);
    if (maskedSet.has(path) || !host.exists(path)) return;
    maskedSet.add(path);
    masked.push(path);
  };
  for (const raw of policy.readDenied ?? []) {
    const path = normPath(raw);
    if (isVisible(path, mounts)) addMask(path);
  }
  if (policy.denySecretReads === true) {
    for (const raw of policy.writable) {
      const root = normPath(raw);
      if (host.exists(root)) collectSecretPaths(host, root, "", addMask);
    }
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
  for (const path of masked) {
    if (host.isDirectory(path)) argv.push("--tmpfs", path);
    else argv.push("--ro-bind", "/dev/null", path);
  }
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
  wrap: (command, policy) => bubblewrapArgv(command, policy),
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
