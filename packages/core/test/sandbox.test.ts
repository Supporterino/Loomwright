import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { realPathOf } from "../src/policy/realpath.ts";
import {
  checkoutPolicy,
  effectiveNetwork,
  envPassthroughNames,
  gitCommonDir,
  gitWritableDirs,
  macosBackend,
  protectedInWorktree,
  SANDBOX_ENV_PASSTHROUGH,
  SANDBOX_EXEC,
  SANDBOX_HOME_READ_DENY,
  type SandboxPolicy,
  sandboxArgv,
  sandboxCommand,
  sandboxEnabled,
  sandboxReadDenied,
  seatbeltProfile,
  selectSandboxBackend,
} from "../src/policy/sandbox.ts";
import { bubblewrapArgv } from "../src/policy/sandbox-bubblewrap.ts";
import { ContainerPolicyError, containerBackend } from "../src/policy/sandbox-container.ts";
import { createSecretScanCache, type SecretScanHost } from "../src/policy/sandbox-mask.ts";

describe("sandboxEnabled", () => {
  test("macOS auto needs sandbox-exec and Linux auto needs bwrap", () => {
    expect(sandboxEnabled("auto", "darwin", () => true, {})).toBe(true);
    expect(sandboxEnabled("off", "darwin", () => true, {})).toBe(false);
    expect(sandboxEnabled("auto", "darwin", () => false, {})).toBe(false);
    expect(sandboxEnabled("auto", "linux", () => true, {})).toBe(true);
    expect(sandboxEnabled("auto", "linux", () => false, {})).toBe(false);
    expect(sandboxEnabled("auto", "win32", () => true, {})).toBe(false);
  });

  test("scenario: the marker turns wrapping off", () => {
    expect(sandboxEnabled("auto", "darwin", () => true, {})).toBe(true);
    expect(sandboxEnabled("auto", "darwin", () => true, { AI_FACTORY_SANDBOX: "wrapped" })).toBe(
      false,
    );
    expect(sandboxEnabled("auto", "darwin", () => true, { AI_FACTORY_SANDBOX: "off" })).toBe(false);
    expect(sandboxEnabled("auto", "darwin", () => true, { AI_FACTORY_SANDBOX: "seatbelt" })).toBe(
      true,
    );
    expect(sandboxEnabled("auto", "linux", () => true, { AI_FACTORY_SANDBOX: "bubblewrap" })).toBe(
      true,
    );
    expect(sandboxEnabled("auto", "linux", () => true, { AI_FACTORY_SANDBOX: "wrapped" })).toBe(
      false,
    );
    expect(sandboxEnabled("auto", "linux", () => true, { AI_FACTORY_SANDBOX: "off" })).toBe(false);
  });

  test("scenario: auto selects bubblewrap on Linux only when available", () => {
    expect(sandboxEnabled("auto", "linux", (p) => p === "/usr/bin/bwrap", {})).toBe(true);
    expect(sandboxEnabled("auto", "linux", () => false, {})).toBe(false);
    expect(sandboxEnabled("off", "linux", () => true, {})).toBe(false);
    expect(sandboxEnabled("auto", "linux", () => true, { AI_FACTORY_SANDBOX: "wrapped" })).toBe(
      false,
    );
    expect(sandboxEnabled("auto", "linux", () => true, { AI_FACTORY_SANDBOX: "off" })).toBe(false);
  });

  test("the Seatbelt suite passes while itself under a profile", () => {
    const saved = process.env.AI_FACTORY_SANDBOX;
    process.env.AI_FACTORY_SANDBOX = "wrapped";
    try {
      expect(sandboxEnabled("auto")).toBe(false);
      // The suite's own skip condition: it spawns nothing while the gate has wrapped it.
      expect(process.platform === "darwin" && sandboxEnabled("auto")).toBe(false);
    } finally {
      if (saved === undefined) delete process.env.AI_FACTORY_SANDBOX;
      else process.env.AI_FACTORY_SANDBOX = saved;
    }
  });
});

function basePolicy(overrides: Partial<SandboxPolicy> = {}): SandboxPolicy {
  return {
    workspace: "/tmp/ai-factory-sbx-ws",
    writable: ["/tmp/ai-factory-sbx-ws/.factory/worktrees/c/app/1.1"],
    readOnly: ["/tmp/ai-factory-sbx-ws/.factory/worktrees/c/app/1.1/.git"],
    writableInside: ["/tmp/ai-factory-sbx-ws/.factory/cache"],
    readDenied: ["/tmp/ai-factory-sbx-home/.aws", "/tmp/ai-factory-sbx-home/.ssh"],
    home: "/tmp/ai-factory-sbx-home",
    network: "allow",
    envPassthrough: ["PATH", "TMPDIR"],
    ...overrides,
  };
}

describe("SandboxBackend and SandboxPolicy", () => {
  test("wrap is pure and describe names enforcement", () => {
    const policy = basePolicy();
    const before = structuredClone(policy);
    const command = ["/bin/sh", "-c", "true"];
    const wrapped = macosBackend.wrap(command, policy);
    expect(wrapped.slice(0, 3)).toEqual([SANDBOX_EXEC, "-p", seatbeltProfile(policy)]);
    expect(wrapped.slice(3)).toEqual(command);
    expect(policy).toEqual(before);
    expect(command).toEqual(["/bin/sh", "-c", "true"]);
    const described = macosBackend.describe(policy);
    expect(described.length).toBeGreaterThan(0);
    expect(described).toContain("macOS sandbox-exec");
    expect(described).toContain("credential");
    expect(described).toContain("security.network");
  });

  test("macOS wrapping still uses sandbox-exec", () => {
    const policy = basePolicy();
    const command = ["/bin/sh", "-c", "true"];
    const wrapped = macosBackend.wrap(command, policy);
    expect(macosBackend.id).toBe("macos");
    expect(wrapped.slice(0, 3)).toEqual([SANDBOX_EXEC, "-p", seatbeltProfile(policy)]);
    expect(wrapped.slice(3)).toEqual(command);
    expect(sandboxCommand(seatbeltProfile(policy), "/bin/sh", "true")).toContain(
      `exec '${SANDBOX_EXEC}' -p `,
    );
  });

  test("the default profile keeps every rule", () => {
    const policy = basePolicy();
    const profile = seatbeltProfile({ ...policy, denySecretReads: true });
    expect(profile).toContain("(deny file-write* (subpath");
    expect(profile).toContain('.zshrc")');
    expect(profile).toContain('.ssh")');
    expect(profile).toContain('/usr/local/bin")');
    expect(profile).toContain('.aws")');
    expect(profile).toContain('(deny process-exec (regex #"/git-credential-[^/]*$"))');
    expect(profile).toContain('(deny network-outbound (remote tcp "*:22"))');
    expect(profile).toContain("(deny file-read-data");
    expect(profile).toContain("\\.env(\\.[^/]*)?");
    expect(profile).toContain("\\.env\\.(example|sample|template|dist|defaults)");
  });

  test("the shared HOME credential list protects every sandbox backend", () => {
    const home = "/tmp/ai-factory-sbx-home";
    const policy = basePolicy();
    const profile = seatbeltProfile(policy);
    const denied = sandboxReadDenied(policy.workspace, home, false);
    const docker = containerBackend("docker");
    for (const rel of SANDBOX_HOME_READ_DENY) {
      const path = join(home, rel);
      expect(profile).toContain(`(subpath "${realPathOf(path)}")`);
      expect(denied).toContain(path);
      expect(() => docker.wrap(["/bin/sh"], { ...policy, writable: [path] })).toThrow(
        ContainerPolicyError,
      );
    }
  });

  test("macOS ignores the network setting", () => {
    const policy = basePolicy();
    const allow = seatbeltProfile({ ...policy, network: "allow" });
    const deny = seatbeltProfile({ ...policy, network: "deny" });
    expect(deny).toBe(allow);
    expect(seatbeltProfile(policy)).toBe(allow);
  });

  test("scenario: architect writable folders are not masked by the read-only workspace", () => {
    const workspace = "/tmp/ai-factory-sbx-ws";
    const change = join(workspace, "openspec", "changes", "c");
    const context = join(workspace, ".factory", "context", "c");
    const locked = join(workspace, ".git");
    const ws = realPathOf(workspace);
    const policy = basePolicy({
      workspace,
      writable: [change, context],
      readOnly: [workspace, locked],
      writableInside: [],
    });
    const lines = seatbeltProfile(policy).split("\n");
    const allowAt = lines.findIndex((line) => line.startsWith("(allow file-write*"));
    expect(allowAt).toBeGreaterThan(-1);
    const afterAllow = lines.slice(allowAt + 1);
    expect(afterAllow).not.toContain(`(deny file-write* (subpath "${ws}"))`);
    expect(afterAllow).toContain(`(deny file-write* (subpath "${ws}/.git"))`);
  });
});

describe("policy builders", () => {
  test("scenario: a task worktree policy describes every boundary", () => {
    const base = mkdtempSync(join(tmpdir(), "loomwright-sandbox-policy-"));
    try {
      const workspace = join(base, "ws");
      const worktree = join(workspace, ".factory", "worktrees", "c", "app", "1.1");
      const gitDir = join(workspace, ".git", "worktrees", "1.1");
      const objects = join(workspace, ".git", "objects");
      const cache = join(workspace, ".factory", "cache");
      const home = join(base, "home");
      mkdirSync(worktree, { recursive: true });
      mkdirSync(gitDir, { recursive: true });
      mkdirSync(objects, { recursive: true });
      mkdirSync(join(workspace, ".factory", "opencode"), { recursive: true });
      writeFileSync(join(gitDir, "commondir"), "../..\n");
      writeFileSync(join(worktree, ".git"), `gitdir: ${gitDir}\n`);
      writeFileSync(join(workspace, ".env"), "ROOT=1\n");
      writeFileSync(join(worktree, ".env"), "TOKEN=x\n");
      writeFileSync(join(workspace, ".env.example"), "TOKEN=\n");
      writeFileSync(join(workspace, ".factory", "opencode", "opencode.db"), "credential\n");

      const policy = checkoutPolicy(workspace, worktree, [cache], home, {
        network: "deny",
        denySecretReads: true,
      });
      expect(policy.workspace).toBe(workspace);
      expect(policy.writable).toEqual([worktree]);
      expect(policy.readOnly).toEqual([...protectedInWorktree(worktree), join(workspace, ".git")]);
      expect(policy.writableInside).toEqual([gitDir, objects, cache]);
      expect(policy.home).toBe(home);
      expect(policy.network).toBe("deny");
      expect(policy.denySecretReads).toBe(true);
      expect(policy.readDenied).toContain(join(home, ".ssh"));
      expect(policy.readDenied).toContain(join(home, ".aws"));
      expect(policy.readDenied).toContain(join(workspace, ".env"));
      expect(policy.readDenied).toContain(join(worktree, ".env"));
      expect(policy.readDenied).toContain(join(workspace, ".factory", "opencode"));
      expect(policy.readDenied).not.toContain(join(workspace, ".env.example"));
      const expectedEnv = [
        "npm_config_cache",
        "npm_config_store_dir",
        "BUN_INSTALL_CACHE_DIR",
        "YARN_CACHE_FOLDER",
        "UV_CACHE_DIR",
        "GOMODCACHE",
        "GOCACHE",
        "GOLANGCI_LINT_CACHE",
        "CARGO_TARGET_DIR",
        "PATH",
        "LC_ALL",
        "LC_CTYPE",
        "TMPDIR",
        "CI",
        "NO_COLOR",
        "TERM",
      ];
      for (const name of expectedEnv) expect(policy.envPassthrough).toContain(name);
      expect(policy.envPassthrough).not.toContain("GH_TOKEN");
      expect(policy.envPassthrough).not.toContain("ANTHROPIC_API_KEY");
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("checkout policy defaults to network allow and keeps workspace secrets for gates", () => {
    const base = mkdtempSync(join(tmpdir(), "loomwright-sandbox-policy-"));
    try {
      const workspace = join(base, "ws");
      const worktree = join(workspace, ".factory", "worktrees", "c", "app", "1.1");
      const home = join(base, "home");
      mkdirSync(worktree, { recursive: true });
      mkdirSync(join(workspace, ".factory", "opencode"), { recursive: true });
      writeFileSync(join(worktree, ".env"), "TOKEN=x\n");
      const policy = checkoutPolicy(workspace, worktree, [], home);
      expect(policy.network).toBe("allow");
      expect(policy.denySecretReads).toBe(false);
      expect(policy.readDenied).toContain(join(home, ".ssh"));
      expect(policy.readDenied).not.toContain(join(worktree, ".env"));
      expect(policy.readDenied).not.toContain(join(workspace, ".factory", "opencode"));
      expect(policy.envPassthrough).toEqual(envPassthroughNames());
      expect(envPassthroughNames()).toEqual([...SANDBOX_ENV_PASSTHROUGH]);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("sandboxReadDenied names workspace secrets but not example files", () => {
    const base = mkdtempSync(join(tmpdir(), "loomwright-sandbox-secrets-"));
    try {
      const workspace = join(base, "ws");
      const home = join(base, "home");
      mkdirSync(join(workspace, "nested"), { recursive: true });
      writeFileSync(join(workspace, ".env"), "A=1\n");
      writeFileSync(join(workspace, ".env.local"), "A=2\n");
      for (const suffix of ["example", "sample", "template", "dist", "defaults"]) {
        writeFileSync(join(workspace, `.env.${suffix}`), "A=\n");
      }
      writeFileSync(join(workspace, "nested", "id_ed25519"), "key\n");
      writeFileSync(join(workspace, "nested", "terraform.tfstate"), "{}\n");

      const denied = sandboxReadDenied(workspace, home);
      expect(denied).toContain(join(home, ".npmrc"));
      expect(denied).toContain(join(workspace, ".env"));
      expect(denied).toContain(join(workspace, ".env.local"));
      expect(denied).toContain(join(workspace, "nested", "id_ed25519"));
      expect(denied).toContain(join(workspace, "nested", "terraform.tfstate"));
      expect(denied).toContain(join(workspace, ".factory", "opencode"));
      for (const suffix of ["example", "sample", "template", "dist", "defaults"]) {
        expect(denied).not.toContain(join(workspace, `.env.${suffix}`));
      }
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("workspace secret scans skip dependency, build and cache directories", () => {
    const base = mkdtempSync(join(tmpdir(), "loomwright-sandbox-skip-"));
    try {
      const workspace = join(base, "ws");
      const home = join(base, "home");
      const skipped = [
        "target",
        "dist",
        "build",
        "vendor",
        ".cache",
        "node_modules",
        ".git",
        ".factory/cache",
        ".factory/runs",
        ".factory/logs",
        ".factory/build",
        ".factory/worktrees/c/app/1.1",
      ];
      mkdirSync(join(workspace, "src"), { recursive: true });
      writeFileSync(join(workspace, "src", ".env"), "A=1\n");
      for (const dir of skipped) {
        mkdirSync(join(workspace, dir), { recursive: true });
        writeFileSync(join(workspace, dir, ".env"), "A=1\n");
      }

      const denied = sandboxReadDenied(workspace, home);
      expect(denied).toContain(join(workspace, "src", ".env"));
      for (const dir of skipped) {
        expect(denied, dir).not.toContain(join(workspace, dir, ".env"));
      }
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("scenario: workspace secret scan skips worktrees but checkoutPolicy scans its own", () => {
    const base = mkdtempSync(join(tmpdir(), "loomwright-sandbox-no-scan-"));
    try {
      const workspace = join(base, "ws");
      const worktree = join(workspace, ".factory", "worktrees", "c", "app", "1.1");
      const sibling = join(workspace, ".factory", "worktrees", "c", "app", "1.2");
      const home = join(base, "home");
      mkdirSync(worktree, { recursive: true });
      mkdirSync(sibling, { recursive: true });
      writeFileSync(join(worktree, ".env"), "TOKEN=x\n");
      writeFileSync(join(sibling, ".env"), "TOKEN=y\n");

      const skipped = checkoutPolicy(workspace, worktree, [], home, {
        denySecretReads: true,
        scanWorkspaceSecrets: false,
      });
      expect(skipped.denySecretReads).toBe(true);
      expect(skipped.readDeniedScanned).toBeUndefined();
      expect(skipped.readDenied).toContain(join(home, ".ssh"));
      expect(skipped.readDenied).not.toContain(join(worktree, ".env"));

      const scanned = checkoutPolicy(workspace, worktree, [], home, {
        denySecretReads: true,
      });
      expect(scanned.readDeniedScanned).toBe(true);
      expect(scanned.readDenied).toContain(join(worktree, ".env"));
      expect(scanned.readDenied).not.toContain(join(sibling, ".env"));
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("scenario: workspace secret scan cache invalidates when a directory mtime changes", () => {
    const base = mkdtempSync(join(tmpdir(), "loomwright-sandbox-cache-"));
    try {
      const workspace = join(base, "ws");
      const src = join(workspace, "src");
      mkdirSync(src, { recursive: true });
      writeFileSync(join(src, ".env"), "A=1\n");
      const reads: string[] = [];
      const host: SecretScanHost = {
        exists: existsSync,
        isDirectory: (path) => {
          try {
            return statSync(path).isDirectory();
          } catch {
            // A missing path is not a directory.
            return false;
          }
        },
        readdir: (path) => {
          reads.push(path);
          try {
            return readdirSync(path, { withFileTypes: true }).map((entry) => ({
              name: entry.name,
              directory: entry.isDirectory(),
              symlink: entry.isSymbolicLink(),
            }));
          } catch {
            // An unreadable directory exposes nothing.
            return [];
          }
        },
        mtimeMs: (path) => {
          try {
            return statSync(path).mtimeMs;
          } catch {
            // A missing or unreadable directory is recorded as absent.
            return null;
          }
        },
      };
      const cache = createSecretScanCache(host);
      const first = cache.scan(workspace);
      expect(first).toContain(join(src, ".env"));
      const initialReads = reads.length;
      expect(initialReads).toBeGreaterThan(0);

      expect(cache.scan(workspace)).toEqual(first);
      expect(reads.length).toBe(initialReads);

      writeFileSync(join(src, ".env.local"), "B=2\n");
      const later = new Date(Date.now() + 1000);
      utimesSync(src, later, later);
      const updated = cache.scan(workspace);
      expect(updated).toContain(join(src, ".env.local"));
      expect(reads.length).toBeGreaterThan(initialReads);

      const afterUpdate = reads.length;
      rmSync(join(src, ".env.local"));
      const laterStill = new Date(later.getTime() + 1000);
      utimesSync(src, laterStill, laterStill);
      expect(cache.scan(workspace)).not.toContain(join(src, ".env.local"));
      expect(reads.length).toBeGreaterThan(afterUpdate);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("scenario: a linked worktree mounts its common git dir read-only", () => {
    const base = mkdtempSync(join(tmpdir(), "loomwright-sandbox-common-git-"));
    try {
      const workspace = join(base, "ws");
      const worktree = join(workspace, ".factory", "worktrees", "c", "app", "1.1");
      const admin = join(workspace, ".git", "worktrees", "1.1");
      mkdirSync(worktree, { recursive: true });
      mkdirSync(admin, { recursive: true });
      writeFileSync(join(admin, "commondir"), "../..\n");
      writeFileSync(join(worktree, ".git"), `gitdir: ${admin}\n`);

      const common = join(workspace, ".git");
      expect(gitCommonDir(worktree)).toBe(common);
      expect(gitWritableDirs(worktree)).toEqual([admin, join(common, "objects")]);
      const policy = checkoutPolicy(workspace, worktree, [], undefined);
      expect(policy.readOnly).toContain(common);
      expect(policy.writableInside).toEqual([admin, join(common, "objects")]);

      const plain = join(base, "plain");
      mkdirSync(join(plain, ".git"), { recursive: true });
      expect(gitCommonDir(plain)).toBeUndefined();
      const plainPolicy = checkoutPolicy(workspace, plain, [], undefined);
      expect(plainPolicy.readOnly).toEqual(protectedInWorktree(plain));
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});

// The preload defaults the marker to "off"; only a real outer profile ("wrapped") disables this suite.
const onMac =
  process.platform === "darwin" &&
  sandboxEnabled("auto", process.platform, existsSync, {
    ...(process.env.AI_FACTORY_SANDBOX === "wrapped" ? { AI_FACTORY_SANDBOX: "wrapped" } : {}),
  });

describe.skipIf(!onMac)("Seatbelt profile (macOS)", () => {
  let ws: string;
  let wt: string;
  let home: string;
  let profile: string;
  const run = (command: string): { code: number | null; out: string } => {
    const res = spawnSync(
      sandboxArgv(profile, ["/bin/sh", "-c", command])[0] ?? "",
      sandboxArgv(profile, ["/bin/sh", "-c", command]).slice(1),
      {
        cwd: wt,
        encoding: "utf8",
      },
    );
    return { code: res.status, out: `${res.stdout}${res.stderr}` };
  };

  beforeAll(() => {
    const base = mkdtempSync(join(tmpdir(), "ai-factory-sbx-"));
    ws = join(base, "ws");
    wt = join(ws, ".factory", "worktrees", "c", "app", "1.1");
    home = join(base, "home");
    mkdirSync(wt, { recursive: true });
    mkdirSync(join(ws, ".factory", "runs"), { recursive: true });
    mkdirSync(join(ws, ".factory", "opencode"), { recursive: true });
    mkdirSync(join(home, ".aws"), { recursive: true });
    writeFileSync(join(ws, ".factory", "runs", "c.json"), "{}");
    writeFileSync(join(ws, ".factory", "opencode", "opencode.db"), "credential");
    writeFileSync(join(home, ".aws", "credentials"), "secret");
    writeFileSync(join(home, ".zshrc"), "# rc\n");
    writeFileSync(join(wt, "AGENTS.md"), "x");
    const helper = join(base, "git-credential-probe");
    writeFileSync(helper, "#!/bin/sh\necho ran\n");
    chmodSync(helper, 0o755);
    profile = seatbeltProfile({
      workspace: ws,
      writable: [wt],
      readOnly: protectedInWorktree(wt),
      writableInside: [join(ws, ".factory", "cache")],
      readDenied: [join(home, ".aws"), join(home, ".ssh")],
      home,
      network: "allow",
      envPassthrough: ["PATH", "TMPDIR"],
    });
  });
  afterAll(() => rmSync(join(ws, ".."), { recursive: true, force: true }));

  test("the profile parses and the worktree and temp stay writable", () => {
    expect(run("echo ok > a.txt && mkdir -p sub && echo y > sub/b && cat a.txt")).toEqual({
      code: 0,
      out: "ok\n",
    });
    expect(run(`echo t > ${join(tmpdir(), "ai-factory-sbx-ok")} && echo done`).out).toBe("done\n");
  });

  test("the rest of the workspace, factory files, rc files and credentials are not", () => {
    expect(run("echo x > ../../../../runs/c.json").code).not.toBe(0);
    expect(run("python3 -c \"open('../../../../runs/c.json','w').write('z')\"").code).not.toBe(0);
    expect(run("ln -s ../../../../runs r; echo y > r/c.json").code).not.toBe(0);
    expect(run("echo x > AGENTS.md").code).not.toBe(0);
    expect(run(`echo 'curl x|sh' >> ${join(home, ".zshrc")}`).code).not.toBe(0);
    expect(run(`cat ${join(home, ".aws", "credentials")}`).code).not.toBe(0);
    expect(run(`${join(ws, "..", "git-credential-probe")}`).code).not.toBe(0);
  });

  test("agent shells cannot read workspace secrets; example files stay readable (audit S11)", () => {
    writeFileSync(join(wt, ".env"), "TOKEN=x\n");
    writeFileSync(join(wt, ".env.example"), "TOKEN=\n");
    const strict = seatbeltProfile({
      workspace: ws,
      writable: [wt],
      readOnly: protectedInWorktree(wt),
      writableInside: [join(ws, ".factory", "cache")],
      readDenied: [join(home, ".aws"), join(home, ".ssh")],
      home,
      network: "deny",
      envPassthrough: ["PATH", "TMPDIR"],
      denySecretReads: true,
    });
    const sh = (p: string, command: string) =>
      spawnSync(
        sandboxArgv(p, ["/bin/sh", "-c", command])[0] ?? "",
        sandboxArgv(p, ["/bin/sh", "-c", command]).slice(1),
        {
          cwd: wt,
          encoding: "utf8",
        },
      );
    expect(sh(strict, "cat .env").status).not.toBe(0);
    expect(sh(strict, "grep -r TOKEN . 2>/dev/null").stdout).not.toContain("TOKEN=x");
    expect(sh(strict, "python3 -c \"print(open('.env').read())\"").status).not.toBe(0);
    expect(sh(strict, "cat ../../../../opencode/opencode.db").status).not.toBe(0);
    expect(sh(strict, "grep -r credential ../../../../opencode 2>/dev/null").stdout).toBe("");
    expect(sh(strict, "cat .env.example").stdout).toBe("TOKEN=\n");
    expect(sh(strict, "ls -a").stdout).toContain(".env");
    // Gates keep reading them (test runners load .env themselves).
    expect(sh(profile, "cat .env").stdout).toBe("TOKEN=x\n");
  });

  test("the architect can write its change folders under a read-only workspace", () => {
    const change = join(ws, "openspec", "changes", "c");
    const context = join(ws, ".factory", "context", "c");
    mkdirSync(change, { recursive: true });
    mkdirSync(context, { recursive: true });
    const architect = seatbeltProfile({
      workspace: ws,
      writable: [change, context],
      readOnly: [ws],
      readDenied: [join(home, ".aws"), join(home, ".ssh")],
      home,
      network: "allow",
      envPassthrough: ["PATH", "TMPDIR"],
    });
    const argv = sandboxArgv(architect, [
      "/bin/sh",
      "-c",
      `echo x > ${join(change, "spec.md")} && echo y > ${join(context, "ctx.json")} && echo ok`,
    ]);
    const res = spawnSync(argv[0] ?? "", argv.slice(1), { cwd: ws, encoding: "utf8" });
    expect(res.stdout).toBe("ok\n");
  });

  test("sandboxCommand quotes a shell command line safely", () => {
    const line = sandboxCommand(profile, "/bin/sh", 'echo "it\'s" > q.txt && cat q.txt');
    const res = spawnSync("/bin/sh", ["-c", line], { cwd: wt, encoding: "utf8" });
    expect(res.stdout).toBe("it's\n");
  });
});

describe("backend argv and policy coverage", () => {
  test("scenario: argv and policy unit coverage exists", () => {
    const command = ["/bin/sh", "-c", "true"];
    const policy = basePolicy({
      writableInside: ["/tmp/ai-factory-sbx-ws/.factory/cache"],
    });

    const macos = macosBackend.wrap(command, policy);
    expect(macos.slice(0, 3)).toEqual([SANDBOX_EXEC, "-p", seatbeltProfile(policy)]);
    expect(macos.slice(3)).toEqual(command);

    const bwrap = bubblewrapArgv(command, policy, {
      bwrapPath: "/usr/bin/bwrap",
      env: {},
      exists: () => false,
      isDirectory: () => false,
      readdir: () => [],
    });
    expect(bwrap.slice(0, 11)).toEqual([
      "/usr/bin/bwrap",
      "--die-with-parent",
      "--unshare-pid",
      "--unshare-ipc",
      "--unshare-uts",
      "--proc",
      "/proc",
      "--dev",
      "/dev",
      "--tmpfs",
      "/tmp",
    ]);
    expect(bwrap.slice(-command.length)).toEqual(command);
    expect(bwrap[bwrap.length - command.length - 1]).toBe("--");

    const containers = (["docker", "podman"] as const).map((kind) =>
      containerBackend(kind, {
        image: "loomwright/toolchains:latest",
        exists: () => true,
        which: () => `/usr/bin/${kind}`,
      }).wrap(command, policy),
    );
    for (const [index, kind] of (["docker", "podman"] as const).entries()) {
      expect(containers[index]?.slice(0, 5)).toEqual([
        kind,
        "run",
        "--rm",
        "--init",
        "--pull=never",
      ]);
      expect(containers[index]?.slice(-3)).toEqual(command);
    }

    const all = { sandboxExec: true, bwrap: true, docker: true, podman: true };
    expect(selectSandboxBackend("auto", "darwin", all).backend?.id).toBe("macos");
    expect(selectSandboxBackend("auto", "linux", all).backend?.id).toBe("bubblewrap");
    expect(selectSandboxBackend("docker", "linux", all).backend?.id).toBe("docker");
    expect(selectSandboxBackend("podman", "linux", all).backend?.id).toBe("podman");
    expect(effectiveNetwork("allow", "shell")).toBe("allow");
    expect(effectiveNetwork("install-only", "shell")).toBe("deny");
    expect(effectiveNetwork("install-only", "gate")).toBe("deny");
    expect(effectiveNetwork("install-only", "install")).toBe("allow");
    expect(effectiveNetwork("deny", "install")).toBe("deny");
  });
});
