import { allModels, type FactoryConfig } from "../config/schema.ts";
import { PreconditionError } from "../errors.ts";
import type { AgentRuntime, Capabilities } from "./types.ts";

/**
 * Neutral pre-run capability check: refuse configured features the active runtime does not
 * report before any session opens. `structuredHandoff` is informational and never required.
 */

type FeatureCapability = "mcp" | "skills" | "webSearch" | "variants";

export interface CapabilityNeed {
  readonly capability: FeatureCapability;
  readonly configKey: string;
}

/** Configured features that need a runtime capability, in refusal order. */
export function capabilityNeeds(config: FactoryConfig): CapabilityNeed[] {
  const needs: CapabilityNeed[] = [];

  const mcpRole = Object.entries(config.mcp.roles).find(
    ([, patterns]) => patterns !== undefined && patterns.length > 0,
  );
  if (mcpRole !== undefined)
    needs.push({ capability: "mcp", configKey: `mcp.roles.${mcpRole[0]}` });
  const mcpAgent = config.agents.find((agent) => agent.mcp.length > 0);
  if (mcpAgent !== undefined)
    needs.push({ capability: "mcp", configKey: `agents.${mcpAgent.id}.mcp` });

  const skillRole = Object.entries(config.skills.roles).find(
    ([, ids]) => ids !== undefined && ids.length > 0,
  );
  if (skillRole !== undefined)
    needs.push({ capability: "skills", configKey: `skills.roles.${skillRole[0]}` });
  const skillRepo = Object.entries(config.skills.repos).find(([, ids]) => ids.length > 0);
  if (skillRepo !== undefined)
    needs.push({ capability: "skills", configKey: `skills.repos.${skillRepo[0]}` });
  const skillAgent = config.agents.find((agent) => agent.skills.length > 0);
  if (skillAgent !== undefined)
    needs.push({ capability: "skills", configKey: `agents.${skillAgent.id}.skills` });

  if (config.websearch !== false) needs.push({ capability: "webSearch", configKey: "websearch" });

  const variantModel = allModels(config).find((model) => model.includes("#"));
  if (variantModel !== undefined)
    needs.push({ capability: "variants", configKey: `models (${variantModel})` });

  return needs;
}

/** Throws a precondition error naming runtime kind, capability and config key on the first miss. */
export function assertRuntimeCapabilities(
  runtime: Pick<AgentRuntime, "kind" | "capabilities">,
  config: FactoryConfig,
): void {
  const capabilities: Capabilities = runtime.capabilities;
  for (const need of capabilityNeeds(config)) {
    if (capabilities[need.capability]) continue;
    throw new PreconditionError(
      `runtime "${runtime.kind}" does not support capability "${need.capability}" required by ${need.configKey}`,
    );
  }
}
