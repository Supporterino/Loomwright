import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { fixtureGit } from "../../../test/fixtures/workspaces.ts";
import { gitOut } from "../../../test/helpers.ts";
import { renderInitialConfig } from "../src/config/render.ts";
import {
  FactoryConfig,
  type FactoryConfigInput,
  modelFor,
  type Role,
} from "../src/config/schema.ts";
import { detectContracts } from "../src/detect/contracts.ts";
import { listFiles } from "../src/detect/walk.ts";
import type { Detection } from "../src/detect/workspace.ts";
import { refineRequest, requestSlug } from "../src/pipeline/refine.ts";
import {
  type AgentRole,
  agentRules,
  customAgentRules,
  type PermissionRule,
  ruleEffect,
} from "../src/policy/permissions.ts";
import {
  customAgentAccess,
  renderWorkspace,
  roleAccess,
  workspaceTestGlobs,
} from "../src/render/workspace.ts";
import { agentForTask } from "../src/tasks/routing.ts";
import { archiveLegacySetups } from "../src/workspace/legacy.ts";

const M = "anthropic/claude-sonnet-5-5";

function config(input: Partial<FactoryConfigInput> = {}): FactoryConfig {
  return FactoryConfig.parse({
    schemaVersion: 3,
    layout: "single",
    repos: [{ name: "app", path: ".", languages: ["typescript"] }],
    models: {
      orchestrator: M,
      architect: M,
      reviewer: M,
      implementer: M,
      tester: M,
      explorer: M,
      ...input.models,
    },
    ...input,
  });
}

describe("v3 context config", () => {
  test("applies context, workflow and release defaults", () => {
    const cfg = config();
    expect(cfg.instructions).toEqual({ workspace: [], repos: {} });
    expect(cfg.skills.sources).toEqual([".opencode/skills"]);
    expect(cfg.agents).toEqual([]);
    expect(cfg.routing).toEqual([]);
    expect(cfg.commits).toEqual({
      style: "conventional",
      subjectMaxLength: 72,
      scopes: false,
      sign: "inherit",
    });
    expect(cfg.workflow).toEqual({
      refine: true,
      clarifyRounds: 2,
      reviewRounds: 1,
      rewords: false,
      clarifyTimeoutMinutes: 0,
      quick: { enabled: true, branchPrefix: "task/" },
    });
    expect(cfg.release).toEqual({ detect: true });
    expect(cfg.websearch).toEqual({ provider: "random" });
    expect(cfg.runtime).toEqual({ kind: "opencode", turnTimeoutMinutes: 60 });
  });

  test("clarifyRounds is bounded", () => {
    expect(() => config({ workflow: { clarifyRounds: 0 } })).toThrow();
    expect(() => config({ workflow: { clarifyRounds: 11 } })).toThrow();
    expect(config({ workflow: { clarifyRounds: 3 } }).workflow.clarifyRounds).toBe(3);
  });

  test("reviewRounds is bounded", () => {
    expect(() => config({ workflow: { reviewRounds: 0 } })).toThrow();
    expect(() => config({ workflow: { reviewRounds: 11 } })).toThrow();
    expect(config({ workflow: { reviewRounds: 3 } }).workflow.reviewRounds).toBe(3);
  });

  test("the default leaves the wait unbounded", () => {
    expect(config().workflow.clarifyTimeoutMinutes).toBe(0);
    expect(config({ workflow: { clarifyTimeoutMinutes: 5 } }).workflow.clarifyTimeoutMinutes).toBe(
      5,
    );
    for (const value of [0, 1, 1440]) {
      const parsed = FactoryConfig.safeParse({
        ...config(),
        workflow: { ...config().workflow, clarifyTimeoutMinutes: value },
      });
      expect(parsed.success).toBe(true);
    }
  });

  test("Values outside the range are rejected", () => {
    for (const value of [-1, 1441, "5"]) {
      const parsed = FactoryConfig.safeParse({
        ...config(),
        workflow: { ...config().workflow, clarifyTimeoutMinutes: value },
      });
      expect(parsed.success).toBe(false);
      if (!parsed.success) {
        expect(parsed.error.issues).toContainEqual(
          expect.objectContaining({ path: ["workflow", "clarifyTimeoutMinutes"] }),
        );
      }
    }
  });

  test("Rendered config and schema expose the key", () => {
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
    const text = renderInitialConfig(detection);
    const workflowLine = text.split("\n").find((l) => l.includes('"workflow":'));
    expect(workflowLine).toContain('"clarifyTimeoutMinutes": 0');
    const schema =
      renderWorkspace(config()).find(
        (f) => f.path === ".opencode/schemas/factory.config.schema.json",
      )?.content ?? "";
    expect(schema).toContain('"clarifyTimeoutMinutes"');
  });

  test("the rewords mode is off by default", () => {
    expect(config().workflow.rewords).toBe(false);
  });

  test("a workspace setting enables new runs", () => {
    expect(config({ workflow: { rewords: true } }).workflow.rewords).toBe(true);
  });

  test("the rendered factory.config.jsonc shows rewords: false", () => {
    const text = renderInitialConfig({
      layout: "single",
      repos: [
        { name: "app", path: ".", role: "code", languages: ["typescript"], initialized: true },
      ],
      contracts: [],
      instructions: { workspace: [], repos: {} },
      e2e: [],
      tasks: [],
      notes: [],
    });
    expect(text).toContain('"rewords": false');
  });

  test("Rendered initial config includes the key", () => {
    const text = renderInitialConfig({
      layout: "single",
      repos: [
        { name: "app", path: ".", role: "code", languages: ["typescript"], initialized: true },
      ],
      contracts: [],
      instructions: { workspace: [], repos: {} },
      e2e: [],
      tasks: [],
      notes: [],
    });
    const line = text.split("\n").find((l) => l.includes('"commits":'));
    expect(line).toContain('"subjectMaxLength": 72');
  });

  test("models resolve agent > repo > role > flat", () => {
    const cfg = config({
      models: {
        orchestrator: M,
        architect: M,
        reviewer: M,
        implementer: M,
        tester: M,
        explorer: M,
        roles: { implementer: "role/model" },
        repos: { app: { implementer: "repo/model" } },
        agents: { ui: "agent/model" },
      },
      agents: [
        {
          id: "ui",
          phase: "implementer",
          description: "UI",
          prompt: "You do UI.",
          edits: ["src/ui/**"],
        },
      ],
    });
    expect(modelFor(cfg, "implementer")).toBe("role/model");
    expect(modelFor(cfg, "implementer", { repo: "app" })).toBe("repo/model");
    expect(modelFor(cfg, "implementer", { repo: "app", agent: "ui" })).toBe("agent/model");
    expect(modelFor(cfg, "reviewer")).toBe(M);
  });

  test("instructions, skills and custom agents reach the rendered files", () => {
    const cfg = config({
      instructions: { workspace: ["docs/security.md"], repos: { app: ["AGENTS.md"] } },
      skills: { roles: { implementer: ["working-agreement"] } },
      agents: [
        {
          id: "ui",
          phase: "implementer",
          description: "UI specialist",
          prompt: "You build the UI.",
          edits: ["src/ui/**"],
          skills: ["design-system"],
        },
      ],
      routing: [{ paths: ["src/ui/**"], agent: "ui" }],
    });
    const files = renderWorkspace(cfg);
    const byPath = new Map(files.map((f) => [f.path, f.content]));
    expect(byPath.get(".opencode/opencode.jsonc")).toContain("docs/security.md");
    expect(byPath.get(".opencode/opencode.jsonc")).toContain("AGENTS.md");
    expect(byPath.get(".opencode/opencode.jsonc")).toContain('"websearch": {');
    expect(byPath.get(".opencode/opencode.jsonc")).toContain('"provider": "random"');
    const implementer = byPath.get(".opencode/agents/implementer-app.md") ?? "";
    expect(implementer).toContain("Load these skills first");
    expect(implementer).toContain("working-agreement");
    expect(implementer).toContain("## Project instructions");
    const ui = byPath.get(".opencode/agents/ui.md") ?? "";
    expect(ui).toContain("You build the UI.");
    expect(ui).toContain("design-system");
    expect(ui).toContain("resource: src/ui/**");
  });

  test("websearch can be disabled in the rendered opencode config", () => {
    const opencode =
      renderWorkspace(config({ websearch: false })).find(
        (f) => f.path === ".opencode/opencode.jsonc",
      )?.content ?? "";
    expect(opencode).toContain('"websearch": false');
  });

  test("submodule instructions are prefixed with the repo path", () => {
    const cfg = FactoryConfig.parse({
      schemaVersion: 3,
      layout: "submodules",
      repos: [
        { name: "ai", path: ".", role: "orchestration", languages: [] },
        { name: "backend", path: "repos/backend", languages: ["go"] },
      ],
      models: {
        orchestrator: M,
        architect: M,
        reviewer: M,
        implementer: M,
        tester: M,
        explorer: M,
      },
      instructions: { repos: { backend: ["docs/security.md"] } },
    });
    const files = renderWorkspace(cfg);
    const opencode = files.find((f) => f.path === ".opencode/opencode.jsonc")?.content ?? "";
    expect(opencode).toContain("repos/backend/docs/security.md");
    const impl =
      files.find((f) => f.path === ".opencode/agents/implementer-backend.md")?.content ?? "";
    expect(impl).toContain("repos/backend/docs/security.md");
  });

  test("MCP patterns and web access become explicit permissions", () => {
    const cfg = config({
      skills: { roles: { reviewer: ["security-review"] } },
      mcp: { roles: { reviewer: ["mantine_*"] } },
    });
    const reviewer =
      renderWorkspace(cfg).find((f) => f.path === ".opencode/agents/reviewer.md")?.content ?? "";
    expect(reviewer).toContain("action: webfetch");
    expect(reviewer).toContain("action: mantine_*");
    expect(reviewer).toContain('resource: "*", effect: allow');
  });

  test("task routing picks a custom implementer by touched paths", () => {
    const cfg = config({
      agents: [
        {
          id: "ui",
          phase: "implementer",
          description: "UI",
          prompt: "You do UI.",
          edits: ["src/ui/**"],
        },
      ],
      routing: [{ paths: ["src/ui/**"], agent: "ui" }],
    });
    expect(agentForTask(cfg, "app", ["src/ui/Button.tsx"]).agent).toBe("ui");
    expect(agentForTask(cfg, "app", ["src/domain/price.ts"]).agent).toBe("implementer-app");
  });
});

describe("code mode rendered permissions", () => {
  const safeRoles: readonly AgentRole[] = [
    "architect",
    "explorer",
    "reviewer",
    "contract-reviewer",
    "tester",
    "implementer",
  ];
  const allRoles: readonly AgentRole[] = ["orchestrator", ...safeRoles];
  const modelRole: Record<AgentRole, Role> = {
    orchestrator: "orchestrator",
    architect: "architect",
    explorer: "explorer",
    reviewer: "reviewer",
    "contract-reviewer": "contractReviewer",
    tester: "tester",
    implementer: "implementer",
  };

  function permissionsFromContent(content: string): readonly PermissionRule[] {
    const parsed = parseYaml(content.split("---\n")[1] ?? "") as {
      permissions?: PermissionRule[];
    };
    return parsed.permissions ?? [];
  }

  function frontmatterPermissions(cfg: FactoryConfig, path: string): readonly PermissionRule[] {
    const content = renderWorkspace(cfg).find((file) => file.path === path)?.content ?? "";
    return permissionsFromContent(content);
  }

  function agentPath(role: AgentRole): string {
    return `.opencode/agents/${role === "implementer" ? "implementer-app" : role}.md`;
  }

  function assertDisabled(cfg: FactoryConfig, custom: FactoryConfig["agents"][number]): void {
    for (const role of allRoles) {
      const access = roleAccess(cfg, role, modelRole[role]);
      const expected = agentRules(
        role,
        role === "tester" ? workspaceTestGlobs(cfg) : [],
        role === "orchestrator" ? {} : { web: true },
      );
      expect(access.permissions).toEqual(expected);
      expect(ruleEffect(access.permissions, "execute", "*")).toBe("deny");
      const rendered = frontmatterPermissions(cfg, agentPath(role));
      expect(rendered).toEqual(access.permissions);
      expect(ruleEffect(rendered, "execute", "*")).toBe("deny");
    }
    const access = customAgentAccess(custom, cfg.codeMode.enabled);
    const expected = customAgentRules(custom.phase, {
      edits: custom.edits,
      shell: custom.shell,
      skills: custom.skills.length > 0,
      web: custom.web,
      mcp: custom.mcp,
    });
    expect(access.permissions).toEqual(expected);
    expect(ruleEffect(access.permissions, "execute", "*")).toBe("deny");
    const rendered = frontmatterPermissions(cfg, `.opencode/agents/${custom.id}.md`);
    expect(rendered).toEqual(access.permissions);
    expect(ruleEffect(rendered, "execute", "*")).toBe("deny");
    for (const file of renderWorkspace(cfg)) {
      if (!file.path.startsWith(".opencode/agents/")) continue;
      expect(ruleEffect(permissionsFromContent(file.content), "execute", "*")).toBe("deny");
    }
  }

  test("scenario: enabled rendered agents allow execute", () => {
    const cfg = config({ codeMode: { enabled: true } });
    for (const role of safeRoles) {
      const permissions = frontmatterPermissions(cfg, agentPath(role));
      expect(ruleEffect(permissions, "execute", "*")).toBe("allow");
    }
    expect(ruleEffect(frontmatterPermissions(cfg, agentPath("orchestrator")), "execute", "*")).toBe(
      "deny",
    );
  });

  test("scenario: enabled custom agents follow web access", () => {
    const cfg = config({
      codeMode: { enabled: true },
      agents: [
        {
          id: "webby",
          phase: "implementer",
          description: "Web implementer",
          prompt: "Build the web UI.",
          web: true,
        },
        {
          id: "noweb",
          phase: "implementer",
          description: "Offline implementer",
          prompt: "Build the offline UI.",
          web: false,
        },
      ],
    });
    expect(
      ruleEffect(frontmatterPermissions(cfg, ".opencode/agents/webby.md"), "execute", "*"),
    ).toBe("allow");
    expect(
      ruleEffect(frontmatterPermissions(cfg, ".opencode/agents/noweb.md"), "execute", "*"),
    ).toBe("deny");
    const web = cfg.agents.find((agent) => agent.id === "webby");
    const noWeb = cfg.agents.find((agent) => agent.id === "noweb");
    if (web === undefined || noWeb === undefined) throw new Error("missing custom agents");
    expect(
      ruleEffect(customAgentAccess(web, cfg.codeMode.enabled).permissions, "execute", "*"),
    ).toBe("allow");
    expect(
      ruleEffect(customAgentAccess(noWeb, cfg.codeMode.enabled).permissions, "execute", "*"),
    ).toBe("deny");
  });

  test("scenario: disabled rendered and session permissions are unchanged", () => {
    const cfg = config({
      codeMode: { enabled: false },
      agents: [
        {
          id: "webby",
          phase: "implementer",
          description: "Web implementer",
          prompt: "Build the web UI.",
          edits: ["src/ui/**"],
          shell: ["bun test*"],
          skills: ["design-system"],
          web: true,
          mcp: ["mantine_*"],
        },
      ],
    });
    const custom = cfg.agents[0];
    if (custom === undefined) throw new Error("expected the webby custom agent");
    assertDisabled(cfg, custom);
  });

  test("scenario: disabled rendered and session permissions are unchanged when codeMode is omitted", () => {
    expect(config().codeMode).toEqual({ enabled: false });
    const cfg = config({
      agents: [
        {
          id: "webby",
          phase: "implementer",
          description: "Web implementer",
          prompt: "Build the web UI.",
          edits: ["src/ui/**"],
          shell: ["bun test*"],
          skills: ["design-system"],
          web: true,
          mcp: ["mantine_*"],
        },
      ],
    });
    const custom = cfg.agents[0];
    if (custom === undefined) throw new Error("expected the webby custom agent");
    assertDisabled(cfg, custom);
  });
});

describe("generated contract detection", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "ai-factory-contracts-"));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  test("proposes IPC bindings and CRD generation commands with their outputs", () => {
    mkdirSync(join(root, "src"), { recursive: true });
    mkdirSync(join(root, "operator/config/crd/bases"), { recursive: true });
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({ scripts: { "gen:bindings": "cargo run --example export_bindings" } }),
    );
    writeFileSync(join(root, "bun.lock"), "");
    writeFileSync(join(root, "src/bindings.ts"), "export type A = string;\n");
    writeFileSync(join(root, "Taskfile.yml"), "version: '3'\ntasks:\n  manifests:\n    cmds: []\n");
    writeFileSync(join(root, "operator/config/crd/bases/x.yaml"), "apiVersion: v1\nkind: X\n");
    const files = listFiles(root, { maxDepth: 8, maxFiles: 100 });
    const contracts = detectContracts([{ name: "app", root, files }]);
    expect(contracts.find((c) => c.kind === "ipc")).toMatchObject({
      path: "src/bindings.ts",
      command: "bun run gen:bindings",
      outputs: ["src/bindings.ts"],
    });
    expect(contracts.find((c) => c.kind === "crd")).toMatchObject({
      path: "operator/config/crd/bases",
      command: "task manifests generate",
    });
  });
});

describe("legacy setup archive", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "ai-factory-legacy-"));
    mkdirSync(join(root, ".opencode", "agents"), { recursive: true });
    writeFileSync(join(root, ".opencode", "agents", "orchestrator.md"), "custom\n");
    mkdirSync(join(root, ".opencode", "skills", "custom"), { recursive: true });
    writeFileSync(join(root, ".opencode", "skills", "custom", "SKILL.md"), "custom\n");
    mkdirSync(join(root, ".opencode", "skills", "openspec-apply-change"), { recursive: true });
    writeFileSync(join(root, ".opencode", "skills", "openspec-apply-change", "SKILL.md"), "keep\n");
    mkdirSync(join(root, ".opencode", "commands"), { recursive: true });
    writeFileSync(join(root, ".opencode", "commands", "opsx-apply.md"), "keep\n");
    writeFileSync(join(root, ".opencode", "commands", "mine.md"), "move\n");
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  test("moves replaced agents/commands/skills and leaves OpenSpec files", () => {
    const result = archiveLegacySetups(root, ["."]);
    expect(result.archived).toEqual([
      ".opencode/agents/orchestrator.md",
      ".opencode/commands/mine.md",
      ".opencode/skills/custom",
    ]);
    expect(existsSync(join(root, ".opencode", "agents", "orchestrator.md"))).toBe(false);
    expect(existsSync(join(root, ".opencode", "commands", "opsx-apply.md"))).toBe(true);
    expect(existsSync(join(root, ".opencode", "skills", "openspec-apply-change", "SKILL.md"))).toBe(
      true,
    );
    expect(
      existsSync(
        join(root, ".factory", "legacy", result.stamp, ".opencode", "agents", "orchestrator.md"),
      ),
    ).toBe(true);
  });
});

describe("refine", () => {
  let root: string;
  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "ai-factory-refine-"));
    writeFileSync(join(root, "README.md"), "x\n");
    await fixtureGit(root, "init", "-q", "-b", "main");
    await fixtureGit(root, "add", "-A");
    await fixtureGit(root, "commit", "-q", "-m", "chore: init");
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  test("asks, composes a refined request and writes it under .factory/requests", async () => {
    const answers = [
      "backend, frontend",
      "no charts",
      "vitest and go test",
      "keep the API compatible",
      "",
    ];
    let i = 0;
    const { path, text } = await refineRequest(
      {
        cwd: root,
        out: () => {},
        err: () => {},
        ask: async () => answers[i++],
      },
      "Add search to the product list",
    );
    expect(path).toContain(".factory/requests/");
    expect(text).toContain("**scope**: backend, frontend");
    expect(text).toContain("**verification**: vitest and go test");
    expect(readFileSync(path, "utf8")).toContain("Add search to the product list");
    expect(await gitOut(root, "status", "--porcelain")).toContain(".factory/");
  });

  test("slug is stable and bounded", () => {
    expect(requestSlug("Add full-text search to the product list!!")).toBe(
      "add-full-text-search-to-the-product-list",
    );
  });
});
