import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseConfigText } from "../src/config/load.ts";
import { protectedInWorktree, type SandboxPolicy } from "../src/policy/sandbox.ts";
import {
  ContainerImageError,
  ContainerPolicyError,
  containerBackend,
  DEFAULT_CONTAINER_IMAGE,
  validateContainerImage,
} from "../src/policy/sandbox-container.ts";
import { type MaskDirEntry, maskHostFrom } from "../src/policy/sandbox-mask.ts";

const WT = "/ws/.factory/worktrees/change/app/1.1";

function taskPolicy(overrides: Partial<SandboxPolicy> = {}): SandboxPolicy {
  return {
    workspace: "/ws",
    writable: [WT],
    readOnly: [`${WT}/.git`, `${WT}/.opencode`, `${WT}/.factory`, `${WT}/AGENTS.md`],
    writableInside: ["/ws/.git/worktrees/1.1", "/ws/.git/objects", "/ws/.factory/cache"],
    readDenied: ["/home/dev/.ssh", "/home/dev/.aws", "/ws/.factory/opencode"],
    home: "/home/dev",
    network: "allow",
    envPassthrough: ["PATH", "TMPDIR", "GOMODCACHE"],
    ...overrides,
  };
}

function mountsOf(argv: readonly string[]): string[] {
  return argv.flatMap((arg, index) => {
    const value = argv[index + 1];
    return arg === "-v" && value !== undefined ? [value] : [];
  });
}

function envArgsOf(argv: readonly string[]): string[] {
  return argv.flatMap((arg, index) => {
    const value = argv[index + 1];
    return arg === "-e" && value !== undefined ? [value] : [];
  });
}

function fakeHost(
  present: readonly string[],
  directories: readonly string[],
  entries: Readonly<Record<string, readonly MaskDirEntry[]>> = {},
): {
  readonly exists: (path: string) => boolean;
  readonly isDirectory: (path: string) => boolean;
  readonly readdir: (path: string) => readonly MaskDirEntry[];
} {
  const presentPaths = new Set(present);
  const directoryPaths = new Set(directories);
  return {
    exists: (path) => presentPaths.has(path),
    isDirectory: (path) => directoryPaths.has(path),
    readdir: (path) => entries[path] ?? [],
  };
}

function hasSequence(argv: readonly string[], sequence: readonly string[]): boolean {
  return argv.some((_, start) =>
    sequence.every((expected, offset) => argv[start + offset] === expected),
  );
}

function expectedArgv(kind: "docker" | "podman"): string[] {
  return [
    kind,
    "run",
    "--rm",
    "--init",
    "--pull=never",
    "--read-only",
    "--user",
    "1000:1000",
    "--workdir",
    WT,
    "--tmpfs",
    "/tmp",
    "-v",
    `${WT}:${WT}:rw`,
    "-v",
    `${WT}/.git:${WT}/.git:ro`,
    "-v",
    `${WT}/.opencode:${WT}/.opencode:ro`,
    "-v",
    `${WT}/.factory:${WT}/.factory:ro`,
    "-v",
    `${WT}/AGENTS.md:${WT}/AGENTS.md:ro`,
    "-v",
    "/ws/.git/worktrees/1.1:/ws/.git/worktrees/1.1:rw",
    "-v",
    "/ws/.git/objects:/ws/.git/objects:rw",
    "-v",
    "/ws/.factory/cache:/ws/.factory/cache:rw",
    "-e",
    "GOMODCACHE",
    "-e",
    "TMPDIR=/tmp",
    "-e",
    "AI_FACTORY_SANDBOX=wrapped",
    "-e",
    "LOOMWRIGHT_AGENT=1",
    "-e",
    "AI_FACTORY_AGENT=1",
    "-e",
    "GIT_ASKPASS=/bin/false",
    "-e",
    "SSH_ASKPASS=/bin/false",
    "-e",
    "GIT_TERMINAL_PROMPT=0",
    "-e",
    "SSH_AUTH_SOCK=",
    "-e",
    "GIT_CONFIG_COUNT=2",
    "-e",
    "GIT_CONFIG_KEY_0=url.loomwright-push-blocked://.pushInsteadOf",
    "-e",
    "GIT_CONFIG_VALUE_0=",
    "-e",
    "GIT_CONFIG_KEY_1=credential.helper",
    "-e",
    "GIT_CONFIG_VALUE_1=",
    "registry.example/tools:1",
    "/bin/sh",
    "-c",
    "printf ok",
  ];
}

describe("container sandbox backend", () => {
  test("scenario: docker and podman argv snapshots", () => {
    const command = ["/bin/sh", "-c", "printf ok"];
    for (const kind of ["docker", "podman"] as const) {
      const backend = containerBackend(kind, {
        image: "registry.example/tools:1",
        uid: 1000,
        gid: 1000,
        exists: () => true,
        which: () => `/usr/bin/${kind}`,
      });
      expect(backend.id).toBe(kind);
      expect(backend.wrap(command, taskPolicy())).toEqual(expectedArgv(kind));
    }
  });

  test("scenario: existing container backend behaviour is preserved", () => {
    expect(DEFAULT_CONTAINER_IMAGE).toBe("loomwright/toolchains:latest");
    const command = ["/bin/sh", "-c", "printf ok"];
    for (const kind of ["docker", "podman"] as const) {
      const backend = containerBackend(kind, {
        image: "registry.example/tools:1",
        uid: 1000,
        gid: 1000,
        exists: () => true,
        which: () => `/usr/bin/${kind}`,
      });
      const argv = backend.wrap(command, taskPolicy());
      expect(argv).toEqual(expectedArgv(kind));
      expect(argv).toContain("--pull=never");
      expect(argv).not.toContain("pull");
      expect(argv).not.toContain("build");
      expect(argv).not.toContain("image");
      // The backend's /tmp mount stays plain (noexec) in this change; making it
      // executable is a follow-up recorded in the toolchains image design.
      expect(hasSequence(argv, ["--tmpfs", "/tmp"])).toBe(true);
      expect(argv.join(" ")).not.toContain("/tmp:rw,exec");
      const described = backend.describe(taskPolicy());
      expect(described).toContain("does not build images");
      expect(described).toContain("never pulls");
      expect(described).toContain("must contain the repository toolchains");
      expect(described).toContain("--pull=never");
    }
  });

  test("scenario: container settings validate", () => {
    const baseConfig = {
      schemaVersion: 4,
      layout: "single",
      repos: [{ name: "app", path: ".", languages: ["typescript"] }],
      models: {
        orchestrator: "anthropic/claude-sonnet-5-5",
        architect: "anthropic/claude-sonnet-5-5",
        reviewer: "anthropic/claude-sonnet-5-5",
        implementer: "anthropic/claude-sonnet-5-5",
        tester: "anthropic/claude-sonnet-5-5",
        explorer: "anthropic/claude-sonnet-5-5",
      },
    };
    const podman = parseConfigText(
      JSON.stringify({ ...baseConfig, security: { sandbox: "podman" } }),
      "factory.config.jsonc",
    );
    expect(String(podman.security.sandbox)).toBe("podman");
    expect(() =>
      parseConfigText(
        JSON.stringify({ ...baseConfig, security: { container: { image: "" } } }),
        "factory.config.jsonc",
      ),
    ).toThrow();

    expect(validateContainerImage(DEFAULT_CONTAINER_IMAGE)).toBe(DEFAULT_CONTAINER_IMAGE);
    expect(validateContainerImage("registry.example/tools:1")).toBe("registry.example/tools:1");
    for (const invalid of ["", "   ", "\t", "bad image", "-option"]) {
      expect(() => validateContainerImage(invalid)).toThrow(ContainerImageError);
    }
    expect(() => containerBackend("docker", { image: "" }).wrap(["/bin/sh"], taskPolicy())).toThrow(
      ContainerImageError,
    );
    expect(containerBackend("podman", { which: () => undefined }).detect()).toBe(false);
    expect(containerBackend("podman", { which: () => "/usr/bin/podman" }).detect()).toBe(true);
  });

  test("scenario: a missing image is reported, never pulled", () => {
    const policy = taskPolicy();
    for (const kind of ["docker", "podman"] as const) {
      const backend = containerBackend(kind, {
        image: "loomwright/missing:1",
        exists: () => true,
        uid: 1000,
        gid: 1000,
      });
      const argv = backend.wrap(["/bin/sh", "-c", "true"], policy);
      expect(argv.slice(0, 2)).toEqual([kind, "run"]);
      expect(argv).toContain("--pull=never");
      expect(argv).not.toContain("pull");
      expect(argv).not.toContain("build");
      expect(argv).not.toContain("image");
      const described = backend.describe(policy);
      expect(described).toContain("loomwright/missing:1");
      expect(described).toContain("build or pull it yourself");
      expect(described).toContain("does not build images");
      expect(described).toContain("never pulls");
    }
  });

  test("scenario: container mounts stay minimal", () => {
    const present = new Set([
      WT,
      `${WT}/.git`,
      `${WT}/.factory`,
      `${WT}/AGENTS.md`,
      `${WT}/.git/objects`,
      "/ws/.factory/cache",
      "/ws/.factory/opencode",
      "/home/dev/.ssh",
      "/var/run/docker.sock",
      "/run/podman/podman.sock",
    ]);
    const policy = taskPolicy({
      readOnly: [
        `${WT}/.git`,
        `${WT}/.opencode`,
        `${WT}/.factory`,
        `${WT}/AGENTS.md`,
        "/ws/.factory/opencode",
        "/home/dev/.ssh",
        "/var/run/docker.sock",
        "/run/podman/podman.sock",
      ],
      writableInside: [`${WT}/.git/objects`, "/ws/.factory/cache"],
    });
    const backend = containerBackend("docker", {
      uid: 1000,
      gid: 1000,
      exists: (path) => present.has(path),
      which: () => "/usr/bin/docker",
    });
    const argv = backend.wrap(["/bin/sh", "-c", "true"], policy);
    expect(mountsOf(argv)).toEqual([
      `${WT}:${WT}:rw`,
      `${WT}/.git:${WT}/.git:ro`,
      `${WT}/.factory:${WT}/.factory:ro`,
      `${WT}/AGENTS.md:${WT}/AGENTS.md:ro`,
      `${WT}/.git/objects:${WT}/.git/objects:rw`,
      "/ws/.factory/cache:/ws/.factory/cache:rw",
    ]);
    expect(argv).not.toContain(`${WT}/.opencode`);
    const joined = argv.join(" ");
    for (const forbidden of [
      "/ws/.factory/opencode",
      "/home/dev",
      "/var/run/docker.sock",
      "/run/podman/podman.sock",
    ]) {
      expect(joined).not.toContain(forbidden);
    }
  });

  test("scenario: protected worktree paths stay read-only: absent paths are skipped", () => {
    const gitDir = `${WT}/.git`;
    const host = fakeHost([WT, gitDir], [WT, gitDir]);
    const policy = taskPolicy({
      writable: [WT],
      readOnly: protectedInWorktree(WT),
      writableInside: [],
    });
    const argv = containerBackend("docker", { uid: 1000, gid: 1000, ...host }).wrap(
      ["/bin/sh", "-c", "true"],
      policy,
    );
    expect(mountsOf(argv)).toEqual([`${WT}:${WT}:rw`, `${gitDir}:${gitDir}:ro`]);
    // Absent paths must not be masked: the runtime would create them inside the rw bind.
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
      expect(argv, name).not.toContain(`${WT}/${name}`);
    }
  });

  test("scenario: a plain checkout can create .git/index.lock while refs stay read-only", () => {
    const gitDir = `${WT}/.git`;
    const present = [
      WT,
      gitDir,
      `${gitDir}/index`,
      `${gitDir}/objects`,
      `${gitDir}/refs`,
      `${gitDir}/config`,
      `${gitDir}/hooks`,
      "/ws/.factory/cache",
    ];
    const host = fakeHost(
      present,
      [WT, gitDir, `${gitDir}/objects`, `${gitDir}/refs`, `${gitDir}/hooks`],
      {
        [gitDir]: [
          { name: "index", directory: false },
          { name: "objects", directory: true },
          { name: "refs", directory: true },
          { name: "config", directory: false },
          { name: "hooks", directory: true },
        ],
      },
    );
    const policy = taskPolicy({
      readOnly: [gitDir],
      writableInside: [
        `${gitDir}/index`,
        `${gitDir}/index.lock`,
        `${gitDir}/objects`,
        "/ws/.factory/cache",
      ],
    });
    const argv = containerBackend("docker", { uid: 1000, gid: 1000, ...host }).wrap(
      ["/bin/sh", "-c", "true"],
      policy,
    );
    expect(mountsOf(argv)).toEqual([
      `${WT}:${WT}:rw`,
      `${gitDir}:${gitDir}:rw`,
      `${gitDir}/config:${gitDir}/config:ro`,
      `${gitDir}/hooks:${gitDir}/hooks:ro`,
      `${gitDir}/refs:${gitDir}/refs:ro`,
      `${gitDir}/index:${gitDir}/index:rw`,
      `${gitDir}/objects:${gitDir}/objects:rw`,
      "/ws/.factory/cache:/ws/.factory/cache:rw",
    ]);
  });

  test("scenario: linked worktree common git dir is mounted read-only before writes", () => {
    const common = "/ws/.git";
    const admin = `${common}/worktrees/1.1`;
    const policy = taskPolicy({
      readOnly: [`${WT}/.git`, common],
      writableInside: [admin, `${common}/objects`, "/ws/.factory/cache"],
    });
    const backend = containerBackend("docker", {
      uid: 1000,
      gid: 1000,
      exists: () => true,
    });
    const argv = backend.wrap(["/bin/sh", "-c", "true"], policy);
    const mounts = mountsOf(argv);
    const commonAt = mounts.indexOf(`${common}:${common}:ro`);
    expect(commonAt).toBeGreaterThan(-1);
    expect(mounts.indexOf(`${admin}:${admin}:rw`)).toBeGreaterThan(commonAt);
    expect(mounts.indexOf(`${common}/objects:${common}/objects:rw`)).toBeGreaterThan(commonAt);
  });

  test("scenario: container read-only roles read the workspace read-only", () => {
    const children = ["/ws/openspec/changes/c", "/ws/.factory/context/c"];
    const backend = containerBackend("docker", {
      uid: 1000,
      gid: 1000,
      ...fakeHost(["/ws", ...children], ["/ws", ...children]),
    });
    const readOnlyArgv = backend.wrap(
      ["/bin/sh", "-c", "true"],
      taskPolicy({ writable: [], readOnly: ["/ws"], writableInside: [] }),
    );
    const readOnlyMounts = mountsOf(readOnlyArgv);
    expect(readOnlyMounts).toContain("/ws:/ws:ro");
    expect(readOnlyMounts.some((mount) => mount.endsWith(":rw"))).toBe(false);

    const architectArgv = backend.wrap(
      ["/bin/sh", "-c", "true"],
      taskPolicy({ writable: children, readOnly: ["/ws"], writableInside: [] }),
    );
    const mounts = mountsOf(architectArgv);
    const workspaceAt = mounts.indexOf("/ws:/ws:ro");
    expect(workspaceAt).toBeGreaterThan(-1);
    for (const child of children) {
      expect(mounts.indexOf(`${child}:${child}:rw`)).toBeGreaterThan(workspaceAt);
    }
  });

  test("refuses a forbidden read-only path inside a writable mount (scenario: container mounts stay minimal)", () => {
    const present = new Set([WT, `${WT}/.factory/opencode`]);
    const backend = containerBackend("docker", {
      uid: 1000,
      gid: 1000,
      exists: (path) => present.has(path),
    });
    expect(() =>
      backend.wrap(
        ["/bin/sh", "-c", "true"],
        taskPolicy({ readOnly: [`${WT}/.factory/opencode`] }),
      ),
    ).toThrow(ContainerPolicyError);
  });

  test("scenario: credentials and secrets are not mounted", () => {
    const secretDir = `${WT}/.secret-dir`;
    const credentialFile = `${WT}/.git-credentials`;
    const envFile = `${WT}/.env`;
    const exampleFile = `${WT}/.env.example`;
    const opencodeDir = `${WT}/.factory/opencode`;
    const host = fakeHost(
      [WT, secretDir, credentialFile, envFile, exampleFile, opencodeDir],
      [WT, secretDir, opencodeDir],
      {
        [WT]: [
          { name: ".env", directory: false },
          { name: ".env.example", directory: false },
          { name: ".secret-dir", directory: true },
          { name: ".git-credentials", directory: false },
          { name: ".factory", directory: true },
        ],
        [`${WT}/.factory`]: [{ name: "opencode", directory: true }],
      },
    );
    const policy = taskPolicy({
      writable: [WT],
      readOnly: [],
      writableInside: [],
      readDenied: [secretDir, credentialFile],
      denySecretReads: true,
    });
    const backend = containerBackend("docker", {
      uid: 1000,
      gid: 1000,
      ...host,
    });
    const argv = backend.wrap(["/bin/sh", "-c", "true"], policy);
    expect(hasSequence(argv, ["-v", `${WT}:${WT}:rw`])).toBe(true);
    expect(hasSequence(argv, ["--tmpfs", secretDir])).toBe(true);
    expect(hasSequence(argv, ["-v", `/dev/null:${credentialFile}:ro`])).toBe(true);
    expect(hasSequence(argv, ["-v", `/dev/null:${envFile}:ro`])).toBe(true);
    expect(hasSequence(argv, ["--tmpfs", opencodeDir])).toBe(true);
    expect(argv).not.toContain(exampleFile);

    const gateArgv = backend.wrap(["/bin/sh", "-c", "true"], {
      ...policy,
      denySecretReads: false,
    });
    expect(gateArgv).not.toContain(envFile);
    expect(gateArgv).not.toContain(opencodeDir);
    expect(hasSequence(gateArgv, ["--tmpfs", secretDir])).toBe(true);
    expect(hasSequence(gateArgv, ["-v", `/dev/null:${credentialFile}:ro`])).toBe(true);
  });

  test("masks pre-scanned workspace secrets under a writable mount", () => {
    const envFile = `${WT}/.env`;
    const host = fakeHost([WT, envFile], [WT], {
      [WT]: [{ name: ".env", directory: false }],
    });
    const policy = taskPolicy({
      writable: [WT],
      readOnly: [],
      writableInside: [],
      readDenied: [envFile],
      denySecretReads: true,
      readDeniedScanned: true,
    });
    const argv = containerBackend("docker", { uid: 1000, gid: 1000, ...host }).wrap(
      ["/bin/sh", "-c", "true"],
      policy,
    );
    expect(hasSequence(argv, ["-v", `/dev/null:${envFile}:ro`])).toBe(true);
  });

  test("masks read-denied workspace state under a writable workspace root", () => {
    const opencodeDir = "/ws/.factory/opencode";
    const host = fakeHost(["/ws", opencodeDir], ["/ws", opencodeDir], {
      "/ws": [{ name: ".factory", directory: true }],
      "/ws/.factory": [{ name: "opencode", directory: true }],
    });
    const policy = taskPolicy({
      writable: ["/ws"],
      readOnly: [],
      writableInside: [],
      readDenied: [opencodeDir],
      denySecretReads: true,
    });
    const argv = containerBackend("docker", { uid: 1000, gid: 1000, ...host }).wrap(
      ["/bin/sh", "-c", "true"],
      policy,
    );
    expect(hasSequence(argv, ["-v", "/ws:/ws:rw"])).toBe(true);
    expect(hasSequence(argv, ["--tmpfs", opencodeDir])).toBe(true);
    const mountAt = argv.indexOf("-v");
    const maskAt = argv.indexOf("--tmpfs", mountAt);
    expect(maskAt).toBeGreaterThan(mountAt);
  });

  test("scenario: injected host options override defaults", () => {
    const secretFile = `${WT}/.env`;
    const opencodeDir = `${WT}/.factory/opencode`;
    const calls = { exists: 0, isDirectory: 0, readdir: 0 };
    const host = fakeHost([WT, secretFile, opencodeDir], [WT, opencodeDir], {
      [WT]: [
        { name: ".env", directory: false },
        { name: ".factory", directory: true },
      ],
      [`${WT}/.factory`]: [{ name: "opencode", directory: true }],
    });
    const policy = taskPolicy({
      writable: [WT],
      readOnly: [],
      writableInside: [],
      readDenied: [opencodeDir],
      denySecretReads: true,
    });
    const backend = containerBackend("docker", {
      uid: 1000,
      gid: 1000,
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
    const argv = backend.wrap(["/bin/sh", "-c", "true"], policy);
    expect(hasSequence(argv, ["-v", `${WT}:${WT}:rw`])).toBe(true);
    expect(hasSequence(argv, ["--tmpfs", opencodeDir])).toBe(true);
    expect(hasSequence(argv, ["-v", `/dev/null:${secretFile}:ro`])).toBe(true);
    expect(calls.exists).toBeGreaterThan(0);
    expect(calls.isDirectory).toBeGreaterThan(0);
    expect(calls.readdir).toBeGreaterThan(0);
  });

  test("scenario: default adapter swallows filesystem errors", () => {
    const root = mkdtempSync(join(tmpdir(), "lw-container-mask-"));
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
      const policy = taskPolicy({
        workspace: root,
        writable: [root],
        readOnly: [],
        writableInside: [],
        readDenied: [],
        home: join(root, "home"),
        denySecretReads: true,
      });
      const argv = containerBackend("docker", { uid: 1000, gid: 1000 }).wrap(
        ["/bin/sh", "-c", "true"],
        policy,
      );
      expect(hasSequence(argv, ["-v", `/dev/null:${envFile}:ro`])).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("scenario: only passthrough env is forwarded", () => {
    const credentials = ["GH_TOKEN", "ANTHROPIC_API_KEY", "AWS_SECRET_ACCESS_KEY"];
    const saved = new Map<string, string | undefined>();
    for (const name of credentials) {
      saved.set(name, process.env[name]);
      process.env[name] = `secret-${name}`;
    }
    try {
      const policy = taskPolicy({
        envPassthrough: ["PATH", "TMPDIR", "GOMODCACHE", "NO_COLOR"],
      });
      const argv = containerBackend("docker", {
        uid: 1000,
        gid: 1000,
        exists: () => true,
      }).wrap(["/bin/sh", "-c", "env"], policy);
      expect(envArgsOf(argv)).toEqual([
        "GOMODCACHE",
        "NO_COLOR",
        "TMPDIR=/tmp",
        "AI_FACTORY_SANDBOX=wrapped",
        "LOOMWRIGHT_AGENT=1",
        "AI_FACTORY_AGENT=1",
        "GIT_ASKPASS=/bin/false",
        "SSH_ASKPASS=/bin/false",
        "GIT_TERMINAL_PROMPT=0",
        "SSH_AUTH_SOCK=",
        "GIT_CONFIG_COUNT=2",
        "GIT_CONFIG_KEY_0=url.loomwright-push-blocked://.pushInsteadOf",
        "GIT_CONFIG_VALUE_0=",
        "GIT_CONFIG_KEY_1=credential.helper",
        "GIT_CONFIG_VALUE_1=",
      ]);
      const joined = argv.join(" ");
      for (const name of credentials) {
        expect(joined).not.toContain(name);
        expect(joined).not.toContain(`secret-${name}`);
      }
    } finally {
      for (const [name, value] of saved) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });

  test("host PATH and TMPDIR never replace image PATH or private /tmp", () => {
    const argv = containerBackend("docker", { uid: 1000, gid: 1000 }).wrap(
      ["/bin/sh", "-c", "true"],
      taskPolicy({ envPassthrough: ["PATH", "TMPDIR", "GIT_ASKPASS", "SSH_AUTH_SOCK"] }),
    );
    const envArgs = envArgsOf(argv);
    expect(envArgs).not.toContain("PATH");
    expect(envArgs).not.toContain("TMPDIR");
    expect(envArgs).toContain("TMPDIR=/tmp");
    expect(envArgs).not.toContain("GIT_ASKPASS");
    expect(envArgs).not.toContain("SSH_AUTH_SOCK");
    expect(envArgs).toContain("GIT_ASKPASS=/bin/false");
    expect(envArgs).toContain("SSH_AUTH_SOCK=");
  });

  test("container gates prepend tool bin dirs while keeping the image PATH", () => {
    const bins = [`${WT}/node_modules/.bin`, `${WT}/.venv/bin`];
    const command = ["sh", "-c", "tsc --noEmit"];
    for (const kind of ["docker", "podman"] as const) {
      const argv = containerBackend(kind, {
        image: "registry.example/tools:1",
        uid: 1000,
        gid: 1000,
        exists: () => true,
      }).wrap(command, taskPolicy({ pathPrepend: bins }));
      const imageAt = argv.indexOf("registry.example/tools:1");
      expect(imageAt).toBeGreaterThan(-1);
      expect(argv.slice(imageAt + 1)).toEqual([
        "/bin/sh",
        "-c",
        'export PATH="$1:$PATH"; shift; exec "$@"',
        "sh",
        `${WT}/node_modules/.bin:${WT}/.venv/bin`,
        ...command,
      ]);
      expect(envArgsOf(argv)).not.toContain("PATH");
    }
  });

  test("container gates and installs get the agent markers and push block", () => {
    for (const kind of ["docker", "podman"] as const) {
      const argv = containerBackend(kind, { uid: 1000, gid: 1000, exists: () => true }).wrap(
        ["/bin/sh", "-c", "true"],
        taskPolicy({
          envPassthrough: [
            "LOOMWRIGHT_AGENT",
            "AI_FACTORY_AGENT",
            "GIT_CONFIG_COUNT",
            "GIT_CONFIG_KEY_0",
            "GIT_CONFIG_KEY_1",
          ],
        }),
      );
      const envArgs = envArgsOf(argv);
      expect(envArgs.filter((entry) => entry.startsWith("LOOMWRIGHT_AGENT"))).toEqual([
        "LOOMWRIGHT_AGENT=1",
      ]);
      expect(envArgs.filter((entry) => entry.startsWith("AI_FACTORY_AGENT"))).toEqual([
        "AI_FACTORY_AGENT=1",
      ]);
      expect(envArgs).toContain("GIT_CONFIG_COUNT=2");
      expect(envArgs).toContain("GIT_CONFIG_KEY_0=url.loomwright-push-blocked://.pushInsteadOf");
      expect(envArgs).toContain("GIT_CONFIG_VALUE_0=");
      expect(envArgs).toContain("GIT_CONFIG_KEY_1=credential.helper");
      expect(envArgs).toContain("GIT_CONFIG_VALUE_1=");
    }
  });

  test("scenario: containers pick the network flag", () => {
    for (const kind of ["docker", "podman"] as const) {
      const backend = containerBackend(kind, {
        uid: 1000,
        gid: 1000,
        exists: () => true,
      });
      const allow = backend.wrap(["/bin/sh", "-c", "true"], taskPolicy({ network: "allow" }));
      expect(allow).not.toContain("--network");
      expect(allow).not.toContain("none");

      const deny = backend.wrap(["/bin/sh", "-c", "true"], taskPolicy({ network: "deny" }));
      const at = deny.indexOf("--network");
      expect(at).toBeGreaterThan(0);
      expect(deny.slice(at, at + 2)).toEqual(["--network", "none"]);
    }
  });

  test("scenario: the image requirement is documented", () => {
    for (const kind of ["docker", "podman"] as const) {
      const described = containerBackend(kind).describe(taskPolicy());
      expect(described).toContain(kind);
      expect(described).toContain(DEFAULT_CONTAINER_IMAGE);
      expect(described).toContain("must contain the repository toolchains");
      expect(described).toContain("does not build images");
      expect(described).toContain("never pulls");
      expect(described).toContain("/tmp");
      expect(described).toContain("envPassthrough");
      expect(described).toContain("credential");
      expect(described).toContain("default network");
      expect(containerBackend(kind).describe(taskPolicy({ network: "deny" }))).toContain(
        "--network none",
      );
    }
    const page = readFileSync(
      join(import.meta.dir, "..", "..", "..", "docs", "guide", "configuration.md"),
      "utf8",
    );
    expect(page).toContain("security.container.image");
    expect(page).toContain("must contain the repository toolchains");
    expect(page).toContain("does not build images");
    expect(page).toContain("--pull=never");
  });

  test("scenario: wrap is pure and describe names enforcement", () => {
    const policy = taskPolicy();
    const command = ["/bin/sh", "-c", "true"];
    const beforePolicy = structuredClone(policy);
    for (const kind of ["docker", "podman"] as const) {
      const backend = containerBackend(kind, {
        uid: 1000,
        gid: 1000,
        exists: () => true,
      });
      const wrapped = backend.wrap(command, policy);
      expect(Array.isArray(wrapped)).toBe(true);
      expect(policy).toEqual(beforePolicy);
      expect(command).toEqual(["/bin/sh", "-c", "true"]);
      const described = backend.describe(policy);
      expect(described.length).toBeGreaterThan(0);
      expect(described).toContain(kind);
    }
  });

  test("detect finds the selected binary on any platform", () => {
    expect(
      containerBackend("docker", {
        which: (bin) => (bin === "docker" ? "/usr/bin/docker" : undefined),
      }).detect(),
    ).toBe(true);
    expect(containerBackend("docker", { which: () => undefined }).detect()).toBe(false);
    expect(
      containerBackend("podman", {
        which: (bin) => (bin === "podman" ? "/usr/bin/podman" : undefined),
      }).detect(),
    ).toBe(true);
    expect(containerBackend("podman", { which: () => undefined }).detect()).toBe(false);
    expect(typeof containerBackend("docker").detect()).toBe("boolean");
  });

  test("scenario: selection and container detection use the shared lookup", () => {
    const dir = mkdtempSync(join(tmpdir(), "lw-container-detect-"));
    try {
      writeFileSync(join(dir, "docker.exe"), "");
      const savedPath = process.env.PATH;
      process.env.PATH = dir;
      try {
        expect(containerBackend("docker", { platform: "win32" }).detect()).toBe(true);
        expect(containerBackend("docker", { platform: "linux" }).detect()).toBe(false);
      } finally {
        if (savedPath === undefined) delete process.env.PATH;
        else process.env.PATH = savedPath;
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    expect(
      containerBackend("docker", {
        which: (bin) => (bin === "docker" ? "/usr/bin/docker" : undefined),
      }).detect(),
    ).toBe(true);
    expect(containerBackend("podman", { which: () => undefined }).detect()).toBe(false);
  });

  test("workdir defaults to the first writable path, then the workspace", () => {
    const withWritable = containerBackend("docker", { uid: 1000, gid: 1000 }).wrap(
      ["/bin/sh"],
      taskPolicy(),
    );
    const workdirOf = (argv: readonly string[]): string | undefined => {
      const at = argv.indexOf("--workdir");
      return at >= 0 ? argv[at + 1] : undefined;
    };
    expect(workdirOf(withWritable)).toBe(WT);
    const noWritable = containerBackend("docker", { uid: 1000, gid: 1000 }).wrap(
      ["/bin/sh"],
      taskPolicy({ writable: [] }),
    );
    expect(workdirOf(noWritable)).toBe("/ws");
  });

  test("scenario: docker and podman argv snapshots use a non-root policy cwd", () => {
    const cwd = `${WT}/packages/app`;
    for (const kind of ["docker", "podman"] as const) {
      const argv = containerBackend(kind, {
        uid: 1000,
        gid: 1000,
        exists: () => true,
      }).wrap(["/bin/sh", "-c", "true"], taskPolicy({ cwd }));
      const at = argv.indexOf("--workdir");
      expect(at).toBeGreaterThan(-1);
      expect(argv[at + 1]).toBe(cwd);
    }
  });
});
