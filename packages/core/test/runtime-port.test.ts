import { describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import {
  ScriptedRuntime,
  StubRuntime,
  USAGE_PER_TURN,
} from "../../../test/fixtures/scripted-runtime.ts";
import { FactoryConfig } from "../src/config/schema.ts";
import { Pipeline } from "../src/pipeline/context.ts";
import {
  agentRules,
  customAgentRules,
  type PermissionRule,
  ruleEffect,
} from "../src/policy/permissions.ts";
import { renderWorkspace, workspaceTestGlobs } from "../src/render/workspace.ts";
import { OpencodeRuntime, splitModel } from "../src/runtime/adapters/opencode/index.ts";
import { limited, RATE_LIMITED, RateLimiter } from "../src/runtime/rate-limit.ts";
import {
  type AgentRuntime,
  type AgentSession,
  type Capabilities,
  type SessionActivity,
  type SessionSpec,
  ZERO_USAGE,
} from "../src/runtime/types.ts";
import { agentForTask } from "../src/tasks/routing.ts";

setDefaultTimeout(30_000);

const MODEL = "stub/model";

function config(model = MODEL): FactoryConfig {
  return FactoryConfig.parse({
    schemaVersion: 3,
    layout: "single",
    repos: [{ name: "app", path: ".", languages: ["typescript"] }],
    models: {
      orchestrator: model,
      architect: model,
      reviewer: model,
      implementer: model,
      tester: model,
      explorer: model,
    },
  });
}

function openSpec(overrides: Partial<SessionSpec> = {}): SessionSpec {
  return {
    agent: "implementer-app",
    model: MODEL,
    title: "port test",
    context: {
      changeId: "add-port",
      role: "implementer",
      directory: "/tmp",
      workspace: "/tmp",
      repo: "app",
      task: "1.1",
      touches: ["src/**"],
    },
    ...overrides,
  };
}

const completeTurn = (): {
  text: string;
  outcome: "succeeded";
  usage: typeof ZERO_USAGE;
} => ({ text: "ok", outcome: "succeeded", usage: ZERO_USAGE });

describe("AgentRuntime port", () => {
  test("scenario: StubRuntime satisfies the port", async () => {
    const runtime = new StubRuntime(() => ({}));
    expect(runtime.kind).toBe("stub");
    await runtime.start();
    await runtime.start();
    await expect(runtime.checkAvailability()).resolves.toMatchObject({ ok: true });
    const models = await runtime.listModels();
    expect(models).toEqual({ ok: true, models: [] });
    const credentials = await runtime.listCredentials();
    expect(credentials).toEqual({ ok: true, credentials: [] });
    await runtime.stop();
    await runtime.stop();
    await runtime.close();
    expect(runtime.closed).toBe(true);
  });

  test("scenario: the port type requires the full surface", () => {
    const session: AgentSession = {
      id: "ses_test",
      provider: "stub",
      async prompt() {
        return completeTurn();
      },
      cancel() {},
    };
    const conforming: AgentRuntime = {
      kind: "stub",
      capabilities: {
        mcp: true,
        skills: true,
        webSearch: true,
        variants: true,
        structuredHandoff: false,
      },
      async start() {},
      async stop() {},
      async close() {},
      async checkAvailability() {
        return { ok: true };
      },
      async open() {
        return session;
      },
      async listModels() {
        return { ok: true, models: [] };
      },
      async listCredentials() {
        return { ok: true, credentials: [] };
      },
      async ask() {
        return undefined;
      },
    };
    expect(conforming.kind).toBe("stub");

    const { capabilities, ...withoutCapabilities } = conforming;
    void capabilities;
    // @ts-expect-error: AgentRuntime requires capabilities
    const missingCapabilities: AgentRuntime = withoutCapabilities;
    expect(missingCapabilities).toBeDefined();

    const { checkAvailability, ...withoutAvailability } = conforming;
    void checkAvailability;
    // @ts-expect-error: AgentRuntime requires checkAvailability
    const missingAvailability: AgentRuntime = withoutAvailability;
    expect(missingAvailability).toBeDefined();

    const { open, ...withoutOpen } = conforming;
    void open;
    // @ts-expect-error: AgentRuntime requires open (a runtime without open cannot return a session)
    const missingOpen: AgentRuntime = withoutOpen;
    expect(missingOpen).toBeDefined();

    const { listModels, ...withoutModels } = conforming;
    void listModels;
    // @ts-expect-error: AgentRuntime requires listModels
    const missingModels: AgentRuntime = withoutModels;
    expect(missingModels).toBeDefined();

    const { listCredentials, ...withoutCredentials } = conforming;
    void listCredentials;
    // @ts-expect-error: AgentRuntime requires listCredentials
    const missingCredentials: AgentRuntime = withoutCredentials;
    expect(missingCredentials).toBeDefined();

    const { ask, ...withoutAsk } = conforming;
    void ask;
    // @ts-expect-error: AgentRuntime requires ask
    const missingAsk: AgentRuntime = withoutAsk;
    expect(missingAsk).toBeDefined();

    const { cancel, ...withoutCancel } = session;
    void cancel;
    // @ts-expect-error: AgentSession requires cancel
    const missingCancel: AgentSession = withoutCancel;
    expect(missingCancel).toBeDefined();

    const { provider, ...withoutProvider } = session;
    void provider;
    // @ts-expect-error: AgentSession requires provider
    const missingProvider: AgentSession = withoutProvider;
    expect(missingProvider).toBeDefined();
  });

  test("scenario: request fields reach the runtime unchanged", async () => {
    const runtime = new StubRuntime(() => ({ handoff: { task: "1.1" } }));
    const permissions = [{ action: "edit", resource: "*", effect: "allow" as const }];
    const session = await runtime.open(
      openSpec({
        role: "implementer",
        model: "anthropic/claude-sonnet-5-5#fast",
        workingDir: "/tmp/work",
        permissions,
        skills: ["typescript"],
        mcpGrants: ["mantine_*"],
        timeoutMs: 1234,
        context: {
          ...openSpec().context,
          directory: "/tmp/work",
        },
      }),
    );
    await session.prompt("Task 1.1: work");
    const call = runtime.calls[0];
    expect(call?.spec.role).toBe("implementer");
    expect(call?.spec.model).toBe("anthropic/claude-sonnet-5-5#fast");
    expect(call?.spec.workingDir).toBe("/tmp/work");
    expect(call?.directory).toBe("/tmp/work");
    expect(call?.spec.permissions).toEqual(permissions);
    expect(call?.spec.skills).toEqual(["typescript"]);
    expect(call?.spec.mcpGrants).toEqual(["mantine_*"]);
    expect(call?.spec.timeoutMs).toBe(1234);
  });

  test("scenario: request fields reach the runtime unchanged through the pipeline", async () => {
    const root = mkdtempSync(join(tmpdir(), "loomwright-request-"));
    try {
      const cfg = FactoryConfig.parse({
        schemaVersion: 4,
        layout: "single",
        repos: [{ name: "app", path: ".", languages: ["typescript"] }],
        models: {
          orchestrator: MODEL,
          architect: MODEL,
          reviewer: MODEL,
          implementer: "anthropic/claude-sonnet-5-5#fast",
          tester: MODEL,
          explorer: MODEL,
        },
        mcp: { roles: { implementer: ["mantine_*"] } },
        skills: { roles: { implementer: ["typescript"] } },
        runtime: { kind: "opencode", turnTimeoutMinutes: 7 },
      });
      const runtime = new StubRuntime(() => ({ handoff: { task: "1.1" } }));
      const p = new Pipeline(root, cfg, {
        runtime,
        out: () => {},
        signal: new AbortController().signal,
        heartbeatMs: 0,
      });
      const result = await p.call({
        changeId: "intake",
        agent: "implementer-app",
        role: "implementer",
        modelRole: "implementer",
        context: {
          directory: root,
          workspace: root,
          repo: "app",
          task: "1.1",
          touches: ["src/**"],
        },
        title: "request fields",
        step: "1.1",
        prompt: "Task 1.1",
      });
      p.progress.stop();
      expect(result.outcome).toBe("succeeded");
      const spec = runtime.calls[0]?.spec;
      expect(spec?.role).toBe("implementer");
      expect(spec?.model).toBe("anthropic/claude-sonnet-5-5#fast");
      expect(spec?.workingDir).toBe(root);
      expect(spec?.permissions).toEqual(
        agentRules("implementer", [], {
          web: true,
          skills: true,
          mcp: ["mantine_*"],
        }),
      );
      expect(spec?.skills).toEqual(["typescript"]);
      expect(spec?.mcpGrants).toEqual(["mantine_*"]);
      expect(spec?.timeoutMs).toBe(7 * 60_000);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("scenario: request fields reach the runtime unchanged through the pipeline for a routed custom agent", async () => {
    const root = mkdtempSync(join(tmpdir(), "loomwright-custom-request-"));
    try {
      const cfg = FactoryConfig.parse({
        schemaVersion: 4,
        layout: "single",
        repos: [{ name: "app", path: ".", languages: ["typescript"] }],
        models: {
          orchestrator: MODEL,
          architect: MODEL,
          reviewer: MODEL,
          implementer: MODEL,
          tester: MODEL,
          explorer: MODEL,
        },
        agents: [
          {
            id: "ui",
            phase: "implementer",
            description: "UI specialist",
            prompt: "Build the UI.",
            edits: ["src/ui/**"],
            shell: ["bun test*"],
            skills: ["design-system"],
            web: true,
            mcp: ["mantine_*"],
          },
        ],
        routing: [{ paths: ["src/ui/**"], agent: "ui" }],
        runtime: { kind: "opencode", turnTimeoutMinutes: 3 },
      });
      const custom = cfg.agents[0];
      if (custom === undefined) throw new Error("expected the ui custom agent");
      const routed = agentForTask(cfg, "app", ["src/ui/Button.tsx"]);
      expect(routed).toEqual({ agent: "ui", role: "implementer", custom: true });
      const runtime = new StubRuntime(() => ({ handoff: { task: "1.1" } }));
      const p = new Pipeline(root, cfg, {
        runtime,
        out: () => {},
        signal: new AbortController().signal,
        heartbeatMs: 0,
      });
      const result = await p.call({
        changeId: "intake",
        agent: routed.agent,
        role: routed.role,
        modelRole: "implementer",
        context: {
          directory: root,
          workspace: root,
          repo: "app",
          task: "1.1",
          touches: ["src/ui/Button.tsx"],
        },
        title: "custom request fields",
        step: "1.1",
        prompt: "Task 1.1",
      });
      p.progress.stop();
      expect(result.outcome).toBe("succeeded");
      const spec = runtime.calls[0]?.spec;
      expect(spec?.role).toBe("implementer");
      expect(spec?.workingDir).toBe(root);
      expect(spec?.permissions).toEqual(
        customAgentRules(custom.phase, {
          edits: custom.edits,
          shell: custom.shell,
          skills: custom.skills.length > 0,
          web: custom.web,
          mcp: custom.mcp,
        }),
      );
      expect(spec?.skills).toEqual(["design-system"]);
      expect(spec?.mcpGrants).toEqual(["mantine_*"]);
      expect(spec?.timeoutMs).toBe(3 * 60_000);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("scenario: request fields reach the runtime unchanged - port fields match the rendered opencode agents", async () => {
    const root = mkdtempSync(join(tmpdir(), "loomwright-rendered-"));
    try {
      const cfg = FactoryConfig.parse({
        schemaVersion: 4,
        layout: "single",
        repos: [{ name: "app", path: ".", languages: ["typescript"] }],
        models: {
          orchestrator: MODEL,
          architect: MODEL,
          reviewer: MODEL,
          implementer: MODEL,
          tester: MODEL,
          explorer: MODEL,
        },
        mcp: { roles: { implementer: ["mantine_*"], architect: ["docs_*"] } },
        skills: {
          roles: { implementer: ["typescript"], reviewer: ["review"] },
          repos: { app: ["app-skill"] },
        },
        agents: [
          {
            id: "ui",
            phase: "implementer",
            description: "UI specialist",
            prompt: "Build the UI.",
            edits: ["src/ui/**"],
            shell: ["bun test*"],
            skills: ["design-system"],
            web: true,
            mcp: ["mantine_*"],
          },
        ],
        runtime: { kind: "opencode", turnTimeoutMinutes: 4 },
      });
      const files = renderWorkspace(cfg);
      const calls = [
        {
          agent: "orchestrator",
          role: "orchestrator",
          modelRole: "orchestrator",
          skills: [],
          mcpGrants: [],
        },
        {
          agent: "architect",
          role: "architect",
          modelRole: "architect",
          skills: [],
          mcpGrants: ["docs_*"],
        },
        { agent: "explorer", role: "explorer", modelRole: "explorer", skills: [], mcpGrants: [] },
        {
          agent: "reviewer",
          role: "reviewer",
          modelRole: "reviewer",
          skills: ["review"],
          mcpGrants: [],
        },
        {
          agent: "contract-reviewer",
          role: "contract-reviewer",
          modelRole: "contractReviewer",
          skills: [],
          mcpGrants: [],
        },
        { agent: "tester", role: "tester", modelRole: "tester", skills: [], mcpGrants: [] },
        {
          agent: "implementer-app",
          role: "implementer",
          modelRole: "implementer",
          skills: ["typescript", "app-skill"],
          mcpGrants: ["mantine_*"],
        },
        {
          agent: "ui",
          role: "implementer",
          modelRole: "implementer",
          skills: ["design-system"],
          mcpGrants: ["mantine_*"],
        },
      ] as const;
      const runtime = new StubRuntime(() => ({ handoff: { task: "1.1" } }));
      const p = new Pipeline(root, cfg, {
        runtime,
        out: () => {},
        signal: new AbortController().signal,
        heartbeatMs: 0,
      });
      for (const call of calls) {
        const before = runtime.calls.length;
        await p.call({
          changeId: "intake",
          agent: call.agent,
          role: call.role,
          modelRole: call.modelRole,
          context: {
            directory: root,
            workspace: root,
            repo: "app",
            task: "1.1",
            touches: ["src/**"],
          },
          title: call.agent,
          step: "1.1",
          prompt: "Task 1.1",
        });
        const spec = runtime.calls[before]?.spec;
        const rendered =
          files.find((file) => file.path === `.opencode/agents/${call.agent}.md`)?.content ?? "";
        const front = parseYaml(rendered.split("---\n")[1] ?? "") as {
          permissions: ReturnType<typeof agentRules>;
        };
        expect(spec?.permissions).toEqual(front.permissions);
        expect(spec?.skills).toEqual([...call.skills]);
        expect(spec?.mcpGrants).toEqual([...call.mcpGrants]);
        if (call.skills.length === 0) {
          expect(rendered).not.toContain("## Skills");
        } else {
          const list = call.skills.map((skill) => `\`${skill}\``).join(", ");
          expect(rendered).toContain(`Load these skills first: ${list}.`);
        }
        for (const grant of call.mcpGrants) {
          expect(front.permissions).toContainEqual({
            action: grant,
            resource: "*",
            effect: "allow",
          });
        }
      }
      p.progress.stop();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("scenario: session permissions match rendered frontmatter", async () => {
    const root = mkdtempSync(join(tmpdir(), "loomwright-code-mode-"));
    try {
      const cfg = FactoryConfig.parse({
        schemaVersion: 4,
        layout: "single",
        repos: [{ name: "app", path: ".", languages: ["typescript"] }],
        models: {
          orchestrator: MODEL,
          architect: MODEL,
          reviewer: MODEL,
          implementer: MODEL,
          tester: MODEL,
          explorer: MODEL,
        },
        codeMode: { enabled: true },
        agents: [
          {
            id: "web-ui",
            phase: "implementer",
            description: "Web UI specialist",
            prompt: "Build the UI.",
            edits: ["src/ui/**"],
            shell: ["bun test*"],
            skills: ["design-system"],
            web: true,
            mcp: ["mantine_*"],
          },
          {
            id: "plain-ui",
            phase: "implementer",
            description: "Offline UI specialist",
            prompt: "Build the UI offline.",
            edits: ["src/plain/**"],
            web: false,
          },
        ],
        runtime: { kind: "opencode", turnTimeoutMinutes: 4 },
      });
      const files = renderWorkspace(cfg);
      const calls = [
        {
          agent: "orchestrator",
          role: "orchestrator",
          modelRole: "orchestrator",
          skills: [],
          mcpGrants: [],
          execute: "deny",
        },
        {
          agent: "architect",
          role: "architect",
          modelRole: "architect",
          skills: [],
          mcpGrants: [],
          execute: "allow",
        },
        {
          agent: "explorer",
          role: "explorer",
          modelRole: "explorer",
          skills: [],
          mcpGrants: [],
          execute: "allow",
        },
        {
          agent: "reviewer",
          role: "reviewer",
          modelRole: "reviewer",
          skills: [],
          mcpGrants: [],
          execute: "allow",
        },
        {
          agent: "contract-reviewer",
          role: "contract-reviewer",
          modelRole: "contractReviewer",
          skills: [],
          mcpGrants: [],
          execute: "allow",
        },
        {
          agent: "tester",
          role: "tester",
          modelRole: "tester",
          skills: [],
          mcpGrants: [],
          execute: "allow",
        },
        {
          agent: "implementer-app",
          role: "implementer",
          modelRole: "implementer",
          skills: [],
          mcpGrants: [],
          execute: "allow",
        },
        {
          agent: "web-ui",
          role: "implementer",
          modelRole: "implementer",
          skills: ["design-system"],
          mcpGrants: ["mantine_*"],
          execute: "allow",
        },
        {
          agent: "plain-ui",
          role: "implementer",
          modelRole: "implementer",
          skills: [],
          mcpGrants: [],
          execute: "deny",
        },
      ] as const;
      const runtime = new StubRuntime(() => ({ handoff: { task: "1.1" } }));
      const p = new Pipeline(root, cfg, {
        runtime,
        out: () => {},
        signal: new AbortController().signal,
        heartbeatMs: 0,
      });
      for (const call of calls) {
        const before = runtime.calls.length;
        await p.call({
          changeId: "intake",
          agent: call.agent,
          role: call.role,
          modelRole: call.modelRole,
          context: {
            directory: root,
            workspace: root,
            repo: "app",
            task: "1.1",
            touches: ["src/**"],
          },
          title: call.agent,
          step: "1.1",
          prompt: "Task 1.1",
        });
        const spec = runtime.calls[before]?.spec;
        const rendered =
          files.find((file) => file.path === `.opencode/agents/${call.agent}.md`)?.content ?? "";
        const front = parseYaml(rendered.split("---\n")[1] ?? "") as {
          permissions: PermissionRule[];
        };
        expect(spec?.permissions).toEqual(front.permissions);
        expect(ruleEffect(front.permissions, "execute", "*")).toBe(call.execute);
        expect(ruleEffect(spec?.permissions ?? [], "execute", "*")).toBe(
          ruleEffect(front.permissions, "execute", "*"),
        );
        expect(spec?.skills).toEqual([...call.skills]);
        expect(spec?.mcpGrants).toEqual([...call.mcpGrants]);
      }
      p.progress.stop();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("scenario: disabled rendered and session permissions are unchanged", async () => {
    const root = mkdtempSync(join(tmpdir(), "loomwright-code-mode-off-"));
    try {
      const cfg = FactoryConfig.parse({
        schemaVersion: 4,
        layout: "single",
        repos: [{ name: "app", path: ".", languages: ["typescript"] }],
        models: {
          orchestrator: MODEL,
          architect: MODEL,
          reviewer: MODEL,
          implementer: MODEL,
          tester: MODEL,
          explorer: MODEL,
        },
        codeMode: { enabled: false },
        agents: [
          {
            id: "web-ui",
            phase: "implementer",
            description: "Web UI specialist",
            prompt: "Build the UI.",
            edits: ["src/ui/**"],
            shell: ["bun test*"],
            skills: ["design-system"],
            web: true,
            mcp: ["mantine_*"],
          },
        ],
        runtime: { kind: "opencode", turnTimeoutMinutes: 4 },
      });
      const files = renderWorkspace(cfg);
      const calls = [
        { agent: "orchestrator", role: "orchestrator", modelRole: "orchestrator" },
        { agent: "architect", role: "architect", modelRole: "architect" },
        { agent: "explorer", role: "explorer", modelRole: "explorer" },
        { agent: "reviewer", role: "reviewer", modelRole: "reviewer" },
        { agent: "contract-reviewer", role: "contract-reviewer", modelRole: "contractReviewer" },
        { agent: "tester", role: "tester", modelRole: "tester" },
        { agent: "implementer-app", role: "implementer", modelRole: "implementer" },
        { agent: "web-ui", role: "implementer", modelRole: "implementer" },
      ] as const;
      const custom = cfg.agents[0];
      if (custom === undefined) throw new Error("expected the web-ui custom agent");
      const runtime = new StubRuntime(() => ({ handoff: { task: "1.1" } }));
      const p = new Pipeline(root, cfg, {
        runtime,
        out: () => {},
        signal: new AbortController().signal,
        heartbeatMs: 0,
      });
      for (const call of calls) {
        const before = runtime.calls.length;
        await p.call({
          changeId: "intake",
          agent: call.agent,
          role: call.role,
          modelRole: call.modelRole,
          context: {
            directory: root,
            workspace: root,
            repo: "app",
            task: "1.1",
            touches: ["src/**"],
          },
          title: call.agent,
          step: "1.1",
          prompt: "Task 1.1",
        });
        const spec = runtime.calls[before]?.spec;
        const rendered =
          files.find((file) => file.path === `.opencode/agents/${call.agent}.md`)?.content ?? "";
        const front = parseYaml(rendered.split("---\n")[1] ?? "") as {
          permissions: PermissionRule[];
        };
        const expected =
          call.agent === "web-ui"
            ? customAgentRules(custom.phase, {
                edits: custom.edits,
                shell: custom.shell,
                skills: custom.skills.length > 0,
                web: custom.web,
                mcp: custom.mcp,
              })
            : agentRules(
                call.role,
                call.role === "tester" ? workspaceTestGlobs(cfg) : [],
                call.role === "orchestrator" ? {} : { web: true },
              );
        expect(front.permissions).toEqual(expected);
        expect(spec?.permissions).toEqual(expected);
        expect(ruleEffect(front.permissions, "execute", "*")).toBe("deny");
        expect(ruleEffect(spec?.permissions ?? [], "execute", "*")).toBe("deny");
      }
      p.progress.stop();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("scenario: disabled rendered and session permissions are unchanged when codeMode is omitted", async () => {
    const root = mkdtempSync(join(tmpdir(), "loomwright-code-mode-default-"));
    try {
      const cfg = FactoryConfig.parse({
        schemaVersion: 4,
        layout: "single",
        repos: [{ name: "app", path: ".", languages: ["typescript"] }],
        models: {
          orchestrator: MODEL,
          architect: MODEL,
          reviewer: MODEL,
          implementer: MODEL,
          tester: MODEL,
          explorer: MODEL,
        },
        agents: [
          {
            id: "web-ui",
            phase: "implementer",
            description: "Web UI specialist",
            prompt: "Build the UI.",
            web: true,
          },
        ],
        runtime: { kind: "opencode", turnTimeoutMinutes: 4 },
      });
      expect(cfg.codeMode).toEqual({ enabled: false });
      const files = renderWorkspace(cfg);
      const calls = [
        { agent: "orchestrator", role: "orchestrator", modelRole: "orchestrator" },
        { agent: "architect", role: "architect", modelRole: "architect" },
        { agent: "implementer-app", role: "implementer", modelRole: "implementer" },
        { agent: "web-ui", role: "implementer", modelRole: "implementer" },
      ] as const;
      const runtime = new StubRuntime(() => ({ handoff: { task: "1.1" } }));
      const p = new Pipeline(root, cfg, {
        runtime,
        out: () => {},
        signal: new AbortController().signal,
        heartbeatMs: 0,
      });
      for (const call of calls) {
        const before = runtime.calls.length;
        await p.call({
          changeId: "intake",
          agent: call.agent,
          role: call.role,
          modelRole: call.modelRole,
          context: {
            directory: root,
            workspace: root,
            repo: "app",
            task: "1.1",
            touches: ["src/**"],
          },
          title: call.agent,
          step: "1.1",
          prompt: "Task 1.1",
        });
        const spec = runtime.calls[before]?.spec;
        const rendered =
          files.find((file) => file.path === `.opencode/agents/${call.agent}.md`)?.content ?? "";
        const front = parseYaml(rendered.split("---\n")[1] ?? "") as {
          permissions: PermissionRule[];
        };
        expect(spec?.permissions).toEqual(front.permissions);
        expect(ruleEffect(front.permissions, "execute", "*")).toBe("deny");
        expect(ruleEffect(spec?.permissions ?? [], "execute", "*")).toBe("deny");
      }
      p.progress.stop();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("scenario: the adapter owns model-id parsing", () => {
    expect(splitModel("provider/model#variant")).toEqual({
      providerID: "provider",
      id: "model",
      variant: "variant",
    });
    expect(splitModel("provider/model")).toEqual({ providerID: "provider", id: "model" });
    expect(splitModel("provider/nested/model#fast")).toEqual({
      providerID: "provider",
      id: "nested/model",
      variant: "fast",
    });
  });

  test("scenario: the adapter owns model-id parsing for rate-limit grouping", async () => {
    const root = mkdtempSync(join(tmpdir(), "loomwright-provider-"));
    try {
      const cfg = FactoryConfig.parse({
        schemaVersion: 4,
        layout: "single",
        repos: [{ name: "app", path: ".", languages: ["typescript"] }],
        models: {
          orchestrator: "acme|route/model",
          architect: "acme|route/model",
          reviewer: "acme|route/model",
          implementer: "acme|route/model",
          tester: "acme|route/model",
          explorer: "acme|route/model",
        },
      });
      class RecordingLimiter extends RateLimiter {
        readonly waited: string[] = [];
        override async wait(provider: string): Promise<void> {
          this.waited.push(provider);
        }
      }
      const limiter = new RecordingLimiter();
      const runtime = new StubRuntime(() => ({ handoff: { task: "1.1" } }), {
        providerFor: () => "acme",
      });
      const p = new Pipeline(root, cfg, {
        runtime,
        out: () => {},
        signal: new AbortController().signal,
        heartbeatMs: 0,
        limiter,
      });
      const result = await p.call({
        changeId: "intake",
        agent: "implementer-app",
        role: "implementer",
        modelRole: "implementer",
        context: {
          directory: root,
          workspace: root,
          repo: "app",
          task: "1.1",
          touches: ["src/**"],
        },
        title: "provider",
        step: "1.1",
        prompt: "Task 1.1",
      });
      p.progress.stop();
      expect(result.outcome).toBe("succeeded");
      expect(runtime.calls[0]?.spec.model).toBe("acme|route/model");
      expect(limiter.waited).toEqual(["acme"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("scenario: a rate-limited turn is classified and retried", async () => {
    expect(RATE_LIMITED.test("429 rate limited")).toBe(true);
    const directRuntime = new StubRuntime(() => ({
      outcome: "failed",
      error: "429 rate limited",
    }));
    const direct = await (await directRuntime.open(openSpec())).prompt("Task 1.1");
    expect(direct.outcome).toBe("failed");
    expect(direct.failureKind).toBe("rate-limit");
    expect(direct.error).toContain("429");

    const retriedRuntime = new StubRuntime((call) =>
      call.turn === 1
        ? { outcome: "failed", error: "429 rate limited" }
        : { handoff: { task: "1.1" } },
    );
    const sleeps: number[] = [];
    const limiter = new RateLimiter(async (ms) => {
      sleeps.push(ms);
    });
    const session = limited(await retriedRuntime.open(openSpec()), limiter, "anthropic");
    const turn = await session.prompt("Task 1.1");
    expect(turn.outcome).toBe("succeeded");
    expect(sleeps).toHaveLength(1);
    expect(retriedRuntime.calls.map((call) => call.prompt)).toEqual([
      "Task 1.1",
      "Continue exactly where you stopped.",
    ]);
  });

  test("scenario: usage and tool activity survive the port", async () => {
    const activities: SessionActivity[] = [];
    const runtime = new StubRuntime(() => ({
      handoff: { task: "1.1" },
      activity: [
        { kind: "tool", tool: "bash", input: { command: "bun test" } },
        { kind: "tool-done", tool: "bash", status: "ok" },
      ],
    }));
    const session = await runtime.open(
      openSpec({
        onActivity: (activity) => activities.push(activity),
      }),
    );
    const turn = await session.prompt("Task 1.1");
    expect(turn.usage).toEqual(USAGE_PER_TURN);
    expect(activities.map((activity) => activity.kind)).toEqual(["tool", "tool-done"]);
  });

  test("scenario: abort and explicit cancel interrupt a turn", async () => {
    const runtime = new StubRuntime(() => ({ delayMs: 10_000, handoff: { task: "1.1" } }));
    const session = await runtime.open(openSpec());

    const controller = new AbortController();
    const aborted = session.prompt("abort me", controller.signal);
    setTimeout(() => controller.abort(), 10);
    const first = await aborted;
    expect(first.outcome).toBe("interrupted");
    expect(first.failureKind).toBe("interrupted");

    const cancelled = session.prompt("cancel me");
    setTimeout(() => session.cancel(), 10);
    const second = await cancelled;
    expect(second.outcome).toBe("interrupted");
    expect(second.failureKind).toBe("interrupted");
  });

  test("scenario: abort and explicit cancel interrupt a turn with the opencode adapter", async () => {
    await withFakeOpencode({ turnDelayMs: null }, async (runtime, server) => {
      const session = await runtime.open(openSpec());
      expect(session.provider).toBe("stub");
      const pending = session.prompt("Task 1.1");
      await Bun.sleep(5);
      session.cancel();
      const turn = await pending;
      expect(turn.outcome).toBe("interrupted");
      expect(turn.failureKind).toBe("interrupted");
      expect(server.interrupts()).toBe(1);
    });
  });

  test("scenario: cancelling an idle session is a no-op", async () => {
    await withFakeOpencode({ turnDelayMs: 5 }, async (runtime, server) => {
      const session = await runtime.open(openSpec());
      session.cancel();
      const first = await session.prompt("Task 1.1");
      expect(first.outcome).toBe("succeeded");
      expect(first.text).toBe("done");
      session.cancel();
      const second = await session.prompt("Task 1.2");
      expect(second.outcome).toBe("succeeded");
      expect(server.interrupts()).toBe(0);
      expect(server.prompts()).toBe(2);
    });
  });

  test("scenario: a timeout is classified - StubRuntime times out a delayed turn", async () => {
    const runtime = new StubRuntime(() => ({ delayMs: 10_000, handoff: { task: "1.1" } }));
    const session = await runtime.open(openSpec({ timeoutMs: 20 }));
    const turn = await session.prompt("Task 1.1");
    expect(turn.outcome).toBe("interrupted");
    expect(turn.failureKind).toBe("timeout");
    expect(turn.error).toContain("turn timed out");
  });

  test("scenario: a timeout is classified", async () => {
    await withFakeOpencode(
      { turnDelayMs: null, turnTimeoutMs: 30, waitPollMs: 5000 },
      async (runtime) => {
        const session = await runtime.open(openSpec());
        const turn = await session.prompt("Task 1.1");
        expect(turn.outcome).toBe("interrupted");
        expect(turn.failureKind).toBe("timeout");
        expect(turn.error).toContain("turn timed out");
      },
    );
  });

  test("scenario: a timeout is classified - a late timeout after the turn finished keeps it succeeded", async () => {
    // Generous margins so a busy parallel suite cannot let the timeout win the race against
    // the finished turn; the timeout still fires while the delayed final session read runs.
    await withFakeOpencode(
      { turnDelayMs: 5, turnTimeoutMs: 500, waitPollMs: 5000, finalSessionGetDelayMs: 900 },
      async (runtime) => {
        const session = await runtime.open(openSpec());
        const turn = await session.prompt("Task 1.1");
        expect(turn.outcome).toBe("succeeded");
        expect(turn.failureKind).toBeUndefined();
        expect(turn.error).toBeUndefined();
      },
    );
  });

  test("scenario: a timeout is classified - turn timed out stays alongside the assistant error", async () => {
    await withFakeOpencode(
      {
        turnDelayMs: null,
        turnTimeoutMs: 30,
        waitPollMs: 5000,
        assistantError: "provider overloaded",
      },
      async (runtime) => {
        const session = await runtime.open(openSpec());
        const turn = await session.prompt("Task 1.1");
        expect(turn.outcome).toBe("interrupted");
        expect(turn.failureKind).toBe("timeout");
        expect(turn.error).toContain("turn timed out");
        expect(turn.error).toContain("provider overloaded");
      },
    );
  });

  test("scenario: credential summaries contain no secret values", async () => {
    const root = mkdtempSync(join(tmpdir(), "loomwright-cred-"));
    const script = join(root, "fake-opencode.sh");
    const payload = JSON.stringify([
      {
        id: "cred-key",
        integrationID: "anthropic",
        label: "primary",
        active: true,
        value: { type: "key", key: "sk-secret", metadata: { token: "secret-meta" } },
      },
      {
        id: "cred-oauth",
        integrationID: "anthropic",
        label: "oauth",
        active: false,
        value: {
          type: "oauth",
          methodID: "device",
          refresh: "secret-refresh",
          access: "secret-access",
          expires: 999,
          metadata: { account: "secret-account" },
        },
      },
      {
        id: "cred-other",
        integrationID: "other",
        label: "other",
        active: true,
        value: { type: "key", key: "other-secret" },
      },
    ]);
    writeFileSync(
      script,
      `#!/bin/sh\nif [ "$1" = "auth" ] && [ "$2" = "export" ]; then\ncat <<'LOOMWRIGHT_CREDS'\n${payload}\nLOOMWRIGHT_CREDS\nexit 0\nfi\nexit 0\n`,
    );
    chmodSync(script, 0o755);
    const saved = process.env.AI_FACTORY_OPENCODE_BIN;
    process.env.AI_FACTORY_OPENCODE_BIN = script;
    try {
      const runtime = new OpencodeRuntime({
        root,
        config: config("anthropic/claude-sonnet-5-5"),
        changeId: "add-creds",
        baseEnv: { PATH: process.env.PATH },
      });
      const listing = await runtime.listCredentials();
      expect(listing.ok).toBe(true);
      if (!listing.ok) throw new Error(listing.problem);
      expect(listing.credentials).toEqual([
        { provider: "anthropic", label: "primary", active: true },
        { provider: "anthropic", label: "oauth", active: false },
      ]);
      const serialized = JSON.stringify(listing);
      expect(serialized).not.toContain("sk-secret");
      expect(serialized).not.toContain("secret-refresh");
      expect(serialized).not.toContain("secret-access");
      expect(serialized).not.toContain("key");
      expect(serialized).not.toContain("refresh");
      expect(serialized).not.toContain("access");
    } finally {
      if (saved === undefined) delete process.env.AI_FACTORY_OPENCODE_BIN;
      else process.env.AI_FACTORY_OPENCODE_BIN = saved;
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("OpencodeRuntime exposes the port identity and capabilities", () => {
    const root = mkdtempSync(join(tmpdir(), "loomwright-cap-"));
    try {
      const runtime = new OpencodeRuntime({ root, config: config(), changeId: "add-cap" });
      const expected: Capabilities = {
        mcp: true,
        skills: true,
        webSearch: true,
        variants: true,
        structuredHandoff: false,
      };
      expect(runtime.kind).toBe("opencode");
      expect(runtime.capabilities).toEqual(expected);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("scenario: existing fixture scripts run through StubRuntime", async () => {
    expect(ScriptedRuntime).toBe(StubRuntime);
    const dir = mkdtempSync(join(tmpdir(), "loomwright-stub-"));
    try {
      const activities: SessionActivity[] = [];
      const runtime: ScriptedRuntime = new ScriptedRuntime(() => ({
        edits: { "src/a.ts": "export const a = 1;\n" },
        handoff: { task: "1.1" },
        activity: [
          { kind: "tool", tool: "bash", input: { command: "bun test" } },
          { kind: "tool-done", tool: "bash", status: "ok" },
        ],
      }));
      const session = await runtime.open(
        openSpec({
          context: { ...openSpec().context, directory: dir, workspace: dir },
          onActivity: (activity) => activities.push(activity),
        }),
      );
      const turn = await session.prompt("Task 1.1");
      expect(readFileSync(join(dir, "src/a.ts"), "utf8")).toBe("export const a = 1;\n");
      expect(turn.text).toContain('"task":"1.1"');
      expect(turn.usage).toEqual(USAGE_PER_TURN);
      expect(activities.map((activity) => activity.kind)).toEqual(["tool", "tool-done"]);
      expect(runtime.closed).toBe(false);
      await runtime.close();
      expect(runtime.closed).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("scenario: StubRuntime implements the new port operations", async () => {
    const runtime = new StubRuntime(() => ({ delayMs: 10_000, handoff: { task: "1.1" } }), {
      capabilities: { mcp: false, structuredHandoff: true },
      ask: async (question, initial) => `${question}:${initial ?? ""}`,
    });
    expect(runtime.capabilities).toEqual({
      mcp: false,
      skills: true,
      webSearch: true,
      variants: true,
      structuredHandoff: true,
    });
    expect(await runtime.checkAvailability()).toEqual({ ok: true });
    expect(await runtime.ask("Which db?", "Postgres")).toBe("Which db?:Postgres");
    expect(await runtime.listModels()).toEqual({ ok: true, models: [] });
    expect(await runtime.listCredentials()).toEqual({ ok: true, credentials: [] });
    await runtime.start();
    await runtime.start();
    await runtime.stop();
    await runtime.stop();

    const session = await runtime.open(openSpec());
    const pending = session.prompt("delayed");
    setTimeout(() => session.cancel(), 10);
    expect((await pending).outcome).toBe("interrupted");

    const structured = new StubRuntime(() => ({ handoff: { task: "1.1" } }), {
      capabilities: { structuredHandoff: true },
    });
    const turn = await (await structured.open(openSpec())).prompt("Task 1.1");
    expect(turn.handoff).toMatchObject({ status: "done", task: "1.1" });
  });

  test("scenario: the test baseline holds", () => {
    const root = join(import.meta.dir, "../../..");
    const architecture = readFileSync(join(root, "test/architecture.test.ts"), "utf8");
    expect(architecture).toContain("BASELINE_TEST_FILES = 52");
    expect(readFileSync(join(root, "test/suite-layout.test.ts"), "utf8")).toContain(
      "no basename collides",
    );
    expect(readFileSync(join(import.meta.dir, "pipeline-events.test.ts"), "utf8")).toContain(
      "a step-done activity streams its usage so the heartbeat keeps the token count",
    );
    expect(
      readFileSync(join(import.meta.dir, "factory-commands-answers.test.ts"), "utf8"),
    ).toContain("no listener is started");
    expect(readdirSync(join(import.meta.dir)).some((file) => file === "runtime-port.test.ts")).toBe(
      true,
    );
  });
});

interface FakeOpencodeOptions {
  readonly turnDelayMs?: number | null;
  readonly turnTimeoutMs?: number;
  readonly waitPollMs?: number;
  readonly finalSessionGetDelayMs?: number;
  readonly assistantError?: string;
}

interface FakeOpencodeServer {
  readonly fetch: typeof fetch;
  readonly interrupts: () => number;
  readonly prompts: () => number;
}

function fakeOpencode(options: FakeOpencodeOptions): FakeOpencodeServer {
  let nextMessage = 0;
  let messages: Record<string, unknown>[] = [];
  let promptCount = 0;
  let interruptCount = 0;
  let pending:
    | { done: Promise<void>; resolve: () => void; timer?: ReturnType<typeof setTimeout> }
    | undefined;

  const finishTurn = (): void => {
    const current = pending;
    if (current === undefined) return;
    pending = undefined;
    if (current.timer !== undefined) clearTimeout(current.timer);
    const user = { id: `m${++nextMessage}`, type: "user" };
    const assistant = {
      id: `m${++nextMessage}`,
      type: "assistant",
      content: [{ type: "text", text: "done" }],
    };
    const idle = { id: `m${++nextMessage}`, type: "idle", outcome: "succeeded" };
    messages = [idle, assistant, user, ...messages];
    current.resolve();
  };

  const json = (data: unknown): Response =>
    new Response(JSON.stringify({ data }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });

  const fetchImpl = async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const pathname = new URL(String(input)).pathname;
    const method = init?.method ?? "GET";
    if (pathname === "/api/plugin") return new Response("ok");
    if (pathname === "/api/credential" && method === "GET") return json([]);
    if (pathname === "/api/agent") return json([{ id: "implementer-app" }]);
    if (pathname === "/api/session" && method === "POST") return json({ id: "ses_test" });
    if (pathname === "/api/session/ses_test" && method === "GET") {
      if (promptCount > 0 && options.finalSessionGetDelayMs !== undefined)
        await new Promise((resolve) => setTimeout(resolve, options.finalSessionGetDelayMs));
      return json({ cost: 0.02, tokens: {} });
    }
    if (pathname === "/api/session/ses_test/message" && method === "GET") return json(messages);
    if (pathname === "/api/session/ses_test/prompt" && method === "POST") {
      promptCount++;
      let resolve: () => void = () => {};
      const done = new Promise<void>((r) => {
        resolve = r;
      });
      const timer =
        options.turnDelayMs === null
          ? undefined
          : setTimeout(finishTurn, options.turnDelayMs ?? 10);
      pending = { done, resolve, ...(timer === undefined ? {} : { timer }) };
      return new Response(null, { status: 204 });
    }
    if (pathname === "/api/session/ses_test/interrupt" && method === "POST") {
      interruptCount++;
      const current = pending;
      if (current !== undefined) {
        pending = undefined;
        if (current.timer !== undefined) clearTimeout(current.timer);
        if (options.assistantError !== undefined) {
          const user = { id: `m${++nextMessage}`, type: "user" };
          const assistant = {
            id: `m${++nextMessage}`,
            type: "assistant",
            content: [],
            error: { message: options.assistantError },
          };
          const idle = { id: `m${++nextMessage}`, type: "idle", outcome: "interrupted" };
          messages = [idle, assistant, user, ...messages];
        }
        current.resolve();
      }
      return new Response(null, { status: 204 });
    }
    if (pathname === "/api/experimental/session/ses_test/wait" && method === "POST") {
      const current = pending;
      if (current === undefined) return new Response(null, { status: 204 });
      const waitSignal = init?.signal ?? undefined;
      if (waitSignal?.aborted) {
        return Promise.reject(waitSignal.reason ?? new DOMException("Aborted", "AbortError"));
      }
      return new Promise<Response>((resolve, reject) => {
        let settled = false;
        const onAbort = (): void => {
          if (settled) return;
          settled = true;
          reject(waitSignal?.reason ?? new DOMException("Aborted", "AbortError"));
        };
        waitSignal?.addEventListener("abort", onAbort, { once: true });
        void current.done.then(() => {
          if (settled) return;
          settled = true;
          waitSignal?.removeEventListener("abort", onAbort);
          resolve(new Response(null, { status: 204 }));
        });
      });
    }
    return new Response("not found", { status: 404 });
  };

  return {
    fetch: fetchImpl as typeof fetch,
    interrupts: () => interruptCount,
    prompts: () => promptCount,
  };
}

async function withFakeOpencode<T>(
  options: FakeOpencodeOptions & { readonly model?: string },
  run: (runtime: OpencodeRuntime, server: FakeOpencodeServer) => Promise<T>,
): Promise<T> {
  const root = mkdtempSync(join(tmpdir(), "loomwright-port-"));
  mkdirSync(join(root, ".factory"), { recursive: true });
  const bin = join(root, "fake-opencode.sh");
  writeFileSync(
    bin,
    `#!/bin/sh\nif [ "$1" = "auth" ] && [ "$2" = "export" ]; then printf '[]\\n'; exit 0; fi\nexec sleep 60\n`,
  );
  chmodSync(bin, 0o755);
  const saved = process.env.AI_FACTORY_OPENCODE_BIN;
  process.env.AI_FACTORY_OPENCODE_BIN = bin;
  const server = fakeOpencode(options);
  const runtime = new OpencodeRuntime({
    root,
    config: config(options.model),
    changeId: "add-port",
    ...(options.turnTimeoutMs === undefined ? {} : { turnTimeoutMs: options.turnTimeoutMs }),
    waitPollMs: options.waitPollMs ?? 5000,
    fetch: server.fetch,
    baseEnv: { PATH: process.env.PATH, HOME: join(root, "home") },
  });
  try {
    return await run(runtime, server);
  } finally {
    await runtime.close();
    if (saved === undefined) delete process.env.AI_FACTORY_OPENCODE_BIN;
    else process.env.AI_FACTORY_OPENCODE_BIN = saved;
    rmSync(root, { recursive: true, force: true });
  }
}
