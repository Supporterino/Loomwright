import { afterEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FactoryConfig } from "@loomwright/core/config/schema";
import { installDeps } from "@loomwright/core/gates/install";
import { effectiveNetwork } from "@loomwright/core/policy/sandbox";

const M = "anthropic/claude-sonnet-5-5";

const roots: string[] = [];
const savedPath = process.env.PATH;
const savedMarker = process.env.AI_FACTORY_SANDBOX;

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  if (savedPath === undefined) delete process.env.PATH;
  else process.env.PATH = savedPath;
  if (savedMarker === undefined) delete process.env.AI_FACTORY_SANDBOX;
  else process.env.AI_FACTORY_SANDBOX = savedMarker;
});

const repo = {
  name: "app",
  path: ".",
  role: "code" as const,
  languages: ["typescript" as const],
};

function securityFor(
  sandbox: "auto" | "bubblewrap" | "docker" | "podman" | "macos" | "off",
  network: "allow" | "install-only" | "deny",
  image?: string,
): FactoryConfig["security"] {
  return FactoryConfig.parse({
    schemaVersion: 4,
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
    security: {
      sandbox,
      network,
      ...(image === undefined ? {} : { container: { image } }),
    },
  }).security;
}

const shQuote = (s: string): string => `'${s.replace(/'/g, "'\\''")}'`;

/** A fake tool on PATH that records its env marker, cache env and argv to `recordPath`. */
function fakeExecutable(dir: string, name: string, recordPath: string): void {
  const path = join(dir, name);
  writeFileSync(
    path,
    [
      "#!/bin/sh",
      "{",
      '  echo "sandbox=$AI_FACTORY_SANDBOX"',
      '  echo "cache=$BUN_INSTALL_CACHE_DIR"',
      '  echo "git_config_key_0=$GIT_CONFIG_KEY_0"',
      '  for arg in "$@"; do echo "arg=$arg"; done',
      `} > ${shQuote(recordPath)}`,
      "",
    ].join("\n"),
  );
  chmodSync(path, 0o755);
}

interface Recorded {
  readonly sandbox: string;
  readonly cache: string;
  readonly gitConfigKey0: string;
  readonly args: readonly string[];
}

function recorded(path: string): Recorded {
  const entries = readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line.length > 0);
  const first = (prefix: string): string =>
    entries.find((line) => line.startsWith(prefix))?.slice(prefix.length) ?? "";
  return {
    sandbox: first("sandbox="),
    cache: first("cache="),
    gitConfigKey0: first("git_config_key_0="),
    args: entries.filter((line) => line.startsWith("arg=")).map((line) => line.slice(4)),
  };
}

interface InstallFixture {
  readonly root: string;
  readonly worktree: string;
  readonly bunRecord: string;
  readonly dockerRecord: string;
  readonly bwrapRecord: string;
}

function fixture(): InstallFixture {
  const base = mkdtempSync(join(tmpdir(), "loomwright-install-sandbox-"));
  roots.push(base);
  const root = join(base, "ws");
  const worktree = join(root, "checkout");
  const bin = join(base, "bin");
  mkdirSync(worktree, { recursive: true });
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(worktree, "package.json"), JSON.stringify({ name: "app", private: true }));
  writeFileSync(join(worktree, "bun.lock"), "");
  const bunRecord = join(base, "bun.txt");
  const dockerRecord = join(base, "docker.txt");
  const bwrapRecord = join(base, "bwrap.txt");
  fakeExecutable(bin, "bun", bunRecord);
  fakeExecutable(bin, "docker", dockerRecord);
  fakeExecutable(bin, "bwrap", bwrapRecord);
  process.env.PATH = `${bin}:${process.env.PATH ?? ""}`;
  return { root, worktree, bunRecord, dockerRecord, bwrapRecord };
}

describe("installDeps network policy", () => {
  test("scenario: allow and install-only leave installs as today", async () => {
    const fx = fixture();
    for (const network of ["allow", "install-only"] as const) {
      rmSync(fx.bunRecord, { force: true });
      rmSync(fx.dockerRecord, { force: true });
      const steps = await installDeps(
        fx.root,
        fx.worktree,
        repo,
        undefined,
        securityFor("docker", network),
      );

      expect(steps).toHaveLength(1);
      expect(steps[0]).toMatchObject({
        dir: ".",
        command: "bun install --frozen-lockfile",
        status: "ok",
      });
      expect(existsSync(fx.dockerRecord)).toBe(false);
      const rec = recorded(fx.bunRecord);
      expect(rec.sandbox).toBe("off");
      expect(rec.cache).toBe(join(fx.root, ".factory", "cache", "bun"));
      expect(rec.args).toEqual(["install", "--frozen-lockfile"]);
    }
    expect(effectiveNetwork("install-only", "gate")).toBe("deny");
    expect(effectiveNetwork("install-only", "shell")).toBe("deny");
  });

  test("scenario: deny wraps installs without network", async () => {
    const fx = fixture();
    // The test preload defaults the marker to "off"; a real CLI process has no marker.
    delete process.env.AI_FACTORY_SANDBOX;
    const security = securityFor("docker", "deny", "registry.example/toolchains:v2");
    const steps = await installDeps(fx.root, fx.worktree, repo, undefined, security);

    expect(steps).toHaveLength(1);
    expect(steps[0]).toMatchObject({
      dir: ".",
      command: "bun install --frozen-lockfile",
      status: "ok",
    });
    expect(existsSync(fx.bunRecord)).toBe(false);
    const rec = recorded(fx.dockerRecord);
    expect(rec.sandbox).toBe("wrapped");
    expect(rec.args.slice(0, 2)).toEqual(["run", "--rm"]);
    const networkIndex = rec.args.indexOf("--network");
    expect(networkIndex).toBeGreaterThanOrEqual(0);
    expect(rec.args[networkIndex + 1]).toBe("none");
    expect(rec.args).toContain(security.container.image);
    expect(rec.args).toContain(`${fx.worktree}:${fx.worktree}:rw`);
    const cache = join(fx.root, ".factory", "cache");
    expect(rec.args).toContain(`${cache}:${cache}:rw`);
    expect(rec.args.slice(-3)).toEqual(["sh", "-c", "bun install --frozen-lockfile"]);
  });

  test("scenario: deny-mode bubblewrap installs mount home toolchains", async () => {
    const fx = fixture();
    delete process.env.AI_FACTORY_SANDBOX;
    const home = join(fx.root, "home");
    const cargoBin = join(home, ".cargo", "bin");
    const bun = join(home, ".bun");
    mkdirSync(cargoBin, { recursive: true });
    mkdirSync(bun, { recursive: true });
    const savedHome = process.env.HOME;
    const savedPlatform = Object.getOwnPropertyDescriptor(process, "platform");
    if (savedPlatform === undefined) throw new Error("process.platform has no descriptor");
    process.env.HOME = home;
    Object.defineProperty(process, "platform", { ...savedPlatform, value: "linux" });
    try {
      const steps = await installDeps(
        fx.root,
        fx.worktree,
        repo,
        undefined,
        securityFor("bubblewrap", "deny"),
      );

      expect(steps).toHaveLength(1);
      expect(steps[0]).toMatchObject({ status: "ok" });
      expect(existsSync(fx.bunRecord)).toBe(false);
      const rec = recorded(fx.bwrapRecord);
      expect(rec.sandbox).toBe("wrapped");
      expect(rec.gitConfigKey0).toBe("url.loomwright-push-blocked://.pushInsteadOf");
      expect(rec.args[rec.args.indexOf("GIT_CONFIG_COUNT") + 1]).toBe("2");
      expect(rec.args[rec.args.indexOf("GIT_CONFIG_KEY_1") + 1]).toBe("credential.helper");
      expect(rec.args).not.toContain("GIT_CONFIG_KEY_0");
      expect(rec.args).toContain("--unshare-net");
      for (const toolchain of [cargoBin, bun]) {
        const at = rec.args.findIndex(
          (arg, index) =>
            arg === "--ro-bind" &&
            rec.args[index + 1] === toolchain &&
            rec.args[index + 2] === toolchain,
        );
        expect(at, toolchain).toBeGreaterThan(-1);
      }
    } finally {
      if (savedHome === undefined) delete process.env.HOME;
      else process.env.HOME = savedHome;
      Object.defineProperty(process, "platform", savedPlatform);
    }
  });

  test("deny with no active backend falls back to an unsandboxed install", async () => {
    const fx = fixture();
    delete process.env.AI_FACTORY_SANDBOX;
    const steps = await installDeps(
      fx.root,
      fx.worktree,
      repo,
      undefined,
      securityFor("off", "deny"),
    );

    expect(steps[0]?.status).toBe("ok");
    expect(existsSync(fx.dockerRecord)).toBe(false);
    expect(recorded(fx.bunRecord).sandbox).toBe("off");
  });

  test("a wrapped process does not wrap installs again", async () => {
    const fx = fixture();
    process.env.AI_FACTORY_SANDBOX = "wrapped";
    const steps = await installDeps(
      fx.root,
      fx.worktree,
      repo,
      undefined,
      securityFor("docker", "deny"),
    );

    expect(steps[0]?.status).toBe("ok");
    expect(existsSync(fx.dockerRecord)).toBe(false);
    expect(recorded(fx.bunRecord).sandbox).toBe("off");
  });
});
