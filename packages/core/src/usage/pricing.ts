import { z } from "zod";
import type { Usage } from "../runtime/types.ts";

/** USD per 1M tokens. */
export const Price = z.strictObject({
  input: z.number().min(0),
  output: z.number().min(0),
  cacheRead: z.number().min(0).optional(),
  cacheWrite: z.number().min(0).optional(),
});
export type Price = z.output<typeof Price>;

/** Built-in prices for the default models (`config/render.ts` DEFAULT_MODELS). */
export const DEFAULT_PRICES: Readonly<Record<string, Price>> = {
  "anthropic/claude-sonnet-5-5": { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  "anthropic/claude-opus-5-5": { input: 15, output: 75, cacheRead: 1.5, cacheWrite: 18.75 },
  "anthropic/claude-haiku-5-5": { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 },
};

/** Merges the built-in table with config overrides (an override replaces that model's entry). */
export function effectivePrices(
  overrides: Readonly<Record<string, Price>> = {},
): Record<string, Price> {
  return { ...DEFAULT_PRICES, ...overrides };
}

/** Strips an opencode `#variant` suffix so variants share their base model's price. */
function baseModel(model: string): string {
  return model.split("#")[0] ?? model;
}

/** The price for a model (variant-stripped), or undefined when it is unpriced. */
export function priceFor(
  model: string,
  prices: Readonly<Record<string, Price>>,
): Price | undefined {
  return prices[baseModel(model)];
}

/**
 * USD for one model's usage. Cache reads and writes use their own rate when set, else the input
 * rate; reasoning tokens bill as output.
 */
export function priceUsage(usage: Usage, price: Price): number {
  const cacheRead = price.cacheRead ?? price.input;
  const cacheWrite = price.cacheWrite ?? price.input;
  return (
    (usage.input * price.input +
      usage.cacheRead * cacheRead +
      usage.cacheWrite * cacheWrite +
      (usage.output + usage.reasoning) * price.output) /
    1e6
  );
}
