import { basename } from "node:path";
import { REMOVED_IN } from "@loomwright/core/legacy-names";

export const ALIAS_NAME = "ai-factory";
export const DEPRECATION_LINE = `ai-factory is deprecated and will be removed in ${REMOVED_IN}; use loomwright instead (set LOOMWRIGHT_NO_DEPRECATION_WARNINGS=1 to hide this).`;

/** The stderr line for the deprecated alias, or undefined (other names, suppressed, unknown argv). */
export function aliasDeprecationNotice(
  argv1: string | undefined,
  env: Readonly<Record<string, string | undefined>>,
): string | undefined {
  if (argv1 === undefined || env.LOOMWRIGHT_NO_DEPRECATION_WARNINGS === "1") return undefined;
  const name = basename(argv1).replace(/\.(?:js|mjs|cjs|ts)$/, "");
  return name === ALIAS_NAME ? DEPRECATION_LINE : undefined;
}
