import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  macosBackend,
  protectedInWorktree,
  SANDBOX_EXEC,
  type SandboxPolicy,
  sandboxArgv,
  sandboxCommand,
  sandboxEnabled,
  seatbeltProfile,
} from "../src/policy/sandbox.ts";

describe("sandboxEnabled", () => {
  test("macOS with sandbox-exec unless switched off; nowhere else yet", () => {
    expect(sandboxEnabled("auto", "darwin", () => true, {})).toBe(true);
    expect(sandboxEnabled("off", "darwin", () => true, {})).toBe(false);
    expect(sandboxEnabled("auto", "darwin", () => false, {})).toBe(false);
    expect(sandboxEnabled("auto", "linux", () => true, {})).toBe(false);
  });

  test("the marker turns wrapping off", () => {
    expect(sandboxEnabled("auto", "darwin", () => true, {})).toBe(true);
    expect(sandboxEnabled("auto", "darwin", () => true, { AI_FACTORY_SANDBOX: "wrapped" })).toBe(
      false,
    );
    expect(sandboxEnabled("auto", "darwin", () => true, { AI_FACTORY_SANDBOX: "off" })).toBe(false);
    expect(sandboxEnabled("auto", "darwin", () => true, { AI_FACTORY_SANDBOX: "seatbelt" })).toBe(
      true,
    );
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

  test("macOS ignores the network setting", () => {
    const policy = basePolicy();
    const allow = seatbeltProfile({ ...policy, network: "allow" });
    const deny = seatbeltProfile({ ...policy, network: "deny" });
    expect(deny).toBe(allow);
    expect(seatbeltProfile(policy)).toBe(allow);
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

  test("sandboxCommand quotes a shell command line safely", () => {
    const line = sandboxCommand(profile, "/bin/sh", 'echo "it\'s" > q.txt && cat q.txt');
    const res = spawnSync("/bin/sh", ["-c", line], { cwd: wt, encoding: "utf8" });
    expect(res.stdout).toBe("it's\n");
  });
});
