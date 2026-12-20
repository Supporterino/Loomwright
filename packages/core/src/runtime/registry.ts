import type { FactoryConfig } from "../config/schema.ts";
import type { ToolName, ToolRequirement, ToolStatus } from "../tools.ts";
import { opencodeAdapter } from "./adapters/opencode/index.ts";
import type { AgentRuntime, Ask, Availability } from "./types.ts";

/**
 * Neutral adapter registry: composition roots and `doctor` select the runtime by
 * `config.runtime.kind` without importing an adapter module.
 */

/** Options the composition roots pass to construct the active runtime. */
export interface RuntimeOptions {
  readonly root: string;
  readonly config: FactoryConfig;
  readonly changeId: string;
  /** Per prompt wall-clock limit (defaults to `runtime.turnTimeoutMinutes`). */
  readonly turnTimeoutMs?: number;
  /** Clarification prompt; the adapter delegates its ask to it. */
  readonly ask?: Ask;
}

/** Inputs to the availability probe; it never starts a runtime server. */
export interface AvailabilityOptions {
  readonly root: string;
  readonly config: FactoryConfig;
}

/** One runtime adapter registered under `runtime.kind`. */
export interface RuntimeAdapterDescriptor {
  readonly kind: string;
  readonly create: (options: RuntimeOptions) => AgentRuntime;
  readonly checkAvailability: (options: AvailabilityOptions) => Promise<Availability>;
  /** Extra tool version floor configured features require, if any. */
  readonly requirement: (config: FactoryConfig) => ToolRequirement | undefined;
}

const ADAPTERS: Readonly<Record<string, RuntimeAdapterDescriptor>> = {
  [opencodeAdapter.kind]: opencodeAdapter,
};

export function runtimeAdapterFor(kind: string): RuntimeAdapterDescriptor {
  const adapter = ADAPTERS[kind];
  if (adapter === undefined) throw new Error(`unknown runtime kind "${kind}"`);
  return adapter;
}

/** Builds the runtime selected by `config.runtime.kind`. */
export function createRuntime(options: RuntimeOptions): AgentRuntime {
  const adapter = runtimeAdapterFor(options.config.runtime.kind);
  const turnTimeoutMs = options.turnTimeoutMs ?? options.config.runtime.turnTimeoutMinutes * 60_000;
  return adapter.create({ ...options, turnTimeoutMs });
}

/** Checks whether the active runtime can run, without starting it. */
export function checkRuntimeAvailability(options: AvailabilityOptions): Promise<Availability> {
  return runtimeAdapterFor(options.config.runtime.kind).checkAvailability(options);
}

/** Maps the active runtime's availability probe onto the generic tool-check row. */
export async function checkRuntimeTool(
  options: AvailabilityOptions,
  tool: ToolName = "opencode",
): Promise<ToolStatus> {
  const availability = await checkRuntimeAvailability(options);
  if (!availability.ok) {
    return {
      tool,
      ok: false,
      ...(availability.version === undefined ? {} : { version: availability.version }),
      problem: availability.problem,
      fix: availability.fix,
    };
  }
  return { tool, ok: true, version: availability.version ?? "unknown" };
}

/** The active runtime's extra version floor for configured features, if any. */
export function runtimeRequirement(config: FactoryConfig): ToolRequirement | undefined {
  return runtimeAdapterFor(config.runtime.kind).requirement(config);
}
