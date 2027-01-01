import type { Detection } from "../detect/workspace.ts";
import { toRepoConfig } from "../detect/workspace.ts";
import { ConfigError } from "../errors.ts";
import { PONYTAIL } from "../versions.ts";
import { insertCommentAbove, insertJsonProperty, parseJsonc } from "./jsonc.ts";
import { CONFIG_SCHEMA_VERSION, DEFAULT_GRAPH_EXCLUDE } from "./schema.ts";

/** Default model per role: strong models plan and review, fast ones do the volume (§11). */
export const DEFAULT_MODELS = {
  orchestrator: "anthropic/claude-sonnet-5-5",
  architect: "anthropic/claude-opus-5-5",
  reviewer: "anthropic/claude-opus-5-5",
  implementer: "anthropic/claude-sonnet-5-5",
  tester: "anthropic/claude-sonnet-5-5",
  explorer: "anthropic/claude-haiku-5-5",
} as const;

const json = (value: unknown): string => JSON.stringify(value);

interface CanonicalBlock {
  readonly key: string;
  /** Full `//` comment lines placed above the block. */
  readonly comment?: readonly string[];
  /** Schema default used when the key is missing; absent for required/optional keys. */
  readonly defaultValue?: unknown;
  /** Defaulted children of an object block. */
  readonly children?: readonly CanonicalBlock[];
}

/**
 * Canonical config shape: key order, comments and schema defaults. Rendering and completion
 * both read this table so the generated config and completion cannot drift apart.
 */
const CANONICAL_CONFIG: readonly CanonicalBlock[] = [
  {
    key: "$schema",
    defaultValue: "./.opencode/schemas/factory.config.schema.json",
  },
  { key: "schemaVersion" },
  { key: "layout" },
  {
    key: "repos",
    comment: [
      '// Repos are matched by path. "languages" selects the stacked standards per implementer.',
    ],
  },
  {
    key: "models",
    comment: [
      '// opencode model ids ("provider/model") per role. contractReviewer defaults to reviewer.',
      '// "roles", "repos" and "agents" can override these; the flat entries stay the fallback.',
    ],
    children: [
      { key: "orchestrator" },
      { key: "architect" },
      { key: "reviewer" },
      { key: "contractReviewer" },
      { key: "implementer" },
      { key: "tester" },
      { key: "explorer" },
      { key: "roles", defaultValue: {} },
      { key: "repos", defaultValue: {} },
      { key: "agents", defaultValue: {} },
      { key: "fallback", defaultValue: [] },
    ],
  },
  {
    key: "instructions",
    comment: [
      "// Project bars injected into every session. Add docs/security.md, docs/go.md, etc.",
    ],
    children: [
      { key: "workspace", defaultValue: [] },
      { key: "repos", defaultValue: {} },
    ],
  },
  {
    key: "skills",
    comment: ["// Skills the agents should load first, from .opencode/skills or a custom source."],
    children: [
      { key: "sources", defaultValue: [".opencode/skills"] },
      { key: "roles", defaultValue: {} },
      { key: "repos", defaultValue: {} },
    ],
  },
  {
    key: "mcp",
    comment: ['// MCP tool action patterns per role (e.g. "reviewer": ["mantine_*"]).'],
    children: [{ key: "roles", defaultValue: {} }],
  },
  {
    key: "agents",
    comment: ["// Optional specialist agents and task routing by touched paths."],
    defaultValue: [],
  },
  { key: "routing", defaultValue: [] },
  {
    key: "gates",
    children: [
      { key: "maxRetries", defaultValue: 3 },
      {
        key: "scripts",
        comment: [
          "// Gate type -> script/target name looked up in package.json, Makefile, justfile, Taskfile.",
        ],
        children: [
          { key: "format", defaultValue: "format:check" },
          { key: "lint", defaultValue: "lint" },
          { key: "types", defaultValue: "typecheck" },
          { key: "test", defaultValue: "test" },
          { key: "testAffected", defaultValue: "test:affected" },
        ],
      },
      {
        key: "overrides",
        comment: [
          "// Repo name -> gate type -> literal command; wins over scripts and profile defaults.",
        ],
        defaultValue: {},
      },
      {
        key: "extra",
        comment: [
          "// Detected stack gates: iOS compile and generated-artifact drift. Edit or remove freely.",
        ],
        defaultValue: [],
      },
    ],
  },
  {
    key: "contracts",
    comment: ["// Proposed by detection: confirm providers and consumers."],
    defaultValue: [],
  },
  {
    key: "crossRepoArtifacts",
    comment: ["// Build outputs one repo produces that other repos consume."],
    defaultValue: [],
  },
  {
    key: "openspec",
    comment: ["// `openspec validate` warnings that must not block a run."],
    children: [{ key: "nonBlockingWarnings", defaultValue: [] }],
  },
  {
    key: "parallel",
    comment: ["// Parallelism caps: concurrent agents, gate processes and per-repo isolation."],
    children: [
      { key: "maxAgents", defaultValue: 4 },
      { key: "maxGateProcesses", defaultValue: 2 },
      { key: "withinRepo", defaultValue: "worktrees" },
    ],
  },
  {
    key: "runtime",
    comment: [
      '// Agent runtime adapter ("opencode") and per agent turn wall-clock limit in minutes.',
    ],
    children: [
      { key: "kind", defaultValue: "opencode" },
      { key: "turnTimeoutMinutes", defaultValue: 60 },
    ],
  },
  {
    key: "tokens",
    comment: [
      '// Context and gate output limits; "report" records token usage.',
      '// mode: "report", "warn" or "enforce"; budgets cap tokens/cost per change, task and quick.',
    ],
    children: [
      { key: "mode", defaultValue: "report" },
      { key: "contextPackMaxTokens", defaultValue: 8000 },
      { key: "gateOutputMaxLines", defaultValue: 80 },
      {
        key: "budgets",
        defaultValue: { warnAt: 0.8 },
        children: [
          {
            key: "change",
            children: [{ key: "maxTokens" }, { key: "maxCost" }],
          },
          {
            key: "task",
            children: [{ key: "maxTokens" }, { key: "maxCost" }],
          },
          {
            key: "quick",
            children: [{ key: "maxTokens" }, { key: "maxCost" }],
          },
          { key: "warnAt", defaultValue: 0.8 },
        ],
      },
      { key: "prices", defaultValue: {} },
    ],
  },
  {
    key: "addons",
    comment: ["// Opt-in add-ons such as Ponytail; disable or adjust roles as needed."],
    children: [
      {
        key: "ponytail",
        children: [
          { key: "enabled", defaultValue: true },
          { key: "ref", defaultValue: `${PONYTAIL.tag}@${PONYTAIL.commit}` },
          { key: "roles", defaultValue: ["implementer", "reviewer"] },
          { key: "level", defaultValue: "full" },
          { key: "shortcutComments", defaultValue: "report" },
        ],
      },
    ],
  },
  {
    key: "logs",
    comment: ["// Per-change log retention and secret redaction."],
    children: [
      { key: "retentionDays", defaultValue: 14 },
      { key: "redact", defaultValue: true },
    ],
  },
  {
    key: "artifacts",
    comment: [
      '// Per-change records. "local" keeps them in .factory/; "git" commits them under',
      "// factory-records/ so reports, approvals and usage survive a machine switch.",
    ],
    children: [
      { key: "mode", defaultValue: "local" },
      { key: "reports", defaultValue: true },
      { key: "approvals", defaultValue: true },
      { key: "usage", defaultValue: true },
    ],
  },
  {
    key: "graph",
    children: [{ key: "exclude", defaultValue: [...DEFAULT_GRAPH_EXCLUDE] }],
  },
  {
    key: "security",
    comment: [
      '// Agent shells and gates run in an OS sandbox: "auto" picks macOS sandbox-exec, then Linux bwrap, else none.',
      '// Explicit backends: "bubblewrap", "docker", "podman", "macos", or "off". Network: "allow", "install-only", "deny".',
    ],
    children: [
      { key: "sandbox", defaultValue: "auto" },
      { key: "network", defaultValue: "allow" },
      {
        key: "container",
        children: [{ key: "image", defaultValue: "loomwright/toolchains:latest" }],
      },
    ],
  },
  {
    key: "codeMode",
    comment: ["// Opt-in opencode Code Mode (the `execute` tool) for eligible agents."],
    children: [{ key: "enabled", defaultValue: false }],
  },
  {
    key: "websearch",
    comment: [
      '// Web search provider for agents ("random" reuses an available provider) or false to disable it.',
    ],
    children: [{ key: "provider", defaultValue: "random" }],
  },
  {
    key: "commits",
    comment: [
      '// Task commits: "conventional" or "gitmoji"; subjectMaxLength caps the subject; scopes prefixes the repo name.',
    ],
    children: [
      { key: "style", defaultValue: "conventional" },
      { key: "subjectMaxLength", defaultValue: 72 },
      { key: "scopes", defaultValue: false },
      { key: "sign", defaultValue: "inherit" },
    ],
  },
  {
    key: "workflow",
    comment: [
      "// Agent-raised clarification during design, the reviewer loop and the no-spec quick task.",
      "// reviewRounds > 1 re-reviews every touched repo after a fix round until a pass is clean.",
    ],
    children: [
      { key: "refine", defaultValue: true },
      { key: "clarifyRounds", defaultValue: 2 },
      { key: "reviewRounds", defaultValue: 1 },
      { key: "rewords", defaultValue: false },
      { key: "clarifyTimeoutMinutes", defaultValue: 0 },
      {
        key: "quick",
        children: [
          { key: "enabled", defaultValue: true },
          { key: "branchPrefix", defaultValue: "task/" },
        ],
      },
    ],
  },
  {
    key: "release",
    comment: ["// Detect release-please, goreleaser, changesets and forge CI (read-only)."],
    children: [{ key: "detect", defaultValue: true }],
  },
  {
    key: "forge",
    comment: [
      "// Opt-in forge integration (GitHub issues and pull requests) with per-repo overrides.",
      "// Auth uses the gh CLI or an environment token; never put tokens in this file.",
    ],
    children: [
      { key: "enabled", defaultValue: false },
      { key: "provider", defaultValue: "github" },
      { key: "auth", defaultValue: "gh-cli" },
      { key: "remote", defaultValue: "origin" },
      { key: "draft", defaultValue: true },
      { key: "labels", defaultValue: [] },
      { key: "reviewers", defaultValue: [] },
      { key: "repos", defaultValue: {} },
    ],
  },
  {
    key: "unmanaged",
    comment: ["// Managed files the factory must never overwrite (workspace-relative paths)."],
    defaultValue: [],
  },
];

const CANONICAL_BY_KEY = new Map(CANONICAL_CONFIG.map((block) => [block.key, block]));

function canonical(key: string): CanonicalBlock {
  const block = CANONICAL_BY_KEY.get(key);
  if (block === undefined) throw new Error(`unknown canonical config key: ${key}`);
  return block;
}

function childOf(block: CanonicalBlock, key: string): CanonicalBlock {
  const child = block.children?.find((entry) => entry.key === key);
  if (child === undefined) {
    throw new Error(`unknown canonical config key: ${block.key}.${key}`);
  }
  return child;
}

/** The schema default for a block, derived from its defaulted children when it is an object. */
function defaultOf(block: CanonicalBlock): unknown {
  if (block.defaultValue !== undefined) return block.defaultValue;
  if (block.children === undefined) return undefined;
  const entries: [string, unknown][] = [];
  for (const child of block.children) {
    const value = defaultOf(child);
    if (value === undefined) return undefined;
    entries.push([child.key, value]);
  }
  return Object.fromEntries(entries);
}

function canonicalText(block: CanonicalBlock): string {
  const value = defaultOf(block);
  if (value === undefined) throw new Error(`canonical config key has no default: ${block.key}`);
  return inline(value);
}

function canonicalComment(block: CanonicalBlock, indent = "  "): string {
  const lines = block.comment;
  if (lines === undefined) return "";
  return `${lines.map((line) => `${indent}${line}`).join("\n")}\n`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Formats a default in the config's readable one-line style. */
function inline(value: unknown): string {
  if (Array.isArray(value)) {
    const items: readonly unknown[] = value;
    return `[${items.map((item) => inline(item)).join(", ")}]`;
  }
  if (isRecord(value)) {
    const entries = Object.entries(value);
    if (entries.length === 0) return "{}";
    return `{ ${entries.map(([key, item]) => `${json(key)}: ${inline(item)}`).join(", ")} }`;
  }
  return json(value);
}

/** Gates the detector can propose from the stack, without guessing an app's own scripts. */
function suggestedExtraGates(detection: Detection): unknown[] {
  const out: unknown[] = [];
  for (const repo of detection.repos) {
    if (repo.languages.includes("tauri")) {
      out.push({
        name: "ios-compile",
        type: "types",
        phases: ["task", "full"],
        when: { changed: ["src-tauri/**"] },
        command: "cargo check --manifest-path src-tauri/Cargo.toml --target aarch64-apple-ios",
      });
    }
  }
  for (const suite of detection.e2e) {
    out.push({
      name: `e2e-${suite.repo}`,
      type: "test",
      phases: ["full"],
      command: suite.command,
    });
  }
  const wholeRepo = new Set(["docs", "kustomize", "chart", "verify"]);
  for (const repo of detection.tasks) {
    for (const name of repo.names) {
      if (!wholeRepo.has(name)) continue;
      out.push({
        name: `${name}-${repo.repo}`,
        type: "test",
        phases: ["full"],
        command: `task ${name}`,
      });
    }
  }
  for (const contract of detection.contracts) {
    if (contract.command === undefined) continue;
    if (contract.kind === "ipc") {
      out.push({
        name: "generated-bindings",
        type: "test",
        phases: ["task", "full"],
        when: { changed: ["src-tauri/**", "src/**"] },
        command: contract.command,
        outputs: contract.outputs ?? [contract.path],
      });
    } else if (contract.kind === "crd") {
      out.push({
        name: "generated-crd",
        type: "test",
        phases: ["full"],
        command: contract.command,
        outputs: contract.outputs ?? [contract.path],
      });
    } else if (contract.kind === "generated") {
      out.push({
        name: "generated-artifacts",
        type: "test",
        phases: ["full"],
        command: contract.command,
        outputs: contract.outputs ?? [contract.path],
      });
    }
  }
  return out;
}

/**
 * The first `factory.config.jsonc`, written by `init` from detection. Comments explain each
 * section; later edits go through comment-preserving JSONC edits.
 */
export function renderInitialConfig(detection: Detection): string {
  const repos = detection.repos.map((r) => `    ${json(toRepoConfig(r))}`).join(",\n");
  const contracts = detection.contracts.map((c) => `    ${json(c)}`).join(",\n");
  const instructions = {
    workspace: detection.instructions?.workspace ?? [],
    repos: detection.instructions?.repos ?? {},
  };
  const modelFields = [
    ...Object.entries(DEFAULT_MODELS).map(([role, model]) => `    ${json(role)}: ${json(model)}`),
    ...(canonical("models").children ?? [])
      .filter((child) => defaultOf(child) !== undefined)
      .map((child) => `    ${json(child.key)}: ${canonicalText(child)}`),
  ];
  const gates = canonical("gates");
  const addons = canonical("addons");
  const ponytail = childOf(addons, "ponytail");
  return `// Loomwright workspace config. Validated on every command; see README "Config reference".
// Detection only proposes values: edit freely, and use \`loomwright detect\` to see drift.
{
  "$schema": ${canonicalText(canonical("$schema"))},
  "schemaVersion": ${CONFIG_SCHEMA_VERSION},
  "layout": ${json(detection.layout)},

${canonicalComment(canonical("repos"))}  "repos": [
${repos}
  ],

${canonicalComment(canonical("models"))}  "models": {
${modelFields.join(",\n")}
  },

${canonicalComment(canonical("instructions"))}  "instructions": ${json(instructions)},
${canonicalComment(canonical("skills"))}  "skills": ${canonicalText(canonical("skills"))},
${canonicalComment(canonical("mcp"))}  "mcp": ${canonicalText(canonical("mcp"))},
${canonicalComment(canonical("agents"))}  "agents": ${canonicalText(canonical("agents"))},
  "routing": ${canonicalText(canonical("routing"))},

  "gates": {
    "maxRetries": ${canonicalText(childOf(gates, "maxRetries"))},
${canonicalComment(childOf(gates, "scripts"), "    ")}    "scripts": ${canonicalText(childOf(gates, "scripts"))},
${canonicalComment(childOf(gates, "overrides"), "    ")}    "overrides": ${canonicalText(childOf(gates, "overrides"))},
${canonicalComment(childOf(gates, "extra"), "    ")}    "extra": ${json(suggestedExtraGates(detection))}
  },

${canonicalComment(canonical("contracts"))}  "contracts": [
${contracts}
  ],

${canonicalComment(canonical("crossRepoArtifacts"))}  "crossRepoArtifacts": ${canonicalText(canonical("crossRepoArtifacts"))},
${canonicalComment(canonical("openspec"))}  "openspec": ${canonicalText(canonical("openspec"))},
${canonicalComment(canonical("parallel"))}  "parallel": ${canonicalText(canonical("parallel"))},
${canonicalComment(canonical("runtime"))}  "runtime": ${canonicalText(canonical("runtime"))},
${canonicalComment(canonical("tokens"))}  "tokens": ${canonicalText(canonical("tokens"))},
${canonicalComment(addons)}  "addons": {
    "ponytail": {
      "enabled": ${canonicalText(childOf(ponytail, "enabled"))},
      "ref": ${canonicalText(childOf(ponytail, "ref"))},
      "roles": ${canonicalText(childOf(ponytail, "roles"))},
      "level": ${canonicalText(childOf(ponytail, "level"))},
      "shortcutComments": ${canonicalText(childOf(ponytail, "shortcutComments"))}
    }
  },
${canonicalComment(canonical("logs"))}  "logs": ${canonicalText(canonical("logs"))},
${canonicalComment(canonical("artifacts"))}  "artifacts": ${canonicalText(canonical("artifacts"))},
  "graph": ${canonicalText(canonical("graph"))},
${canonicalComment(canonical("security"))}  "security": ${canonicalText(canonical("security"))},
${canonicalComment(canonical("codeMode"))}  "codeMode": ${canonicalText(canonical("codeMode"))},
${canonicalComment(canonical("websearch"))}  "websearch": ${canonicalText(canonical("websearch"))},
${canonicalComment(canonical("commits"))}  "commits": ${canonicalText(canonical("commits"))},
${canonicalComment(canonical("workflow"))}  "workflow": ${canonicalText(canonical("workflow"))},
${canonicalComment(canonical("release"))}  "release": ${canonicalText(canonical("release"))},
${canonicalComment(canonical("forge"))}  "forge": ${canonicalText(canonical("forge"))},

${canonicalComment(canonical("unmanaged"))}  "unmanaged": ${canonicalText(canonical("unmanaged"))}
}
`;
}

function hasAt(value: unknown, path: readonly string[]): boolean {
  let current = value;
  for (const key of path) {
    if (!isRecord(current) || !Object.hasOwn(current, key)) return false;
    current = current[key];
  }
  return true;
}

function valueAt(value: unknown, path: readonly string[]): unknown {
  let current = value;
  for (const key of path) {
    if (!isRecord(current) || !Object.hasOwn(current, key)) return undefined;
    current = current[key];
  }
  return current;
}

function completeBlock(text: string, parentPath: readonly string[], block: CanonicalBlock): string {
  const path = [...parentPath, block.key];
  const { value, errors } = parseJsonc(text);
  if (errors.length > 0) {
    throw new ConfigError("factory.config.jsonc is not valid JSONC", errors);
  }
  if (!isRecord(value)) return text;
  if (!hasAt(value, path)) {
    const defaultValue = defaultOf(block);
    if (defaultValue === undefined) return text;
    return insertJsonProperty(
      text,
      [...parentPath],
      block.key,
      inline(defaultValue),
      block.comment ?? [],
    );
  }
  let out = block.comment === undefined ? text : insertCommentAbove(text, path, block.comment);
  const existing = valueAt(value, path);
  if (isRecord(existing) && block.children !== undefined) {
    for (const child of block.children) {
      out = completeBlock(out, path, child);
    }
  }
  return out;
}

/**
 * Fills missing defaulted blocks, keys and canonical comments into existing JSONC config text
 * without re-serializing it, so custom values, comments, order and arrays stay intact.
 */
export function completeConfigText(text: string): string {
  const { value, errors } = parseJsonc(text);
  if (errors.length > 0) {
    throw new ConfigError("factory.config.jsonc is not valid JSONC", errors);
  }
  if (!isRecord(value) || typeof value.schemaVersion !== "number") {
    throw new ConfigError("factory.config.jsonc has no schemaVersion");
  }
  let out = text;
  for (const block of CANONICAL_CONFIG) {
    out = completeBlock(out, [], block);
  }
  return out;
}
