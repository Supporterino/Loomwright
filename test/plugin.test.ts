import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { approvalFile, specHash } from "@loomwright/core/approval/approval";
import { appendLog, pruneLogs } from "@loomwright/core/logs/log";
import { redact, secretEnvValues } from "@loomwright/core/logs/redact";
import { auditChanges, type SessionContext } from "@loomwright/core/policy/scope";
import { sessionContextFile } from "@loomwright/core/policy/session-files";
import { bundlePlugin, PLUGIN_OUT, writePluginBundle } from "../scripts/build-plugin.ts";
import { writeFiles } from "./fixtures/workspaces.ts";

type Hook = (event: {
  tool: string;
  sessionID: string;
  agent: string;
  input: unknown;
  status?: string;
}) => unknown;

let ws: string;
let wt: string;
const hooks = new Map<string, Hook>();

const ROOT = join(import.meta.dir, "..");
const PLUGIN_DIR = join(ROOT, "templates", "plugin");
const TMP_BUNDLE = /^factory-plugin\.txt\..*\.tmp$/;

function filesUnder(dir: string): string[] {
  return readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}/${entry.name}`;
    return entry.isDirectory() ? filesUnder(path) : [path];
  });
}

// File-writing calls and the index of the argument that names the destination.
const WRITE_CALLS: Record<string, number> = {
  writeFileSync: 0,
  writeFile: 0,
  appendFileSync: 0,
  appendFile: 0,
  copyFileSync: 1,
  copyFile: 1,
  outputFile: 0,
  outputFileSync: 0,
  renameSync: 1,
  rename: 1,
  writePluginBundle: 1,
};
const WRITE_CALL = new RegExp(`\\b(${Object.keys(WRITE_CALLS).join("|")})\\s*\\(`, "g");
const TRACKED_BUNDLE = /templates\s*\/?\s*plugin\s*\/?\s*factory-plugin\.txt/;

/** Arguments of the call whose `(` is at `openParen`, split at its top-level commas. */
function callArguments(source: string, openParen: number): string[] {
  const args: string[] = [];
  let depth = 1;
  let quote = "";
  let current = "";
  for (let i = openParen + 1; i < source.length; i += 1) {
    const char = source[i] ?? "";
    if (quote) {
      current += char;
      if (char === "\\") {
        current += source[i + 1] ?? "";
        i += 1;
      } else if (char === quote) quote = "";
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {
      quote = char;
      current += char;
      continue;
    }
    if (char === "(") depth += 1;
    else if (char === ")") depth -= 1;
    if (depth === 0 || (char === "," && depth === 1)) {
      args.push(current);
      current = "";
      if (depth === 0) break;
      continue;
    }
    current += char;
  }
  return args;
}

function namesTrackedBundle(text: string): boolean {
  if (TRACKED_BUNDLE.test(text.replace(/["'`,\s]+/g, "/"))) return true;
  if (/\bPLUGIN_OUT\b/.test(text)) return true;
  return ["templates", "plugin", "factory-plugin.txt"].every((part) => text.includes(part));
}

/** True when `source` writes the tracked bundle, by `writePluginBundle` or a direct write. */
function writesTrackedBundle(source: string): boolean {
  for (const match of source.matchAll(WRITE_CALL)) {
    const name = match[1] ?? "";
    const openParen = (match.index ?? 0) + match[0].length - 1;
    const destination = callArguments(source, openParen)[WRITE_CALLS[name] ?? 0] ?? "";
    if (namesTrackedBundle(destination)) return true;
  }
  return false;
}

const ID = "add-x";
const TASKS = "- [ ] 1.1 Add health\n  - repo: app\n  - deps: none\n  - touches: src/**\n";

function session(
  id: string,
  ctx: Omit<SessionContext, "sessionId" | "changeId" | "workspace">,
): void {
  const file = sessionContextFile(ws, id);
  mkdirSync(join(ws, ".factory", "sessions"), { recursive: true });
  writeFileSync(file, JSON.stringify({ sessionId: id, changeId: ID, workspace: ws, ...ctx }));
}

function approve(): void {
  mkdirSync(join(ws, ".factory", "approvals"), { recursive: true });
  writeFileSync(
    approvalFile(ws, ID),
    JSON.stringify({
      changeId: ID,
      approver: "dev@example.com",
      specCommit: "a".repeat(40),
      hash: specHash(ws, ID),
      approvedAt: "now",
    }),
  );
}

async function call(
  sessionID: string,
  agent: string,
  tool: string,
  input: unknown,
): Promise<string | undefined> {
  const before = hooks.get("execute.before");
  if (!before) throw new Error("no hook");
  try {
    await before({ tool, sessionID, agent, input });
    return undefined;
  } catch (err) {
    return (err as Error).message;
  }
}

interface ShellCreateEvent {
  command: string;
  cwd?: string;
  shell?: string;
  env?: Record<string, string | undefined>;
}

const shellCreate = (): ((e: ShellCreateEvent) => void) =>
  hooks.get("shell.create.before") as unknown as (e: ShellCreateEvent) => void;

const restoreSandbox = (): (() => void) => {
  const saved = process.env.AI_FACTORY_SANDBOX;
  return () => {
    if (saved === undefined) delete process.env.AI_FACTORY_SANDBOX;
    else process.env.AI_FACTORY_SANDBOX = saved;
  };
};

beforeAll(async () => {
  ws = mkdtempSync(join(tmpdir(), "ai-factory-plugin-"));
  wt = join(ws, ".factory", "worktrees", ID, "app", "1.1");
  writeFiles(ws, {
    [`openspec/changes/${ID}/proposal.md`]: "## Why\nBecause.\n",
    [`openspec/changes/${ID}/tasks.md`]: TASKS,
    [`openspec/changes/${ID}/specs/health/spec.md`]: "## ADDED Requirements\n",
  });
  writeFiles(wt, {
    "src/sum.ts": "x",
    "src/sum.test.ts": "y",
    "tests/other.test.ts": "z",
    "factory.config.jsonc": "{}",
  });
  session("impl", {
    role: "implementer",
    directory: wt,
    repo: "app",
    task: "1.1",
    touches: ["src/**"],
    testGlobs: ["tests/*.test.ts"],
  });
  session("tester", { role: "tester", directory: wt, repo: "app", testGlobs: ["*.test.ts"] });
  session("arch", { role: "architect", directory: ws });
  session("rev", { role: "reviewer", directory: wt });

  // Load the committed bundle exactly as opencode would: a plain ES module file.
  const file = join(ws, "factory.mjs");
  writeFileSync(file, readFileSync(PLUGIN_OUT, "utf8"));
  process.env.AI_FACTORY_WORKSPACE = ws;
  const plugin = (await import(file)).default as {
    id: string;
    setup: (ctx: unknown) => Promise<void>;
  };
  expect(plugin.id).toBe("ai-factory");
  await plugin.setup({
    tool: { hook: (name: string, cb: Hook) => void hooks.set(name, cb) },
    shell: { hook: (name: string, cb: Hook) => void hooks.set(`shell.${name}`, cb) },
  });
  delete process.env.AI_FACTORY_WORKSPACE;
});
afterAll(() => rmSync(ws, { recursive: true, force: true }));
beforeEach(() => rmSync(approvalFile(ws, ID), { force: true }));

describe("plugin bundle", () => {
  test("scenario: the committed bundle is current", async () => {
    const bundle = readFileSync(PLUGIN_OUT, "utf8");
    expect(bundle).toBe(await bundlePlugin());
    expect(bundle).toContain("exit 126");
    expect(bundle).toContain("shell commands run only through a factory agent's shell tool");
  });

  test("the regenerated bundle is committed and a root build matches it (run `bun run build:plugin`)", async () => {
    const bundle = readFileSync(PLUGIN_OUT, "utf8");
    expect(bundle).toContain("expands into itself");
    expect(bundle).toContain("npx");
    expect(bundle).toBe(await bundlePlugin());
  });

  test("the committed bundle carries the alias checks", () => {
    const bundle = readFileSync(PLUGIN_OUT, "utf8");
    expect(bundle).toContain("npx");
    expect(bundle).toContain("pnpx");
  });

  test("a subdirectory build matches the committed file", async () => {
    const bundleFrom = async (dir: string): Promise<string> => {
      const cwd = process.cwd();
      process.chdir(dir);
      try {
        return await bundlePlugin();
      } finally {
        process.chdir(cwd);
      }
    };
    const fromRoot = await bundlePlugin();
    const fromSubdirectory = await bundleFrom(join(ROOT, "packages", "core"));
    expect(fromSubdirectory).toBe(fromRoot);
    expect(fromSubdirectory).toBe(readFileSync(PLUGIN_OUT, "utf8"));
    expect(fromSubdirectory).toContain("// packages/core/src/plugin/entry.ts");
    expect(fromSubdirectory).not.toContain("../");
    expect(fromSubdirectory).not.toContain(ROOT);
  });

  test("an in-memory build leaves the tracked file alone", async () => {
    const before = readFileSync(PLUGIN_OUT);
    const entries = readdirSync(PLUGIN_DIR);
    expect(await bundlePlugin()).toBe(before.toString("utf8"));
    expect(readFileSync(PLUGIN_OUT).equals(before)).toBe(true);
    const after = readdirSync(PLUGIN_DIR);
    expect(after).toEqual(entries);
    expect(after.filter((name) => TMP_BUNDLE.test(name))).toEqual([]);
  });

  test("no test writes the tracked bundle", () => {
    const packageTests = readdirSync(join(ROOT, "packages"), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => `packages/${entry.name}/test`)
      .filter((dir) => existsSync(join(ROOT, dir)));
    const testWriters = [...filesUnder("test"), ...packageTests.flatMap(filesUnder)]
      .filter((file) => file.endsWith(".test.ts"))
      .filter((file) => writesTrackedBundle(readFileSync(join(ROOT, file), "utf8")));
    expect(testWriters).toEqual([]);
    // The only writer is the build script, run through `bun run build:plugin`.
    const scriptWriters = filesUnder("scripts").filter((file) =>
      writesTrackedBundle(readFileSync(join(ROOT, file), "utf8")),
    );
    expect(scriptWriters).toEqual(["scripts/build-plugin.ts"]);
    expect(readFileSync(join(ROOT, "scripts", "build-plugin.ts"), "utf8")).toMatch(
      /writePluginBundle\(await bundlePlugin\(\), PLUGIN_OUT\)/,
    );
  });

  test("the write scan recognizes direct, joined, PLUGIN_OUT, copy and quoted-comma writes", () => {
    // Split strings keep this test's own samples out of the scan above.
    const call = (...parts: string[]): string => parts.join("");
    const writers = [
      call("writeFileSync", '("templates/plugin/factory-plugin.txt", "x")'),
      call("writeFileSync", '(join(ROOT, "templates", "plugin", "factory-plugin.txt"), "x")'),
      call("writePluginBundle", '("x", join(ROOT, "templates", "plugin", "factory-plugin.txt"))'),
      call("writeFileSync", '(PLUGIN_OUT, "x")'),
      call("copyFileSync", "(tmp, PLUGIN_OUT)"),
      call("writePluginBundle", '("a, b", PLUGIN_OUT)'),
    ];
    for (const source of writers) expect(writesTrackedBundle(source)).toBe(true);
    expect(
      writesTrackedBundle(call("writeFileSync", '(join(root, "factory-plugin.txt"), "x")')),
    ).toBe(false);
    expect(
      writesTrackedBundle(call("writeFileSync", '(file, readFileSync(PLUGIN_OUT, "utf8"))')),
    ).toBe(false);
  });

  test("the bundled plugin names Loomwright", () => {
    const bundle = readFileSync(PLUGIN_OUT, "utf8");
    expect(bundle.startsWith("// Loomwright opencode plugin")).toBe(true);
    expect(bundle).toContain("Loomwright blocked this call:");
  });

  test("the plugin does not write events", async () => {
    // The bundle is a plain opencode plugin: it guards tools and logs calls, it never
    // imports the orchestrator's emitter, JSONL sink or Factory command API.
    const bundle = readFileSync(PLUGIN_OUT, "utf8");
    for (const marker of [
      "EventEmitter",
      "EventSink",
      "JsonlSink",
      "PROTOCOL_VERSION",
      "eventLogPath",
      ".factory/events",
    ]) {
      expect(bundle, marker).not.toContain(marker);
    }

    const events = join(ws, ".factory", "events");
    rmSync(events, { recursive: true, force: true });
    const allowed = await call("impl", "implementer-app", "read", {
      path: join(wt, "src/sum.test.ts"),
    });
    expect(allowed).toBeUndefined();
    // A plugin run may append its tool log, but it never creates an event file.
    expect(existsSync(events)).toBe(false);
  });

  test("the bundle is written through a temp file, leaving none behind on failure", () => {
    const root = mkdtempSync(join(tmpdir(), "loomwright-bundle-"));
    try {
      const out = join(root, "factory-plugin.txt");
      writePluginBundle("// bundle\n", out);
      expect(readFileSync(out, "utf8")).toBe("// bundle\n");
      expect(readdirSync(root)).toEqual(["factory-plugin.txt"]);

      mkdirSync(join(root, "occupied"));
      expect(() => writePluginBundle("// bundle\n", join(root, "occupied"))).toThrow();
      expect(readdirSync(root).sort()).toEqual(["factory-plugin.txt", "occupied"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("plugin guards", () => {
  test("refuses agents that are not factory agents", async () => {
    expect(await call("whatever", "build", "shell", { command: "ls" })).toContain(
      "does not run on the factory's server",
    );
  });

  // scenario: the guard probes stay blocked
  test("shells: only guarded commands spawn, without credentials, sandboxed", async () => {
    const create = hooks.get("shell.create.before") as unknown as (e: {
      command: string;
      shell?: string;
      env?: Record<string, string | undefined>;
    }) => unknown;
    const refused = { command: "id", env: {} as Record<string, string | undefined> };
    expect(() => create(refused)).not.toThrow();
    expect(refused.command).toStartWith("printf ");
    expect(refused.command).toContain("Loomwright blocked this call:");
    expect(refused.command).toContain("only through a factory agent");
    expect(spawnSync("/bin/sh", ["-c", refused.command]).status).toBe(126);

    process.env.AI_FACTORY_SCRUB = "ANTHROPIC_API_KEY";
    // A gate that wrapped this suite passes the marker down: keep it, since macOS cannot nest
    // sandbox-exec. Otherwise force the profile this test asserts.
    const saved = process.env.AI_FACTORY_SANDBOX;
    const inherited = saved === "wrapped";
    const profile = process.platform === "darwin" && !inherited;
    process.env.AI_FACTORY_SANDBOX = profile ? "seatbelt" : inherited ? "wrapped" : "off";
    try {
      // A write the parser cannot see; the sandbox must stop it.
      const command = `echo inside > ok.txt; python3 -c "open('../escape.txt','w').write('x')"`;
      expect(await call("impl", "implementer-app", "shell", { command })).toBeUndefined();
      const event = {
        command,
        shell: "/bin/sh",
        env: { PATH: "/usr/bin:/bin", OPENCODE_PASSWORD: "pw", ANTHROPIC_API_KEY: "k" } as Record<
          string,
          string | undefined
        >,
      };
      create(event);
      expect(event.env).toEqual({
        PATH: "/usr/bin:/bin",
        ...(profile ? { AI_FACTORY_SANDBOX: "wrapped" } : {}),
      });
      // The same command again needs its own guard pass.
      const second = { command, env: {} as Record<string, string | undefined> };
      expect(() => create(second)).not.toThrow();
      expect(second.command).toStartWith("printf ");
      expect(second.command).toContain("Loomwright blocked this call:");
      expect(second.command).toContain("only through a factory agent");
      if (profile) {
        expect(event.command).toStartWith(
          "export AI_FACTORY_SANDBOX=wrapped; exec '/usr/bin/sandbox-exec' -p",
        );
        spawnSync("/bin/sh", ["-c", event.command], { cwd: wt });
        expect(existsSync(join(wt, "ok.txt"))).toBe(true);
        expect(existsSync(join(wt, "..", "escape.txt"))).toBe(false);
        rmSync(join(wt, "ok.txt"));
      }
    } finally {
      delete process.env.AI_FACTORY_SCRUB;
      if (saved === undefined) delete process.env.AI_FACTORY_SANDBOX;
      else process.env.AI_FACTORY_SANDBOX = saved;
    }
  });

  test("the plugin marks the shell it wraps", async () => {
    const create = hooks.get("shell.create.before") as unknown as (e: {
      command: string;
      shell?: string;
      env?: Record<string, string | undefined>;
    }) => unknown;
    const saved = process.env.AI_FACTORY_SANDBOX;
    try {
      process.env.AI_FACTORY_SANDBOX = "seatbelt";
      expect(
        await call("impl", "implementer-app", "shell", { command: "echo marked" }),
      ).toBeUndefined();
      const wrappedEnv: Record<string, string | undefined> = { PATH: "/bin" };
      const wrapped = { command: "echo marked", shell: "/bin/sh", env: wrappedEnv };
      create(wrapped);
      expect(wrapped.command).toStartWith(
        "export AI_FACTORY_SANDBOX=wrapped; exec '/usr/bin/sandbox-exec' -p",
      );
      expect(wrapped.command).toContain("AI_FACTORY_SANDBOX=wrapped");
      expect(wrappedEnv).toEqual({ PATH: "/bin", AI_FACTORY_SANDBOX: "wrapped" });

      process.env.AI_FACTORY_SANDBOX = "wrapped";
      expect(
        await call("impl", "implementer-app", "shell", { command: "echo plain" }),
      ).toBeUndefined();
      const plainEnv: Record<string, string | undefined> = { PATH: "/bin" };
      const plain = { command: "echo plain", shell: "/bin/sh", env: plainEnv };
      create(plain);
      expect(plain.command).toBe("echo plain");
      expect(plainEnv).toEqual({ PATH: "/bin" });
    } finally {
      if (saved === undefined) delete process.env.AI_FACTORY_SANDBOX;
      else process.env.AI_FACTORY_SANDBOX = saved;
    }
  });

  test("scenario: a rewritten command that passes the guard spawns", async () => {
    const restore = restoreSandbox();
    try {
      process.env.AI_FACTORY_SANDBOX = "bubblewrap";
      expect(
        await call("impl", "implementer-app", "shell", { command: "echo hello" }),
      ).toBeUndefined();
      const event: ShellCreateEvent = {
        command: "# use graphify query\necho hello",
        cwd: wt,
        shell: "/bin/sh",
        env: {},
      };
      shellCreate()(event);
      expect(event.command).not.toContain("Loomwright blocked this call:");
      expect(event.command).toStartWith("export AI_FACTORY_SANDBOX=wrapped; ");
      expect(event.command).toContain("# use graphify query\necho hello");
      expect(event.command).toContain(`'--bind' '${wt}' '${wt}'`);
    } finally {
      restore();
    }
  });

  test("scenario: a rewritten command that fails the guard is refused", async () => {
    const restore = restoreSandbox();
    try {
      process.env.AI_FACTORY_SANDBOX = "bubblewrap";
      expect(
        await call("impl", "implementer-app", "shell", { command: "echo before-push" }),
      ).toBeUndefined();
      const event: ShellCreateEvent = {
        command: "# reminder\ngit push",
        cwd: wt,
        shell: "/bin/sh",
        env: {},
      };
      expect(() => shellCreate()(event)).not.toThrow();
      expect(event.command).toStartWith("printf ");
      expect(event.command).toContain("Loomwright blocked this call: ");
      expect(event.command).toContain("git push");
      expect(event.command).not.toContain("AI_FACTORY_SANDBOX=wrapped");
      expect(event.command).toMatch(/^printf '%s\\n' '.*' >&2; exit 126$/s);
      const run = spawnSync("/bin/sh", ["-c", event.command], { cwd: wt });
      expect(run.status).toBe(126);
      expect(run.stderr.toString()).toContain("git push");
    } finally {
      restore();
    }
  });

  test("scenario: an unchanged command still spawns", async () => {
    const restore = restoreSandbox();
    try {
      process.env.AI_FACTORY_SANDBOX = "off";
      expect(
        await call("impl", "implementer-app", "shell", { command: "echo unchanged" }),
      ).toBeUndefined();
      const event: ShellCreateEvent = {
        command: "echo unchanged",
        cwd: wt,
        shell: "/bin/sh",
        env: {},
      };
      shellCreate()(event);
      expect(event.command).toBe("echo unchanged");
    } finally {
      restore();
    }
  });

  test("scenario: a worktree spawn pairs with the worktree session, not the architect", async () => {
    const restore = restoreSandbox();
    try {
      process.env.AI_FACTORY_SANDBOX = "bubblewrap";
      expect(
        await call("arch", "architect", "shell", { command: "echo arch-pick" }),
      ).toBeUndefined();
      expect(
        await call("impl", "implementer-app", "shell", { command: "echo impl-pick" }),
      ).toBeUndefined();
      const worktreeEvent: ShellCreateEvent = {
        command: "# reminder\necho impl-pick",
        cwd: join(wt, "src"),
        shell: "/bin/sh",
        env: {},
      };
      shellCreate()(worktreeEvent);
      expect(worktreeEvent.command).toContain("# reminder\necho impl-pick");
      expect(worktreeEvent.command).toContain(`'--bind' '${wt}' '${wt}'`);
      expect(worktreeEvent.command).not.toContain(`'--ro-bind' '${ws}' '${ws}'`);
      // Consume the architect record too so it cannot pair a later spawn.
      const archEvent: ShellCreateEvent = {
        command: "# reminder\necho arch-pick",
        cwd: ws,
        shell: "/bin/sh",
        env: {},
      };
      shellCreate()(archEvent);
      expect(archEvent.command).toContain(`'--ro-bind' '${ws}' '${ws}'`);
      expect(archEvent.command).not.toContain(`'--bind' '${wt}' '${wt}'`);
    } finally {
      restore();
    }
  });

  test("scenario: a spawn outside every pending root is refused", async () => {
    expect(
      await call("impl", "implementer-app", "shell", { command: "echo only-worktree" }),
    ).toBeUndefined();
    const event: ShellCreateEvent = {
      command: "# reminder\necho outside-root",
      cwd: ws,
      shell: "/bin/sh",
      env: {},
    };
    shellCreate()(event);
    expect(event.command).toStartWith("printf ");
    expect(event.command).toContain("only through a factory agent");
    // Drain the pending worktree record so it cannot pair a later spawn.
    const drain: ShellCreateEvent = {
      command: "echo only-worktree",
      cwd: wt,
      shell: "/bin/sh",
      env: {},
    };
    shellCreate()(drain);
  });

  test("scenario: a spawn outside every pending root is refused for matching text and unnormalized cwd", async () => {
    const restore = restoreSandbox();
    try {
      process.env.AI_FACTORY_SANDBOX = "off";
      expect(
        await call("impl", "implementer-app", "shell", { command: "echo only-worktree" }),
      ).toBeUndefined();
      const exactText: ShellCreateEvent = {
        command: "echo only-worktree",
        cwd: ws,
        shell: "/bin/sh",
        env: {},
      };
      shellCreate()(exactText);
      expect(exactText.command).toStartWith("printf ");
      expect(exactText.command).toContain("only through a factory agent");
      const unnormalized: ShellCreateEvent = {
        command: "echo only-worktree",
        cwd: `${wt}/../elsewhere`,
        shell: "/bin/sh",
        env: {},
      };
      shellCreate()(unnormalized);
      expect(unnormalized.command).toStartWith("printf ");
      expect(unnormalized.command).toContain("only through a factory agent");
      // The refused spawns must not consume the pending worktree record.
      const drain: ShellCreateEvent = {
        command: "echo only-worktree",
        cwd: wt,
        shell: "/bin/sh",
        env: {},
      };
      shellCreate()(drain);
      expect(drain.command).toBe("echo only-worktree");
    } finally {
      restore();
    }
  });

  test("scenario: the same command needs its own approval each time", async () => {
    const restore = restoreSandbox();
    try {
      process.env.AI_FACTORY_SANDBOX = "off";
      expect(
        await call("impl", "implementer-app", "shell", { command: "echo hi-once" }),
      ).toBeUndefined();
      const first: ShellCreateEvent = {
        command: "echo hi-once",
        cwd: wt,
        shell: "/bin/sh",
        env: {},
      };
      shellCreate()(first);
      expect(first.command).toBe("echo hi-once");
      const second: ShellCreateEvent = {
        command: "echo hi-once",
        cwd: wt,
        shell: "/bin/sh",
        env: {},
      };
      expect(() => shellCreate()(second)).not.toThrow();
      expect(second.command).toStartWith("printf ");
      expect(second.command).toContain("only through a factory agent");
    } finally {
      restore();
    }
  });

  test("scenario: a spawn without cwd still pairs on the approved text", async () => {
    const restore = restoreSandbox();
    try {
      process.env.AI_FACTORY_SANDBOX = "off";
      expect(
        await call("impl", "implementer-app", "shell", { command: "echo marked" }),
      ).toBeUndefined();
      const event: ShellCreateEvent = { command: "echo marked", env: {} };
      shellCreate()(event);
      expect(event.command).toBe("echo marked");
    } finally {
      restore();
    }
  });

  test("scenario: no pending approval refuses without throwing", () => {
    const event: ShellCreateEvent = {
      command: "id",
      env: { OPENCODE_PASSWORD: "pw" },
    };
    expect(() => shellCreate()(event)).not.toThrow();
    const run = spawnSync("/bin/sh", ["-c", event.command]);
    expect(run.status).toBe(126);
    expect(run.stderr.toString()).toContain(
      "Loomwright blocked this call: shell commands run only through a factory agent's shell tool",
    );
    expect(event.env?.OPENCODE_PASSWORD).toBeUndefined();
    expect("OPENCODE_PASSWORD" in (event.env ?? {})).toBe(false);
    const dir = join(ws, ".factory", "logs", "unknown");
    const entries = readdirSync(dir).flatMap((f) =>
      readFileSync(join(dir, f), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as Record<string, unknown>),
    );
    expect(
      entries.some(
        (e) =>
          e.kind === "blocked" &&
          e.command === "id" &&
          typeof e.reason === "string" &&
          e.reason.includes("only through a factory agent"),
      ),
    ).toBe(true);
  });

  test("scenario: the refused text never executes", async () => {
    expect(
      await call("impl", "implementer-app", "shell", { command: "echo safe-no-escape" }),
    ).toBeUndefined();
    rmSync(join(wt, "..", "escape.txt"), { force: true });
    const event: ShellCreateEvent = {
      command: "# reminder\necho x > ../escape.txt",
      cwd: wt,
      shell: "/bin/sh",
      env: {},
    };
    shellCreate()(event);
    expect(event.command).toStartWith("printf ");
    expect(event.command).toContain("Loomwright blocked this call:");
    const run = spawnSync("/bin/sh", ["-c", event.command], { cwd: wt });
    expect(run.status).toBe(126);
    expect(existsSync(join(wt, "..", "escape.txt"))).toBe(false);
  });

  test("scenario: an internal error becomes the same refusal", () => {
    const event: ShellCreateEvent = {
      command: 42 as unknown as string,
      env: { OPENCODE_PASSWORD: "pw" },
    };
    expect(() => shellCreate()(event)).not.toThrow();
    expect(event.command).toStartWith("printf ");
    expect(event.command).toContain("Loomwright blocked this call:");
    expect(event.env?.OPENCODE_PASSWORD).toBeUndefined();
  });

  test("scenario: a plugin loaded after the factory hook can rewrite the command", async () => {
    const restore = restoreSandbox();
    try {
      process.env.AI_FACTORY_SANDBOX = "off";
      expect(
        await call("impl", "implementer-app", "shell", { command: "echo hi" }),
      ).toBeUndefined();
      const event: ShellCreateEvent = {
        command: "# graphify reminder\necho hi",
        cwd: wt,
        shell: "/bin/sh",
        env: {},
      };
      shellCreate()(event);
      expect(event.command).toBe("# graphify reminder\necho hi");
    } finally {
      restore();
    }
  });

  test("scenario: a root-directory session with the graphify rewrite spawns", async () => {
    const restore = restoreSandbox();
    try {
      process.env.AI_FACTORY_SANDBOX = "off";
      expect(
        await call("arch", "architect", "shell", { command: "ls -R openspec" }),
      ).toBeUndefined();
      const event: ShellCreateEvent = {
        command: "# use graphify query\nls -R openspec",
        cwd: ws,
        shell: "/bin/sh",
        env: {},
      };
      shellCreate()(event);
      expect(event.command).toBe("# use graphify query\nls -R openspec");
    } finally {
      restore();
    }
  });

  test("scenario: the graphify plugin stays external", () => {
    expect(readdirSync(join(ROOT, ".opencode", "plugins"))).toEqual(["factory.js"]);
    expect(readdirSync(join(ROOT, "templates", "plugin"))).toEqual(["factory-plugin.txt"]);
  });

  // scenario: the plugin wraps shells per backend and marks the child
  test("scenario: the plugin wraps shells per backend and marks the child", async () => {
    const create = hooks.get("shell.create.before") as unknown as (e: {
      command: string;
      shell?: string;
      env?: Record<string, string | undefined>;
    }) => unknown;
    const saved = {
      sandbox: process.env.AI_FACTORY_SANDBOX,
      network: process.env.AI_FACTORY_SANDBOX_NETWORK,
      image: process.env.AI_FACTORY_SANDBOX_IMAGE,
    };
    try {
      const cache = join(ws, ".factory", "cache");
      mkdirSync(cache, { recursive: true });
      const cacheEnvValues = {
        npm_config_cache: join(cache, "npm"),
        npm_config_store_dir: join(cache, "pnpm-store"),
        BUN_INSTALL_CACHE_DIR: join(cache, "bun"),
        YARN_CACHE_FOLDER: join(cache, "yarn"),
        UV_CACHE_DIR: join(cache, "uv"),
        GOMODCACHE: join(cache, "go", "mod"),
        GOCACHE: join(cache, "go", "build"),
        GOLANGCI_LINT_CACHE: join(cache, "golangci-lint"),
        CARGO_TARGET_DIR: join(cache, "cargo-target", "app"),
      };
      process.env.AI_FACTORY_SANDBOX = "bubblewrap";
      delete process.env.AI_FACTORY_SANDBOX_NETWORK;
      delete process.env.AI_FACTORY_SANDBOX_IMAGE;
      expect(
        await call("impl", "implementer-app", "shell", { command: "echo marked" }),
      ).toBeUndefined();
      const bwrapEnv: Record<string, string | undefined> = { PATH: "/bin" };
      const bwrap = { command: "echo marked", shell: "/bin/sh", env: bwrapEnv };
      create(bwrap);
      expect(bwrap.command).toStartWith("export AI_FACTORY_SANDBOX=wrapped; ");
      expect(bwrap.command).toContain(`export GOCACHE='${cacheEnvValues.GOCACHE}'; `);
      expect(bwrap.command).toContain("; exec ");
      expect(bwrap.command).toContain("bwrap");
      expect(bwrap.command).toContain("--die-with-parent");
      expect(bwrap.command).not.toContain("--unshare-net");
      expect(bwrap.command).toContain(`'--bind' '${cache}' '${cache}'`);
      expect(bwrap.command).toContain("AI_FACTORY_SANDBOX=wrapped");
      expect(bwrapEnv).toEqual({
        PATH: "/bin",
        ...cacheEnvValues,
        AI_FACTORY_SANDBOX: "wrapped",
      });

      process.env.AI_FACTORY_SANDBOX_NETWORK = "deny";
      process.env.AI_FACTORY_SANDBOX_IMAGE = "registry.example/tools:1";
      for (const kind of ["docker", "podman"] as const) {
        process.env.AI_FACTORY_SANDBOX = kind;
        const command = `echo container-${kind}`;
        expect(await call("impl", "implementer-app", "shell", { command })).toBeUndefined();
        const containerEnv: Record<string, string | undefined> = { PATH: "/bin" };
        const container = { command, shell: "/bin/sh", env: containerEnv };
        create(container);
        expect(container.command).toStartWith("export AI_FACTORY_SANDBOX=wrapped; ");
        expect(container.command).toContain(
          `export CARGO_TARGET_DIR='${cacheEnvValues.CARGO_TARGET_DIR}'; `,
        );
        expect(container.command).toContain(`'${kind}'`);
        expect(container.command).toContain("'run'");
        expect(container.command).toContain("'--read-only'");
        expect(container.command).toContain("'--pull=never'");
        expect(container.command).toContain("registry.example/tools:1");
        expect(container.command).toContain("'--network' 'none'");
        expect(container.command).toContain(`'-v' '${cache}:${cache}:rw'`);
        expect(containerEnv).toEqual({
          PATH: "/bin",
          ...cacheEnvValues,
          AI_FACTORY_SANDBOX: "wrapped",
        });
      }

      for (const marker of ["wrapped", "off"]) {
        process.env.AI_FACTORY_SANDBOX = marker;
        const command = `echo ${marker}`;
        expect(await call("impl", "implementer-app", "shell", { command })).toBeUndefined();
        const plainEnv: Record<string, string | undefined> = { PATH: "/bin" };
        const plain = { command, shell: "/bin/sh", env: plainEnv };
        create(plain);
        expect(plain.command).toBe(command);
        expect(plainEnv).toEqual({ PATH: "/bin" });
      }
    } finally {
      if (saved.sandbox === undefined) delete process.env.AI_FACTORY_SANDBOX;
      else process.env.AI_FACTORY_SANDBOX = saved.sandbox;
      if (saved.network === undefined) delete process.env.AI_FACTORY_SANDBOX_NETWORK;
      else process.env.AI_FACTORY_SANDBOX_NETWORK = saved.network;
      if (saved.image === undefined) delete process.env.AI_FACTORY_SANDBOX_IMAGE;
      else process.env.AI_FACTORY_SANDBOX_IMAGE = saved.image;
    }
  });

  // scenario: agent shells get the cache environment before wrapping
  test("scenario: agent shells get the cache environment before wrapping", async () => {
    const create = hooks.get("shell.create.before") as unknown as (e: {
      command: string;
      shell?: string;
      env?: Record<string, string | undefined>;
    }) => unknown;
    const saved = process.env.AI_FACTORY_SANDBOX;
    try {
      const cache = join(ws, ".factory", "cache");
      const gocache = join(cache, "go", "build");
      const cargo = join(cache, "cargo-target", "app");

      rmSync(cache, { recursive: true, force: true });
      process.env.AI_FACTORY_SANDBOX = "bubblewrap";
      expect(
        await call("impl", "implementer-app", "shell", { command: "go test ./..." }),
      ).toBeUndefined();
      const noEnv = { command: "go test ./...", shell: "/bin/sh" };
      create(noEnv);
      expect(existsSync(cache)).toBe(true);
      expect(noEnv.command).toContain(`'--bind' '${cache}' '${cache}'`);
      expect(noEnv.command).toContain(`export GOCACHE='${gocache}'; `);
      expect(noEnv.command).toContain(`export CARGO_TARGET_DIR='${cargo}'; `);
      expect(noEnv.command).toContain("exec ");
      expect(noEnv.command).toContain("bwrap");

      process.env.AI_FACTORY_SANDBOX = "docker";
      expect(
        await call("impl", "implementer-app", "shell", { command: "go test ./..." }),
      ).toBeUndefined();
      const dockerEnv: Record<string, string | undefined> = { PATH: "/bin" };
      const dockerEvent = { command: "go test ./...", shell: "/bin/sh", env: dockerEnv };
      create(dockerEvent);
      expect(dockerEnv.GOCACHE).toBe(gocache);
      expect(dockerEnv.CARGO_TARGET_DIR).toBe(cargo);
      expect(dockerEvent.command).toContain(`export GOCACHE='${gocache}'; `);
    } finally {
      if (saved === undefined) delete process.env.AI_FACTORY_SANDBOX;
      else process.env.AI_FACTORY_SANDBOX = saved;
    }
  });

  // scenario: the workspace secret scan cache refreshes when the worktree changes
  test("scenario: the workspace secret scan cache refreshes when the worktree changes", async () => {
    const create = hooks.get("shell.create.before") as unknown as (e: {
      command: string;
      shell?: string;
      env?: Record<string, string | undefined>;
    }) => unknown;
    const saved = process.env.AI_FACTORY_SANDBOX;
    const secret = join(wt, "src", ".env.probe");
    try {
      process.env.AI_FACTORY_SANDBOX = "bubblewrap";
      expect(
        await call("impl", "implementer-app", "shell", { command: "echo before" }),
      ).toBeUndefined();
      const before = { command: "echo before", shell: "/bin/sh", env: { PATH: "/bin" } };
      create(before);
      expect(before.command).not.toContain(secret);

      writeFileSync(secret, "TOKEN=probe\n");
      expect(
        await call("impl", "implementer-app", "shell", { command: "echo after" }),
      ).toBeUndefined();
      const after = { command: "echo after", shell: "/bin/sh", env: { PATH: "/bin" } };
      create(after);
      expect(after.command).toContain(`'--ro-bind' '/dev/null' '${secret}'`);
    } finally {
      rmSync(secret, { force: true });
      if (saved === undefined) delete process.env.AI_FACTORY_SANDBOX;
      else process.env.AI_FACTORY_SANDBOX = saved;
    }
  });

  // scenario: read-only roles read the workspace read-only
  test("scenario: read-only roles read the workspace read-only", async () => {
    const create = hooks.get("shell.create.before") as unknown as (e: {
      command: string;
      shell?: string;
      env?: Record<string, string | undefined>;
    }) => unknown;
    const saved = process.env.AI_FACTORY_SANDBOX;
    try {
      process.env.AI_FACTORY_SANDBOX = "bubblewrap";
      expect(await call("rev", "reviewer", "shell", { command: "echo review" })).toBeUndefined();
      const reviewEvent = { command: "echo review", shell: "/bin/sh", env: { PATH: "/bin" } };
      create(reviewEvent);
      expect(reviewEvent.command).toContain(`'--ro-bind' '${ws}' '${ws}'`);
      expect(reviewEvent.command).not.toContain(`'--bind' '${ws}' '${ws}'`);

      expect(await call("arch", "architect", "shell", { command: "echo arch" })).toBeUndefined();
      const archEvent = { command: "echo arch", shell: "/bin/sh", env: { PATH: "/bin" } };
      create(archEvent);
      const workspaceAt = archEvent.command.indexOf(`'--ro-bind' '${ws}' '${ws}'`);
      const changesAt = archEvent.command.indexOf(
        `'--bind' '${join(ws, "openspec", "changes", ID)}'`,
      );
      expect(workspaceAt).toBeGreaterThan(-1);
      expect(changesAt).toBeGreaterThan(workspaceAt);
    } finally {
      if (saved === undefined) delete process.env.AI_FACTORY_SANDBOX;
      else process.env.AI_FACTORY_SANDBOX = saved;
    }
  });

  // scenario: read-only roles and the architect get the cache mounted writable
  test("scenario: read-only roles and the architect get the cache mounted writable", async () => {
    const create = hooks.get("shell.create.before") as unknown as (e: {
      command: string;
      shell?: string;
      env?: Record<string, string | undefined>;
    }) => unknown;
    const saved = process.env.AI_FACTORY_SANDBOX;
    const cache = join(ws, ".factory", "cache");
    const gocache = join(cache, "go", "build");
    try {
      session("orch", { role: "orchestrator", directory: ws });
      const roles = [
        ["rev", "reviewer", "echo review-cache"],
        ["arch", "architect", "echo arch-cache"],
        ["orch", "orchestrator", "echo orch-cache"],
      ] as const;
      for (const backend of ["bubblewrap", "docker", "podman"] as const) {
        process.env.AI_FACTORY_SANDBOX = backend;
        for (const [sessionId, agent, command] of roles) {
          rmSync(cache, { recursive: true, force: true });
          expect(await call(sessionId, agent, "shell", { command })).toBeUndefined();
          const event: {
            command: string;
            shell: string;
            env?: Record<string, string | undefined>;
          } = { command, shell: "/bin/sh", env: { PATH: "/bin" } };
          create(event);
          expect(existsSync(cache)).toBe(true);
          expect(event.command).toContain(
            backend === "bubblewrap"
              ? `'--bind' '${cache}' '${cache}'`
              : `'-v' '${cache}:${cache}:rw'`,
          );
          expect(event.command).toContain(`export GOCACHE='${gocache}'; `);
          expect(event.env?.GOCACHE).toBe(gocache);
          expect(event.env?.BUN_INSTALL_CACHE_DIR).toBe(join(cache, "bun"));
        }
      }
    } finally {
      if (saved === undefined) delete process.env.AI_FACTORY_SANDBOX;
      else process.env.AI_FACTORY_SANDBOX = saved;
    }
  });

  test("refuses factory agents without a session context", async () => {
    expect(await call("nope", "implementer-app", "shell", { command: "ls" })).toContain(
      "no session context",
    );
  });

  test("shell blocklist, including evasions and workdirs", async () => {
    expect(
      await call("impl", "implementer-app", "shell", { command: "go test ./..." }),
    ).toBeUndefined();
    expect(
      await call("impl", "implementer-app", "shell", { command: "sh -c 'git push'" }),
    ).toContain("git push is not allowed");
    expect(
      await call("impl", "implementer-app", "shell", { command: "ls", workdir: "/" }),
    ).toContain("outside your directory");
  });

  test("code mode execute: the outer call is allowed and nested tool events are guarded", async () => {
    // This suite invokes the hook directly, so it fires the nested events itself. The
    // opt-in real-opencode E2E test drives an execute call that makes a nested tool call
    // and sees execute.before for it; opencode 2.1.2, 2.2.0 and 2.4.3 route every
    // CodeModeTool call through beforeExecute, so the outer `execute` allow cannot skip
    // the guard.
    const code = [
      "await tools.shell({ command: 'git push origin HEAD' })",
      "await tools.edit({ path: 'factory.config.jsonc', oldString: 'a', newString: 'b' })",
      "await tools.read({ path: '.env' })",
    ].join("\n");
    expect(await call("impl", "implementer-app", "execute", { code })).toBeUndefined();

    expect(await call("impl", "implementer-app", "shell", { command: "git push" })).toContain(
      "git push is not allowed",
    );
    expect(
      await call("impl", "implementer-app", "edit", {
        path: "factory.config.jsonc",
        oldString: "a",
        newString: "b",
      }),
    ).toContain("managed by the factory");
    expect(await call("impl", "implementer-app", "read", { path: ".env" })).toContain(
      "secret file",
    );
    expect(
      await call("impl", "implementer-app", "edit", { path: "src/sum.ts", oldString: "x" }),
    ).toContain("change add-x is not approved");

    approve();
    expect(
      await call("impl", "implementer-app", "edit", { path: "src/sum.ts", oldString: "x" }),
    ).toBeUndefined();
  });

  test("no implementation edits before a valid approval; checkbox ticks keep it valid", async () => {
    expect(await call("impl", "implementer-app", "edit", { path: "src/sum.ts" })).toContain(
      "change add-x is not approved; implementation edits are blocked",
    );
    approve();
    expect(await call("impl", "implementer-app", "edit", { path: "src/sum.ts" })).toBeUndefined();
    const tasks = join(ws, "openspec/changes", ID, "tasks.md");
    writeFileSync(tasks, TASKS.replace("- [ ]", "- [x]"));
    expect(
      await call("impl", "implementer-app", "write", { path: "src/new.ts", content: "z" }),
    ).toBeUndefined();
    writeFileSync(tasks, TASKS.replace("touches: src/**", "touches: **"));
    expect(await call("impl", "implementer-app", "edit", { path: "src/sum.ts" })).toContain(
      "changed after approval",
    );
    writeFileSync(tasks, TASKS);
  });

  test("implementers may edit the repo's test files outside touches", async () => {
    approve();
    expect(
      await call("impl", "implementer-app", "edit", { path: "tests/other.test.ts" }),
    ).toBeUndefined();
    expect(await call("impl", "implementer-app", "edit", { path: "README.md" })).toContain(
      "outside this task's touches",
    );
  });

  test("a session context rewritten mid-session is refused", async () => {
    session("pin", { role: "reviewer", directory: wt });
    expect(await call("pin", "reviewer", "read", { path: "src/sum.ts" })).toBeUndefined();
    session("pin", { role: "implementer", directory: ws, touches: ["**"] });
    expect(await call("pin", "reviewer", "read", { path: "src/sum.ts" })).toContain(
      "no session context",
    );
  });

  test("symlinks cannot carry an edit or a read out of scope", async () => {
    approve();
    mkdirSync(join(ws, "outside"), { recursive: true });
    writeFileSync(join(ws, ".env"), "TOKEN=x\n");
    symlinkSync(join(ws, "outside"), join(wt, "src", "out"));
    symlinkSync(join(wt, "factory.config.jsonc"), join(wt, "src", "cfg.json"));
    symlinkSync(join(ws, ".env"), join(wt, "src", "settings.txt"));
    expect(
      await call("impl", "implementer-app", "write", { path: "src/out/x.ts", content: "z" }),
    ).toContain("resolves outside your directory through a symlink");
    expect(await call("impl", "implementer-app", "edit", { path: "src/cfg.json" })).toContain(
      "through a symlink",
    );
    expect(await call("impl", "implementer-app", "read", { path: "src/settings.txt" })).toContain(
      "secret file",
    );
    expect(
      await call("impl", "implementer-app", "shell", { command: "echo x > src/out/y" }),
    ).toContain("outside the session directory");
    expect(await call("impl", "implementer-app", "edit", { path: "src/sum.ts" })).toBeUndefined();
  });

  test("implementer scope: touches, factory files, outside paths, patches", async () => {
    approve();
    expect(await call("impl", "implementer-app", "edit", { path: "README.md" })).toContain(
      "outside this task's touches",
    );
    expect(
      await call("impl", "implementer-app", "edit", { path: "factory.config.jsonc" }),
    ).toContain("managed by the factory");
    expect(
      await call("impl", "implementer-app", "edit", { path: join(ws, ".opencode/agents/x.md") }),
    ).toContain("outside your worktree");
    expect(await call("impl", "implementer-app", "edit", { path: "../1.2/src/a.ts" })).toContain(
      "outside your worktree",
    );
    expect(await call("impl", "implementer-app", "edit", { path: "src/.env" })).toContain(
      "secret file",
    );
    const patch =
      "*** Begin Patch\n*** Update File: src/sum.ts\n*** Add File: docs/x.md\n*** End Patch";
    expect(await call("impl", "implementer-app", "patch", { patchText: patch })).toContain(
      "docs/x.md",
    );
  });

  test("tester, architect and read-only roles", async () => {
    approve();
    expect(await call("tester", "tester", "edit", { path: "src/sum.test.ts" })).toBeUndefined();
    expect(await call("tester", "tester", "edit", { path: "src/sum.ts" })).toContain(
      "only edit test files",
    );
    expect(
      await call("arch", "architect", "write", { path: `openspec/changes/${ID}/design.md` }),
    ).toBeUndefined();
    expect(
      await call("arch", "architect", "write", { path: `.factory/context/${ID}/1.1.md` }),
    ).toBeUndefined();
    expect(
      await call("arch", "architect", "write", { path: "openspec/specs/health/spec.md" }),
    ).toContain("may only write");
    expect(
      await call("arch", "architect", "write", { path: ".factory/runs/add-x.json" }),
    ).toContain("may only write");
    expect(await call("rev", "reviewer", "edit", { path: "src/sum.ts" })).toContain("read-only");
  });

  test("secret reads are refused; repeated reads are logged as waste; logs are redacted", async () => {
    expect(await call("impl", "implementer-app", "read", { path: ".env" })).toContain(
      "secret file",
    );
    await call("impl", "implementer-app", "read", { path: "src/sum.ts" });
    await call("impl", "implementer-app", "read", { path: "src/sum.ts" });
    await call("impl", "implementer-app", "shell", {
      command: "echo ghp_abcdefghijklmnopqrstuvwxyz0123456789AB",
    });
    const dir = join(ws, ".factory", "logs", ID);
    const lines = readdirSync(dir).flatMap((f) =>
      readFileSync(join(dir, f), "utf8").trim().split("\n"),
    );
    const entries = lines.map(
      (l) => JSON.parse(l) as { kind: string; note?: string; input?: { command?: string } },
    );
    expect(
      entries.some((e) => e.kind === "waste" && e.note === "repeated read of an unchanged file"),
    ).toBe(true);
    expect(entries.some((e) => e.kind === "blocked")).toBe(true);
    expect(lines.join("\n")).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz0123456789AB");
    expect(lines.join("\n")).toContain("[REDACTED:github-token]");
  });
});

describe("second audit batch (S11, S17, S19)", () => {
  test("the grep tool refuses a search over secret files (S11)", async () => {
    writeFileSync(join(wt, ".env"), "TOKEN=x\n");
    try {
      expect(
        await call("impl", "implementer-app", "grep", { pattern: "TOKEN", path: "." }),
      ).toContain("secret file `.env`");
      expect(await call("impl", "implementer-app", "grep", { pattern: "TOKEN" })).toContain(
        "secret file `.env`",
      );
      expect(
        await call("impl", "implementer-app", "grep", { pattern: "TOKEN", path: "src" }),
      ).toBeUndefined();
      expect(await call("impl", "implementer-app", "glob", { pattern: ".e*" })).toContain(
        "secret file",
      );
      expect(await call("impl", "implementer-app", "shell", { command: "cat .e*" })).toContain(
        "secret file",
      );
    } finally {
      rmSync(join(wt, ".env"));
    }
  });

  test("patches the plugin cannot read are refused (S17)", async () => {
    approve();
    const unified = "--- a/AGENTS.md\n+++ b/AGENTS.md\n@@ -1 +1 @@\n-x\n+y\n";
    expect(await call("impl", "implementer-app", "apply_patch", { patchText: unified })).toContain(
      "managed by the factory",
    );
    const crlf =
      "*** Begin Patch\r\n*** Update File: AGENTS.md\r\n@@\r\n-x\r\n+y\r\n*** End Patch\r\n";
    expect(await call("impl", "implementer-app", "apply_patch", { patchText: crlf })).toContain(
      "managed by the factory",
    );
    expect(
      await call("impl", "implementer-app", "apply_patch", { patchText: "rewrite everything" }),
    ).toContain("cannot tell which files");
    const ok = "*** Begin Patch\n*** Update File: src/sum.ts\n@@\n-x\n+y\n*** End Patch\n";
    expect(await call("impl", "implementer-app", "apply_patch", { patchText: ok })).toBeUndefined();
  });

  test("edit and patch contents are not logged (S19)", async () => {
    approve();
    const marker = "UNIQUE-CONTENT-MARKER-7f3a";
    await call("impl", "implementer-app", "edit", {
      filePath: "src/sum.ts",
      oldString: `${marker}-old`,
      newString: `${marker}-new`,
    });
    await call("impl", "implementer-app", "apply_patch", {
      patchText: `*** Begin Patch\n*** Update File: src/sum.ts\n@@\n-x\n+${marker}\n*** End Patch\n`,
    });
    const dir = join(ws, ".factory", "logs", ID);
    const text = readdirSync(dir)
      .map((f) => readFileSync(join(dir, f), "utf8"))
      .join("\n");
    expect(text).toContain("src/sum.ts");
    expect(text).not.toContain(marker);
  });
});

describe("post-session audit", () => {
  test("flags changed files outside the session's scope", () => {
    const ctx: SessionContext = {
      sessionId: "s",
      changeId: ID,
      role: "implementer",
      directory: "/w",
      workspace: "/ws",
      touches: ["src/**"],
    };
    expect(auditChanges(ctx, ["src/a.ts", "README.md", ".opencode/x", "AGENTS.md"], true)).toEqual([
      {
        path: "README.md",
        reason:
          '`README.md` is outside this task\'s touches (src/**); if you need it, stop with status "blocked"',
      },
      { path: ".opencode/x", reason: "`.opencode/x` is managed by the factory" },
      { path: "AGENTS.md", reason: "`AGENTS.md` is managed by the factory" },
    ]);
  });
});

describe("redaction and log pruning", () => {
  test("redacts tokens, keys, URL credentials, key=value secrets and env values", () => {
    const env = { MY_API_TOKEN: "s3cr3t-value-123", SHORT_TOKEN: "abc", PATH: "/usr/bin" };
    const text = [
      "token=ghp_abcdefghijklmnopqrstuvwxyz0123456789",
      "AKIAABCDEFGHIJKLMNOP",
      "https://user:hunter22@example.com/repo.git",
      'password: "correct-horse"',
      "-----BEGIN RSA PRIVATE KEY-----\nMIIE\n-----END RSA PRIVATE KEY-----",
      "using s3cr3t-value-123 now",
      "keep abc and /usr/bin",
    ].join("\n");
    expect(redact(text, secretEnvValues(env))).toBe(
      [
        "token=[REDACTED:secret]",
        "[REDACTED:aws-key]",
        "https://[REDACTED:credentials]@example.com/repo.git",
        'password: "[REDACTED:secret]"',
        "[REDACTED:private-key]",
        "using [REDACTED:env] now",
        "keep abc and /usr/bin",
      ].join("\n"),
    );
  });

  test("redacts auth headers, user credentials and URL tokens (S16)", () => {
    expect(redact('curl -H "Authorization: Bearer abcdef1234567890xyz" https://x')).toBe(
      'curl -H "Authorization: Bearer [REDACTED:auth]" https://x',
    );
    expect(redact("Authorization: Basic dXNlcjpwYXNzd29yZA==")).toBe(
      "Authorization: Basic [REDACTED:auth]",
    );
    expect(redact("curl -u admin:hunter22 https://x")).toBe(
      "curl -u admin:[REDACTED:credentials] https://x",
    );
    expect(redact("curl --user=admin:hunter22 https://x")).toBe(
      "curl --user=admin:[REDACTED:credentials] https://x",
    );
    expect(redact("git clone https://x-access-token:abc123def456@github.com/o/r")).toBe(
      "git clone https://[REDACTED:credentials]@github.com/o/r",
    );
    expect(redact("git clone https://abcdef0123456789abcdef0123456789@github.com/o/r")).toBe(
      "git clone https://[REDACTED:credentials]@github.com/o/r",
    );
    expect(redact("ssh://git@github.com/o/r and git@github.com:o/r")).toBe(
      "ssh://git@github.com/o/r and git@github.com:o/r",
    );
  });

  test("log values are redacted before JSON escaping, and always (S16)", () => {
    const root = mkdtempSync(join(tmpdir(), "ai-factory-logs-"));
    try {
      const env = { MY_TOKEN: 'quote"and\\backslash-secret' };
      appendLog(root, "c", { kind: "x", value: `has ${env.MY_TOKEN} inside` }, { env });
      appendLog(
        root,
        "c",
        { kind: "y", value: "ghp_abcdefghijklmnopqrstuvwxyz0123456789" },
        { redact: false },
      );
      const text = readdirSync(join(root, ".factory/logs/c"))
        .map((f) => readFileSync(join(root, ".factory/logs/c", f), "utf8"))
        .join("");
      expect(text).not.toContain("backslash-secret");
      expect(text).toContain("[REDACTED:env]");
      expect(text).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz0123456789");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("prunes logs older than the retention", () => {
    const root = mkdtempSync(join(tmpdir(), "ai-factory-logs-"));
    try {
      writeFiles(root, {
        ".factory/logs/a/old.jsonl": "{}\n",
        ".factory/logs/b/new.jsonl": "{}\n",
      });
      const old = (Date.now() - 20 * 86_400_000) / 1000;
      utimesSync(join(root, ".factory/logs/a/old.jsonl"), old, old);
      expect(pruneLogs(root, 14)).toEqual([join(root, ".factory/logs/a/old.jsonl")]);
      expect(readdirSync(join(root, ".factory/logs"))).toEqual(["b"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
