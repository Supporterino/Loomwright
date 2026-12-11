import { join } from "node:path";
import { exec, git } from "../exec.ts";
import { parseVersion, toolBin, toolEnv } from "../tools.ts";
import { FACTORY_VERSION } from "../version.ts";
import { runsFromSource } from "./config.ts";
import type { Environment } from "./result.ts";

export const UNAVAILABLE = "unavailable";
export const UNKNOWN = "unknown";

export interface CaptureOptions {
  readonly models: Readonly<Record<string, string>>;
  readonly repeat: number;
  readonly benchConfigHash: string;
  /** Loomwright checkout dir; default `loomwrightCheckout()`. */
  readonly checkout?: string;
  /** Environment for tool lookups (PATH, `*_BIN` overrides); default `process.env`. */
  readonly env?: NodeJS.ProcessEnv;
}

/** The repo root, from `packages/core/src/bench`; undefined in a bundle, where it is unknowable. */
export function loomwrightCheckout(): string | undefined {
  return runsFromSource() ? join(import.meta.dir, "..", "..", "..", "..") : undefined;
}

/** The tool's `x.y.z`, or `unavailable` when it is missing or prints no version. Never throws. */
export async function toolVersion(
  name: "opencode" | "openspec" | "graphify",
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd(),
): Promise<string> {
  const res = await exec([toolBin(name, env), "--version"], {
    cwd,
    env: { ...toolEnv(name), PATH: env.PATH ?? "" },
    timeoutMs: 30_000,
  });
  const version = res.code === 0 ? parseVersion(res.stdout + res.stderr) : undefined;
  return version ?? UNAVAILABLE;
}

async function checkoutState(cwd: string): Promise<{ gitSha: string; dirty: boolean | null }> {
  const head = await git(["rev-parse", "HEAD"], { cwd, timeoutMs: 30_000 });
  const gitSha = head.code === 0 ? head.stdout.trim() : "";
  if (gitSha === "") return { gitSha: UNKNOWN, dirty: null };
  const status = await git(["status", "--porcelain"], { cwd, timeoutMs: 30_000 });
  return { gitSha, dirty: status.code === 0 ? status.stdout.trim() !== "" : null };
}

/** Snapshot of the environment a bench result was produced in. Never throws. */
export async function captureEnvironment(opts: CaptureOptions): Promise<Environment> {
  const checkout = opts.checkout ?? loomwrightCheckout();
  const env = opts.env ?? process.env;
  const [state, opencode, openspec, graphify] = await Promise.all([
    checkout === undefined
      ? { gitSha: UNKNOWN, dirty: null }
      : checkoutState(checkout).catch(() => ({ gitSha: UNKNOWN, dirty: null })),
    toolVersion("opencode", env, checkout ?? process.cwd()),
    toolVersion("openspec", env, checkout ?? process.cwd()),
    toolVersion("graphify", env, checkout ?? process.cwd()),
  ]);
  return {
    loomwright: { version: FACTORY_VERSION, ...state },
    opencode,
    openspec,
    graphify,
    models: { ...opts.models },
    repeat: opts.repeat,
    benchConfigHash: opts.benchConfigHash,
    platform: `${process.platform}-${process.arch}`,
  };
}
