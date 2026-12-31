import { describe, expect, test } from "bun:test";
import { parseConfigText } from "../src/config/load.ts";
import type { FactoryConfig } from "../src/config/schema.ts";
import { ConfigError } from "../src/errors.ts";
import type { Usage } from "../src/runtime/types.ts";
import { newRun, RunState } from "../src/state/run.ts";
import { effectivePrices, priceFor, priceUsage } from "../src/usage/pricing.ts";

const M = "anthropic/claude-sonnet-5-5";

const base = {
  schemaVersion: 4,
  layout: "submodules",
  repos: [
    { name: "ai", path: ".", role: "orchestration", languages: [] },
    { name: "engine", path: "repos/engine", languages: ["typescript"] },
    { name: "server", path: "repos/server", languages: ["typescript"] },
    { name: "client", path: "repos/client", languages: ["typescript"] },
  ],
  models: {
    orchestrator: M,
    architect: M,
    reviewer: M,
    implementer: M,
    tester: M,
    explorer: M,
  },
};

const artifact = {
  name: "engine-tgz",
  provider: "engine",
  build: "bun pm pack",
  output: "*.tgz",
  consumers: [{ repo: "server", to: "vendor/", after: "bun install" }],
};

function load(extra: Record<string, unknown> = {}): FactoryConfig {
  return parseConfigText(JSON.stringify({ ...base, ...extra }), "factory.config.jsonc");
}

function issuesOf(extra: Record<string, unknown>): readonly string[] {
  try {
    load(extra);
  } catch (err: unknown) {
    if (err instanceof ConfigError) {
      expect(err.exitCode).toBe(3);
      return err.details;
    }
    throw err;
  }
  throw new Error("expected the config to be rejected");
}

describe("cross-repo artifacts", () => {
  test("valid artifact entry loads and defaults when.changed to **", () => {
    const config = load({ crossRepoArtifacts: [artifact] });
    expect(config.crossRepoArtifacts[0]?.when).toEqual({ changed: ["**"] });
    expect(config.crossRepoArtifacts[0]?.consumers[0]?.after).toBe("bun install");
  });

  test("consumer equal to provider is rejected and names the bracket path", () => {
    const issues = issuesOf({
      crossRepoArtifacts: [{ ...artifact, consumers: [{ repo: "engine", to: "vendor/" }] }],
    });
    expect(issues.join("\n")).toContain("crossRepoArtifacts[0].consumers[0].repo");
  });

  test("an unknown provider or consumer repo is rejected", () => {
    const issues = issuesOf({
      crossRepoArtifacts: [
        { ...artifact, provider: "nope", consumers: [{ repo: "ghost", to: "vendor/" }] },
      ],
    });
    expect(issues).toContain('crossRepoArtifacts.0.provider: unknown code repo "nope"');
    expect(issues).toContain('crossRepoArtifacts.0.consumers.0.repo: unknown code repo "ghost"');
  });

  test("duplicate artifact names are rejected", () => {
    const issues = issuesOf({ crossRepoArtifacts: [artifact, artifact] });
    expect(issues).toContain('crossRepoArtifacts.1.name: duplicate artifact name "engine-tgz"');
  });

  test("an artifact without consumers is rejected", () => {
    expect(issuesOf({ crossRepoArtifacts: [{ ...artifact, consumers: [] }] }).length).toBe(1);
  });
});

describe("contract pins and direction", () => {
  const contract = { kind: "openapi", provider: "engine", path: "openapi.yaml" };

  test("a pin key that is a consumer loads", () => {
    const config = load({
      contracts: [
        { ...contract, consumers: ["server"], pin: { server: { to: "contracts/openapi.yaml" } } },
      ],
    });
    expect(config.contracts[0]?.pin?.server?.to).toBe("contracts/openapi.yaml");
  });

  test("pin key outside consumers is rejected", () => {
    const issues = issuesOf({
      contracts: [
        { ...contract, consumers: ["client"], pin: { server: { to: "contracts/openapi.yaml" } } },
      ],
    });
    expect(issues).toContain('contracts.0.pin.server: "server" is not a consumer of this contract');
  });

  test("direction is accepted on a json-schema contract", () => {
    const config = load({
      contracts: [
        {
          kind: "json-schema",
          provider: "engine",
          path: "s.json",
          consumers: [],
          direction: "input",
        },
      ],
    });
    expect(config.contracts[0]?.direction).toBe("input");
  });

  test("direction on a non-json-schema contract is rejected", () => {
    const issues = issuesOf({
      contracts: [{ ...contract, consumers: ["server"], direction: "output" }],
    });
    expect(issues.some((i) => i.startsWith("contracts.0.direction:"))).toBe(true);
  });
});

describe("extra gate repos", () => {
  const gate = { name: "sim", command: "bun run sim" };

  test("a known repo loads", () => {
    const config = load({ gates: { extra: [{ ...gate, repos: ["server"] }] } });
    expect(config.gates.extra[0]?.repos).toEqual(["server"]);
  });

  test("unknown repo in an extra gate is rejected and names it", () => {
    const issues = issuesOf({ gates: { extra: [{ ...gate, repos: ["sevrer"] }] } });
    expect(issues).toContain('gates.extra.0.repos.0: unknown code repo "sevrer"');
  });
});

describe("defaults", () => {
  test("config without the section is unchanged: new keys take their defaults", () => {
    const config = load();
    expect(config.commits.sign).toBe("inherit");
    expect(config.openspec.nonBlockingWarnings).toEqual([]);
    expect(config.crossRepoArtifacts).toEqual([]);
    expect(config.contracts).toEqual([]);
  });

  test("default config keeps strict behaviour: a contract has no pin", () => {
    const config = load({
      contracts: [{ kind: "openapi", provider: "engine", path: "o.yaml", consumers: ["server"] }],
    });
    expect(config.contracts[0]?.pin).toBeUndefined();
    expect(config.contracts[0]?.direction).toBeUndefined();
  });

  test("commits.sign accepts false and rejects other values", () => {
    expect(load({ commits: { sign: false } }).commits.sign).toBe(false);
    expect(issuesOf({ commits: { sign: true } }).length).toBe(1);
  });

  test("The default applies when the key is absent", () => {
    expect(load().commits.subjectMaxLength).toBe(72);
  });

  test("A custom value is read", () => {
    expect(load({ commits: { subjectMaxLength: 60 } }).commits.subjectMaxLength).toBe(60);
  });

  test("Out-of-range values are rejected", () => {
    for (const value of [10, 201, "72"]) {
      const issues = issuesOf({ commits: { subjectMaxLength: value } });
      expect(issues.some((i) => i.includes("commits.subjectMaxLength"))).toBe(true);
    }
  });

  test("openspec.nonBlockingWarnings is read", () => {
    const config = load({ openspec: { nonBlockingWarnings: ["no scenarios"] } });
    expect(config.openspec.nonBlockingWarnings).toEqual(["no scenarios"]);
  });
});

describe("token budgets", () => {
  test("scenario: Defaults keep report mode", () => {
    for (const config of [load(), load({ tokens: { contextPackMaxTokens: 4000 } })]) {
      expect(config.tokens.mode).toBe("report");
      expect(config.tokens.budgets).toEqual({ warnAt: 0.8 });
      expect(config.tokens.budgets.change).toBeUndefined();
      expect(config.tokens.budgets.task).toBeUndefined();
      expect(config.tokens.budgets.quick).toBeUndefined();
      expect(config.tokens.prices).toEqual({});
    }
    expect(load({ tokens: { contextPackMaxTokens: 4000 } }).tokens.contextPackMaxTokens).toBe(4000);
  });

  test("scenario: Invalid budget values are rejected", () => {
    const cases: [Record<string, unknown>, string][] = [
      [{ budgets: { task: { maxTokens: 0 } } }, "tokens.budgets.task.maxTokens"],
      [{ budgets: { task: { maxCost: -1 } } }, "tokens.budgets.task.maxCost"],
      [{ budgets: { warnAt: 1.5 } }, "tokens.budgets.warnAt"],
      [{ mode: "block" }, "tokens.mode"],
    ];
    for (const [tokens, path] of cases) {
      const issues = issuesOf({ tokens });
      expect(issues.some((issue) => issue.startsWith(`${path}:`))).toBe(true);
    }
  });

  test("scenario: Caps parse per scope", () => {
    const config = load({
      tokens: {
        budgets: {
          change: { maxTokens: 100000 },
          task: { maxCost: 2.5 },
          quick: { maxTokens: 50000 },
        },
      },
    });
    expect(config.tokens.budgets.change).toEqual({ maxTokens: 100000 });
    expect(config.tokens.budgets.change?.maxCost).toBeUndefined();
    expect(config.tokens.budgets.task?.maxTokens).toBeUndefined();
    expect(config.tokens.budgets.task).toEqual({ maxCost: 2.5 });
    expect(config.tokens.budgets.quick).toEqual({ maxTokens: 50000 });
    expect(config.tokens.budgets.quick?.maxCost).toBeUndefined();
    expect(config.tokens.budgets.warnAt).toBe(0.8);
  });

  test("scenario: Default models are priced", () => {
    const prices = effectivePrices(load().tokens.prices);
    const price = priceFor("anthropic/claude-opus-5-5", prices);
    if (price === undefined) throw new Error("expected the default opus model to be priced");
    expect(price.input).toBeGreaterThan(0);
    expect(price.output).toBeGreaterThan(0);
    expect(price.cacheRead ?? 0).toBeGreaterThan(0);
    expect(price.cacheWrite ?? 0).toBeGreaterThan(0);
  });

  test("scenario: A config override wins", () => {
    const config = load({
      tokens: { prices: { "anthropic/claude-sonnet-5-5": { input: 1, output: 2 } } },
    });
    const price = priceFor("anthropic/claude-sonnet-5-5", effectivePrices(config.tokens.prices));
    if (price === undefined) throw new Error("expected sonnet to be priced");
    expect(price.input).toBe(1);
    expect(price.output).toBe(2);
    const usage: Usage = {
      input: 1_000_000,
      output: 1_000_000,
      reasoning: 0,
      cacheRead: 0,
      cacheWrite: 0,
      cost: 0,
    };
    expect(priceUsage(usage, price)).toBeCloseTo(3, 10);
  });

  test("scenario: Variant suffix is stripped", () => {
    const prices = effectivePrices({});
    expect(priceFor("anthropic/claude-sonnet-5-5#fast", prices)).toEqual(
      priceFor("anthropic/claude-sonnet-5-5", prices),
    );
    const override = effectivePrices({
      "anthropic/claude-sonnet-5-5": { input: 1, output: 2 },
    });
    expect(priceFor("anthropic/claude-sonnet-5-5#fast", override)).toEqual({
      input: 1,
      output: 2,
    });
  });

  test("pricing uses cache rates when set and bills reasoning as output", () => {
    const usage: Usage = {
      input: 1000,
      output: 100,
      reasoning: 50,
      cacheRead: 2000,
      cacheWrite: 500,
      cost: 0,
    };
    const price = { input: 1, output: 2, cacheRead: 0.5, cacheWrite: 0.25 };
    expect(priceUsage(usage, price)).toBeCloseTo(
      (1000 * 1 + 2000 * 0.5 + 500 * 0.25 + 150 * 2) / 1e6,
      12,
    );
  });
});

describe("run state", () => {
  test("an old run file without the new fields parses with defaults", () => {
    const fresh = newRun("add-health", "request");
    const { artifacts: _a, toolVersions: _t, ...old } = fresh;
    const oldRun = {
      ...old,
      tasks: [
        {
          id: "1.1",
          title: "t",
          repo: "engine",
          deps: [],
          touches: [],
          status: "pending",
        },
      ],
    };
    const parsed = RunState.parse(JSON.parse(JSON.stringify(oldRun)));
    expect(parsed.artifacts).toEqual({});
    expect(parsed.toolVersions).toEqual({});
    expect(parsed.tasks[0]?.answers).toEqual([]);
    expect(parsed.tasks[0]?.gapRounds).toBe(0);
    expect(parsed.tasks[0]?.base).toBeUndefined();
  });

  test("artifact sync records round-trip through the run state", () => {
    const run = RunState.parse({
      ...newRun("add-health", "request"),
      artifacts: {
        "engine-tgz": {
          providerHead: "abc",
          syncedAt: "2026-12-10T10:00:00.000Z",
          consumers: { server: "def" },
        },
      },
      toolVersions: { openspec: "1.2.3" },
    });
    expect(run.artifacts["engine-tgz"]?.consumers.server).toBe("def");
    expect(run.toolVersions.openspec).toBe("1.2.3");
  });
});
