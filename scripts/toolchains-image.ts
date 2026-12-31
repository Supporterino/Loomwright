/**
 * Builds and smoke-checks the repository toolchains image. Modes:
 *
 *   bun scripts/toolchains-image.ts build [--tag <tag>] [--runtime docker|podman]
 *   bun scripts/toolchains-image.ts check [--tag <tag>] [--runtime docker|podman]
 *
 * The backend never builds or pulls the image; this script is the operator path.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import {
  DEFAULT_CONTAINER_IMAGE,
  validateContainerImage,
} from "@loomwright/core/policy/sandbox-container";
import { findOnPath } from "@loomwright/core/policy/sandbox-lookup";

export type Runtime = "docker" | "podman";
export type Mode = "build" | "check";

export const DEFAULT_TAG: string = DEFAULT_CONTAINER_IMAGE;
export const NO_RUNTIME_MESSAGE =
  "no container runtime found: install docker or podman, or pass --runtime docker|podman";

const DEFAULT_SMOKE_SCRIPT = resolve(import.meta.dir, "..", "docker", "toolchains", "smoke.sh");

export interface ParsedArgs {
  readonly mode: Mode;
  readonly tag: string;
  readonly runtime?: Runtime;
}

function parseRuntime(value: string): Runtime {
  if (value === "docker" || value === "podman") return value;
  throw new Error(`unknown runtime: ${value} (expected docker or podman)`);
}

/** Parses the arguments after the script name; throws on a usage error. */
export function parseArgs(argv: readonly string[]): ParsedArgs {
  let mode: Mode | undefined;
  let tag = DEFAULT_TAG;
  let runtime: Runtime | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === undefined) continue;
    if (arg === "--tag" || arg === "--runtime") {
      const value = argv[index + 1];
      if (value === undefined) throw new Error(`missing value for ${arg}`);
      index += 1;
      if (arg === "--tag") {
        tag = validateContainerImage(value);
      } else {
        runtime = parseRuntime(value);
      }
      continue;
    }
    if (arg.startsWith("-")) throw new Error(`unknown option: ${arg}`);
    if (mode !== undefined) throw new Error(`unexpected argument: ${arg}`);
    if (arg !== "build" && arg !== "check") {
      throw new Error(`unknown mode: ${arg} (expected build or check)`);
    }
    mode = arg;
  }
  if (mode === undefined) throw new Error("missing mode: expected build or check");
  if (runtime === undefined) return { mode, tag };
  return { mode, tag, runtime };
}

/** Chooses the runtime: an explicit override wins, otherwise docker then podman on PATH. */
export function resolveRuntime(
  preferred: Runtime | undefined,
  probe: (binary: Runtime) => boolean,
): Runtime | undefined {
  if (preferred !== undefined) return probe(preferred) ? preferred : undefined;
  if (probe("docker")) return "docker";
  if (probe("podman")) return "podman";
  return undefined;
}

export function buildArgv(runtime: Runtime, tag: string = DEFAULT_TAG): string[] {
  return [runtime, "build", "-t", tag, "-f", "docker/toolchains/Dockerfile", "docker/toolchains"];
}

export function checkArgv(
  runtime: Runtime,
  tag: string = DEFAULT_TAG,
  smokeScriptPath: string = DEFAULT_SMOKE_SCRIPT,
): string[] {
  return [
    runtime,
    "run",
    "--rm",
    "--pull=never",
    "--read-only",
    "--user",
    "1000:1000",
    "--tmpfs",
    "/tmp:rw,exec",
    "--network",
    "none",
    "-v",
    `${smokeScriptPath}:/smoke.sh:ro,z`,
    tag,
    "sh",
    "/smoke.sh",
  ];
}

function runtimeOnPath(binary: Runtime): boolean {
  return findOnPath(binary, process.env, existsSync) !== undefined;
}

if (import.meta.main) {
  let args: ParsedArgs;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error: unknown) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
  const runtime = resolveRuntime(args.runtime, runtimeOnPath);
  if (runtime === undefined) {
    console.error(NO_RUNTIME_MESSAGE);
    process.exit(1);
  }
  const argv = args.mode === "build" ? buildArgv(runtime, args.tag) : checkArgv(runtime, args.tag);
  const run = spawnSync(runtime, argv.slice(1), { stdio: "inherit" });
  if (run.error !== undefined) {
    console.error(`${runtime}: ${run.error.message}`);
    process.exit(1);
  }
  process.exit(run.status ?? 1);
}
