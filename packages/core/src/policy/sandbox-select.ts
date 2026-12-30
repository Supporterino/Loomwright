import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";
import type { SandboxBackend, SandboxSetting } from "./sandbox.ts";
import { bubblewrapBackend, resolveBwrapPath } from "./sandbox-bubblewrap.ts";
import { dockerBackend, podmanBackend } from "./sandbox-container.ts";
import { macosBackend, SANDBOX_EXEC } from "./sandbox-macos.ts";

/** Network policy setting from `security.network`. */
export type NetworkSetting = "allow" | "install-only" | "deny";

/** Command phase that decides the effective network mode. */
export type SandboxPhase = "shell" | "gate" | "install";

/** Backend binaries found on the host; omitted entries mean unavailable. */
export interface SandboxAvailability {
  readonly sandboxExec?: boolean;
  readonly bwrap?: boolean;
  readonly docker?: boolean;
  readonly podman?: boolean;
}

/** The selected backend, or the reason no backend is active. */
export interface SandboxSelection {
  readonly backend?: SandboxBackend;
  readonly reason?: string;
}

function findBinary(
  binary: string,
  env: NodeJS.ProcessEnv,
  exists: (path: string) => boolean,
  platform: NodeJS.Platform,
): boolean {
  const pathValue = env.PATH ?? env.Path ?? "";
  const names = platform === "win32" ? [binary, `${binary}.exe`] : [binary];
  for (const dir of pathValue.split(delimiter)) {
    if (dir.length === 0) continue;
    for (const name of names) {
      if (exists(join(dir, name))) return true;
    }
  }
  return false;
}

/** Resolve which backend binaries are present for `platform`, `env` and `exists`. */
export function detectSandboxAvailability(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  exists: (path: string) => boolean = existsSync,
): SandboxAvailability {
  return {
    sandboxExec: exists(SANDBOX_EXEC),
    bwrap: resolveBwrapPath(env, exists) !== undefined,
    docker: findBinary("docker", env, exists, platform),
    podman: findBinary("podman", env, exists, platform),
  };
}

const unhandledSetting = (setting: never): never => {
  throw new Error(`unhandled sandbox setting: ${String(setting)}`);
};

/**
 * Select the sandbox backend for `setting`. `"auto"` follows the documented order (macOS
 * `sandbox-exec`, then Linux `bwrap`) and never picks docker/podman. Explicit backend values
 * select only that backend with no silent fallback; unavailable settings return a reason.
 */
export function selectSandboxBackend(
  setting: SandboxSetting,
  platform: NodeJS.Platform = process.platform,
  availability?: SandboxAvailability,
  env: NodeJS.ProcessEnv = process.env,
): SandboxSelection {
  if (platform === "win32" && (setting === "docker" || setting === "podman")) {
    return {
      reason: `security.sandbox "${setting}" is unavailable on Windows (win32): container mounts need POSIX host paths`,
    };
  }
  const binaries = availability ?? detectSandboxAvailability(platform, env);
  switch (setting) {
    case "off":
      return { reason: 'security.sandbox is "off": sandbox disabled' };
    case "auto":
      if (platform === "darwin" && binaries.sandboxExec === true) return { backend: macosBackend };
      if (platform === "linux" && binaries.bwrap === true) return { backend: bubblewrapBackend };
      if (platform === "darwin")
        return {
          reason:
            'security.sandbox "auto": no backend available on macOS: /usr/bin/sandbox-exec is missing',
        };
      if (platform === "linux")
        return {
          reason:
            'security.sandbox "auto": no backend available on Linux: bwrap is missing (install bubblewrap)',
        };
      if (platform === "win32")
        return {
          reason:
            'security.sandbox "auto": no backend available on Windows (win32): Windows has no sandbox backend, so agent shells fall back to the parser and edit-scope check',
        };
      return {
        reason: `security.sandbox "auto": no backend available on ${platform}: only macOS sandbox-exec and Linux bwrap are auto-selected (set security.sandbox to "docker" or "podman" to use a container)`,
      };
    case "macos":
      if (platform !== "darwin")
        return {
          reason: `security.sandbox "macos" requires macOS (darwin); it is unavailable on ${platform}`,
        };
      if (binaries.sandboxExec !== true)
        return {
          reason: 'security.sandbox "macos" requires /usr/bin/sandbox-exec, which is missing',
        };
      return { backend: macosBackend };
    case "bubblewrap":
      if (platform !== "linux")
        return {
          reason: `security.sandbox "bubblewrap" requires Linux; it is unavailable on ${platform}`,
        };
      if (binaries.bwrap !== true)
        return {
          reason: 'security.sandbox "bubblewrap" requires bwrap (install bubblewrap)',
        };
      return { backend: bubblewrapBackend };
    case "docker":
      if (binaries.docker !== true)
        return {
          reason: 'security.sandbox "docker" requires the docker binary on PATH (install docker)',
        };
      return { backend: dockerBackend };
    case "podman":
      if (binaries.podman !== true)
        return {
          reason: 'security.sandbox "podman" requires the podman binary on PATH (install podman)',
        };
      return { backend: podmanBackend };
    default:
      return unhandledSetting(setting);
  }
}

/** The effective network mode for a command phase under `security.network`. */
export function effectiveNetwork(setting: NetworkSetting, phase: SandboxPhase): "allow" | "deny" {
  switch (setting) {
    case "allow":
      return "allow";
    case "install-only":
      return phase === "install" ? "allow" : "deny";
    case "deny":
      return "deny";
    default: {
      const unhandled: never = setting;
      throw new Error(`unhandled network setting: ${String(unhandled)}`);
    }
  }
}
