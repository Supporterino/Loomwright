/** Version that first warns about the old `ai-factory` names (ADR-0059, docs/deprecations.md). */
export const DEPRECATED_IN = "1.6.1";
/** Version that removes the old names. */
export const REMOVED_IN = "2.0.0";

/** Reads a renamed variable: a non-empty `LOOMWRIGHT_<suffix>` wins over `AI_FACTORY_<suffix>`. */
export function readFactoryEnv(
  env: Readonly<Record<string, string | undefined>>,
  suffix: string,
): string | undefined {
  const current = env[`LOOMWRIGHT_${suffix}`];
  if (current !== undefined && current !== "") return current;
  return env[`AI_FACTORY_${suffix}`];
}
