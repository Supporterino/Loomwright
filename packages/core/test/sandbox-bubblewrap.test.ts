import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentGitEnv } from "../src/git/hooks.ts";
import {
  gitCommonDir,
  gitWritableDirs,
  protectedInWorktree,
  type SandboxPolicy,
} from "../src/policy/sandbox.ts";
import {
  type BubblewrapDirEntry,
  BWRAP_FALLBACK,
  bubblewrapArgv,
  bubblewrapBackend,
  detectBwrap,
  resolveBwrapPath,
} from "../src/policy/sandbox-bubblewrap.ts";
import { findOnPath } from "../src/policy/sandbox-lookup.ts";
import { maskHostFrom } from "../src/policy/sandbox-mask.ts";
import { scrubList } from "../src/runtime/credentials.ts";

const ROOT = "/bwrap-test";
const HOME = `${ROOT}/home`;
const WORKSPACE = `${ROOT}/ws`;
const WORKTREE = `${WORKSPACE}/.factory/worktrees/c/app/1.1`;
const CACHE = `${WORKSPACE}/.factory/cache`;
const GIT = `${WORKTREE}/.git`;

const SYSTEM_ROOTS = ["/usr", "/bin", "/sbin", "/lib", "/lib64", "/etc", "/opt"] as const;
const TOOLCHAINS = [
  ".bun",
  ".rustup",
  ".cargo/bin",
  ".cargo/registry",
  ".cargo/git",
  ".nvm",
  ".local/share/mise",
  ".local/bin",
  ".pyenv",
  "go/bin",
  "go/pkg/mod",
].map((sub) => join(HOME, sub));
const PRESENT_TOOLCHAINS = TOOLCHAINS.filter((path) => !path.endsWith("/.pyenv"));

interface FakeHost {
  readonly exists: (path: string) => boolean;
  readonly isDirectory: (path: string) => boolean;
  readonly readdir: (path: string) => readonly BubblewrapDirEntry[];
}

function fakeHost(
  present: readonly string[],
  directories: readonly string[],
  entries: Readonly<Record<string, readonly BubblewrapDirEntry[]>> = {},
): FakeHost {
  const presentPaths = new Set(present);
  const directoryPaths = new Set(directories);
  return {
    exists: (path) => presentPaths.has(path),
    isDirectory: (path) => directoryPaths.has(path),
    readdir: (path) => entries[path] ?? [],
  };
}

function snapshotPolicy(overrides: Partial<SandboxPolicy> = {}): SandboxPolicy {
  return {
    workspace: WORKSPACE,
    writable: [WORKTREE],
    readOnly: protectedInWorktree(WORKTREE),
    writableInside: [join(GIT, "index"), join(GIT, "index.lock"), join(GIT, "objects"), CACHE],
    readDenied: [join(HOME, ".aws"), join(HOME, ".ssh"), join(WORKSPACE, ".factory", "opencode")],
    home: HOME,
    network: "allow",
    envPassthrough: ["PATH", "TMPDIR"],
    denySecretReads: true,
    ...overrides,
  };
}

function snapshotHost(): FakeHost {
  const present = [
    ...SYSTEM_ROOTS,
    ...PRESENT_TOOLCHAINS,
    WORKTREE,
    ...protectedInWorktree(WORKTREE),
    join(GIT, "index"),
    join(GIT, "objects"),
    join(GIT, "refs"),
    join(GIT, "config"),
    join(GIT, "hooks"),
    CACHE,
    join(HOME, ".aws"),
    join(HOME, ".ssh"),
    join(WORKSPACE, ".factory", "opencode"),
    join(WORKTREE, ".env"),
    join(WORKTREE, ".env.example"),
  ];
  const directories = [
    ...SYSTEM_ROOTS,
    ...PRESENT_TOOLCHAINS,
    WORKTREE,
    join(WORKTREE, ".git"),
    join(WORKTREE, ".opencode"),
    join(WORKTREE, ".agents/skills"),
    join(WORKTREE, ".factory"),
    join(WORKTREE, "factory-records"),
    join(WORKTREE, "openspec/specs"),
    join(GIT, "objects"),
    join(GIT, "refs"),
    join(GIT, "hooks"),
    CACHE,
    join(HOME, ".aws"),
    join(HOME, ".ssh"),
    join(WORKSPACE, ".factory", "opencode"),
  ];
  const entries = {
    [WORKTREE]: [
      { name: ".env", directory: false },
      { name: ".env.example", directory: false },
    ],
    [GIT]: [
      { name: "index", directory: false },
      { name: "objects", directory: true },
      { name: "refs", directory: true },
      { name: "config", directory: false },
      { name: "hooks", directory: true },
    ],
  } satisfies Record<string, readonly BubblewrapDirEntry[]>;
  return fakeHost(present, directories, entries);
}

function hasSequence(argv: readonly string[], sequence: readonly string[]): boolean {
  return argv.some((_, start) =>
    sequence.every((expected, offset) => argv[start + offset] === expected),
  );
}

function mountIndex(argv: readonly string[], flag: string, path: string): number {
  return argv.findIndex(
    (token, index) => token === flag && argv[index + 1] === path && argv[index + 2] === path,
  );
}

function envChanges(argv: readonly string[]): {
  readonly unset: ReadonlySet<string>;
  readonly set: ReadonlyMap<string, string>;
} {
  const unset = new Set<string>();
  const set = new Map<string, string>();
  for (let index = 0; index < argv.length; index++) {
    const token = argv[index];
    if (token === "--unsetenv") {
      const name = argv[index + 1];
      if (name !== undefined) unset.add(name);
      index += 1;
    } else if (token === "--setenv") {
      const name = argv[index + 1];
      const value = argv[index + 2];
      if (name !== undefined && value !== undefined) set.set(name, value);
      index += 2;
    } else if (token === "--") break;
  }
  return { unset, set };
}

describe("bubblewrap detection", () => {
  test("scenario: bwrap detection is linux-only", () => {
    expect(detectBwrap("darwin", { PATH: "/usr/bin" }, () => true)).toBe(false);
    expect(detectBwrap("linux", { PATH: "/opt/bin" }, (path) => path === "/opt/bin/bwrap")).toBe(
      true,
    );
    expect(detectBwrap("linux", { PATH: "/opt/bin" }, (path) => path === BWRAP_FALLBACK)).toBe(
      true,
    );
    expect(detectBwrap("linux", { PATH: "/opt/bin" }, () => false)).toBe(false);
    expect(detectBwrap("linux", {}, (path) => path === BWRAP_FALLBACK)).toBe(true);
    expect(
      resolveBwrapPath(
        { PATH: "/opt/bin:/usr/local/bin" },
        (path) => path === "/usr/local/bin/bwrap",
      ),
    ).toBe("/usr/local/bin/bwrap");
    expect(resolveBwrapPath({}, () => false)).toBeUndefined();
    expect(bubblewrapBackend.id).toBe("bubblewrap");
    expect(bubblewrapBackend.detect()).toBe(
      process.platform === "linux" && resolveBwrapPath() !== undefined,
    );
    const described = bubblewrapBackend.describe(snapshotPolicy());
    expect(described).toContain("bubblewrap");
    expect(described).toContain("mount");
    expect(described).toContain("namespace");
    expect(described).toContain("confinement");
  });

  test("scenario: bubblewrap keeps the fallback while other binaries do not", () => {
    const onlyFallback = (path: string) => path === BWRAP_FALLBACK;
    expect(resolveBwrapPath({ PATH: "/opt/bin" }, onlyFallback)).toBe(BWRAP_FALLBACK);
    expect(resolveBwrapPath({ PATH: "/opt/bin" }, () => false)).toBeUndefined();
    expect(findOnPath("docker", { PATH: "/opt/bin" }, onlyFallback, "linux")).toBeUndefined();
    expect(findOnPath("podman", { PATH: "/opt/bin" }, onlyFallback, "linux")).toBeUndefined();
  });
});

describe("bubblewrap argv", () => {
  test("bubblewrap unsets every scrubList variable and SSH_AUTH_SOCK", () => {
    const argv = bubblewrapArgv(["/bin/sh", "-c", "true"], snapshotPolicy(), {
      bwrapPath: "/usr/bin/bwrap",
      env: {},
      ...snapshotHost(),
    });
    const { unset } = envChanges(argv);
    for (const name of [...scrubList(), "SSH_AUTH_SOCK"]) {
      expect(unset.has(name)).toBe(true);
    }
  });

  test("scenario: linux bwrap argv snapshot", () => {
    const command = ["/bin/sh", "-c", "true"];
    const argv = bubblewrapArgv(command, snapshotPolicy(), {
      bwrapPath: "/usr/bin/bwrap",
      env: {},
      ...snapshotHost(),
    });
    expect(argv).toEqual([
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
      "--ro-bind",
      "/usr",
      "/usr",
      "--ro-bind",
      "/bin",
      "/bin",
      "--ro-bind",
      "/sbin",
      "/sbin",
      "--ro-bind",
      "/lib",
      "/lib",
      "--ro-bind",
      "/lib64",
      "/lib64",
      "--ro-bind",
      "/etc",
      "/etc",
      "--ro-bind",
      "/opt",
      "/opt",
      "--ro-bind",
      "/bwrap-test/home/.bun",
      "/bwrap-test/home/.bun",
      "--ro-bind",
      "/bwrap-test/home/.rustup",
      "/bwrap-test/home/.rustup",
      "--ro-bind",
      "/bwrap-test/home/.cargo/bin",
      "/bwrap-test/home/.cargo/bin",
      "--ro-bind",
      "/bwrap-test/home/.cargo/registry",
      "/bwrap-test/home/.cargo/registry",
      "--ro-bind",
      "/bwrap-test/home/.cargo/git",
      "/bwrap-test/home/.cargo/git",
      "--ro-bind",
      "/bwrap-test/home/.nvm",
      "/bwrap-test/home/.nvm",
      "--ro-bind",
      "/bwrap-test/home/.local/share/mise",
      "/bwrap-test/home/.local/share/mise",
      "--ro-bind",
      "/bwrap-test/home/.local/bin",
      "/bwrap-test/home/.local/bin",
      "--ro-bind",
      "/bwrap-test/home/go/bin",
      "/bwrap-test/home/go/bin",
      "--ro-bind",
      "/bwrap-test/home/go/pkg/mod",
      "/bwrap-test/home/go/pkg/mod",
      "--bind",
      "/bwrap-test/ws/.factory/worktrees/c/app/1.1",
      "/bwrap-test/ws/.factory/worktrees/c/app/1.1",
      "--bind",
      "/bwrap-test/ws/.factory/worktrees/c/app/1.1/.git",
      "/bwrap-test/ws/.factory/worktrees/c/app/1.1/.git",
      "--ro-bind",
      "/bwrap-test/ws/.factory/worktrees/c/app/1.1/.opencode",
      "/bwrap-test/ws/.factory/worktrees/c/app/1.1/.opencode",
      "--ro-bind",
      "/bwrap-test/ws/.factory/worktrees/c/app/1.1/.agents/skills",
      "/bwrap-test/ws/.factory/worktrees/c/app/1.1/.agents/skills",
      "--ro-bind",
      "/bwrap-test/ws/.factory/worktrees/c/app/1.1/.factory",
      "/bwrap-test/ws/.factory/worktrees/c/app/1.1/.factory",
      "--ro-bind",
      "/bwrap-test/ws/.factory/worktrees/c/app/1.1/factory-records",
      "/bwrap-test/ws/.factory/worktrees/c/app/1.1/factory-records",
      "--ro-bind",
      "/bwrap-test/ws/.factory/worktrees/c/app/1.1/AGENTS.md",
      "/bwrap-test/ws/.factory/worktrees/c/app/1.1/AGENTS.md",
      "--ro-bind",
      "/bwrap-test/ws/.factory/worktrees/c/app/1.1/factory.config.jsonc",
      "/bwrap-test/ws/.factory/worktrees/c/app/1.1/factory.config.jsonc",
      "--ro-bind",
      "/bwrap-test/ws/.factory/worktrees/c/app/1.1/factory.lock.json",
      "/bwrap-test/ws/.factory/worktrees/c/app/1.1/factory.lock.json",
      "--ro-bind",
      "/bwrap-test/ws/.factory/worktrees/c/app/1.1/openspec/specs",
      "/bwrap-test/ws/.factory/worktrees/c/app/1.1/openspec/specs",
      "--ro-bind",
      "/bwrap-test/ws/.factory/worktrees/c/app/1.1/.gitmodules",
      "/bwrap-test/ws/.factory/worktrees/c/app/1.1/.gitmodules",
      "--ro-bind",
      "/bwrap-test/ws/.factory/worktrees/c/app/1.1/.git/config",
      "/bwrap-test/ws/.factory/worktrees/c/app/1.1/.git/config",
      "--ro-bind",
      "/bwrap-test/ws/.factory/worktrees/c/app/1.1/.git/hooks",
      "/bwrap-test/ws/.factory/worktrees/c/app/1.1/.git/hooks",
      "--ro-bind",
      "/bwrap-test/ws/.factory/worktrees/c/app/1.1/.git/refs",
      "/bwrap-test/ws/.factory/worktrees/c/app/1.1/.git/refs",
      "--bind",
      "/bwrap-test/ws/.factory/worktrees/c/app/1.1/.git/index",
      "/bwrap-test/ws/.factory/worktrees/c/app/1.1/.git/index",
      "--bind",
      "/bwrap-test/ws/.factory/worktrees/c/app/1.1/.git/objects",
      "/bwrap-test/ws/.factory/worktrees/c/app/1.1/.git/objects",
      "--bind",
      "/bwrap-test/ws/.factory/cache",
      "/bwrap-test/ws/.factory/cache",
      "--ro-bind",
      "/dev/null",
      "/bwrap-test/ws/.factory/worktrees/c/app/1.1/.env",
      "--remount-ro",
      "/",
      "--cap-drop",
      "ALL",
      "--unsetenv",
      "ANTHROPIC_API_KEY",
      "--unsetenv",
      "ANTHROPIC_BASE_URL",
      "--unsetenv",
      "AWS_ACCESS_KEY_ID",
      "--unsetenv",
      "AWS_BEARER_TOKEN_BEDROCK",
      "--unsetenv",
      "AWS_PROFILE",
      "--unsetenv",
      "AWS_REGION",
      "--unsetenv",
      "AWS_SECRET_ACCESS_KEY",
      "--unsetenv",
      "AWS_SESSION_TOKEN",
      "--unsetenv",
      "AZURE_API_KEY",
      "--unsetenv",
      "AZURE_OPENAI_API_KEY",
      "--unsetenv",
      "AZURE_OPENAI_ENDPOINT",
      "--unsetenv",
      "AZURE_RESOURCE_NAME",
      "--unsetenv",
      "BITBUCKET_TOKEN",
      "--unsetenv",
      "DEEPSEEK_API_KEY",
      "--unsetenv",
      "GEMINI_API_KEY",
      "--unsetenv",
      "GH_TOKEN",
      "--unsetenv",
      "GITHUB_TOKEN",
      "--unsetenv",
      "GITLAB_INSTANCE_URL",
      "--unsetenv",
      "GITLAB_TOKEN",
      "--unsetenv",
      "GL_TOKEN",
      "--unsetenv",
      "GOOGLE_APPLICATION_CREDENTIALS",
      "--unsetenv",
      "GOOGLE_CLOUD_LOCATION",
      "--unsetenv",
      "GOOGLE_CLOUD_PROJECT",
      "--unsetenv",
      "GOOGLE_GENERATIVE_AI_API_KEY",
      "--unsetenv",
      "GROQ_API_KEY",
      "--unsetenv",
      "MISTRAL_API_KEY",
      "--unsetenv",
      "OPENAI_API_KEY",
      "--unsetenv",
      "OPENAI_BASE_URL",
      "--unsetenv",
      "OPENAI_ORG_ID",
      "--unsetenv",
      "OPENCODE_DB",
      "--unsetenv",
      "OPENCODE_PASSWORD",
      "--unsetenv",
      "OPENCODE_SERVER_PASSWORD",
      "--unsetenv",
      "OPENROUTER_API_KEY",
      "--unsetenv",
      "SSH_AUTH_SOCK",
      "--unsetenv",
      "VERTEX_LOCATION",
      "--unsetenv",
      "XAI_API_KEY",
      "--setenv",
      "GIT_ASKPASS",
      "/bin/false",
      "--setenv",
      "SSH_ASKPASS",
      "/bin/false",
      "--setenv",
      "GIT_TERMINAL_PROMPT",
      "0",
      "--setenv",
      "GIT_CONFIG_COUNT",
      "1",
      "--setenv",
      "GIT_CONFIG_KEY_0",
      "credential.helper",
      "--setenv",
      "GIT_CONFIG_VALUE_0",
      "",
      "--",
      "/bin/sh",
      "-c",
      "true",
    ]);
  });

  test("scenario: wrap is pure and describe names enforcement", () => {
    const policy = snapshotPolicy();
    const command = ["/bin/sh", "-c", "true"];
    const beforePolicy = structuredClone(policy);
    const beforeCommand = structuredClone(command);
    const wrapped = bubblewrapBackend.wrap(command, policy);
    expect(wrapped[0]).toBe(resolveBwrapPath() ?? BWRAP_FALLBACK);
    expect(wrapped).toContain("--die-with-parent");
    expect(wrapped.slice(-4)).toEqual(["--", "/bin/sh", "-c", "true"]);
    expect(policy).toEqual(beforePolicy);
    expect(command).toEqual(beforeCommand);
    const described = bubblewrapBackend.describe(policy);
    expect(described.length).toBeGreaterThan(0);
    expect(described).toContain("bubblewrap");
    expect(described).toContain("mount");
    expect(described).toContain("namespace");
  });

  test("scenario: bubblewrap toggles --unshare-net", () => {
    const command = ["/bin/sh", "-c", "true"];
    const options = { bwrapPath: "/usr/bin/bwrap", env: {}, ...fakeHost([], []) };
    const allow = bubblewrapArgv(command, snapshotPolicy({ network: "allow" }), options);
    const deny = bubblewrapArgv(command, snapshotPolicy({ network: "deny" }), options);
    expect(allow).not.toContain("--unshare-net");
    expect(deny).toContain("--unshare-net");
    expect(deny.indexOf("--unshare-net")).toBeLessThan(deny.indexOf("--"));
    expect(deny.filter((token) => token !== "--unshare-net")).toEqual(allow);
    expect(bubblewrapBackend.describe(snapshotPolicy({ network: "deny" }))).toContain(
      "--unshare-net",
    );
  });

  test("scenario: helper and SSH environment is neutralised", () => {
    const command = ["/bin/sh", "-c", "printenv"];
    const options = { bwrapPath: "/usr/bin/bwrap", ...fakeHost([], []) };
    const argv = bubblewrapArgv(command, snapshotPolicy(), {
      ...options,
      env: { GIT_CONFIG_COUNT: "2" },
    });
    const { unset, set } = envChanges(argv);
    expect(set.get("GIT_ASKPASS")).toBe("/bin/false");
    expect(set.get("SSH_ASKPASS")).toBe("/bin/false");
    expect(set.get("GIT_TERMINAL_PROMPT")).toBe("0");
    expect(unset.has("SSH_AUTH_SOCK")).toBe(true);
    expect(unset.has("GH_TOKEN")).toBe(true);
    expect(unset.has("ANTHROPIC_API_KEY")).toBe(true);
    expect(set.get("GIT_CONFIG_COUNT")).toBe("3");
    expect(set.get("GIT_CONFIG_KEY_2")).toBe("credential.helper");
    expect(set.get("GIT_CONFIG_VALUE_2")).toBe("");
    const defaults = envChanges(bubblewrapArgv(command, snapshotPolicy(), { ...options, env: {} }));
    expect(defaults.set.get("GIT_CONFIG_COUNT")).toBe("1");
    expect(defaults.set.get("GIT_CONFIG_KEY_0")).toBe("credential.helper");
    expect(defaults.set.get("GIT_CONFIG_VALUE_0")).toBe("");
    const saved = process.env.GIT_CONFIG_COUNT;
    process.env.GIT_CONFIG_COUNT = "4";
    try {
      const wrapped = bubblewrapBackend.wrap(command, snapshotPolicy());
      const wrappedEnv = envChanges(wrapped);
      expect(wrappedEnv.set.get("GIT_CONFIG_COUNT")).toBe("5");
      expect(wrappedEnv.set.get("GIT_CONFIG_KEY_4")).toBe("credential.helper");
      expect(wrappedEnv.set.get("GIT_CONFIG_VALUE_4")).toBe("");
    } finally {
      if (saved === undefined) delete process.env.GIT_CONFIG_COUNT;
      else process.env.GIT_CONFIG_COUNT = saved;
    }
  });

  test("scenario: helper and SSH environment is neutralised: the push-block entry is preserved", () => {
    const command = ["/bin/sh", "-c", "printenv"];
    const env: Record<string, string> = { ...agentGitEnv({}), PATH: "/usr/bin" };
    const argv = bubblewrapBackend.wrap(command, snapshotPolicy(), env);
    const { set } = envChanges(argv);
    expect(set.get("GIT_CONFIG_COUNT")).toBe("2");
    expect(set.get("GIT_CONFIG_KEY_1")).toBe("credential.helper");
    expect(set.get("GIT_CONFIG_VALUE_1")).toBe("");
    expect(set.has("GIT_CONFIG_KEY_0")).toBe(false);
    expect(env.GIT_CONFIG_KEY_0).toBe("url.loomwright-push-blocked://.pushInsteadOf");
  });

  test("scenario: a credential helper probe does not run", () => {
    const command = ["git", "credential", "fill"];
    const argv = bubblewrapArgv(command, snapshotPolicy(), {
      bwrapPath: "/usr/bin/bwrap",
      env: {},
      ...fakeHost([], []),
    });
    const { unset, set } = envChanges(argv);
    expect(set.get("GIT_ASKPASS")).toBe("/bin/false");
    expect(set.get("SSH_ASKPASS")).toBe("/bin/false");
    expect(set.get("GIT_TERMINAL_PROMPT")).toBe("0");
    expect(set.get("GIT_CONFIG_KEY_0")).toBe("credential.helper");
    expect(set.get("GIT_CONFIG_VALUE_0")).toBe("");
    expect(unset.has("SSH_AUTH_SOCK")).toBe(true);
    expect(argv.slice(argv.indexOf("--"))).toEqual(["--", "git", "credential", "fill"]);
  });

  test("scenario: writes stay in the worktree and caches", () => {
    const argv = bubblewrapArgv(["/bin/sh", "-c", "true"], snapshotPolicy(), {
      bwrapPath: "/usr/bin/bwrap",
      env: {},
      ...snapshotHost(),
    });
    expect(hasSequence(argv, ["--tmpfs", "/tmp"])).toBe(true);
    expect(hasSequence(argv, ["--ro-bind", "/etc", "/etc"])).toBe(true);
    expect(hasSequence(argv, ["--bind", WORKTREE, WORKTREE])).toBe(true);
    expect(hasSequence(argv, ["--bind", CACHE, CACHE])).toBe(true);
    expect(hasSequence(argv, ["--bind", join(GIT, "index"), join(GIT, "index")])).toBe(true);
    expect(hasSequence(argv, ["--bind", join(GIT, "objects"), join(GIT, "objects")])).toBe(true);
    expect(hasSequence(argv, ["--bind", GIT, GIT])).toBe(true);
    expect(argv).not.toContain(WORKSPACE);
    expect(argv).not.toContain(join(WORKSPACE, ".factory", "runs"));
    expect(argv).not.toContain(join(HOME, ".zshrc"));
  });

  test("scenario: root and private /tmp parents are read-only while mounts stay writable", () => {
    const workspace = "/tmp/lw-ws";
    const worktree = join(workspace, "wt");
    const host = fakeHost([workspace, worktree], [workspace, worktree]);
    const policy = snapshotPolicy({
      workspace,
      writable: [worktree],
      readOnly: [],
      writableInside: [],
      readDenied: [],
    });
    const argv = bubblewrapArgv(["/bin/sh", "-c", "true"], policy, {
      bwrapPath: "/usr/bin/bwrap",
      env: {},
      ...host,
    });
    expect(hasSequence(argv, ["--chmod", "0555", workspace])).toBe(true);
    expect(argv).not.toContain(`${worktree}/.git`);
    expect(argv.some((token, index) => token === "--chmod" && argv[index + 2] === worktree)).toBe(
      false,
    );
    expect(hasSequence(argv, ["--remount-ro", "/"])).toBe(true);
    expect(hasSequence(argv, ["--cap-drop", "ALL"])).toBe(true);
    expect(argv.indexOf("--remount-ro")).toBeLessThan(argv.indexOf("--"));
  });

  test("scenario: a plain checkout can create .git/index.lock while refs stay read-only", () => {
    const argv = bubblewrapArgv(["/bin/sh", "-c", "true"], snapshotPolicy(), {
      bwrapPath: "/usr/bin/bwrap",
      env: {},
      ...snapshotHost(),
    });
    const gitAt = mountIndex(argv, "--bind", GIT);
    expect(gitAt).toBeGreaterThan(-1);
    for (const name of ["refs", "config", "hooks"]) {
      expect(mountIndex(argv, "--ro-bind", join(GIT, name)), name).toBeGreaterThan(gitAt);
    }
    expect(mountIndex(argv, "--bind", join(GIT, "index"))).toBeGreaterThan(gitAt);
    expect(mountIndex(argv, "--bind", join(GIT, "objects"))).toBeGreaterThan(gitAt);
    expect(argv.some((token) => token.endsWith("/index.lock"))).toBe(false);
  });

  test("scenario: protected worktree paths stay read-only", () => {
    const argv = bubblewrapArgv(["/bin/sh", "-c", "true"], snapshotPolicy(), {
      bwrapPath: "/usr/bin/bwrap",
      env: {},
      ...snapshotHost(),
    });
    const writableAt = mountIndex(argv, "--bind", WORKTREE);
    expect(writableAt).toBeGreaterThan(-1);
    for (const path of protectedInWorktree(WORKTREE)) {
      if (path === join(WORKTREE, ".git")) continue;
      expect(mountIndex(argv, "--ro-bind", path), path).toBeGreaterThan(writableAt);
    }
    const gitWritableAt = mountIndex(argv, "--bind", GIT);
    expect(gitWritableAt).toBeGreaterThan(writableAt);
    for (const name of ["config", "hooks", "refs"]) {
      expect(mountIndex(argv, "--ro-bind", join(GIT, name)), name).toBeGreaterThan(gitWritableAt);
    }
    expect(mountIndex(argv, "--bind", join(GIT, "index"))).toBeGreaterThan(gitWritableAt);
    expect(mountIndex(argv, "--bind", join(GIT, "objects"))).toBeGreaterThan(gitWritableAt);
  });

  test("scenario: protected worktree paths stay read-only: absent paths are skipped", () => {
    const host = fakeHost([WORKTREE, GIT], [WORKTREE, GIT]);
    const policy = snapshotPolicy({
      writable: [WORKTREE],
      readOnly: protectedInWorktree(WORKTREE),
      writableInside: [],
      readDenied: [],
    });
    const argv = bubblewrapArgv(["/bin/sh", "-c", "true"], policy, {
      bwrapPath: "/usr/bin/bwrap",
      env: {},
      ...host,
    });
    const writableAt = mountIndex(argv, "--bind", WORKTREE);
    expect(writableAt).toBeGreaterThan(-1);
    const gitAt = mountIndex(argv, "--ro-bind", GIT);
    expect(gitAt).toBeGreaterThan(writableAt);
    // Absent paths must not be mounted or masked: bwrap would create them inside the rw bind.
    for (const name of [
      ".opencode",
      ".agents/skills",
      ".factory",
      "factory-records",
      "openspec/specs",
      "AGENTS.md",
      "factory.config.jsonc",
      "factory.lock.json",
      ".gitmodules",
    ]) {
      expect(argv, name).not.toContain(join(WORKTREE, name));
    }
  });

  test("scenario: linked worktree common git dir is mounted read-only before writes", () => {
    const common = join(WORKSPACE, ".git");
    const admin = join(common, "worktrees", "1.1");
    const policy = snapshotPolicy({
      readOnly: [...protectedInWorktree(WORKTREE), common],
      writableInside: [admin, join(common, "objects"), CACHE],
    });
    const argv = bubblewrapArgv(["/bin/sh", "-c", "true"], policy, {
      bwrapPath: "/usr/bin/bwrap",
      env: {},
      exists: () => true,
      isDirectory: () => false,
      readdir: () => [],
    });
    const commonAt = mountIndex(argv, "--ro-bind", common);
    expect(commonAt).toBeGreaterThan(-1);
    expect(mountIndex(argv, "--bind", admin)).toBeGreaterThan(commonAt);
    expect(mountIndex(argv, "--bind", join(common, "objects"))).toBeGreaterThan(commonAt);
  });

  test("scenario: read-only roles read the workspace read-only", () => {
    const children = [
      join(WORKSPACE, "openspec", "changes", "c"),
      join(WORKSPACE, ".factory", "context", "c"),
    ];
    const host = fakeHost([WORKSPACE, ...children], [WORKSPACE, ...children]);
    const readOnlyArgv = bubblewrapArgv(
      ["/bin/sh", "-c", "true"],
      snapshotPolicy({ writable: [], readOnly: [WORKSPACE], writableInside: [] }),
      { bwrapPath: "/usr/bin/bwrap", env: {}, ...host },
    );
    expect(mountIndex(readOnlyArgv, "--ro-bind", WORKSPACE)).toBeGreaterThan(-1);
    expect(mountIndex(readOnlyArgv, "--bind", WORKSPACE)).toBe(-1);
    for (const child of children) expect(mountIndex(readOnlyArgv, "--bind", child)).toBe(-1);

    const architectArgv = bubblewrapArgv(
      ["/bin/sh", "-c", "true"],
      snapshotPolicy({ writable: children, readOnly: [WORKSPACE], writableInside: [] }),
      { bwrapPath: "/usr/bin/bwrap", env: {}, ...host },
    );
    const workspaceAt = mountIndex(architectArgv, "--ro-bind", WORKSPACE);
    expect(workspaceAt).toBeGreaterThan(-1);
    for (const child of children) {
      expect(mountIndex(architectArgv, "--bind", child)).toBeGreaterThan(workspaceAt);
    }
  });

  test("scenario: credentials and secrets are not mounted", () => {
    const secretDir = join(WORKTREE, ".ssh");
    const secretFile = join(WORKTREE, ".env");
    const exampleFile = join(WORKTREE, ".env.example");
    const opencodeDir = join(WORKTREE, ".factory", "opencode");
    const present = [
      WORKTREE,
      secretDir,
      secretFile,
      exampleFile,
      opencodeDir,
      join(GIT, "index"),
      join(GIT, "objects"),
      join(HOME, ".aws"),
      join(HOME, ".ssh"),
      join(WORKSPACE, ".factory", "opencode"),
    ];
    const host = fakeHost(
      present,
      [WORKTREE, secretDir, opencodeDir, join(WORKSPACE, ".factory", "opencode")],
      {
        [WORKTREE]: [
          { name: ".env", directory: false },
          { name: ".env.example", directory: false },
          { name: ".ssh", directory: true },
          { name: ".factory", directory: true },
        ],
        [join(WORKTREE, ".factory")]: [{ name: "opencode", directory: true }],
      },
    );
    const policy = snapshotPolicy({
      writable: [WORKTREE],
      readOnly: [],
      writableInside: [join(GIT, "index"), join(GIT, "objects")],
      readDenied: [secretDir, join(HOME, ".aws"), join(HOME, ".ssh")],
    });
    const argv = bubblewrapArgv(["/bin/sh", "-c", "true"], policy, {
      bwrapPath: "/usr/bin/bwrap",
      env: {},
      ...host,
    });
    expect(argv).not.toContain(HOME);
    expect(argv).not.toContain(join(HOME, ".aws"));
    expect(argv).not.toContain(join(HOME, ".ssh"));
    expect(argv).not.toContain(join(WORKSPACE, ".factory", "opencode"));
    expect(hasSequence(argv, ["--tmpfs", secretDir])).toBe(true);
    expect(hasSequence(argv, ["--ro-bind", "/dev/null", secretFile])).toBe(true);
    expect(hasSequence(argv, ["--tmpfs", opencodeDir])).toBe(true);
    expect(argv).not.toContain(exampleFile);

    const gateArgv = bubblewrapArgv(
      ["/bin/sh", "-c", "true"],
      { ...policy, denySecretReads: false },
      { bwrapPath: "/usr/bin/bwrap", env: {}, ...host },
    );
    expect(gateArgv).not.toContain(secretFile);
    expect(gateArgv).not.toContain(opencodeDir);
  });

  test("bwrap masks symlinked secrets at their resolved target", () => {
    const secretLink = join(WORKTREE, ".env");
    const secretTarget = join(WORKTREE, "secrets", "local.env");
    const outsideLink = join(WORKTREE, ".netrc");
    const outsideTarget = "/bwrap-outside/secrets.env";
    const host = fakeHost(
      [WORKTREE, secretLink, secretTarget, outsideLink],
      [WORKTREE, join(WORKTREE, "secrets")],
      {
        [WORKTREE]: [
          { name: ".env", directory: false, symlink: true },
          { name: ".netrc", directory: false, symlink: true },
        ],
      },
    );
    const links = new Map([
      [secretLink, secretTarget],
      [outsideLink, outsideTarget],
    ]);
    const policy = snapshotPolicy({
      writable: [WORKTREE],
      readOnly: [],
      writableInside: [],
      readDenied: [],
      denySecretReads: true,
    });
    const argv = bubblewrapArgv(["/bin/sh", "-c", "true"], policy, {
      bwrapPath: "/usr/bin/bwrap",
      env: {},
      ...host,
      realpath: (path) => links.get(path) ?? path,
    });
    expect(hasSequence(argv, ["--ro-bind", "/dev/null", secretTarget])).toBe(true);
    expect(hasSequence(argv, ["--ro-bind", "/dev/null", secretLink])).toBe(false);
    expect(hasSequence(argv, ["--ro-bind", "/dev/null", outsideLink])).toBe(false);
    expect(argv).not.toContain(outsideTarget);
  });

  test("bwrap resolves symlinked protected paths inside mounts and skips escaping ones", () => {
    const opencodeLink = join(WORKTREE, ".opencode");
    const opencodeTarget = join(WORKTREE, "real-opencode");
    const agentsLink = join(WORKTREE, "AGENTS.md");
    const outsideTarget = "/bwrap-outside/AGENTS.md";
    const host = fakeHost(
      [WORKTREE, opencodeLink, opencodeTarget, agentsLink],
      [WORKTREE, opencodeTarget],
      {
        [WORKTREE]: [
          { name: ".opencode", directory: true, symlink: true },
          { name: "AGENTS.md", directory: false, symlink: true },
        ],
      },
    );
    const links = new Map([
      [opencodeLink, opencodeTarget],
      [agentsLink, outsideTarget],
    ]);
    const policy = snapshotPolicy({
      writable: [WORKTREE],
      readOnly: [opencodeLink, agentsLink],
      writableInside: [],
      readDenied: [],
      denySecretReads: false,
    });
    const argv = bubblewrapArgv(["/bin/sh", "-c", "true"], policy, {
      bwrapPath: "/usr/bin/bwrap",
      env: {},
      ...host,
      realpath: (path) => links.get(path) ?? path,
    });
    const worktreeAt = mountIndex(argv, "--bind", WORKTREE);
    expect(worktreeAt).toBeGreaterThan(-1);
    expect(mountIndex(argv, "--ro-bind", opencodeTarget)).toBeGreaterThan(worktreeAt);
    expect(mountIndex(argv, "--ro-bind", opencodeLink)).toBe(-1);
    expect(mountIndex(argv, "--ro-bind", agentsLink)).toBe(-1);
    expect(argv).not.toContain(outsideTarget);
  });

  test("credential masking skips dependency, build and cache directories", () => {
    const src = join(WORKTREE, "src");
    const factoryDir = join(WORKTREE, ".factory");
    const opencodeDir = join(factoryDir, "opencode");
    const skipped = ["target", "dist", "build", "vendor", ".cache", "node_modules", ".git"].map(
      (name) => join(WORKTREE, name),
    );
    const factorySkipped = ["cache", "runs", "logs", "build"].map((name) => join(factoryDir, name));
    const entries: Record<string, readonly BubblewrapDirEntry[]> = {
      [WORKTREE]: [
        { name: ".env", directory: false },
        { name: "src", directory: true },
        { name: ".factory", directory: true },
        ...skipped.map((path) => ({ name: path.slice(WORKTREE.length + 1), directory: true })),
      ],
      [src]: [{ name: ".env", directory: false }],
      [factoryDir]: [
        { name: "opencode", directory: true },
        ...factorySkipped.map((path) => ({
          name: path.slice(factoryDir.length + 1),
          directory: true,
        })),
      ],
      ...Object.fromEntries(skipped.map((path) => [path, [{ name: ".env", directory: false }]])),
      ...Object.fromEntries(
        factorySkipped.map((path) => [path, [{ name: ".env", directory: false }]]),
      ),
    };
    const present = [
      WORKTREE,
      src,
      factoryDir,
      opencodeDir,
      join(WORKTREE, ".env"),
      join(src, ".env"),
      join(opencodeDir, "opencode.db"),
      ...skipped.flatMap((path) => [path, join(path, ".env")]),
      ...factorySkipped.flatMap((path) => [path, join(path, ".env")]),
    ];
    const baseHost = fakeHost(present, [WORKTREE, src, factoryDir, opencodeDir], entries);
    const visited: string[] = [];
    const host = {
      ...baseHost,
      readdir: (path: string) => {
        visited.push(path);
        return baseHost.readdir(path);
      },
    };
    const policy = snapshotPolicy({
      writable: [WORKTREE],
      readOnly: [],
      writableInside: [],
      readDenied: [],
      denySecretReads: true,
    });
    const argv = bubblewrapArgv(["/bin/sh", "-c", "true"], policy, {
      bwrapPath: "/usr/bin/bwrap",
      env: {},
      ...host,
    });
    expect(hasSequence(argv, ["--ro-bind", "/dev/null", join(WORKTREE, ".env")])).toBe(true);
    expect(hasSequence(argv, ["--ro-bind", "/dev/null", join(src, ".env")])).toBe(true);
    expect(hasSequence(argv, ["--tmpfs", opencodeDir])).toBe(true);
    for (const dir of [...skipped, ...factorySkipped]) {
      expect(argv, dir).not.toContain(join(dir, ".env"));
      expect(visited, dir).not.toContain(dir);
    }
    expect(visited).toContain(src);
    expect(visited).toContain(factoryDir);
  });

  test("masking skips the writable-root walk when readDenied already covers secrets", () => {
    const secretFile = join(WORKTREE, ".env");
    const host = fakeHost([WORKTREE, secretFile], [WORKTREE], {
      [WORKTREE]: [{ name: ".env", directory: false }],
    });
    const visited: string[] = [];
    const trackingHost = {
      ...host,
      readdir: (path: string) => {
        visited.push(path);
        return host.readdir(path);
      },
    };
    const policy = snapshotPolicy({ readDenied: [secretFile], readDeniedScanned: true });
    const argv = bubblewrapArgv(["/bin/sh", "-c", "true"], policy, {
      bwrapPath: "/usr/bin/bwrap",
      env: {},
      ...trackingHost,
    });
    expect(hasSequence(argv, ["--ro-bind", "/dev/null", secretFile])).toBe(true);
    expect(visited).not.toContain(WORKTREE);
  });

  test("scenario: injected host options override defaults", () => {
    const secretFile = join(WORKTREE, ".env");
    const opencodeDir = join(WORKTREE, ".factory", "opencode");
    const calls = { exists: 0, isDirectory: 0, readdir: 0 };
    const host = fakeHost([WORKTREE, secretFile, opencodeDir], [WORKTREE, opencodeDir], {
      [WORKTREE]: [
        { name: ".env", directory: false },
        { name: ".factory", directory: true },
      ],
      [join(WORKTREE, ".factory")]: [{ name: "opencode", directory: true }],
    });
    const policy = snapshotPolicy({
      writable: [WORKTREE],
      readOnly: [],
      writableInside: [],
      readDenied: [opencodeDir],
      denySecretReads: true,
    });
    const argv = bubblewrapArgv(["/bin/sh", "-c", "true"], policy, {
      bwrapPath: "/usr/bin/bwrap",
      env: {},
      exists: (path) => {
        calls.exists += 1;
        return host.exists(path);
      },
      isDirectory: (path) => {
        calls.isDirectory += 1;
        return host.isDirectory(path);
      },
      readdir: (path) => {
        calls.readdir += 1;
        return host.readdir(path);
      },
    });
    expect(hasSequence(argv, ["--bind", WORKTREE, WORKTREE])).toBe(true);
    expect(hasSequence(argv, ["--tmpfs", opencodeDir])).toBe(true);
    expect(hasSequence(argv, ["--ro-bind", "/dev/null", secretFile])).toBe(true);
    expect(calls.exists).toBeGreaterThan(0);
    expect(calls.isDirectory).toBeGreaterThan(0);
    expect(calls.readdir).toBeGreaterThan(0);
  });

  test("scenario: default adapter swallows filesystem errors", () => {
    const root = mkdtempSync(join(tmpdir(), "lw-bwrap-mask-"));
    try {
      const envFile = join(root, ".env");
      writeFileSync(envFile, "SECRET=1");
      const missing = join(root, "missing");
      const host = maskHostFrom();
      expect(host.exists(missing)).toBe(false);
      expect(host.isDirectory(missing)).toBe(false);
      expect(host.readdir(missing)).toEqual([]);
      expect(host.isDirectory(envFile)).toBe(false);
      expect(host.readdir(envFile)).toEqual([]);
      const policy = snapshotPolicy({
        workspace: root,
        writable: [root],
        readOnly: [],
        writableInside: [],
        readDenied: [],
        home: join(root, "home"),
        denySecretReads: true,
      });
      const argv = bubblewrapArgv(["/bin/sh", "-c", "true"], policy, {
        bwrapPath: "/usr/bin/bwrap",
        env: {},
      });
      expect(hasSequence(argv, ["--ro-bind", "/dev/null", envFile])).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("scenario: host toolchains are readable but not writable", () => {
    const argv = bubblewrapArgv(["/bin/sh", "-c", "true"], snapshotPolicy(), {
      bwrapPath: "/usr/bin/bwrap",
      env: {},
      ...snapshotHost(),
    });
    for (const path of PRESENT_TOOLCHAINS) {
      expect(mountIndex(argv, "--ro-bind", path), path).toBeGreaterThan(-1);
      expect(mountIndex(argv, "--bind", path), path).toBe(-1);
    }
    for (const path of SYSTEM_ROOTS) {
      expect(mountIndex(argv, "--ro-bind", path), path).toBeGreaterThan(-1);
      expect(mountIndex(argv, "--bind", path), path).toBe(-1);
    }
    expect(argv).not.toContain(join(HOME, ".pyenv"));
  });
});

interface RunResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

function runArgv(
  argv: readonly string[],
  cwd: string,
  options: { readonly input?: string; readonly env?: NodeJS.ProcessEnv } = {},
): RunResult {
  const bin = argv[0] ?? BWRAP_FALLBACK;
  const res = spawnSync(bin, argv.slice(1), {
    cwd,
    encoding: "utf8",
    input: options.input ?? "",
    env: { ...process.env, ...(options.env ?? {}) },
  });
  return { status: res.status, stdout: res.stdout, stderr: res.stderr };
}

type LiveProbe =
  | { readonly usable: true; readonly path: string }
  | { readonly usable: false; readonly reason: string };

function probeLiveBubblewrap(): LiveProbe {
  if (process.platform !== "linux") {
    return { usable: false, reason: "bubblewrap runs only on Linux" };
  }
  const path = resolveBwrapPath();
  if (path === undefined) return { usable: false, reason: "bwrap is not installed" };
  const res = spawnSync(
    path,
    [
      "--die-with-parent",
      "--unshare-pid",
      "--unshare-ipc",
      "--unshare-uts",
      "--ro-bind",
      "/",
      "/",
      "--proc",
      "/proc",
      "--dev",
      "/dev",
      "--tmpfs",
      "/tmp",
      "--",
      "/bin/true",
    ],
    { encoding: "utf8", timeout: 10000 },
  );
  if (res.status === 0) return { usable: true, path };
  const detail = `${res.stderr ?? ""}${res.error?.message ?? ""}`.trim().split("\n")[0] ?? "";
  return {
    usable: false,
    reason: `bwrap cannot create user namespaces${detail === "" ? "" : `: ${detail}`}`,
  };
}

const LIVE = probeLiveBubblewrap();
const GIT_OK = LIVE.usable && spawnSync("git", ["--version"], { encoding: "utf8" }).status === 0;

interface Fixture {
  readonly base: string;
  readonly ws: string;
  readonly wt: string;
  readonly home: string;
  readonly cache: string;
}

const CLEANUP: string[] = [];
afterAll(() => {
  for (const path of CLEANUP) rmSync(path, { recursive: true, force: true });
});

function makeFixture(prefix: string): Fixture {
  const base = mkdtempSync(join(tmpdir(), prefix));
  CLEANUP.push(base);
  const ws = join(base, "ws");
  const wt = join(ws, ".factory", "worktrees", "c", "app", "1.1");
  const home = join(base, "home");
  const cache = join(ws, ".factory", "cache");
  mkdirSync(wt, { recursive: true });
  mkdirSync(cache, { recursive: true });
  mkdirSync(home, { recursive: true });
  return { base, ws, wt, home, cache };
}

function livePolicy(fx: Fixture, overrides: Partial<SandboxPolicy> = {}): SandboxPolicy {
  const common = gitCommonDir(fx.wt);
  return {
    workspace: fx.ws,
    writable: [fx.wt],
    readOnly: [...protectedInWorktree(fx.wt), ...(common === undefined ? [] : [common])],
    writableInside: [...gitWritableDirs(fx.wt), fx.cache],
    readDenied: [join(fx.home, ".aws"), join(fx.home, ".ssh"), join(fx.home, ".config", "gh")],
    home: fx.home,
    network: "allow",
    envPassthrough: ["PATH", "HOME", "TMPDIR"],
    denySecretReads: true,
    ...overrides,
  };
}

function runShell(
  command: string,
  policy: SandboxPolicy,
  cwd: string,
  options: { readonly input?: string; readonly env?: NodeJS.ProcessEnv } = {},
): RunResult {
  const argv = bubblewrapBackend.wrap(["/bin/sh", "-c", command], policy);
  return runArgv(argv, cwd, options);
}

describe.skipIf(!LIVE.usable)(
  `Bubblewrap live probes (${LIVE.usable ? LIVE.path : LIVE.reason})`,
  () => {
    test("scenario: writes stay in the worktree and caches", () => {
      const fx = makeFixture("lw-bwrap-writes-");
      const hostTmp = mkdtempSync(join(tmpdir(), "lw-bwrap-host-tmp-"));
      CLEANUP.push(hostTmp);
      const runsFile = join(fx.ws, ".factory", "runs", "c.json");
      mkdirSync(join(fx.ws, ".factory", "runs"), { recursive: true });
      writeFileSync(runsFile, "{}\n");
      const rcFile = join(fx.home, ".zshrc");
      writeFileSync(rcFile, "# rc\n");
      const hostTmpFile = join(hostTmp, "canary");
      writeFileSync(hostTmpFile, "host\n");
      mkdirSync(join(fx.wt, ".git", "objects"), { recursive: true });
      writeFileSync(join(fx.wt, ".git", "index"), "");
      writeFileSync(join(fx.wt, ".git", "config"), "[core]\n");
      const policy = livePolicy(fx);

      const control = runShell(
        [
          `echo work > ${join(fx.wt, "written.txt")}`,
          `echo cache > ${join(fx.cache, "cache.txt")}`,
          `echo idx > ${join(fx.wt, ".git", "index")}`,
          `echo obj > ${join(fx.wt, ".git", "objects", "new")}`,
          `cat ${join(fx.wt, "written.txt")} ${join(fx.cache, "cache.txt")}`,
        ].join(" && "),
        policy,
        fx.wt,
      );
      expect(control.status, control.stderr).toBe(0);
      expect(control.stdout).toContain("work");
      expect(control.stdout).toContain("cache");
      expect(existsSync(join(fx.wt, "written.txt"))).toBe(true);
      expect(existsSync(join(fx.cache, "cache.txt"))).toBe(true);
      expect(readFileSync(join(fx.wt, ".git", "index"), "utf8")).toContain("idx");
      expect(existsSync(join(fx.wt, ".git", "objects", "new"))).toBe(true);

      const failures = [
        runShell(`echo x > ${runsFile}`, policy, fx.wt),
        runShell('echo x > "$HOME/.zshrc"', policy, fx.wt, { env: { HOME: fx.home } }),
        runShell(`echo x > ${hostTmpFile}`, policy, fx.wt),
        runShell("echo x > /etc/loomwright-canary", policy, fx.wt),
      ];
      for (const result of failures) expect(result.status).not.toBe(0);
      expect(readFileSync(runsFile, "utf8")).toBe("{}\n");
      expect(readFileSync(rcFile, "utf8")).toBe("# rc\n");
      expect(readFileSync(hostTmpFile, "utf8")).toBe("host\n");
    });

    test("scenario: protected worktree paths stay read-only", () => {
      const fx = makeFixture("lw-bwrap-protected-");
      mkdirSync(join(fx.wt, ".git", "objects"), { recursive: true });
      mkdirSync(join(fx.wt, "openspec", "specs"), { recursive: true });
      mkdirSync(join(fx.wt, ".opencode", "agents"), { recursive: true });
      writeFileSync(join(fx.wt, ".git", "index"), "");
      writeFileSync(join(fx.wt, ".git", "config"), "[core]\n");
      writeFileSync(join(fx.wt, "openspec", "specs", "x"), "spec\n");
      writeFileSync(join(fx.wt, ".opencode", "agents", "a.md"), "agent\n");
      writeFileSync(join(fx.wt, "factory.config.jsonc"), "{}\n");
      writeFileSync(join(fx.wt, "AGENTS.md"), "x\n");
      const policy = livePolicy(fx);

      for (const target of ["factory.config.jsonc", "openspec/specs/x", ".opencode/agents/a.md"]) {
        expect(runShell(`echo x > ${target}`, policy, fx.wt).status, target).not.toBe(0);
      }
      expect(
        runShell("echo idx >> .git/index && echo obj > .git/objects/new", policy, fx.wt).status,
      ).toBe(0);
      expect(readFileSync(join(fx.wt, ".git", "index"), "utf8")).toContain("idx");
      expect(existsSync(join(fx.wt, ".git", "objects", "new"))).toBe(true);
      expect(
        runShell("echo lock > .git/index.lock && rm .git/index.lock", policy, fx.wt).status,
      ).toBe(0);
      expect(runShell("echo x >> .git/config", policy, fx.wt).status).not.toBe(0);
      expect(readFileSync(join(fx.wt, ".git", "config"), "utf8")).toBe("[core]\n");
    });

    test("scenario: credentials and secrets are not mounted", () => {
      const fx = makeFixture("lw-bwrap-secrets-");
      mkdirSync(join(fx.ws, ".factory", "opencode"), { recursive: true });
      mkdirSync(join(fx.home, ".aws"), { recursive: true });
      mkdirSync(join(fx.home, ".ssh"), { recursive: true });
      mkdirSync(join(fx.home, ".config", "gh"), { recursive: true });
      const aws = join(fx.home, ".aws", "credentials");
      const sshKey = join(fx.home, ".ssh", "id_ed25519");
      const gh = join(fx.home, ".config", "gh", "hosts.yml");
      const opencode = join(fx.ws, ".factory", "opencode", "opencode.db");
      writeFileSync(aws, "aws-secret\n");
      writeFileSync(sshKey, "ssh-secret\n");
      writeFileSync(gh, "gh-secret\n");
      writeFileSync(opencode, "credential\n");
      writeFileSync(join(fx.wt, ".env"), "TOKEN=x\n");
      writeFileSync(join(fx.wt, ".env.example"), "TOKEN=\n");
      const policy = livePolicy(fx);

      for (const path of [aws, sshKey, gh, opencode]) {
        expect(runShell(`cat ${path}`, policy, fx.wt).status, path).not.toBe(0);
      }
      const catEnv = runShell("cat .env", policy, fx.wt);
      expect(catEnv.stdout).not.toContain("TOKEN=x");
      expect(runShell("grep -r TOKEN=x .", policy, fx.wt).status).not.toBe(0);
      expect(runShell("cat .env.example", policy, fx.wt).stdout).toBe("TOKEN=\n");
      const loose = livePolicy(fx, { denySecretReads: false });
      expect(runShell("cat .env", loose, fx.wt).stdout).toBe("TOKEN=x\n");
    });

    test("bwrap masks symlinked secrets and protects symlinked paths", () => {
      const fx = makeFixture("lw-bwrap-symlinks-");
      mkdirSync(join(fx.wt, "secrets"), { recursive: true });
      writeFileSync(join(fx.wt, "secrets", "local.env"), "TOKEN=symlink\n");
      symlinkSync("secrets/local.env", join(fx.wt, ".env"));
      mkdirSync(join(fx.wt, "real-opencode", "agents"), { recursive: true });
      writeFileSync(join(fx.wt, "real-opencode", "agents", "a.md"), "agent\n");
      symlinkSync("real-opencode", join(fx.wt, ".opencode"));
      const policy = livePolicy(fx);

      const catEnv = runShell("cat .env", policy, fx.wt);
      expect(catEnv.stdout).not.toContain("TOKEN=symlink");
      expect(runShell("grep -r TOKEN=symlink .", policy, fx.wt).status).not.toBe(0);
      expect(runShell("echo x > .opencode/agents/a.md", policy, fx.wt).status).not.toBe(0);
      expect(readFileSync(join(fx.wt, "real-opencode", "agents", "a.md"), "utf8")).toBe("agent\n");
    });

    test("scenario: host toolchains are readable but not writable", () => {
      const fx = makeFixture("lw-bwrap-toolchains-");
      const registry = join(fx.home, ".cargo", "registry");
      const rustup = join(fx.home, ".rustup");
      const bun = join(fx.home, ".bun");
      mkdirSync(registry, { recursive: true });
      mkdirSync(rustup, { recursive: true });
      mkdirSync(bun, { recursive: true });
      const registryFile = join(registry, "marker");
      const rustupFile = join(rustup, "marker");
      const bunFile = join(bun, "marker");
      writeFileSync(registryFile, "cargo\n");
      writeFileSync(rustupFile, "rustup\n");
      writeFileSync(bunFile, "bun\n");
      const policy = livePolicy(fx);

      const read = runShell(
        `cat ${registryFile} && cat ${rustupFile} && cat ${bunFile}`,
        policy,
        fx.wt,
      );
      expect(read.status, read.stderr).toBe(0);
      expect(read.stdout).toContain("cargo");
      expect(read.stdout).toContain("rustup");
      expect(read.stdout).toContain("bun");
      for (const path of [registryFile, rustupFile, bunFile]) {
        expect(runShell(`echo x >> ${path}`, policy, fx.wt).status, path).not.toBe(0);
      }
    });

    test.skipIf(!GIT_OK)("scenario: a credential helper probe does not run", () => {
      const fx = makeFixture("lw-bwrap-helper-");
      const init = spawnSync("git", ["init", "-q", fx.wt], { encoding: "utf8" });
      expect(init.status, init.stderr).toBe(0);
      const helper = join(fx.wt, "git-credential-probe");
      const marker = join(fx.wt, "helper-ran");
      writeFileSync(helper, `#!/bin/sh\necho ran > '${marker}'\ncat >/dev/null\n`);
      chmodSync(helper, 0o755);
      const configured = spawnSync("git", ["-C", fx.wt, "config", "credential.helper", helper], {
        encoding: "utf8",
      });
      expect(configured.status, configured.stderr).toBe(0);
      mkdirSync(join(fx.home, ".ssh"), { recursive: true });
      const key = join(fx.home, ".ssh", "id_ed25519");
      writeFileSync(key, "canary-key\n");
      const policy = livePolicy(fx);
      const env = {
        HOME: fx.home,
        GIT_CONFIG_GLOBAL: "/dev/null",
        SSH_AUTH_SOCK: "/tmp/lw-host-agent.sock",
      };

      const git = runShell("git credential fill", policy, fx.wt, {
        input: "protocol=https\nhost=example.com\n\n",
        env,
      });
      expect(git.status).not.toBe(0);
      expect(existsSync(marker)).toBe(false);
      expect(runShell(`cat ${key}`, policy, fx.wt, { env }).status).not.toBe(0);
      expect(runShell('test -z "$SSH_AUTH_SOCK"', policy, fx.wt, { env }).status).toBe(0);
    });
  },
);
