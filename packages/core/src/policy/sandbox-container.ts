import { existsSync, readdirSync, statSync } from "node:fs";
import { delimiter, isAbsolute, join, relative, resolve } from "node:path";
import type { SandboxBackend, SandboxPolicy } from "./sandbox.ts";
import { SANDBOX_HOME_READ_DENY } from "./sandbox-home-deny.ts";
import { collectMaskPaths, type MaskDirEntry, type MaskHost } from "./sandbox-mask.ts";
import { resolveMountOverrides } from "./sandbox-mounts.ts";

/**
 * Docker/Podman sandbox backend. The container runs with a read-only root filesystem, only
 * policy-selected mounts, a private `/tmp`, forwarded `envPassthrough` names and the effective
 * network; images are never built or pulled (`--pull=never`). The image must supply toolchains.
 */

export type ContainerKind = "docker" | "podman";

export const DEFAULT_CONTAINER_IMAGE = "loomwright/toolchains:latest";

export class ContainerImageError extends Error {
  constructor(image: string) {
    super(
      `security.container.image must be a non-empty image reference without whitespace or a ` +
        `leading "-" (got ${JSON.stringify(image)})`,
    );
    this.name = "ContainerImageError";
  }
}

export class ContainerPolicyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ContainerPolicyError";
  }
}

/** Validate the configured image reference; rejects empty, whitespace and option-like values. */
export function validateContainerImage(image: string): string {
  if (image.length === 0 || /\s/.test(image) || image.startsWith("-")) {
    throw new ContainerImageError(image);
  }
  return image;
}

export interface ContainerBackendOptions {
  /** Image reference; defaults to `loomwright/toolchains:latest`. Validated by `wrap`/`describe`. */
  readonly image?: string;
  /** Host uid for `--user`; defaults to the process uid or 1000. */
  readonly uid?: number;
  /** Host gid for `--user`; defaults to the process gid or 1000. */
  readonly gid?: number;
  /** Existence check for mount sources; defaults to `existsSync`. */
  readonly exists?: (path: string) => boolean;
  /** Injectable host filesystem for masking read-denied paths in tests. */
  readonly isDirectory?: (path: string) => boolean;
  readonly readdir?: (path: string) => readonly MaskDirEntry[];
  /** Binary lookup for `detect`; defaults to searching `PATH`. */
  readonly which?: (binary: ContainerKind) => string | undefined;
  /** Platform used for the `PATH` lookup; defaults to `process.platform`. */
  readonly platform?: NodeJS.Platform;
}

const RUNTIME_SOCKETS = ["/var/run/docker.sock", "/run/podman/podman.sock"];

/** Credential helpers and SSH are disabled and pushes are blocked inside the container. */
const DENIAL_ENV = [
  "GIT_ASKPASS=/bin/false",
  "SSH_ASKPASS=/bin/false",
  "GIT_TERMINAL_PROMPT=0",
  "SSH_AUTH_SOCK=",
  "GIT_CONFIG_COUNT=2",
  "GIT_CONFIG_KEY_0=url.loomwright-push-blocked://.pushInsteadOf",
  "GIT_CONFIG_VALUE_0=",
  "GIT_CONFIG_KEY_1=credential.helper",
  "GIT_CONFIG_VALUE_1=",
];

/** Agent markers for the pre-push hook inside container gates and installs (ADR-0003). */
const AGENT_ENV = ["LOOMWRIGHT_AGENT=1", "AI_FACTORY_AGENT=1"];

/** Marks the process as already wrapped so nested factory commands do not sandbox again. */
const NESTING_ENV = "AI_FACTORY_SANDBOX=wrapped";
const RESERVED_ENV_NAMES = new Set([
  ...DENIAL_ENV.map((entry) => entry.slice(0, entry.indexOf("="))),
  ...AGENT_ENV.map((entry) => entry.slice(0, entry.indexOf("="))),
  "AI_FACTORY_SANDBOX",
]);
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Host variables that are never forwarded: the image supplies its own PATH (extended with
 * `policy.pathPrepend` inside the command wrapper), and TMPDIR points at the private /tmp
 * tmpfs instead of the host temp directory.
 */
const HOST_ENV_SKIP = new Set(["PATH", "TMPDIR"]);
const CONTAINER_TMPDIR = "TMPDIR=/tmp";

function containsPath(parent: string, child: string): boolean {
  const rel = relative(resolve(parent), resolve(child));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** Why `path` must not be mounted, or `undefined` when it is safe. */
function forbiddenMount(path: string, policy: SandboxPolicy): string | undefined {
  const target = resolve(path);
  if (policy.home !== undefined) {
    const home = resolve(policy.home);
    if (target === home) return "the home directory";
    for (const rel of SANDBOX_HOME_READ_DENY) {
      const credential = join(home, rel);
      if (containsPath(credential, target)) return `credential path ${credential}`;
    }
  }
  for (const denied of policy.readDenied ?? []) {
    if (containsPath(denied, target)) return `read-denied path ${denied}`;
  }
  for (const socket of RUNTIME_SOCKETS) {
    if (resolve(socket) === target) return `runtime socket ${socket}`;
  }
  const segments = target.split(/[\\/]/);
  if (
    segments.some((segment, index) => segment === ".factory" && segments[index + 1] === "opencode")
  ) {
    return "opencode state";
  }
  return undefined;
}

function hostOf(options: ContainerBackendOptions): MaskHost {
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

/**
 * Minimal mounts: writable paths and writable-inside paths rw, existing read-only paths ro.
 * Read-only ancestors of writable paths mount first so writable children win; remaining
 * read-only paths follow writable (nested read-only protects a worktree) and writable-inside
 * re-opens only git/cache children. Later phases override earlier ones for the same path.
 */
function containerMounts(policy: SandboxPolicy, host: MaskHost): string[] {
  const mounts = new Map<string, { path: string; mode: "rw" | "ro" }>();
  const add = (path: string, mode: "rw" | "ro"): void => {
    const key = resolve(path);
    mounts.delete(key);
    mounts.set(key, { path, mode });
  };
  const writable: string[] = [];
  const addWritable = (paths: readonly string[]): void => {
    for (const path of paths) {
      const denied = forbiddenMount(path, policy);
      if (denied !== undefined) {
        throw new ContainerPolicyError(`refusing to mount ${denied} writable (${path})`);
      }
      // Nonexistent sources are skipped: Docker/Podman would create them as host directories.
      if (!host.exists(path)) continue;
      add(path, "rw");
      writable.push(path);
    }
  };
  const addReadOnly = (paths: readonly string[]): void => {
    for (const path of paths) {
      // shortcut: an absent readOnly path inside a rw worktree gets no read-only mount because
      // the runtime would create a placeholder in the worktree; a sandboxed command can create
      // it. Upgrade to a read-only placeholder mount if the runtime can reserve absent paths
      // off-host.
      if (!host.exists(path)) continue;
      const denied = forbiddenMount(path, policy);
      if (denied !== undefined) {
        // Skipping a protected path inside a writable mount would silently make it writable.
        const parent = writable.find((candidate) => containsPath(candidate, path));
        if (parent !== undefined) {
          throw new ContainerPolicyError(
            `refusing to omit read-only mount for ${path} (${denied}) inside ${parent}`,
          );
        }
        continue;
      }
      add(path, "ro");
    }
  };

  const overrides = resolveMountOverrides(policy, host);
  const readOnly = overrides.readOnly;
  const writableResolved = policy.writable.map((path) => resolve(path));
  const parentReadOnly = readOnly.filter((path) => {
    const target = resolve(path);
    return writableResolved.some(
      (writablePath) => target !== writablePath && containsPath(target, writablePath),
    );
  });
  const otherReadOnly = readOnly.filter((path) => !parentReadOnly.includes(path));
  addReadOnly(parentReadOnly);
  addWritable(policy.writable);
  addWritable(overrides.promoted);
  addReadOnly(otherReadOnly);
  addWritable(policy.writableInside ?? []);

  const mountList = [...mounts.values()];
  // shortcut: nested ro binds inside a rw worktree rely on the runtime applying mounts in
  // argv order; upgrade to explicit per-path mount plans if a runtime ignores nested binds.
  const mountArgs = mountList.flatMap(({ path, mode }) => ["-v", `${path}:${path}:${mode}`]);
  const masked = collectMaskPaths(policy, mountList, host).map((path) => ({
    path,
    directory: host.isDirectory(path),
  }));
  const maskArgs = masked.flatMap((mask) =>
    mask.directory ? ["--tmpfs", mask.path] : ["-v", `/dev/null:${mask.path}:ro`],
  );
  return [...mountArgs, ...maskArgs];
}

function containerEnv(policy: SandboxPolicy): string[] {
  const args: string[] = [];
  const seen = new Set<string>();
  for (const name of policy.envPassthrough ?? []) {
    if (
      !ENV_NAME.test(name) ||
      RESERVED_ENV_NAMES.has(name) ||
      HOST_ENV_SKIP.has(name) ||
      seen.has(name)
    ) {
      continue;
    }
    seen.add(name);
    args.push("-e", name);
  }
  args.push("-e", CONTAINER_TMPDIR);
  args.push("-e", NESTING_ENV);
  for (const entry of AGENT_ENV) args.push("-e", entry);
  for (const entry of DENIAL_ENV) args.push("-e", entry);
  return args;
}

function containerNetwork(policy: SandboxPolicy): string[] {
  return policy.network === "deny" ? ["--network", "none"] : [];
}

/** Prefix `command` with a PATH entry while keeping the image PATH the container supplies. */
function pathPrependCommand(command: readonly string[], dirs: readonly string[]): string[] {
  if (dirs.length === 0) return [...command];
  return [
    "/bin/sh",
    "-c",
    'export PATH="$1:$PATH"; shift; exec "$@"',
    "sh",
    dirs.join(":"),
    ...command,
  ];
}

function containerWorkdir(policy: SandboxPolicy): string {
  return policy.cwd ?? policy.writable[0] ?? policy.workspace;
}

function containerUser(uid: number | undefined, gid: number | undefined): string {
  const effectiveUid = uid ?? (typeof process.getuid === "function" ? process.getuid() : 1000);
  const effectiveGid = gid ?? (typeof process.getgid === "function" ? process.getgid() : 1000);
  return `${effectiveUid}:${effectiveGid}`;
}

function findOnPath(
  binary: string,
  env: NodeJS.ProcessEnv,
  exists: (path: string) => boolean,
  platform: NodeJS.Platform,
): string | undefined {
  const pathValue = env.PATH ?? env.Path ?? "";
  const names = platform === "win32" ? [binary, `${binary}.exe`] : [binary];
  for (const dir of pathValue.split(delimiter)) {
    if (dir.length === 0) continue;
    for (const name of names) {
      const candidate = join(dir, name);
      if (exists(candidate)) return candidate;
    }
  }
  return undefined;
}

export function containerBackend(
  kind: ContainerKind,
  options: ContainerBackendOptions = {},
): SandboxBackend {
  const image = options.image ?? DEFAULT_CONTAINER_IMAGE;
  const host = hostOf(options);
  const platform = options.platform ?? process.platform;
  const lookup =
    options.which ??
    ((binary: ContainerKind) => findOnPath(binary, process.env, existsSync, platform));

  return {
    id: kind,
    detect: () => lookup(kind) !== undefined,
    wrap: (command, policy) => {
      const validImage = validateContainerImage(image);
      return [
        kind,
        "run",
        "--rm",
        "--init",
        "--pull=never",
        "--read-only",
        "--user",
        containerUser(options.uid, options.gid),
        "--workdir",
        containerWorkdir(policy),
        "--tmpfs",
        "/tmp",
        ...containerMounts(policy, host),
        ...containerEnv(policy),
        ...containerNetwork(policy),
        validImage,
        ...pathPrependCommand(command, policy.pathPrepend ?? []),
      ];
    },
    describe: (policy) => {
      const validImage = validateContainerImage(image);
      const network =
        policy.network === "deny" ? "network denied (--network none)" : "default network";
      return (
        `${kind} container: image ${validImage} must contain the repository toolchains ` +
        "(build or pull it yourself); this backend does not build images and never pulls them " +
        "(--pull=never); read-only root filesystem, private /tmp, rw mounts only for policy " +
        "writable paths, ro mounts for protected paths, read-denied paths and workspace " +
        "secrets masked, no HOME/credential/socket mounts, only envPassthrough names forwarded " +
        "(image PATH kept with gate tool bin dirs prepended, TMPDIR=/tmp), agent markers set, " +
        "git pushes blocked, " +
        `credential helpers and SSH disabled, ${network}`
      );
    },
  };
}

export const dockerBackend: SandboxBackend = containerBackend("docker");
export const podmanBackend: SandboxBackend = containerBackend("podman");
