import { parseJsonc, setJsonc } from "../config/jsonc.ts";
import type { Migration } from "./types.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * v4 → v5: token budgets and price overrides. Writes `tokens.budgets` defaults (warnAt 0.8) and
 * bumps the version; existing `tokens` keys and comments stay untouched.
 */
export const tokenBudgetsV5: Migration = {
  from: 4,
  to: 5,
  name: "token-budgets",
  migrate(text) {
    const value = parseJsonc(text).value;
    const tokens = isRecord(value) ? value.tokens : undefined;
    const budgets = isRecord(tokens) ? tokens.budgets : undefined;
    let out = text;
    if (isRecord(budgets)) {
      if (budgets.warnAt === undefined) out = setJsonc(out, ["tokens", "budgets", "warnAt"], 0.8);
    } else {
      out = setJsonc(out, ["tokens", "budgets"], { warnAt: 0.8 });
    }
    return setJsonc(out, ["schemaVersion"], 5);
  },
};
