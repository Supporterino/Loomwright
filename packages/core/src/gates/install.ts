import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { type FactoryConfig, type RepoConfig, repoLanguages } from "../config/schema.ts";
import { exec } from "../exec.ts";
import {
  checkoutPolicy,
  effectiveNetwork,
  type SandboxBackend,
  sandboxEnabled,
  selectSandboxBackend,
} from "../policy/sandbox.ts";
import { containerBackend } from "../policy/sandbox-container.ts";
import { profilesFor } from "../profiles/index.ts";
import { agentProcessEnv } from "../runtime/credentials.ts";
import { installDirs, worktreeFiles } from "./targets.ts";

/**
 * Worktree dependency installs (§9). Every new worktree installs from its lockfile; package
 * stores and build caches are shared under `.factory/cache/` so installs stay cheap.
 * Install time and failures never count against a task's retry budget.
 */

export function cacheEnv(root: string, repoName: string): Record<string, string> {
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

/** Non-interactive, colourless env for installs and gates. */
export const QUIET_ENV: Readonly<Record<string, string>> = {
  CI: "1",
  NO_COLOR: "1",
  FORCE_COLOR: "0",
  TERM: "dumb",
};

export interface InstallStep {
  readonly dir: string;
  readonly command?: string;
  readonly status: "ok" | "failed" | "skipped";
  readonly detail?: string;
  readonly durationMs: number;
}

function installSandbox(
  security: FactoryConfig["security"] | undefined,
): SandboxBackend | undefined {
  if (
    security === undefined ||
    effectiveNetwork(security.network, "install") !== "deny" ||
    !sandboxEnabled(security.sandbox)
  ) {
    return undefined;
  }
  const selected = selectSandboxBackend(security.sandbox, process.platform).backend;
  if (selected === undefined) return undefined;
  return selected.id === "docker" || selected.id === "podman"
    ? containerBackend(selected.id, { image: security.container.image })
    : selected;
}

export async function installDeps(
  root: string,
  worktree: string,
  repo: RepoConfig,
  timeoutMs = 15 * 60_000,
  security?: FactoryConfig["security"],
): Promise<InstallStep[]> {
  const files = worktreeFiles(worktree);
  // Installs run lockfile scripts: no model keys or forge tokens, pushes blocked. Registry
  // credentials (~/.npmrc) stay usable, so `allow`/`install-only` installs run unsandboxed;
  // `deny` wraps them in the active backend with the network off and the configured image.
  const backend = installSandbox(security);
  const wrap =
    backend === undefined
      ? undefined
      : {
          backend,
          policy: checkoutPolicy(
            root,
            worktree,
            [join(root, ".factory", "cache")],
            process.env.HOME,
            { network: "deny" },
          ),
        };
  const env = {
    ...agentProcessEnv(),
    ...cacheEnv(root, repo.name),
    ...QUIET_ENV,
    AI_FACTORY_SANDBOX: wrap === undefined ? "off" : "wrapped",
  };
  const steps: InstallStep[] = [];
  const done = new Set<string>();
  for (const profile of profilesFor(repoLanguages(repo))) {
    for (const dir of installDirs(profile, files)) {
      const step = profile.install.find((s) => existsSync(join(worktree, dir, s.lockfile)));
      const key = `${dir}\0${step?.command ?? profile.id}`;
      if (done.has(key)) continue;
      done.add(key);
      if (step === undefined) {
        steps.push({
          dir,
          status: "skipped",
          detail: `no lockfile for ${profile.title} (${profile.install.map((s) => s.lockfile).join(", ")})`,
          durationMs: 0,
        });
        continue;
      }
      const argv = ["sh", "-c", step.command];
      const cwd = join(worktree, dir);
      const res = await exec(
        wrap === undefined ? argv : wrap.backend.wrap(argv, { ...wrap.policy, cwd }),
        {
          cwd,
          env,
          replaceEnv: true,
          timeoutMs,
        },
      );
      steps.push({
        dir,
        command: step.command,
        status: res.code === 0 ? "ok" : "failed",
        ...(res.code === 0 ? {} : { detail: (res.stderr || res.stdout).trim().slice(-4000) }),
        durationMs: res.durationMs,
      });
    }
  }
  return steps;
}
