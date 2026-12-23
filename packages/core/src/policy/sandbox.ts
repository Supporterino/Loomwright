import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { SANDBOX_EXEC } from "./sandbox-macos.ts";

/**
 * OS sandbox for code agents control: their shell commands and the gates (ADR-0026). The
 * shell parser judges what a command says; the sandbox enforces what any program it starts
 * may do, however it was written (Python, a script, a symlink trick).
 *
 * macOS: `sandbox-exec` with a Seatbelt profile (`sandbox-macos.ts`). Other platforms: none
 * yet (`doctor` warns).
 */

export { macosBackend, SANDBOX_EXEC, sandboxArgv, seatbeltProfile } from "./sandbox-macos.ts";

export type SandboxSetting = "auto" | "off";

/**
 * Whether to sandbox on this machine. `AI_FACTORY_SANDBOX` carries the state: `wrapped` means
 * the current command already runs inside a profile and macOS cannot nest one, `off` means the
 * setting is disabled for this process (for example the opencode server's).
 */
export function sandboxEnabled(
  setting: SandboxSetting,
  platform: NodeJS.Platform = process.platform,
  exists: (p: string) => boolean = existsSync,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const marker = env.AI_FACTORY_SANDBOX;
  if (marker === "wrapped" || marker === "off") return false;
  return setting !== "off" && platform === "darwin" && exists(SANDBOX_EXEC);
}

export interface SandboxBackend {
  readonly id: "macos" | "bubblewrap" | "docker" | "podman";
  detect(): boolean;
  /** The argv that runs `command` under this backend; pure, runs nothing. */
  wrap(command: readonly string[], policy: SandboxPolicy): string[];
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
  /**
   * Agent shells: secret files in the workspace (`.env`, keys, `.netrc`) are unreadable, so
   * globs, recursive greps and scripts cannot reach them either (audit S11). Gates keep reading
   * them: test runners such as Vite load `.env` on their own.
   */
  readonly denySecretReads?: boolean;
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

/**
 * Git directories a worktree needs to write for `git status`/`git add`: its own admin dir
 * (`.git` file → gitdir) and the shared object store. Refs, config and hooks stay read-only.
 */
export function gitWritableDirs(worktree: string): string[] {
  const dotGit = join(worktree, ".git");
  let gitDir = dotGit;
  try {
    const text = readFileSync(dotGit, "utf8");
    const m = text.match(/^gitdir:\s*(.+)$/m);
    if (m?.[1]) gitDir = isAbsolute(m[1].trim()) ? m[1].trim() : resolve(worktree, m[1].trim());
  } catch {
    // `.git` is a directory (a plain checkout): its index and objects live there.
    return [join(dotGit, "index"), join(dotGit, "index.lock"), join(dotGit, "objects")];
  }
  let common = gitDir;
  try {
    const rel = readFileSync(join(gitDir, "commondir"), "utf8").trim();
    common = isAbsolute(rel) ? rel : resolve(gitDir, rel);
  } catch {
    // Not a linked worktree: the gitdir is the common dir.
  }
  return [gitDir, join(common, "objects")];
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

/**
 * The policy for programs working in one checkout (an agent's worktree, or a gate's): write
 * the checkout except factory files and `.git`, plus git's index/objects and `extra`.
 */
export function checkoutPolicy(
  workspace: string,
  dir: string,
  extra: readonly string[] = [],
  home: string | undefined = process.env.HOME,
): SandboxPolicy {
  return {
    workspace,
    writable: [dir],
    readOnly: protectedInWorktree(dir),
    writableInside: [...gitWritableDirs(dir), ...extra],
    ...(home === undefined ? {} : { home }),
  };
}
