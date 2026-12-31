import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { parseConfigText } from "../src/config/load.ts";
import { CONFIG_SCHEMA_VERSION, FactoryConfig } from "../src/config/schema.ts";
import { ConfigError } from "../src/errors.ts";
import { MIGRATIONS } from "../src/migrations/index.ts";
import { findOnPath } from "../src/policy/sandbox-lookup.ts";
import {
  detectSandboxAvailability,
  effectiveNetwork,
  type NetworkSetting,
  type SandboxAvailability,
  selectSandboxBackend,
} from "../src/policy/sandbox-select.ts";

const M = "anthropic/claude-sonnet-5-5";

function configInput(security?: Record<string, unknown>): Record<string, unknown> {
  return {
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
    ...(security === undefined ? {} : { security }),
  };
}

function parse(security?: Record<string, unknown>) {
  return parseConfigText(JSON.stringify(configInput(security)), "factory.config.jsonc");
}

const ALL_PRESENT: SandboxAvailability = {
  sandboxExec: true,
  bwrap: true,
  docker: true,
  podman: true,
};

describe("selectSandboxBackend", () => {
  test("scenario: auto follows the documented order", () => {
    expect(selectSandboxBackend("auto", "darwin", ALL_PRESENT).backend?.id).toBe("macos");
    expect(selectSandboxBackend("auto", "linux", ALL_PRESENT).backend?.id).toBe("bubblewrap");

    const darwinNone = selectSandboxBackend("auto", "darwin", {
      sandboxExec: false,
      bwrap: false,
      docker: true,
      podman: true,
    });
    expect(darwinNone.backend).toBeUndefined();
    expect(darwinNone.reason).toContain("no backend");
    expect(darwinNone.reason).toContain("sandbox-exec");

    const linuxNone = selectSandboxBackend("auto", "linux", {
      sandboxExec: false,
      bwrap: false,
      docker: true,
      podman: true,
    });
    expect(linuxNone.backend).toBeUndefined();
    expect(linuxNone.reason).toContain("no backend");
    expect(linuxNone.reason).toContain("bwrap");

    for (const platform of ["darwin", "linux", "win32"] as const) {
      const onlyContainers = selectSandboxBackend("auto", platform, {
        sandboxExec: false,
        bwrap: false,
        docker: true,
        podman: true,
      });
      expect(onlyContainers.backend).toBeUndefined();
      expect(onlyContainers.reason).toBeDefined();
    }
  });

  test("scenario: explicit settings do not fall back", () => {
    const missingDocker = selectSandboxBackend("docker", "linux", {
      ...ALL_PRESENT,
      docker: false,
    });
    expect(missingDocker.backend).toBeUndefined();
    expect(missingDocker.reason).toContain("docker");
    expect(missingDocker.reason).toContain("install docker");

    const missingPodman = selectSandboxBackend("podman", "darwin", {
      ...ALL_PRESENT,
      podman: false,
    });
    expect(missingPodman.backend).toBeUndefined();
    expect(missingPodman.reason).toContain("podman");
    expect(missingPodman.reason).toContain("install podman");

    const missingBwrap = selectSandboxBackend("bubblewrap", "linux", {
      ...ALL_PRESENT,
      bwrap: false,
    });
    expect(missingBwrap.backend).toBeUndefined();
    expect(missingBwrap.reason).toContain("bubblewrap");
    expect(missingBwrap.reason).toContain("install bubblewrap");

    const macosOnLinux = selectSandboxBackend("macos", "linux", ALL_PRESENT);
    expect(macosOnLinux.backend).toBeUndefined();
    expect(macosOnLinux.reason).toContain("macos");
    expect(macosOnLinux.reason).toContain("macOS");

    const bubblewrapOnDarwin = selectSandboxBackend("bubblewrap", "darwin", ALL_PRESENT);
    expect(bubblewrapOnDarwin.backend).toBeUndefined();
    expect(bubblewrapOnDarwin.reason).toContain("bubblewrap");
    expect(bubblewrapOnDarwin.reason).toContain("Linux");

    expect(selectSandboxBackend("macos", "darwin", ALL_PRESENT).backend?.id).toBe("macos");
    expect(selectSandboxBackend("bubblewrap", "linux", ALL_PRESENT).backend?.id).toBe("bubblewrap");
    expect(selectSandboxBackend("docker", "darwin", ALL_PRESENT).backend?.id).toBe("docker");
    expect(selectSandboxBackend("podman", "linux", ALL_PRESENT).backend?.id).toBe("podman");
  });

  test("refuses docker and podman on win32 with a reason", () => {
    for (const setting of ["docker", "podman"] as const) {
      const selection = selectSandboxBackend(setting, "win32", ALL_PRESENT);
      expect(selection.backend).toBeUndefined();
      expect(selection.reason).toContain(setting);
      expect(selection.reason).toContain("Windows");
      expect(selection.reason).toContain("POSIX host paths");
    }
  });

  test("auto on win32 reports that Windows has no sandbox backend", () => {
    const selection = selectSandboxBackend("auto", "win32", ALL_PRESENT);
    expect(selection.backend).toBeUndefined();
    expect(selection.reason).toContain("Windows");
    expect(selection.reason).toContain("no sandbox backend");
    expect(selection.reason).toContain("parser and edit-scope check");
    expect(selection.reason).not.toContain("docker");
    expect(selection.reason).not.toContain("podman");
  });

  test("scenario: off and unknown values", () => {
    const off = selectSandboxBackend("off", "darwin", ALL_PRESENT);
    expect(off.backend).toBeUndefined();
    expect(off.reason).toContain("off");

    expect(() => parse({ sandbox: "wsl" })).toThrow(ConfigError);
    const bad = FactoryConfig.safeParse(configInput({ sandbox: "wsl" }));
    expect(bad.success).toBe(false);
    if (!bad.success) {
      expect(bad.error.issues).toContainEqual(
        expect.objectContaining({ path: ["security", "sandbox"] }),
      );
    }
  });

  test("scenario: existing configs load with unchanged defaults", () => {
    const legacy = parse({ sandbox: "off" });
    expect(legacy.security).toEqual({
      sandbox: "off",
      network: "allow",
      container: { image: "loomwright/toolchains:latest" },
    });
    const defaults = parse();
    expect(defaults.security).toEqual({
      sandbox: "auto",
      network: "allow",
      container: { image: "loomwright/toolchains:latest" },
    });
    expect(CONFIG_SCHEMA_VERSION).toBe(5);
    expect(MIGRATIONS.map((m) => [m.from, m.to])).toEqual([
      [1, 2],
      [2, 3],
      [3, 4],
      [4, 5],
    ]);
  });

  test("accepts every sandbox and network setting", () => {
    for (const sandbox of ["auto", "bubblewrap", "docker", "podman", "macos", "off"]) {
      const parsed = FactoryConfig.safeParse(configInput({ sandbox }));
      expect(parsed.success).toBe(true);
      if (parsed.success) expect(String(parsed.data.security.sandbox)).toBe(sandbox);
    }
    for (const network of ["allow", "install-only", "deny"]) {
      const parsed = FactoryConfig.safeParse(configInput({ network }));
      expect(parsed.success).toBe(true);
      if (parsed.success) expect(String(parsed.data.security.network)).toBe(network);
    }
  });
});

describe("findOnPath", () => {
  test("scenario: lookup handles PATH, Path, empty segments and win32 suffix", () => {
    const present = new Set(["/usr/bin/docker", "/opt/bin/docker", "/win/bin/docker.exe"]);
    const exists = (path: string) => present.has(path);
    expect(findOnPath("docker", { PATH: "/usr/bin:/opt/bin" }, exists, "linux")).toBe(
      "/usr/bin/docker",
    );
    expect(findOnPath("docker", { PATH: "::/opt/bin::/usr/bin" }, exists, "linux")).toBe(
      "/opt/bin/docker",
    );
    expect(findOnPath("docker", { Path: "/usr/bin" }, exists, "linux")).toBe("/usr/bin/docker");
    expect(findOnPath("docker", { PATH: "/win/bin" }, exists, "win32")).toBe(
      join("/win/bin", "docker.exe"),
    );
    expect(findOnPath("docker", { PATH: "/win/bin" }, exists, "linux")).toBeUndefined();
  });

  test("scenario: selection and container detection use the shared lookup", () => {
    const linux = detectSandboxAvailability("linux", { PATH: "/usr/bin" }, (path) =>
      path.endsWith("/docker"),
    );
    expect(linux.docker).toBe(true);
    expect(linux.podman).toBe(false);
    expect(selectSandboxBackend("docker", "linux", linux).backend?.id).toBe("docker");
    expect(selectSandboxBackend("podman", "linux", linux).backend).toBeUndefined();

    const win = detectSandboxAvailability(
      "win32",
      { Path: "/tools" },
      (path) => path === join("/tools", "podman.exe"),
    );
    expect(win.podman).toBe(true);
    expect(win.docker).toBe(false);
  });
});

describe("effectiveNetwork", () => {
  test("scenario: the effective-network table", () => {
    const phases = ["shell", "gate", "install"] as const;
    const table = [
      { setting: "allow", expected: ["allow", "allow", "allow"] },
      { setting: "install-only", expected: ["deny", "deny", "allow"] },
      { setting: "deny", expected: ["deny", "deny", "deny"] },
    ] as const satisfies readonly {
      readonly setting: NetworkSetting;
      readonly expected: readonly ("allow" | "deny")[];
    }[];
    for (const { setting, expected } of table) {
      expect(phases.map((phase) => effectiveNetwork(setting, phase))).toEqual([...expected]);
    }
  });
});
