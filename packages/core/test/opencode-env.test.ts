import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FactoryConfig } from "../src/config/schema.ts";
import type { SandboxAvailability } from "../src/policy/sandbox.ts";
import { serverEnv } from "../src/runtime/adapters/opencode/env.ts";

const MODEL = "anthropic/claude-sonnet-5-5";
const ALL_PRESENT: SandboxAvailability = {
  sandboxExec: true,
  bwrap: true,
  docker: true,
  podman: true,
};
const NONE_PRESENT: SandboxAvailability = {
  sandboxExec: false,
  bwrap: false,
  docker: false,
  podman: false,
};

function config(security?: Record<string, unknown>): FactoryConfig {
  return FactoryConfig.parse({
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
    ...(security === undefined ? {} : { security }),
  });
}

function envFor(
  security: Record<string, unknown>,
  platform: NodeJS.Platform,
  availability: SandboxAvailability = ALL_PRESENT,
  base: NodeJS.ProcessEnv = {},
): Record<string, string> {
  return serverEnv("/ws", config(security), "pw", base, platform, availability);
}

describe("opencode server env sandbox handshake", () => {
  // scenario: server env selects the marker and config
  test("scenario: server env selects the marker and config", () => {
    expect(envFor({ sandbox: "auto" }, "darwin").AI_FACTORY_SANDBOX).toBe("seatbelt");
    expect(envFor({ sandbox: "macos" }, "darwin").AI_FACTORY_SANDBOX).toBe("seatbelt");
    expect(envFor({ sandbox: "auto" }, "linux").AI_FACTORY_SANDBOX).toBe("bubblewrap");
    expect(envFor({ sandbox: "bubblewrap" }, "linux").AI_FACTORY_SANDBOX).toBe("bubblewrap");
    expect(envFor({ sandbox: "docker" }, "darwin").AI_FACTORY_SANDBOX).toBe("docker");
    expect(envFor({ sandbox: "podman" }, "linux").AI_FACTORY_SANDBOX).toBe("podman");
    expect(envFor({ sandbox: "off" }, "darwin").AI_FACTORY_SANDBOX).toBe("off");
    expect(envFor({ sandbox: "auto" }, "linux", NONE_PRESENT).AI_FACTORY_SANDBOX).toBe("off");
    expect(envFor({ sandbox: "docker" }, "darwin", NONE_PRESENT).AI_FACTORY_SANDBOX).toBe("off");

    const nested = envFor({ sandbox: "docker" }, "darwin", ALL_PRESENT, {
      AI_FACTORY_SANDBOX: "wrapped",
    });
    expect(nested.AI_FACTORY_SANDBOX).toBe("off");
    const off = envFor({ sandbox: "docker" }, "darwin", ALL_PRESENT, {
      AI_FACTORY_SANDBOX: "off",
    });
    expect(off.AI_FACTORY_SANDBOX).toBe("off");
  });

  // scenario: server env selects the marker and config
  test("scenario: server env selects the marker and config (network and image separate)", () => {
    const custom = envFor(
      { sandbox: "docker", network: "deny", container: { image: "registry.example/tools:1" } },
      "linux",
    );
    expect(custom.AI_FACTORY_SANDBOX).toBe("docker");
    expect(custom.AI_FACTORY_SANDBOX_NETWORK).toBe("deny");
    expect(custom.AI_FACTORY_SANDBOX_IMAGE).toBe("registry.example/tools:1");

    const defaults = envFor({ sandbox: "docker" }, "linux");
    expect(defaults.AI_FACTORY_SANDBOX_NETWORK).toBe("allow");
    expect(defaults.AI_FACTORY_SANDBOX_IMAGE).toBe("loomwright/toolchains:latest");
  });

  test("server env discovers the configured backend on the base environment PATH", () => {
    const dir = mkdtempSync(join(tmpdir(), "loomwright-env-"));
    try {
      writeFileSync(join(dir, "docker"), "");
      const env = serverEnv("/ws", config({ sandbox: "docker" }), "pw", { PATH: dir }, "linux");
      expect(env.AI_FACTORY_SANDBOX).toBe("docker");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
