import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { appendJsonc, parseJsonc, setJsonc } from "@loomwright/core/config/jsonc";
import { loadConfig, parseConfigText } from "@loomwright/core/config/load";
import { completeConfigText, renderInitialConfig } from "@loomwright/core/config/render";
import {
  CONFIG_SCHEMA_VERSION,
  FactoryConfig,
  type FactoryConfigInput,
  modelFor,
} from "@loomwright/core/config/schema";
import type { Detection } from "@loomwright/core/detect/workspace";
import { ConfigError } from "@loomwright/core/errors";
import { MIGRATIONS } from "@loomwright/core/migrations/index";
import { renderWorkspace } from "@loomwright/core/render/workspace";
import { OPENCODE_FEATURES } from "@loomwright/core/runtime/adapters/opencode/features";
import { FACTORY_VERSION, PACKAGE_NAME, runVersion } from "@loomwright/core/version";
import { OPENCODE, PONYTAIL } from "@loomwright/core/versions";
import { PROTOCOL_VERSION } from "@loomwright/protocol";
import { z } from "zod";
import { cli } from "./helpers.ts";

const MODELS = {
  orchestrator: "anthropic/claude-sonnet-5-5",
  architect: "anthropic/claude-opus-5-5",
  reviewer: "anthropic/claude-opus-5-5",
  implementer: "anthropic/claude-sonnet-5-5",
  tester: "anthropic/claude-sonnet-5-5",
  explorer: "anthropic/claude-haiku-5-5",
};

const submodules = (): FactoryConfigInput => ({
  schemaVersion: 2,
  layout: "submodules",
  repos: [
    { name: "ai", path: ".", role: "orchestration", languages: [] },
    { name: "backend", path: "repos/backend", languages: ["go"], defaultBranch: "main" },
    { name: "frontend", path: "repos/frontend", languages: ["typescript", "react"] },
  ],
  models: MODELS,
  contracts: [
    { kind: "openapi", provider: "backend", path: "api/openapi.yaml", consumers: ["frontend"] },
  ],
  gates: { overrides: { backend: { testAffected: "go test -race {packages}" } } },
});

function issues(input: unknown): string[] {
  const res = FactoryConfig.safeParse(input);
  return res.success ? [] : res.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
}

describe("FactoryConfig schema", () => {
  test("applies documented defaults", () => {
    const cfg = FactoryConfig.parse(submodules());
    expect(cfg.gates.maxRetries).toBe(3);
    expect(cfg.gates.scripts.testAffected).toBe("test:affected");
    expect(cfg.parallel).toEqual({ maxAgents: 4, maxGateProcesses: 2, withinRepo: "worktrees" });
    expect(cfg.tokens).toEqual({
      mode: "report",
      contextPackMaxTokens: 8000,
      gateOutputMaxLines: 80,
      budgets: { warnAt: 0.8 },
      prices: {},
    });
    expect(cfg.addons.ponytail).toEqual({
      enabled: true,
      ref: `${PONYTAIL.tag}@${PONYTAIL.commit}`,
      roles: ["implementer", "reviewer"],
      level: "full",
      shortcutComments: "report",
    });
    expect(cfg.logs).toEqual({ retentionDays: 14, redact: true });
    expect(cfg.artifacts).toEqual({ mode: "local", reports: true, approvals: true, usage: true });
    expect(cfg.forge).toEqual({
      enabled: false,
      provider: "github",
      auth: "gh-cli",
      remote: "origin",
      draft: true,
      labels: [],
      reviewers: [],
      repos: {},
    });
    expect(cfg.graph.exclude).toContain("graphify-out/**");
    expect(cfg.repos[1]?.role).toBe("code");
    expect(cfg.unmanaged).toEqual([]);
  });

  test("contractReviewer falls back to reviewer", () => {
    const cfg = FactoryConfig.parse(submodules());
    expect(modelFor(cfg, "contractReviewer")).toBe(MODELS.reviewer);
    expect(
      modelFor(
        FactoryConfig.parse({ ...submodules(), models: { ...MODELS, contractReviewer: "x/y" } }),
        "contractReviewer",
      ),
    ).toBe("x/y");
  });

  test("rejects unknown keys and bad values", () => {
    expect(issues({ ...submodules(), extra: 1 })).toEqual([': Unrecognized key: "extra"']);
    expect(issues({ ...submodules(), schemaVersion: 6 })[0]).toStartWith("schemaVersion:");
    expect(issues({ ...submodules(), models: { ...MODELS, implementer: "sonnet" } })).toEqual([
      'models.implementer: expected "provider/model"',
    ]);
    const badLang = submodules();
    badLang.repos[1] = { name: "backend", path: "repos/backend", languages: ["cobol" as "go"] };
    expect(issues(badLang)[0]).toStartWith("repos.1.languages.0:");
  });

  test("rejects paths that escape the workspace", () => {
    for (const path of ["../x", "/abs", "a/../../b", "a\\b"]) {
      const cfg = submodules();
      cfg.repos[1] = { name: "backend", path, languages: ["go"] };
      expect(issues(cfg).some((i) => i.startsWith("repos.1.path:"))).toBe(true);
    }
  });

  test("cross-field rules", () => {
    const dupe = submodules();
    dupe.repos.push({ name: "backend", path: "repos/b2", languages: [] });
    expect(issues(dupe)).toContain('repos.3.name: duplicate repo name "backend"');

    const noOrch = submodules();
    noOrch.repos[0] = { name: "ai", path: ".", languages: [] };
    expect(issues(noOrch)).toContain(
      'repos: submodules layout needs exactly one "orchestration" repo with path "."',
    );

    const badContract = submodules();
    badContract.contracts = [
      { kind: "openapi", provider: "ai", path: "x.yaml", consumers: ["backend", "nope"] },
    ];
    expect(issues(badContract)).toEqual([
      'contracts.0.provider: unknown code repo "ai"',
      'contracts.0.consumers.1: unknown code repo "nope"',
    ]);

    const selfConsumer = submodules();
    selfConsumer.contracts = [
      { kind: "openapi", provider: "backend", path: "x.yaml", consumers: ["backend"] },
    ];
    expect(issues(selfConsumer)).toEqual([
      "contracts.0.consumers.0: a provider cannot consume its own contract",
    ]);

    const badOverride = submodules();
    badOverride.gates = { overrides: { ghost: { lint: "x" } } };
    expect(issues(badOverride)).toEqual(['gates.overrides.ghost: unknown code repo "ghost"']);
  });

  test("single layout needs exactly one code repo at '.'", () => {
    const single: FactoryConfigInput = {
      schemaVersion: 2,
      layout: "single",
      repos: [{ name: "app", path: ".", languages: ["typescript"] }],
      models: MODELS,
    };
    expect(issues(single)).toEqual([]);
    expect(issues({ ...single, repos: [{ name: "app", path: "sub", languages: [] }] })).toEqual([
      'repos: single layout needs exactly one repo with path "."',
    ]);
    expect(
      issues({
        ...single,
        repos: [{ name: "app", path: ".", role: "orchestration", languages: [] }],
      }),
    ).toEqual(['repos: single layout has no "orchestration" repo']);
  });
});

describe("codeMode config", () => {
  const detection: Detection = {
    layout: "single",
    repos: [
      {
        name: "app",
        path: ".",
        role: "code",
        languages: ["typescript"],
        initialized: true,
      },
    ],
    contracts: [],
    instructions: { workspace: [], repos: {} },
    e2e: [],
    tasks: [],
    notes: [],
  };

  test("default is disabled", () => {
    const cfg = FactoryConfig.parse(submodules());
    expect(cfg.codeMode).toEqual({ enabled: false });
  });

  test("enabled loads", () => {
    const cfg = FactoryConfig.parse({ ...submodules(), codeMode: { enabled: true } });
    expect(cfg.codeMode.enabled).toBe(true);
  });

  test("unknown keys and wrong types are rejected", () => {
    expect(issues({ ...submodules(), codeMode: { enabled: true, extra: 1 } })[0]).toStartWith(
      "codeMode",
    );
    expect(issues({ ...submodules(), codeMode: { enabled: "yes" } })[0]).toStartWith(
      "codeMode.enabled",
    );
  });

  test("initial config and schema expose the key", () => {
    const text = renderInitialConfig(detection);
    expect(text).toContain('"codeMode": { "enabled": false }');
    expect(text).toContain('"forge":');
    expect(text).toContain('"enabled": false');

    const schema: unknown = z.toJSONSchema(FactoryConfig, {
      target: "draft-2020-12",
      io: "input",
    });
    expect(schema).toMatchObject({
      properties: {
        codeMode: {
          properties: {
            enabled: { type: "boolean", default: false },
          },
        },
        forge: {
          properties: {
            enabled: { type: "boolean", default: false },
            provider: { enum: ["github"], default: "github" },
          },
        },
      },
    });
  });

  test("no schema bump and no floor change", () => {
    expect(CONFIG_SCHEMA_VERSION).toBe(5);
    expect(MIGRATIONS.map((m) => [m.from, m.to])).toEqual([
      [1, 2],
      [2, 3],
      [3, 4],
      [4, 5],
    ]);
    expect(OPENCODE.min).toBe("2.1.2");
    expect(OPENCODE.maxExclusive).toBe("3.0.0");
    expect(Object.keys(OPENCODE_FEATURES)).toEqual(["mcp.roles"]);
  });
});

describe("canonical full config rendering", () => {
  const detection: Detection = {
    layout: "single",
    repos: [
      {
        name: "app",
        path: ".",
        role: "code",
        languages: ["typescript"],
        initialized: true,
      },
    ],
    contracts: [],
    instructions: { workspace: [], repos: {} },
    e2e: [],
    tasks: [],
    notes: [],
  };

  // scenario: fresh render contains every block and default
  test("fresh render contains every block and default", () => {
    const text = renderInitialConfig(detection);
    expect(text).toStartWith("// Loomwright workspace config.");

    const config = parseConfigText(text, "factory.config.jsonc");
    expect(config.schemaVersion).toBe(5);
    expect(config.crossRepoArtifacts).toEqual([]);
    expect(config.openspec).toEqual({ nonBlockingWarnings: [] });
    expect(config.models.roles).toEqual({});
    expect(config.models.repos).toEqual({});
    expect(config.models.agents).toEqual({});
    expect(config.models.fallback).toEqual([]);
    expect(config.instructions).toEqual({ workspace: [], repos: {} });
    expect(config.commits.sign).toBe("inherit");
    expect(config.forge).toEqual({
      enabled: false,
      provider: "github",
      auth: "gh-cli",
      remote: "origin",
      draft: true,
      labels: [],
      reviewers: [],
      repos: {},
    });
    expect(text).toContain('"crossRepoArtifacts": []');
    expect(text).toContain('"nonBlockingWarnings": []');
  });

  // scenario: blocks that need explanation get a comment
  test("blocks that need explanation get a comment", () => {
    const text = renderInitialConfig(detection);
    const lines = text.split("\n");
    for (const key of [
      "parallel",
      "tokens",
      "addons",
      "logs",
      "runtime",
      "crossRepoArtifacts",
      "openspec",
      "forge",
    ]) {
      const index = lines.findIndex((line) => line.trimStart().startsWith(`"${key}":`));
      expect(index).toBeGreaterThan(0);
      expect(lines[index - 1]?.trimStart().startsWith("//")).toBe(true);
    }

    expect(text).toStartWith("// Loomwright workspace config.");
    for (const comment of [
      '// Repos are matched by path. "languages" selects the stacked standards per implementer.',
      '// opencode model ids ("provider/model") per role. contractReviewer defaults to reviewer.',
      '// "roles", "repos" and "agents" can override these; the flat entries stay the fallback.',
      "// Project bars injected into every session. Add docs/security.md, docs/go.md, etc.",
      "// Skills the agents should load first, from .opencode/skills or a custom source.",
      '// MCP tool action patterns per role (e.g. "reviewer": ["mantine_*"]).',
      "// Optional specialist agents and task routing by touched paths.",
      "// Gate type -> script/target name looked up in package.json, Makefile, justfile, Taskfile.",
      "// Repo name -> gate type -> literal command; wins over scripts and profile defaults.",
      "// Detected stack gates: iOS compile and generated-artifact drift. Edit or remove freely.",
      "// Proposed by detection: confirm providers and consumers.",
      '// Per-change records. "local" keeps them in .factory/; "git" commits them under',
      '// Agent shells and gates run in an OS sandbox: "auto" picks macOS sandbox-exec, then Linux bwrap, else none.',
      '// Explicit backends: "bubblewrap", "docker", "podman", "macos", or "off". Network: "allow", "install-only", "deny".',
      "// Opt-in opencode Code Mode (the `execute` tool) for eligible agents.",
      '// Web search provider for agents ("random" reuses an available provider) or false to disable it.',
      '// Task commits: "conventional" or "gitmoji"; subjectMaxLength caps the subject; scopes prefixes the repo name.',
      "// Agent-raised clarification during design, the reviewer loop and the no-spec quick task.",
      "// reviewRounds > 1 re-reviews every touched repo after a fix round until a pass is clean.",
      "// Detect release-please, goreleaser, changesets and forge CI (read-only).",
      "// Opt-in forge integration (GitHub issues and pull requests) with per-repo overrides.",
      "// Auth uses the gh CLI or an environment token; never put tokens in this file.",
      "// Managed files the factory must never overwrite (workspace-relative paths).",
    ]) {
      expect(text).toContain(comment);
    }
  });

  // scenario: fresh render shows the security defaults and comment
  test("fresh render shows the security defaults and comment", () => {
    const text = renderInitialConfig(detection);
    const config = parseConfigText(text, "factory.config.jsonc");
    expect(config.security.sandbox).toBe("auto");
    expect(config.security.network).toBe("allow");
    expect(config.security.container.image).toBe("loomwright/toolchains:latest");
    expect(text).toContain(
      '"security": { "sandbox": "auto", "network": "allow", "container": { "image": "loomwright/toolchains:latest" } }',
    );
    const lines = text.split("\n");
    const index = lines.findIndex((line) => line.trimStart().startsWith('"security":'));
    expect(index).toBeGreaterThan(0);
    const comment = lines.slice(Math.max(0, index - 2), index).join("\n");
    expect(comment).toContain("//");
    for (const token of [
      "sandbox-exec",
      "bwrap",
      "bubblewrap",
      "docker",
      "podman",
      "macos",
      "off",
    ]) {
      expect(comment).toContain(token);
    }
  });

  // scenario: existing one-line assertions still hold
  test("existing one-line assertions still hold", () => {
    const lines = renderInitialConfig(detection).split("\n");
    const runtimeLine = lines.find((line) => line.includes('"runtime":'));
    expect(runtimeLine).toContain('"runtime": { "kind": "opencode", "turnTimeoutMinutes": 60 }');
    const workflowLine = lines.find((line) => line.includes('"workflow":'));
    expect(workflowLine).toContain('"clarifyTimeoutMinutes": 0');
    const commitsLine = lines.find((line) => line.includes('"commits":'));
    expect(commitsLine).toContain('"subjectMaxLength": 72');
  });
});

describe("config completion", () => {
  const detection: Detection = {
    layout: "single",
    repos: [
      {
        name: "app",
        path: ".",
        role: "code",
        languages: ["typescript"],
        initialized: true,
      },
    ],
    contracts: [],
    instructions: { workspace: [], repos: {} },
    e2e: [],
    tasks: [],
    notes: [],
  };

  const PARTIAL_CONFIG = `// custom header
{
  "schemaVersion": 4,
  "layout": "single",
  "repos": [
    { "name": "app", "path": ".", "languages": ["typescript", "react"], "defaultBranch": "main" }
  ],
  // team models
  "models": {
    "orchestrator": "custom/orch",
    "architect": "custom/arch",
    "reviewer": "custom/rev",
    "implementer": "custom/impl",
    "tester": "custom/test",
    "explorer": "custom/explore"
  },
  "instructions": {
    "workspace": ["docs/team.md"]
  },
  "gates": {
    "maxRetries": 5,
    "overrides": {
      "app": { "test": "bun test custom" }
    }
  },
  "contracts": [
    { "kind": "openapi", "provider": "app", "path": "api/openapi.yaml", "consumers": [] }
  ],
  "agents": [
    { "id": "review-helper", "phase": "reviewer", "prompt": "custom prompt" }
  ],
  "routing": [
    { "paths": ["src/**"], "agent": "review-helper" }
  ],
  // team note
  "parallel": { "maxAgents": 9 },
  "commits": {
    "style": "gitmoji"
  },
  "workflow": {
    "reviewRounds": 3,
    "quick": { "enabled": false }
  },
  "unmanaged": ["custom/file.txt"]
}
`;

  function loadText(text: string): FactoryConfig {
    const dir = mkdtempSync(join(tmpdir(), "loomwright-config-completion-"));
    try {
      writeFileSync(join(dir, "factory.config.jsonc"), text);
      return loadConfig(dir).config;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  // scenario: partial config gains missing blocks, nested defaults and comments
  test("partial config gains missing blocks, nested defaults and comments", () => {
    const out = completeConfigText(PARTIAL_CONFIG);
    const config = loadText(out);
    expect(config.schemaVersion).toBe(4);
    expect(config.crossRepoArtifacts).toEqual([]);
    expect(config.openspec).toEqual({ nonBlockingWarnings: [] });
    expect(config.models.roles).toEqual({});
    expect(config.models.repos).toEqual({});
    expect(config.models.agents).toEqual({});
    expect(config.models.fallback).toEqual([]);
    expect(config.instructions.repos).toEqual({});
    expect(config.commits.sign).toBe("inherit");

    const lines = out.split("\n");
    for (const [key, comment] of [
      [
        "skills",
        "// Skills the agents should load first, from .opencode/skills or a custom source.",
      ],
      ["mcp", '// MCP tool action patterns per role (e.g. "reviewer": ["mantine_*"]).'],
      ["crossRepoArtifacts", "// Build outputs one repo produces that other repos consume."],
      ["openspec", "// `openspec validate` warnings that must not block a run."],
      [
        "runtime",
        '// Agent runtime adapter ("opencode") and per agent turn wall-clock limit in minutes.',
      ],
      ["tokens", '// Context and gate output limits; "report" records token usage.'],
      ["addons", "// Opt-in add-ons such as Ponytail; disable or adjust roles as needed."],
      ["logs", "// Per-change log retention and secret redaction."],
      [
        "artifacts",
        '// Per-change records. "local" keeps them in .factory/; "git" commits them under',
      ],
      [
        "security",
        '// Agent shells and gates run in an OS sandbox: "auto" picks macOS sandbox-exec, then Linux bwrap, else none.',
      ],
      [
        "security",
        '// Explicit backends: "bubblewrap", "docker", "podman", "macos", or "off". Network: "allow", "install-only", "deny".',
      ],
      ["codeMode", "// Opt-in opencode Code Mode (the `execute` tool) for eligible agents."],
      [
        "websearch",
        '// Web search provider for agents ("random" reuses an available provider) or false to disable it.',
      ],
      ["release", "// Detect release-please, goreleaser, changesets and forge CI (read-only)."],
      [
        "forge",
        "// Opt-in forge integration (GitHub issues and pull requests) with per-repo overrides.",
      ],
      ["forge", "// Auth uses the gh CLI or an environment token; never put tokens in this file."],
    ] as const) {
      const index = lines.findIndex((line) => line.trimStart().startsWith(`"${key}":`));
      expect(index).toBeGreaterThan(0);
      expect(lines[index - 1]?.trimStart().startsWith("//")).toBe(true);
      expect(out).toContain(comment);
    }
  });

  // scenario: an existing block gains its missing comment
  test("an existing block gains its missing comment", () => {
    const canonical =
      "// Parallelism caps: concurrent agents, gate processes and per-repo isolation.";
    const out = completeConfigText(PARTIAL_CONFIG);
    expect(out).toContain("// team note");
    expect(out).toContain(canonical);
    expect(out.split(canonical).length - 1).toBe(1);
    const again = completeConfigText(out);
    expect(again).toBe(out);
    expect(again.split(canonical).length - 1).toBe(1);
  });

  // scenario: custom values, comments, order and arrays stay unchanged
  test("custom values, comments, order and arrays stay unchanged", () => {
    const out = completeConfigText(PARTIAL_CONFIG);
    const config = parseConfigText(out, "factory.config.jsonc");
    expect(config.models.orchestrator).toBe("custom/orch");
    expect(config.repos[0]).toMatchObject({
      name: "app",
      path: ".",
      languages: ["typescript", "react"],
      defaultBranch: "main",
    });
    expect(config.instructions.workspace).toEqual(["docs/team.md"]);
    expect(config.gates.maxRetries).toBe(5);
    expect(config.gates.overrides).toEqual({ app: { test: "bun test custom" } });
    expect(config.contracts).toHaveLength(1);
    expect(config.contracts[0]?.path).toBe("api/openapi.yaml");
    expect(config.agents[0]).toMatchObject({ id: "review-helper", prompt: "custom prompt" });
    expect(config.routing).toEqual([{ paths: ["src/**"], agent: "review-helper" }]);
    expect(config.parallel.maxAgents).toBe(9);
    expect(config.workflow.reviewRounds).toBe(3);
    expect(config.workflow.quick.enabled).toBe(false);
    expect(config.unmanaged).toEqual(["custom/file.txt"]);
    expect(out).toContain("// custom header");
    expect(out).toContain("// team models");
    expect(out).toContain("// team note");
    expect(out).toContain('"languages": ["typescript", "react"]');
    expect(out).toContain('"unmanaged": ["custom/file.txt"]');
    expect(out).toContain('"prompt": "custom prompt"');
    expect(out).not.toContain('"maxRetries": 3');
    expect(out).not.toContain('"style": "conventional"');
    expect(out).not.toContain('"maxAgents": 4');

    const existingOrder = [
      "schemaVersion",
      "layout",
      "repos",
      "models",
      "instructions",
      "gates",
      "contracts",
      "agents",
      "routing",
      "parallel",
      "commits",
      "workflow",
      "unmanaged",
    ];
    const parsedValue = parseJsonc(out).value;
    const topLevelKeys =
      typeof parsedValue === "object" && parsedValue !== null && !Array.isArray(parsedValue)
        ? Object.keys(parsedValue)
        : [];
    expect(topLevelKeys.filter((key) => existingOrder.includes(key))).toEqual(existingOrder);
  });

  // scenario: missing nested keys are filled without touching siblings
  test("missing nested keys are filled without touching siblings", () => {
    const out = completeConfigText(PARTIAL_CONFIG);
    const config = parseConfigText(out, "factory.config.jsonc");
    expect(config.models.roles).toEqual({});
    expect(config.models.repos).toEqual({});
    expect(config.models.agents).toEqual({});
    expect(config.models.fallback).toEqual([]);
    expect(config.models.orchestrator).toBe("custom/orch");
    expect(config.commits.style).toBe("gitmoji");
    expect(config.commits.sign).toBe("inherit");
    expect(config.commits.subjectMaxLength).toBe(72);
    expect(config.instructions.workspace).toEqual(["docs/team.md"]);
    expect(config.instructions.repos).toEqual({});
    expect(config.gates.overrides).toEqual({ app: { test: "bun test custom" } });
    expect(config.gates.maxRetries).toBe(5);
    expect(out).toContain('"fallback": []');
    expect(out).toContain('"sign": "inherit"');
  });

  // scenario: malformed input and missing schemaVersion are rejected
  test("malformed input and missing schemaVersion are rejected", () => {
    try {
      completeConfigText('{\n  "schemaVersion": 4\n  "x": 1\n}');
      throw new Error("expected a ConfigError");
    } catch (err) {
      expect(err).toBeInstanceOf(ConfigError);
      expect((err as ConfigError).details).toEqual(["3:3 CommaExpected"]);
    }
    for (const bad of ["{}", "[]", "null"]) {
      expect(() => completeConfigText(bad)).toThrow(ConfigError);
      expect(() => completeConfigText(bad)).toThrow(/schemaVersion/);
    }
  });

  // scenario: completion adds security keys to an older config
  test("completion adds security keys to an older config", () => {
    const older = `// team config
{
  "schemaVersion": 4,
  "layout": "single",
  "repos": [{ "name": "app", "path": ".", "languages": ["typescript"] }],
  "models": ${JSON.stringify(MODELS)},
  // custom sandbox note
  "security": { "sandbox": "off" }
}
`;
    const out = completeConfigText(older);
    const config = loadText(out);
    expect(config.security.sandbox).toBe("off");
    expect(config.security.network).toBe("allow");
    expect(config.security.container.image).toBe("loomwright/toolchains:latest");
    expect(out).toContain("// team config");
    expect(out).toContain("// custom sandbox note");
    expect(out).toContain('"sandbox": "off"');
    expect(out).toContain('"network": "allow"');
    expect(out).toContain('"container": { "image": "loomwright/toolchains:latest" }');
    expect(completeConfigText(out)).toBe(out);
  });

  // scenario: schema version, migrations and editor schema
  test("schema version, migrations and editor schema", () => {
    expect(CONFIG_SCHEMA_VERSION).toBe(5);
    expect(MIGRATIONS.map((m) => [m.from, m.to])).toEqual([
      [1, 2],
      [2, 3],
      [3, 4],
      [4, 5],
    ]);
    const cfg = FactoryConfig.parse({
      schemaVersion: 5,
      layout: "single",
      repos: [{ name: "app", path: ".", languages: ["typescript"] }],
      models: MODELS,
    });
    const raw =
      renderWorkspace(cfg).find((f) => f.path === ".opencode/schemas/factory.config.schema.json")
        ?.content ?? "";
    const schema: unknown = JSON.parse(raw);
    expect(schema).toMatchObject({
      properties: {
        security: {
          properties: {
            sandbox: {
              type: "string",
              enum: ["auto", "bubblewrap", "docker", "podman", "macos", "off"],
              default: "auto",
            },
            network: {
              type: "string",
              enum: ["allow", "install-only", "deny"],
              default: "allow",
            },
            container: {
              properties: {
                image: {
                  type: "string",
                  default: "loomwright/toolchains:latest",
                },
              },
            },
          },
        },
        forge: {
          properties: {
            enabled: { type: "boolean", default: false },
            provider: { type: "string", enum: ["github"], default: "github" },
            auth: { type: "string", enum: ["gh-cli", "env"], default: "gh-cli" },
            remote: { type: "string", default: "origin" },
            draft: { type: "boolean", default: true },
            labels: { type: "array", default: [] },
            reviewers: { type: "array", default: [] },
            repos: { type: "object", default: {} },
          },
        },
      },
    });
  });

  // scenario: completing twice changes nothing
  test("completing twice changes nothing", () => {
    const once = completeConfigText(PARTIAL_CONFIG);
    expect(completeConfigText(once)).toBe(once);
  });

  // scenario: a rendered config is already complete
  test("a rendered config is already complete", () => {
    const rendered = renderInitialConfig(detection);
    expect(completeConfigText(rendered)).toBe(rendered);
  });

  // scenario: schema and migration list are unchanged
  test("schema and migration list are unchanged", () => {
    expect(CONFIG_SCHEMA_VERSION).toBe(5);
    expect(MIGRATIONS.map((m) => [m.from, m.to])).toEqual([
      [1, 2],
      [2, 3],
      [3, 4],
      [4, 5],
    ]);
  });

  // scenario: inserted keys match schema defaults
  test("inserted keys match schema defaults", () => {
    const out = completeConfigText(PARTIAL_CONFIG);
    const config = loadText(out);
    const defaults = FactoryConfig.parse({
      schemaVersion: 5,
      layout: "single",
      repos: [{ name: "app", path: ".", languages: ["typescript"] }],
      models: MODELS,
    });
    for (const key of [
      "skills",
      "mcp",
      "crossRepoArtifacts",
      "openspec",
      "runtime",
      "tokens",
      "addons",
      "logs",
      "artifacts",
      "graph",
      "security",
      "codeMode",
      "websearch",
      "release",
      "forge",
    ] as const) {
      expect(config[key]).toEqual(defaults[key]);
    }
    expect(config.models.roles).toEqual(defaults.models.roles);
    expect(config.models.repos).toEqual(defaults.models.repos);
    expect(config.models.agents).toEqual(defaults.models.agents);
    expect(config.models.fallback).toEqual(defaults.models.fallback);
    expect(config.instructions.repos).toEqual(defaults.instructions.repos);
    expect(config.gates.scripts).toEqual(defaults.gates.scripts);
    expect(config.gates.extra).toEqual(defaults.gates.extra);
    expect(config.parallel.maxGateProcesses).toEqual(defaults.parallel.maxGateProcesses);
    expect(config.parallel.withinRepo).toEqual(defaults.parallel.withinRepo);
    expect(config.commits.subjectMaxLength).toEqual(defaults.commits.subjectMaxLength);
    expect(config.commits.scopes).toEqual(defaults.commits.scopes);
    expect(config.commits.sign).toEqual(defaults.commits.sign);
    expect(config.workflow.refine).toEqual(defaults.workflow.refine);
    expect(config.workflow.clarifyRounds).toEqual(defaults.workflow.clarifyRounds);
    expect(config.workflow.rewords).toEqual(defaults.workflow.rewords);
    expect(config.workflow.clarifyTimeoutMinutes).toEqual(defaults.workflow.clarifyTimeoutMinutes);
    expect(config.workflow.quick.branchPrefix).toEqual(defaults.workflow.quick.branchPrefix);
    expect(out).toContain('"$schema": "./.opencode/schemas/factory.config.schema.json"');
    expect(config.$schema).toBe("./.opencode/schemas/factory.config.schema.json");
  });
});

describe("JSONC config text", () => {
  const TEXT = `{
  // Layout of the workspace
  "schemaVersion": 2,
  "layout": "single", /* detected */
  "repos": [
    { "name": "app", "path": ".", "languages": ["typescript"] }, // the only repo
  ],
  "models": ${JSON.stringify(MODELS)},
}
`;

  test("parses comments and trailing commas", () => {
    expect(parseConfigText(TEXT, "factory.config.jsonc").repos[0]?.name).toBe("app");
  });

  test("reports syntax errors with line and column", () => {
    try {
      parseConfigText('{\n  "layout": "single"\n  "x": 1\n}', "f.jsonc");
      throw new Error("expected a ConfigError");
    } catch (err) {
      expect(err).toBeInstanceOf(ConfigError);
      expect((err as ConfigError).details).toEqual(["3:3 CommaExpected"]);
    }
  });

  test("reports schema errors per field", () => {
    expect(() => parseConfigText('{"schemaVersion": 2}', "f.jsonc")).toThrow(ConfigError);
  });

  test("targeted edits keep comments", () => {
    let out = setJsonc(TEXT, ["repos", 0, "languages"], ["typescript", "react"]);
    out = appendJsonc(out, ["repos"], { name: "lib", path: "lib", languages: [] });
    expect(out).toContain("// Layout of the workspace");
    expect(out).toContain("/* detected */");
    expect(out).toContain("// the only repo");
    expect(parseJsonc(out).value).toMatchObject({
      repos: [{ languages: ["typescript", "react"] }, { name: "lib" }],
    });
  });
});

interface PackageJson {
  name: string;
  version?: string;
  description?: string;
  private?: boolean;
  workspaces?: string[];
  bin?: Record<string, string>;
  files?: string[];
  engines?: Record<string, string>;
  publishConfig?: { access: string };
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  scripts?: Record<string, string>;
  repository?: { url: string };
  homepage?: string;
  bugs?: { url: string };
  exports?: Record<string, string>;
}

const readManifest = (path: string): PackageJson =>
  // Parsed repository metadata, shaped as the spec pins it.
  JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8")) as PackageJson;

const packageJson = (): PackageJson => readManifest("../packages/cli/package.json");
const rootPackageJson = (): PackageJson => readManifest("../package.json");

test("package metadata exposes both binaries and PACKAGE_NAME matches package.json", () => {
  const pkg = packageJson();
  expect(pkg.version).toBe(FACTORY_VERSION);
  expect(pkg.name).toBe(PACKAGE_NAME);
  expect(pkg.name).toBe("@loomwright/cli");
  expect(pkg.bin).toEqual({
    loomwright: "./dist/cli.js",
    "ai-factory": "./dist/cli.js",
  });
  expect(pkg.description ?? "").toContain("Loomwright");
});

test("the deprecated alias keeps existing scripts working", () => {
  const pkg = packageJson();
  expect(pkg.bin?.["ai-factory"]).toBe(pkg.bin?.loomwright);
  expect(Object.keys(pkg.bin ?? {})).toEqual(["loomwright", "ai-factory"]);
});

test("runVersion names the new package", () => {
  expect(runVersion("1.2.3")).toBe("npx @loomwright/cli@1.2.3");
});

test("the version flag prints only the version", async () => {
  const res = await cli(process.cwd(), "--version");
  expect(res.out).toBe(FACTORY_VERSION);
  expect(res.out).not.toContain("Loomwright");
  expect(res.out).not.toContain("ai-factory");
});

test("the repository URLs point at the Loomwright repository", () => {
  const pkg = packageJson();
  expect(pkg.repository?.url).toBe("git+https://github.com/Supporterino/Loomwright.git");
  expect(pkg.homepage).toBe("https://github.com/Supporterino/Loomwright#readme");
  expect(pkg.bugs?.url).toBe("https://github.com/Supporterino/Loomwright/issues");
});

test("the root manifest declares the workspaces and publishes nothing", () => {
  const pkg = rootPackageJson();
  expect(pkg.private).toBe(true);
  expect(pkg.workspaces).toEqual(["packages/*"]);
  expect(pkg).not.toHaveProperty("bin");
  expect(pkg).not.toHaveProperty("files");
  expect(pkg).not.toHaveProperty("publishConfig");
});

test("the root manifest keeps the root scripts and devDependencies", () => {
  const pkg = rootPackageJson();
  expect(pkg.scripts?.build).toBeDefined();
  expect(pkg.scripts?.check).toBeDefined();
  expect(pkg.scripts?.test).toBe("bun test --timeout 60000 --parallel");
  expect(pkg.devDependencies?.typescript).toBeDefined();
  expect(pkg.devDependencies?.["@types/bun"]).toBeDefined();
  expect(pkg.devDependencies?.["@loomwright/core"]).toBe("workspace:*");
  expect(pkg.devDependencies?.["@loomwright/protocol"]).toBe("workspace:*");
});

test("the bundle entry is unchanged", () => {
  const pkg = rootPackageJson();
  expect(pkg.scripts?.build).toContain("packages/cli/src/bin.ts");
  expect(pkg.scripts?.build).toContain("packages/cli/dist/cli.js");
  expect(pkg.scripts?.dev).toBe("bun packages/cli/src/bin.ts");
});

test("the three package identities are correct", () => {
  const protocol = readManifest("../packages/protocol/package.json");
  const core = readManifest("../packages/core/package.json");
  const cli = packageJson();
  expect([protocol.name, core.name, cli.name]).toEqual([
    "@loomwright/protocol",
    "@loomwright/core",
    "@loomwright/cli",
  ]);
  expect(protocol.private).toBe(true);
  expect(core.private).toBe(true);
  expect(cli.private).toBeUndefined();
  expect(cli.version).toBe(FACTORY_VERSION);
});

const MODULE_SPECIFIER =
  /\bfrom\s*["']([^"']+)["']|\bimport\s*\(\s*["']([^"']+)["']\s*\)|\bimport\s*["']([^"']+)["']/g;

function moduleSpecifiers(source: string): string[] {
  const found: string[] = [];
  for (const match of source.matchAll(MODULE_SPECIFIER)) {
    const specifier = match[1] ?? match[2] ?? match[3];
    if (specifier !== undefined) found.push(specifier);
  }
  return found;
}

function protocolSources(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...protocolSources(path));
    else if (entry.name.endsWith(".ts")) files.push(path);
  }
  return files;
}

test("protocol stays a leaf package: version 1 and no engine imports", () => {
  expect(PROTOCOL_VERSION).toBe(1);
  const srcDir = fileURLToPath(new URL("../packages/protocol/src/", import.meta.url));
  const files = protocolSources(srcDir);
  expect(files.length).toBeGreaterThan(0);
  for (const file of files) {
    for (const specifier of moduleSpecifiers(readFileSync(file, "utf8"))) {
      if (specifier.startsWith(".")) {
        const resolved = resolve(dirname(file), specifier);
        expect(relative(srcDir, resolved).startsWith("..")).toBe(false);
      } else {
        // The protocol leaf may import zod and nothing else.
        expect(specifier).toBe("zod");
      }
    }
  }
});

test("core exposes subpath exports", () => {
  const core = readManifest("../packages/core/package.json");
  expect(core.exports?.["./*"]).toBe("./src/*.ts");
  expect(core.exports?.["."]).toBeUndefined();
  // `@loomwright/core/policy/permissions` resolves straight to its module; no barrel is needed.
  expect(existsSync(new URL("../packages/core/src/index.ts", import.meta.url))).toBe(false);
  expect(existsSync(new URL("../packages/core/src/policy/permissions.ts", import.meta.url))).toBe(
    true,
  );
});

test("the published CLI identity is unchanged", () => {
  const pkg = packageJson();
  expect(pkg.bin).toEqual({
    loomwright: "./dist/cli.js",
    "ai-factory": "./dist/cli.js",
  });
  expect(pkg.files).toEqual([
    "dist",
    "README.md",
    "CHANGELOG.md",
    "LICENSE",
    "templates/addons/ponytail/LICENSE",
  ]);
  expect(pkg.engines).toEqual({ node: ">=20.3", bun: ">=1.3.0" });
  expect(pkg.publishConfig).toEqual({ access: "public" });
  expect(pkg.dependencies?.["@loomwright/core"]).toBeUndefined();
  expect(pkg.dependencies?.["@loomwright/protocol"]).toBeUndefined();
  expect(pkg.dependencies?.["@loomwright/tui"]).toBeUndefined();
});

test("Changesets sees package changes", () => {
  const config = JSON.parse(
    readFileSync(new URL("../.changeset/config.json", import.meta.url), "utf8"),
  ) as { changedFilePatterns?: string[] };
  expect(config.changedFilePatterns).toContain("packages/**");
  // Private packages cannot be published, so a bump only touches the CLI package.
  expect(readManifest("../packages/core/package.json").private).toBe(true);
  expect(readManifest("../packages/protocol/package.json").private).toBe(true);
  expect(readManifest("../packages/cli/package.json").private).toBeUndefined();
});

test("the published manifest does not own the gates", () => {
  const pkg = packageJson();
  expect(pkg.scripts?.["format:check"]).toBeUndefined();
  expect(pkg.scripts?.lint).toBeUndefined();
  expect(pkg.scripts?.typecheck).toBeUndefined();
  expect(pkg.scripts?.test).toBeUndefined();
});

test("gate scripts keep their exact definitions", () => {
  const pkg = rootPackageJson();
  expect(pkg.scripts?.["format:check"]).toBe("biome format .");
  expect(pkg.scripts?.lint).toBe("biome check .");
  expect(pkg.scripts?.typecheck).toBe("tsc --noEmit");
  expect(pkg.scripts?.test).toBe("bun test --timeout 60000 --parallel");
  expect(pkg.scripts?.["test:serial"]).toBe("bun test --timeout 60000");
  expect(pkg.scripts?.["test:affected"]).toBe("bun scripts/test-unit.ts");
});

test("no new retention knob is added", () => {
  const config = parseConfigText(
    readFileSync(new URL("../factory.config.jsonc", import.meta.url), "utf8"),
    "factory.config.jsonc",
  );
  expect(Object.keys(config.logs).sort()).toEqual(["redact", "retentionDays"]);
  expect(Object.keys(config)).not.toContain("events");

  const schema = readFileSync(
    new URL("../packages/core/src/config/schema.ts", import.meta.url),
    "utf8",
  );
  // The only retention setting is the log tree's; the event log follows it, never a new knob.
  expect(schema.match(/retentionDays/g)?.length).toBe(1);
  expect(schema).not.toMatch(/events\s*:/);
});

test("protected configuration is checked for moved paths", () => {
  const text = readFileSync(new URL("../factory.config.jsonc", import.meta.url), "utf8");
  const config = parseConfigText(text, "factory.config.jsonc");
  // No instructions point at the removed root `src/`; nothing in the file needs an edit.
  expect(config.instructions.workspace).toEqual([]);
  expect(config.instructions.repos).toEqual({});
  expect(config.graph.exclude).toContain("**/dist/**");
  expect(config.gates.overrides).toEqual({});
});
