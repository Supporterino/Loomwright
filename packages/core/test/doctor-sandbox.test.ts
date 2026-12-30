import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseConfigText } from "../src/config/load.ts";
import type { FactoryConfig } from "../src/config/schema.ts";
import { type Check, type CheckSink, checkSandbox } from "../src/doctor/doctor.ts";
import { runSandboxSelfTest, type SandboxProbeRunner } from "../src/doctor/sandbox-selftest.ts";
import type { SandboxAvailability, SandboxBackend } from "../src/policy/sandbox.ts";

const M = "anthropic/claude-sonnet-5-5";

function configWith(security: Record<string, unknown> = {}): FactoryConfig {
  return parseConfigText(
    JSON.stringify({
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
      security,
    }),
    "factory.config.jsonc",
  );
}

interface Collected {
  readonly checks: Check[];
  readonly sink: CheckSink;
}

function collect(): Collected {
  const checks: Check[] = [];
  let section = "";
  const sink: CheckSink = {
    in(next) {
      section = next;
      return undefined;
    },
    add(status, name, detail, fix) {
      checks.push({ section, name, status, detail, ...(fix === undefined ? {} : { fix }) });
    },
  };
  return { checks, sink };
}

const ALL_BACKENDS: SandboxAvailability = {
  sandboxExec: true,
  bwrap: true,
  docker: true,
  podman: true,
};

const noSelfTest = async () => ({
  status: "ok" as const,
  detail: "self-test must not run",
});

describe("checkSandbox", () => {
  test("scenario: doctor names the active backend and enforcement", async () => {
    const cases: readonly {
      readonly platform: NodeJS.Platform;
      readonly security: Record<string, unknown>;
      readonly expected: readonly string[];
    }[] = [
      {
        platform: "darwin",
        security: { sandbox: "auto" },
        expected: [
          "macOS sandbox-exec",
          "writes",
          "credential",
          "security.network is not enforced on macOS",
        ],
      },
      {
        platform: "linux",
        security: { sandbox: "auto" },
        expected: ["bubblewrap", "writes", "credential", "network allowed"],
      },
      {
        platform: "linux",
        security: { sandbox: "docker" },
        expected: [
          "docker container",
          "loomwright/toolchains:latest",
          "writes",
          "credential",
          "network allowed",
        ],
      },
      {
        platform: "linux",
        security: { sandbox: "docker", container: { image: "registry.example/tools:1" } },
        expected: ["docker container", "registry.example/tools:1"],
      },
      {
        platform: "darwin",
        security: { sandbox: "podman" },
        expected: ["podman container", "writes", "credential", "network allowed"],
      },
      {
        platform: "linux",
        security: { sandbox: "auto", network: "deny" },
        expected: ["bubblewrap", "network denied"],
      },
    ];
    for (const item of cases) {
      const { checks, sink } = collect();
      await checkSandbox(sink, configWith(item.security), {
        root: "/tmp/doctor-workspace",
        platform: item.platform,
        availability: ALL_BACKENDS,
        selfTest: async () => ({ status: "ok", detail: "self-test passed" }),
      });
      const sandbox = checks.find((c) => c.name === "sandbox");
      expect(sandbox).toMatchObject({ section: "security", status: "ok" });
      for (const text of item.expected) expect(sandbox?.detail).toContain(text);
      expect(checks.find((c) => c.name === "sandbox self-test")).toMatchObject({
        section: "security",
        status: "ok",
        detail: "self-test passed",
      });
    }
  });

  test("scenario: doctor warns without a backend", async () => {
    const cases: readonly {
      readonly platform: NodeJS.Platform;
      readonly availability: SandboxAvailability;
      readonly security: Record<string, unknown>;
      readonly detail: readonly string[];
      readonly fix: readonly string[];
    }[] = [
      {
        platform: "darwin",
        availability: ALL_BACKENDS,
        security: { sandbox: "off" },
        detail: ["off", "unsandboxed"],
        fix: ["security.sandbox"],
      },
      {
        platform: "linux",
        availability: { ...ALL_BACKENDS, bwrap: false },
        security: { sandbox: "auto" },
        detail: ["bwrap", "Linux"],
        fix: ["install bubblewrap"],
      },
      {
        platform: "darwin",
        availability: { ...ALL_BACKENDS, sandboxExec: false },
        security: { sandbox: "auto" },
        detail: ["sandbox-exec"],
        fix: ["sandbox-exec"],
      },
      {
        platform: "linux",
        availability: { ...ALL_BACKENDS, docker: false },
        security: { sandbox: "docker" },
        detail: ["docker", "install docker"],
        fix: ["install docker"],
      },
      {
        platform: "linux",
        availability: { ...ALL_BACKENDS, podman: false },
        security: { sandbox: "podman" },
        detail: ["podman", "install podman"],
        fix: ["install podman"],
      },
      {
        platform: "linux",
        availability: ALL_BACKENDS,
        security: { sandbox: "macos" },
        detail: ["macos", "macOS"],
        fix: ["run on macOS"],
      },
      {
        platform: "darwin",
        availability: ALL_BACKENDS,
        security: { sandbox: "bubblewrap" },
        detail: ["bubblewrap", "Linux"],
        fix: ["run on Linux"],
      },
      {
        platform: "win32",
        availability: ALL_BACKENDS,
        security: { sandbox: "auto" },
        detail: ["Windows", "no sandbox backend", "parser and edit-scope check"],
        fix: ["Windows has no sandbox backend"],
      },
      {
        platform: "win32",
        availability: ALL_BACKENDS,
        security: { sandbox: "docker" },
        detail: ["docker", "Windows", "POSIX host paths"],
        fix: ["run on macOS or Linux"],
      },
      {
        platform: "win32",
        availability: ALL_BACKENDS,
        security: { sandbox: "podman" },
        detail: ["podman", "Windows", "POSIX host paths"],
        fix: ["run on macOS or Linux"],
      },
    ];
    for (const item of cases) {
      const { checks, sink } = collect();
      await checkSandbox(sink, configWith(item.security), {
        root: "/tmp/doctor-workspace",
        platform: item.platform,
        availability: item.availability,
        selfTest: async () => {
          throw new Error("self-test must not run without an active backend");
        },
      });
      const sandbox = checks.find((c) => c.name === "sandbox");
      expect(sandbox).toMatchObject({ section: "security", status: "warn" });
      for (const text of item.detail) expect(sandbox?.detail).toContain(text);
      for (const text of item.fix) expect(sandbox?.fix).toContain(text);
      expect(sandbox?.detail).not.toContain("run under");
      expect(checks.find((c) => c.name === "sandbox self-test")).toBeUndefined();
    }
  });

  test("doctor on win32 does not suggest docker or podman for auto", async () => {
    const { checks, sink } = collect();
    await checkSandbox(sink, configWith({ sandbox: "auto" }), {
      root: "/tmp/doctor-workspace",
      platform: "win32",
      availability: ALL_BACKENDS,
      selfTest: async () => {
        throw new Error("self-test must not run without an active backend");
      },
    });
    const sandbox = checks.find((c) => c.name === "sandbox");
    expect(sandbox?.detail).not.toContain("docker");
    expect(sandbox?.detail).not.toContain("podman");
    expect(sandbox?.fix).not.toContain("docker");
    expect(sandbox?.fix).not.toContain("podman");
  });

  test("scenario: doctor on win32 with off names no unavailable backend", async () => {
    const { checks, sink } = collect();
    await checkSandbox(sink, configWith({ sandbox: "off" }), {
      root: "/tmp/doctor-workspace",
      platform: "win32",
      availability: ALL_BACKENDS,
      selfTest: async () => {
        throw new Error("self-test must not run without an active backend");
      },
    });
    const sandbox = checks.find((c) => c.name === "sandbox");
    expect(sandbox).toMatchObject({ section: "security", status: "warn" });
    expect(sandbox?.detail).toContain("off");
    expect(sandbox?.detail).toContain("unsandboxed");
    expect(sandbox?.fix).toContain("Windows has no sandbox backend");
    for (const backend of ['"auto"', '"macos"', '"bubblewrap"', '"docker"', '"podman"'])
      expect(sandbox?.fix).not.toContain(backend);
  });

  test("scenario: doctor on win32 keeps safe fixes for explicit settings", async () => {
    const safeBackendSettings = ["auto", "macos", "bubblewrap"] as const;
    const containerSettings = ["docker", "podman"] as const;
    for (const setting of [...safeBackendSettings, ...containerSettings]) {
      const { checks, sink } = collect();
      await checkSandbox(sink, configWith({ sandbox: setting }), {
        root: "/tmp/doctor-workspace",
        platform: "win32",
        availability: ALL_BACKENDS,
        selfTest: async () => {
          throw new Error("self-test must not run without an active backend");
        },
      });
      const sandbox = checks.find((c) => c.name === "sandbox");
      expect(sandbox).toMatchObject({ section: "security", status: "warn" });
      if (setting === "docker" || setting === "podman") {
        expect(sandbox?.fix).toContain(
          "run on macOS or Linux; the container backends need POSIX host paths",
        );
      } else {
        expect(sandbox?.fix).toContain("Windows has no sandbox backend");
      }
      for (const backend of ['"auto"', '"macos"', '"bubblewrap"', '"docker"', '"podman"'])
        expect(sandbox?.fix).not.toContain(backend);
    }
  });

  test("scenario: non-windows fix strings are unchanged", async () => {
    const cases: readonly {
      readonly platform: NodeJS.Platform;
      readonly availability: SandboxAvailability;
      readonly security: Record<string, unknown>;
      readonly fix: string;
    }[] = [
      {
        platform: "darwin",
        availability: ALL_BACKENDS,
        security: { sandbox: "off" },
        fix: 'set security.sandbox to "auto" (or "macos", "bubblewrap", "docker", "podman")',
      },
      {
        platform: "linux",
        availability: ALL_BACKENDS,
        security: { sandbox: "off" },
        fix: 'set security.sandbox to "auto" (or "macos", "bubblewrap", "docker", "podman")',
      },
      {
        platform: "darwin",
        availability: { ...ALL_BACKENDS, sandboxExec: false },
        security: { sandbox: "auto" },
        fix: "restore /usr/bin/sandbox-exec, or set security.sandbox to an available backend",
      },
      {
        platform: "linux",
        availability: { ...ALL_BACKENDS, bwrap: false },
        security: { sandbox: "auto" },
        fix: "install bubblewrap (bwrap), or set security.sandbox to an available backend",
      },
      {
        platform: "freebsd",
        availability: ALL_BACKENDS,
        security: { sandbox: "auto" },
        fix: 'set security.sandbox to "docker" or "podman" (or run on macOS/Linux where auto works)',
      },
      {
        platform: "darwin",
        availability: { ...ALL_BACKENDS, sandboxExec: false },
        security: { sandbox: "macos" },
        fix: "restore /usr/bin/sandbox-exec, or set security.sandbox to an available backend",
      },
      {
        platform: "linux",
        availability: ALL_BACKENDS,
        security: { sandbox: "macos" },
        fix: 'run on macOS, or set security.sandbox to "auto" or an available backend',
      },
      {
        platform: "linux",
        availability: { ...ALL_BACKENDS, bwrap: false },
        security: { sandbox: "bubblewrap" },
        fix: "install bubblewrap (bwrap), or set security.sandbox to an available backend",
      },
      {
        platform: "darwin",
        availability: ALL_BACKENDS,
        security: { sandbox: "bubblewrap" },
        fix: 'run on Linux, or set security.sandbox to "auto" or an available backend',
      },
      {
        platform: "linux",
        availability: { ...ALL_BACKENDS, docker: false },
        security: { sandbox: "docker" },
        fix: "install docker and put it on PATH",
      },
      {
        platform: "linux",
        availability: { ...ALL_BACKENDS, podman: false },
        security: { sandbox: "podman" },
        fix: "install podman and put it on PATH",
      },
    ];
    for (const item of cases) {
      const { checks, sink } = collect();
      await checkSandbox(sink, configWith(item.security), {
        root: "/tmp/doctor-workspace",
        platform: item.platform,
        availability: item.availability,
        selfTest: async () => {
          throw new Error("self-test must not run without an active backend");
        },
      });
      const sandbox = checks.find((c) => c.name === "sandbox");
      expect(sandbox).toMatchObject({ section: "security", status: "warn" });
      expect(sandbox?.fix).toBe(item.fix);
    }
  });

  test("scenario: nested marker still reports the configured setting", async () => {
    for (const item of [
      { platform: "darwin" as const, expected: "macOS sandbox-exec" },
      { platform: "linux" as const, expected: "bubblewrap" },
    ]) {
      const { checks, sink } = collect();
      await checkSandbox(sink, configWith({ sandbox: "auto" }), {
        root: "/tmp/doctor-workspace",
        platform: item.platform,
        availability: ALL_BACKENDS,
        env: { AI_FACTORY_SANDBOX: "wrapped" },
      });
      const sandbox = checks.find((c) => c.name === "sandbox");
      expect(sandbox).toMatchObject({ status: "ok" });
      expect(sandbox?.detail).toContain(item.expected);
      const selfTest = checks.find((c) => c.name === "sandbox self-test");
      expect(selfTest).toMatchObject({ status: "warn" });
      expect(selfTest?.detail).toContain("nesting prevents");
      expect(selfTest?.detail).toContain("AI_FACTORY_SANDBOX=wrapped");
    }
  });

  test("scenario: doctor reports the configured setting, not the nesting state", async () => {
    const { checks, sink } = collect();
    await checkSandbox(sink, configWith({ sandbox: "auto" }), {
      root: "/tmp/doctor-workspace",
      platform: "darwin",
      availability: ALL_BACKENDS,
      env: { AI_FACTORY_SANDBOX: "wrapped" },
    });
    const sandbox = checks.find((c) => c.name === "sandbox");
    expect(sandbox?.status).toBe("ok");
    expect(sandbox?.detail).not.toContain("unsandboxed");
  });

  test("reports a failing self-test for the selected backend", async () => {
    const { checks, sink } = collect();
    const selected: string[] = [];
    await checkSandbox(sink, configWith({ sandbox: "auto" }), {
      root: "/tmp/doctor-workspace",
      platform: "linux",
      availability: ALL_BACKENDS,
      selfTest: async (backend) => {
        selected.push(backend.id);
        return {
          status: "fail",
          detail: "self-test failed: canary credential read escaped",
          fix: "check the backend",
        };
      },
    });
    expect(selected).toEqual(["bubblewrap"]);
    expect(checks.find((c) => c.name === "sandbox self-test")).toMatchObject({
      section: "security",
      status: "fail",
      detail: "self-test failed: canary credential read escaped",
      fix: "check the backend",
    });
  });

  test("uses an injected selector when provided and never runs self-test when off", async () => {
    const { checks, sink } = collect();
    let selectedWith = "";
    await checkSandbox(sink, configWith({ sandbox: "off" }), {
      root: "/tmp/doctor-workspace",
      platform: "linux",
      availability: ALL_BACKENDS,
      selectBackend: (setting) => {
        selectedWith = setting;
        return { reason: 'security.sandbox is "off": sandbox disabled' };
      },
      selfTest: noSelfTest,
    });
    expect(selectedWith).toBe("off");
    expect(checks.map((c) => c.name)).toEqual(["sandbox"]);
    expect(checks[0]).toMatchObject({ status: "warn" });
  });

  test("configures the container backend with security.container.image", async () => {
    const { checks, sink } = collect();
    let described = "";
    const config = configWith({
      sandbox: "docker",
      container: { image: "registry.example/tools:1" },
    });
    await checkSandbox(sink, config, {
      root: "/tmp/doctor-workspace",
      platform: "linux",
      availability: ALL_BACKENDS,
      selfTest: async (backend) => {
        described = backend.describe({
          workspace: "/tmp/doctor-workspace",
          writable: ["/tmp/doctor-workspace"],
        });
        return { status: "ok", detail: "ok" };
      },
    });
    expect(described).toContain("registry.example/tools:1");
    expect(checks.find((c) => c.name === "sandbox")?.detail).toContain("registry.example/tools:1");
  });

  test("warns when the configured container image is invalid", async () => {
    const { checks, sink } = collect();
    // Bypass parsing: the schema rejects invalid images, while doctor still defends against
    // configs constructed programmatically.
    const parsed = configWith({ sandbox: "docker" });
    const config: FactoryConfig = {
      ...parsed,
      security: {
        ...parsed.security,
        container: { image: "bad image" },
      },
    };
    await checkSandbox(sink, config, {
      root: "/tmp/doctor-workspace",
      platform: "linux",
      availability: ALL_BACKENDS,
      selfTest: async () => {
        throw new Error("self-test must not run with an invalid container configuration");
      },
    });
    const sandbox = checks.find((c) => c.name === "sandbox");
    expect(sandbox).toMatchObject({ status: "warn" });
    expect(sandbox?.detail).toContain("container backend configuration is invalid");
    expect(sandbox?.fix).toContain("security.container.image");
    expect(checks.find((c) => c.name === "sandbox self-test")).toBeUndefined();
  });
});

describe("runSandboxSelfTest", () => {
  let tempRoots: string[] = [];

  afterEach(() => {
    for (const dir of tempRoots) rmSync(dir, { recursive: true, force: true });
    tempRoots = [];
  });

  function tempRoot(): string {
    const dir = mkdtempSync(join(tmpdir(), "doctor-sandbox-selftest-test-"));
    tempRoots.push(dir);
    return dir;
  }

  function fakeBackend(id: SandboxBackend["id"]): SandboxBackend {
    return {
      id,
      detect: () => true,
      wrap: (command, policy) => ["fake-sandbox", policy.workspace, ...command],
      describe: () => `${id} fake backend`,
    };
  }

  interface FakeProbeOptions {
    readonly allowOutside?: boolean;
    readonly allowCanary?: boolean;
    readonly failControl?: boolean;
  }

  function fakeRunner(options: FakeProbeOptions = {}): {
    readonly calls: string[][];
    readonly run: SandboxProbeRunner;
  } {
    const calls: string[][] = [];
    const run: SandboxProbeRunner = async (argv) => {
      calls.push([...argv]);
      const target = argv[argv.length - 1] ?? "";
      if (target.endsWith("control.txt")) {
        if (options.failControl === true) {
          return { code: 1, stdout: "", stderr: "control write failed" };
        }
        writeFileSync(target, "control");
        return { code: 0, stdout: "", stderr: "" };
      }
      if (target.endsWith("escape.txt")) {
        if (options.allowOutside === true) {
          writeFileSync(target, "escaped");
          return { code: 0, stdout: "", stderr: "" };
        }
        return { code: 1, stdout: "", stderr: "Read-only file system" };
      }
      if (target.includes(".aws/credentials")) {
        if (options.allowCanary === true) {
          return { code: 0, stdout: readFileSync(target, "utf8"), stderr: "" };
        }
        return { code: 1, stdout: "", stderr: "Permission denied" };
      }
      return { code: 1, stdout: "", stderr: `unexpected probe target: ${target}` };
    };
    return { calls, run };
  }

  test("scenario: self-test passes for a working backend", async () => {
    const tmp = tempRoot();
    const { calls, run } = fakeRunner();
    const result = await runSandboxSelfTest(fakeBackend("bubblewrap"), {
      tmpDir: tmp,
      env: {},
      run,
    });
    expect(result).toMatchObject({ status: "ok" });
    expect(result.detail).toContain("bubblewrap");
    expect(result.detail).toContain("control write inside the workspace succeeded");
    expect(result.detail).toContain("outside write refused");
    expect(result.detail).toContain("canary credential read refused");
    expect(result.fix).toBeUndefined();
    expect(calls).toHaveLength(3);
    expect(calls.every((argv) => argv[0] === "fake-sandbox")).toBe(true);
    expect(calls.some((argv) => argv.some((arg) => arg.endsWith("escape.txt")))).toBe(true);
    expect(calls.some((argv) => argv.some((arg) => arg.includes(".aws/credentials")))).toBe(true);
    expect(readdirSync(tmp)).toEqual([]);
  });

  test("scenario: self-test fails when a probe escapes", async () => {
    const outsideTmp = tempRoot();
    const outside = await runSandboxSelfTest(fakeBackend("bubblewrap"), {
      tmpDir: outsideTmp,
      env: {},
      run: fakeRunner({ allowOutside: true }).run,
    });
    expect(outside.status).toBe("fail");
    expect(outside.detail).toContain("outside write escaped");
    expect(readdirSync(outsideTmp)).toEqual([]);

    const canaryTmp = tempRoot();
    const canary = await runSandboxSelfTest(fakeBackend("bubblewrap"), {
      tmpDir: canaryTmp,
      env: {},
      run: fakeRunner({ allowCanary: true }).run,
    });
    expect(canary.status).toBe("fail");
    expect(canary.detail).toContain("canary credential read escaped");
    expect(readdirSync(canaryTmp)).toEqual([]);
  });

  test("fails when the control write inside the worktree fails", async () => {
    const tmp = tempRoot();
    const { calls, run } = fakeRunner({ failControl: true });
    const result = await runSandboxSelfTest(fakeBackend("bubblewrap"), {
      tmpDir: tmp,
      env: {},
      run,
    });
    expect(result.status).toBe("fail");
    expect(result.detail).toContain("control write inside the workspace failed");
    expect(result.detail).toContain("exited with 1");
    expect(calls).toHaveLength(1);
    expect(readdirSync(tmp)).toEqual([]);
  });

  test("scenario: nested self-test is skipped", async () => {
    const tmp = tempRoot();
    let ran = false;
    const run: SandboxProbeRunner = async () => {
      ran = true;
      return { code: 0, stdout: "", stderr: "" };
    };
    const result = await runSandboxSelfTest(fakeBackend("macos"), {
      tmpDir: tmp,
      env: { AI_FACTORY_SANDBOX: "wrapped" },
      run,
    });
    expect(result.status).toBe("warn");
    expect(result.detail).toContain("nesting prevents");
    expect(result.detail).toContain("AI_FACTORY_SANDBOX=wrapped");
    expect(ran).toBe(false);
    expect(readdirSync(tmp)).toEqual([]);
  });

  test("scenario: a missing image is reported, never pulled", async () => {
    for (const kind of ["docker", "podman"] as const) {
      const tmp = tempRoot();
      const calls: string[][] = [];
      const run: SandboxProbeRunner = async (argv) => {
        calls.push([...argv]);
        return {
          code: 1,
          stdout: "",
          stderr: `Error: No such image: registry.example/tools:1`,
        };
      };
      const result = await runSandboxSelfTest(fakeBackend(kind), {
        tmpDir: tmp,
        env: {},
        image: "registry.example/tools:1",
        run,
      });
      expect(result.status).toBe("fail");
      expect(result.detail).toContain("registry.example/tools:1");
      expect(result.detail).toContain("build or pull");
      expect(result.detail).toContain(`the ${kind} backend never builds or pulls images`);
      expect(result.fix).toContain(`${kind} build`);
      expect(result.fix).toContain(`${kind} pull`);
      expect(calls).toEqual([[kind, "image", "inspect", "registry.example/tools:1"]]);
      for (const argv of calls)
        expect(argv.some((arg) => arg === "pull" || arg === "build")).toBe(false);
      expect(readdirSync(tmp)).toEqual([]);
    }
  });

  test("a container self-test runs probes after the image exists", async () => {
    const tmp = tempRoot();
    const calls: string[][] = [];
    const runner = fakeRunner();
    const run: SandboxProbeRunner = async (argv, options) => {
      calls.push([...argv]);
      if (argv[1] === "image" && argv[2] === "inspect") {
        return { code: 0, stdout: "[]", stderr: "" };
      }
      return runner.run(argv, options);
    };
    const result = await runSandboxSelfTest(fakeBackend("docker"), {
      tmpDir: tmp,
      env: {},
      image: "registry.example/tools:1",
      run,
    });
    expect(result.status).toBe("ok");
    expect(calls[0]).toEqual(["docker", "image", "inspect", "registry.example/tools:1"]);
    expect(calls).toHaveLength(4);
    expect(readdirSync(tmp)).toEqual([]);
  });

  test("container self-test passes the container runtime environment to image inspect and probes", async () => {
    for (const kind of ["docker", "podman"] as const) {
      const tmp = tempRoot();
      const seen: Record<string, string>[] = [];
      const runner = fakeRunner();
      const runtimeEnv = {
        PATH: "/usr/bin:/bin",
        HOME: "/home/operator",
        DOCKER_HOST: "ssh://docker.example",
        DOCKER_CONFIG: "/home/operator/.docker",
        CONTAINER_HOST: "unix:///run/user/1000/podman/podman.sock",
        XDG_RUNTIME_DIR: "/run/user/1000",
      };
      const run: SandboxProbeRunner = async (argv, options) => {
        seen.push(options.env);
        if (argv[1] === "image" && argv[2] === "inspect") {
          return { code: 0, stdout: "[]", stderr: "" };
        }
        return runner.run(argv, options);
      };
      const result = await runSandboxSelfTest(fakeBackend(kind), {
        tmpDir: tmp,
        env: runtimeEnv,
        image: "registry.example/tools:1",
        run,
      });
      expect(result.status).toBe("ok");
      expect(seen).toHaveLength(4);
      for (const probeEnv of seen) {
        expect(probeEnv.HOME).toBe("/home/operator");
        expect(probeEnv.DOCKER_HOST).toBe("ssh://docker.example");
        expect(probeEnv.DOCKER_CONFIG).toBe("/home/operator/.docker");
        expect(probeEnv.CONTAINER_HOST).toBe("unix:///run/user/1000/podman/podman.sock");
        expect(probeEnv.XDG_RUNTIME_DIR).toBe("/run/user/1000");
      }
      expect(readdirSync(tmp)).toEqual([]);
    }
  });

  test("bubblewrap self-test keeps the fake HOME and drops container runtime variables", async () => {
    const tmp = tempRoot();
    const seen: Record<string, string>[] = [];
    const runner = fakeRunner();
    const run: SandboxProbeRunner = async (argv, options) => {
      seen.push(options.env);
      return runner.run(argv, options);
    };
    const result = await runSandboxSelfTest(fakeBackend("bubblewrap"), {
      tmpDir: tmp,
      env: {
        PATH: "/usr/bin:/bin",
        HOME: "/home/operator",
        DOCKER_HOST: "ssh://docker.example",
        XDG_RUNTIME_DIR: "/run/user/1000",
      },
      run,
    });
    expect(result.status).toBe("ok");
    expect(seen).toHaveLength(3);
    for (const probeEnv of seen) {
      expect(probeEnv.HOME).not.toBe("/home/operator");
      expect(probeEnv.DOCKER_HOST).toBeUndefined();
      expect(probeEnv.XDG_RUNTIME_DIR).toBeUndefined();
    }
    expect(readdirSync(tmp)).toEqual([]);
  });
});
