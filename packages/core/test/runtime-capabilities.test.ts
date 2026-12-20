import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { StubRuntime, USAGE_PER_TURN } from "../../../test/fixtures/scripted-runtime.ts";
import {
  createInitialisedSingleRepoFixture,
  type Fixture,
} from "../../../test/fixtures/workspaces.ts";
import { cliWith } from "../../../test/helpers.ts";
import { setJsonc } from "../src/config/jsonc.ts";
import { FactoryConfig } from "../src/config/schema.ts";
import { PreconditionError } from "../src/errors.ts";
import { ExitCode } from "../src/exit-codes.ts";
import { open } from "../src/factory.ts";
import { assertRuntimeCapabilities, capabilityNeeds } from "../src/runtime/capabilities.ts";
import { promptForHandoff } from "../src/runtime/handoff.ts";
import { createRuntime } from "../src/runtime/registry.ts";
import {
  type AgentRuntime,
  addUsage,
  type Capabilities,
  type SessionSpec,
} from "../src/runtime/types.ts";

setDefaultTimeout(30_000);

const MODEL = "stub/model";

const MODELS = {
  orchestrator: MODEL,
  architect: MODEL,
  reviewer: MODEL,
  implementer: MODEL,
  tester: MODEL,
  explorer: MODEL,
} as const;

function config(overrides: Record<string, unknown> = {}): FactoryConfig {
  return FactoryConfig.parse({
    schemaVersion: 4,
    layout: "single",
    repos: [{ name: "app", path: ".", languages: ["typescript"] }],
    models: MODELS,
    ...overrides,
  });
}

const ALL_CAPABILITIES: Capabilities = {
  mcp: true,
  skills: true,
  webSearch: true,
  variants: true,
  structuredHandoff: false,
};

function runtimeWith(
  kind: string,
  capabilities: Partial<Capabilities> = {},
): Pick<AgentRuntime, "kind" | "capabilities"> {
  return { kind, capabilities: { ...ALL_CAPABILITIES, ...capabilities } };
}

function refusal(
  runtime: Pick<AgentRuntime, "kind" | "capabilities">,
  cfg: FactoryConfig,
): PreconditionError {
  try {
    assertRuntimeCapabilities(runtime, cfg);
  } catch (err: unknown) {
    if (err instanceof PreconditionError) return err;
    throw err;
  }
  throw new Error("expected the runtime capabilities to be refused");
}

async function failureOf(run: Promise<unknown>): Promise<unknown> {
  try {
    await run;
  } catch (err: unknown) {
    return err;
  }
  throw new Error("expected the call to fail");
}

function openSpec(): SessionSpec {
  return {
    agent: "implementer-app",
    model: MODEL,
    title: "capabilities test",
    context: {
      changeId: "add-health",
      role: "implementer",
      directory: "/tmp",
      workspace: "/tmp",
      repo: "app",
      task: "1.1",
      touches: ["src/**"],
    },
  };
}

let fx: Fixture;

beforeEach(async () => {
  fx = await createInitialisedSingleRepoFixture(["init"]);
});

afterEach(() => fx.cleanup());

function configFile(): string {
  return join(fx.root, "factory.config.jsonc");
}

function editConfig(path: (string | number)[], value: unknown): void {
  writeFileSync(configFile(), setJsonc(readFileSync(configFile(), "utf8"), path, value));
}

describe("runtime capability validation", () => {
  test("scenario: opencode reports the feature flags and runs unchanged", () => {
    const cfg = config({
      mcp: { roles: { implementer: ["mantine_*"] } },
      skills: { roles: { reviewer: ["typescript"] } },
      websearch: { provider: "random" },
      models: { ...MODELS, implementer: `${MODEL}#fast` },
    });
    const runtime = createRuntime({ root: fx.root, config: cfg, changeId: "add-cap" });
    expect(runtime.kind).toBe("opencode");
    expect(runtime.capabilities).toEqual(ALL_CAPABILITIES);
    expect(capabilityNeeds(cfg).map((need) => need.capability)).toEqual([
      "mcp",
      "skills",
      "webSearch",
      "variants",
    ]);
    expect(() => assertRuntimeCapabilities(runtime, cfg)).not.toThrow();
  });

  test("scenario: unsupported MCP is refused", async () => {
    editConfig(["mcp", "roles", "implementer"], ["mantine_*"]);
    const runtime = new StubRuntime(() => ({}), { capabilities: { mcp: false } });
    const factory = await open(fx.root, { runtime: () => runtime });
    const error = await failureOf(factory.run("Add math helpers"));
    expect(error).toBeInstanceOf(PreconditionError);
    if (!(error instanceof PreconditionError)) throw new Error("expected PreconditionError");
    expect(error.exitCode).toBe(ExitCode.Precondition);
    expect(error.message).toContain("stub");
    expect(error.message).toContain("mcp");
    expect(error.message).toContain("mcp.roles");
    expect(runtime.calls).toEqual([]);
    expect(runtime.closed).toBe(true);

    const cliRuntime = new StubRuntime(() => ({}), { capabilities: { mcp: false } });
    const cliResult = await cliWith(
      cliRuntime,
      fx.root,
      "quick",
      "add quick file",
      "--repo",
      "app",
    );
    expect(cliResult.code).toBe(ExitCode.Precondition);
    expect(cliResult.err).toContain("stub");
    expect(cliResult.err).toContain("mcp");
    expect(cliResult.err).toContain("mcp.roles");
    expect(cliRuntime.calls).toEqual([]);
  });

  test("scenario: unsupported web search is refused only when enabled", async () => {
    const refusedRuntime = new StubRuntime(() => ({}), { capabilities: { webSearch: false } });
    const factory = await open(fx.root, { runtime: () => refusedRuntime });
    const error = await failureOf(factory.run("Add math helpers"));
    expect(error).toBeInstanceOf(PreconditionError);
    if (!(error instanceof PreconditionError)) throw new Error("expected PreconditionError");
    expect(error.message).toContain("webSearch");
    expect(error.message).toContain("websearch");
    expect(refusedRuntime.calls).toEqual([]);

    editConfig(["websearch"], false);
    const allowedRuntime = new StubRuntime(() => ({}), { capabilities: { webSearch: false } });
    expect(() =>
      assertRuntimeCapabilities(allowedRuntime, config({ websearch: false })),
    ).not.toThrow();
    const cliResult = await cliWith(allowedRuntime, fx.root, "reword", "add-health");
    expect(cliResult.code).toBe(ExitCode.Precondition);
    expect(cliResult.err).toContain("add-health has no run state");
    expect(cliResult.err).not.toContain("does not support capability");
    expect(allowedRuntime.calls).toEqual([]);
  });

  test("scenario: skills and variants are checked", () => {
    const skillsRuntime = runtimeWith("stub", { skills: false });
    const roleError = refusal(
      skillsRuntime,
      config({ skills: { roles: { implementer: ["typescript"] } } }),
    );
    expect(roleError.message).toContain("skills");
    expect(roleError.message).toContain("skills.roles");

    const repoError = refusal(
      skillsRuntime,
      config({ skills: { repos: { app: ["typescript"] } } }),
    );
    expect(repoError.message).toContain("skills.repos");

    const agentError = refusal(
      skillsRuntime,
      config({
        agents: [
          {
            id: "specialist",
            phase: "implementer",
            prompt: "Do the work.",
            skills: ["typescript"],
          },
        ],
      }),
    );
    expect(agentError.message).toContain("agents.specialist.skills");

    const variantsRuntime = runtimeWith("stub", { variants: false });
    const specialist = {
      id: "specialist",
      phase: "implementer",
      prompt: "Do the work.",
    };
    for (const cfg of [
      config({ models: { ...MODELS, implementer: `${MODEL}#fast` } }),
      config({ models: { ...MODELS, contractReviewer: `${MODEL}#fast` } }),
      config({ models: { ...MODELS, roles: { reviewer: `${MODEL}#fast` } } }),
      config({ models: { ...MODELS, repos: { app: { tester: `${MODEL}#fast` } } } }),
      config({
        models: { ...MODELS, agents: { specialist: `${MODEL}#fast` } },
        agents: [specialist],
      }),
      config({ agents: [{ ...specialist, model: `${MODEL}#fast` }] }),
      config({ models: { ...MODELS, fallback: [`${MODEL}#fast`] } }),
    ]) {
      const error = refusal(variantsRuntime, cfg);
      expect(error.message).toContain("variants");
      expect(error.message).toContain("models");
      expect(error.message).toContain("#fast");
    }
  });

  test("configured needs ignore empty defaults and disabled features", () => {
    const cfg = config({
      websearch: false,
      mcp: { roles: { implementer: [] } },
      skills: {
        sources: [".opencode/skills"],
        roles: { implementer: [] },
        repos: { app: [] },
      },
      agents: [
        { id: "specialist", phase: "implementer", prompt: "Do the work.", skills: [], mcp: [] },
      ],
    });
    expect(capabilityNeeds(cfg)).toEqual([]);
    const runtime = runtimeWith("stub", {
      mcp: false,
      skills: false,
      webSearch: false,
      variants: false,
      structuredHandoff: false,
    });
    expect(() => assertRuntimeCapabilities(runtime, cfg)).not.toThrow();
    expect(capabilityNeeds(config()).map((need) => need.capability)).toEqual(["webSearch"]);
  });

  test("scenario: text-only runtimes keep extraction and one repair", async () => {
    const runtime = new StubRuntime(
      (call) => (call.turn === 1 ? { text: "no handoff here" } : { handoff: { task: "1.1" } }),
      { capabilities: { structuredHandoff: false } },
    );
    const repaired = await promptForHandoff(await runtime.open(openSpec()), "Task 1.1");
    expect(repaired.outcome).toBe("succeeded");
    expect(repaired.handoff?.task).toBe("1.1");
    expect(runtime.calls).toHaveLength(2);
    expect(runtime.calls[1]?.prompt).toContain("Your handoff is invalid");
    expect(repaired.usage).toEqual(addUsage(USAGE_PER_TURN, USAGE_PER_TURN));

    const valid = new StubRuntime(() => ({ handoff: { task: "1.2" } }), {
      capabilities: { structuredHandoff: false },
    });
    const accepted = await promptForHandoff(await valid.open(openSpec()), "Task 1.2");
    expect(accepted.outcome).toBe("succeeded");
    expect(accepted.handoff?.task).toBe("1.2");
    expect(valid.calls).toHaveLength(1);
    expect(accepted.usage).toEqual(USAGE_PER_TURN);
  });

  test("scenario: structured runtime returns a handoff directly", async () => {
    const runtime = new StubRuntime(() => ({ handoff: { task: "1.3" } }), {
      capabilities: { structuredHandoff: true },
    });
    const turn = await promptForHandoff(await runtime.open(openSpec()), "Task 1.3");
    expect(turn.outcome).toBe("succeeded");
    expect(turn.handoff?.task).toBe("1.3");
    expect(turn.text).not.toContain("```json");
    expect(runtime.calls).toHaveLength(1);
    expect(turn.usage).toEqual(USAGE_PER_TURN);
  });
});
