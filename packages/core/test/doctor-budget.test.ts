import { describe, expect, test } from "bun:test";
import { parseConfigText } from "../src/config/load.ts";
import type { FactoryConfig } from "../src/config/schema.ts";
import { type Check, type CheckSink, checkBudgetPrices } from "../src/doctor/doctor.ts";

const M = "anthropic/claude-sonnet-5-5";

function configWith(overrides: Record<string, unknown> = {}): FactoryConfig {
  return parseConfigText(
    JSON.stringify({
      schemaVersion: 5,
      layout: "single",
      repos: [{ name: "app", path: ".", languages: ["typescript"] }],
      models: {
        orchestrator: M,
        architect: M,
        reviewer: M,
        implementer: M,
        tester: M,
        explorer: M,
      },
      ...overrides,
    }),
    "factory.config.jsonc",
  );
}

function collect(): { checks: Check[]; sink: CheckSink } {
  const checks: Check[] = [];
  let section = "";
  const sink: CheckSink = {
    in(next) {
      section = next;
      return undefined;
    },
    add(status, name, detail, fix) {
      checks.push({ section, name, status, detail, ...(fix === undefined ? {} : { fix }) });
    },
  };
  return { checks, sink };
}

describe("doctor budget prices", () => {
  test("scenario: Unknown model produces a warning", () => {
    const config = configWith({
      models: {
        orchestrator: "vendor/unknown-1",
        architect: M,
        reviewer: M,
        implementer: M,
        tester: M,
        explorer: M,
      },
    });
    const { checks, sink } = collect();
    expect(() => checkBudgetPrices(sink, config)).not.toThrow();
    const warns = checks.filter(
      (c) => c.status === "warn" && c.detail.includes("vendor/unknown-1"),
    );
    expect(warns.length).toBeGreaterThan(0);
    expect(checks.filter((c) => c.status === "fail")).toEqual([]);
  });

  test("scenario: Priced model produces no warning", () => {
    const config = configWith({
      models: {
        orchestrator: `${M}#fast`,
        architect: M,
        reviewer: "anthropic/claude-opus-5-5",
        implementer: "anthropic/claude-haiku-5-5",
        tester: "vendor/override-1",
        explorer: M,
      },
      tokens: { prices: { "vendor/override-1": { input: 1, output: 2 } } },
    });
    const { checks, sink } = collect();
    checkBudgetPrices(sink, config);
    expect(checks.filter((c) => c.status === "warn")).toEqual([]);
  });

  test("a tokens.prices override suppresses the warning", () => {
    const config = configWith({
      models: {
        orchestrator: "vendor/unknown-1",
        architect: M,
        reviewer: M,
        implementer: M,
        tester: M,
        explorer: M,
      },
      tokens: { prices: { "vendor/unknown-1": { input: 1, output: 2 } } },
    });
    const { checks, sink } = collect();
    checkBudgetPrices(sink, config);
    expect(checks.filter((c) => c.status === "warn")).toEqual([]);
  });

  test("a fallback-only unpriced model warns", () => {
    const config = configWith({ models: { ...baseModels(), fallback: ["vendor/unknown-2"] } });
    const { checks, sink } = collect();
    checkBudgetPrices(sink, config);
    const warns = checks.filter((c) => c.status === "warn");
    expect(warns).toHaveLength(1);
    expect(warns[0]?.detail).toContain("vendor/unknown-2");
    expect(warns[0]?.detail).toContain("fallback");
  });

  test("a models.roles or models.repos override to an unpriced model warns", () => {
    const config = configWith({
      models: {
        ...baseModels(),
        roles: { reviewer: "vendor/unknown-role" },
        repos: { app: { implementer: "vendor/unknown-repo" } },
      },
    });
    const { checks, sink } = collect();
    checkBudgetPrices(sink, config);
    const details = checks
      .filter((c) => c.status === "warn")
      .map((c) => c.detail)
      .join("\n");
    expect(details).toContain("vendor/unknown-role");
    expect(details).toContain("vendor/unknown-repo");
  });
});

function baseModels(): Record<string, string> {
  return {
    orchestrator: M,
    architect: M,
    reviewer: M,
    implementer: M,
    tester: M,
    explorer: M,
  };
}
