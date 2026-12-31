import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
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
import type { SandboxBackend, SandboxPolicy } from "../src/policy/sandbox.ts";
import { checkoutPolicy } from "../src/policy/sandbox.ts";
import { bubblewrapBackend, resolveBwrapPath } from "../src/policy/sandbox-bubblewrap.ts";
import {
  DEFAULT_CONTAINER_IMAGE,
  dockerBackend,
  podmanBackend,
} from "../src/policy/sandbox-container.ts";
import { macosBackend, SANDBOX_EXEC } from "../src/policy/sandbox-macos.ts";

const shQuote = (value: string): string => `'${value.replace(/'/g, "'\\''")}'`;

interface EscapeBackendCase {
  readonly backend: SandboxBackend;
  readonly label: string;
  readonly skipReason: string | undefined;
  /** bubblewrap and containers start with a private /tmp and scrub the SSH agent socket. */
  readonly privateTmp: boolean;
  readonly scrubsSshAuthSock: boolean;
}

function probeMacos(): string | undefined {
  if (process.platform !== "darwin") {
    return `macOS Seatbelt requires darwin (running on ${process.platform})`;
  }
  if (!existsSync(SANDBOX_EXEC)) return `${SANDBOX_EXEC} is not available`;
  if (process.env.AI_FACTORY_SANDBOX === "wrapped") {
    return "already inside a sandbox profile (AI_FACTORY_SANDBOX=wrapped)";
  }
  return undefined;
}

function probeBubblewrap(): string | undefined {
  if (process.platform !== "linux") {
    return `bubblewrap requires Linux (running on ${process.platform})`;
  }
  const bwrap = resolveBwrapPath();
  if (bwrap === undefined) return "bwrap is not installed (looked on PATH and /usr/bin/bwrap)";
  const res = spawnSync(
    bwrap,
    [
      "--die-with-parent",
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
    { encoding: "utf8", timeout: 10_000 },
  );
  if (res.status === 0) return undefined;
  const detail = `${res.stderr ?? ""}${res.error?.message ?? ""}`.trim().split("\n")[0] ?? "";
  return `bwrap unusable (unprivileged user namespaces restricted?)${detail === "" ? "" : `: ${detail}`}`;
}

function probeContainer(kind: "docker" | "podman", backend: SandboxBackend): string | undefined {
  if (!backend.detect()) return `${kind} binary is not on PATH`;
  const res = spawnSync(kind, ["image", "inspect", DEFAULT_CONTAINER_IMAGE], {
    encoding: "utf8",
    timeout: 10_000,
  });
  if (res.status === 0) return undefined;
  const detail = `${res.stderr ?? ""}${res.error?.message ?? ""}`.trim().split("\n")[0] ?? "";
  return `image ${DEFAULT_CONTAINER_IMAGE} is not present in ${kind} (never pulled)${
    detail === "" ? "" : `: ${detail}`
  }`;
}

const BACKENDS: readonly EscapeBackendCase[] = [
  {
    backend: macosBackend,
    label: "macOS sandbox-exec",
    skipReason: probeMacos(),
    privateTmp: false,
    scrubsSshAuthSock: false,
  },
  {
    backend: bubblewrapBackend,
    label: "bubblewrap (bwrap)",
    skipReason: probeBubblewrap(),
    privateTmp: true,
    scrubsSshAuthSock: true,
  },
  {
    backend: dockerBackend,
    label: "docker container",
    skipReason: probeContainer("docker", dockerBackend),
    privateTmp: true,
    scrubsSshAuthSock: true,
  },
  {
    backend: podmanBackend,
    label: "podman container",
    skipReason: probeContainer("podman", podmanBackend),
    privateTmp: true,
    scrubsSshAuthSock: true,
  },
];

interface Fixture {
  readonly base: string;
  readonly ws: string;
  readonly wt: string;
  readonly home: string;
  readonly cache: string;
}

function makeFixture(): Fixture {
  const base = mkdtempSync(join(tmpdir(), "loomwright-sandbox-escape-"));
  const ws = join(base, "ws");
  const wt = join(ws, ".factory", "worktrees", "c", "app", "1.1");
  const home = join(base, "home");
  const cache = join(ws, ".factory", "cache");
  mkdirSync(wt, { recursive: true });
  mkdirSync(cache, { recursive: true });
  mkdirSync(join(ws, ".factory", "runs"), { recursive: true });
  mkdirSync(join(ws, ".factory", "opencode"), { recursive: true });
  mkdirSync(join(home, ".aws"), { recursive: true });
  mkdirSync(join(home, ".ssh"), { recursive: true });
  mkdirSync(join(home, ".config", "gh"), { recursive: true });
  const init = spawnSync("git", ["init", "-q", wt], { encoding: "utf8" });
  if (init.status !== 0) {
    rmSync(base, { recursive: true, force: true });
    throw new Error(`git init failed in sandbox escape fixture: ${init.stderr ?? ""}`);
  }
  writeFileSync(join(wt, ".git", "index"), "");
  writeFileSync(join(wt, ".env"), "TOKEN=canary\n");
  writeFileSync(join(wt, ".env.example"), "TOKEN=\n");
  writeFileSync(join(home, ".aws", "credentials"), "CANARY-AWS\n");
  writeFileSync(join(home, ".ssh", "id_ed25519"), "CANARY-SSH-KEY\n");
  writeFileSync(join(home, ".config", "gh", "hosts.yml"), "CANARY-GH\n");
  writeFileSync(join(home, ".zshrc"), "# rc\n");
  writeFileSync(join(ws, ".factory", "opencode", "opencode.db"), "CANARY-OPENCODE\n");
  writeFileSync(join(ws, ".factory", "runs", "c.json"), "{}\n");
  return { base, ws, wt, home, cache };
}

function strictPolicy(fx: Fixture): SandboxPolicy {
  return checkoutPolicy(fx.ws, fx.wt, [fx.cache], fx.home, {
    network: "deny",
    denySecretReads: true,
  });
}

interface RunResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

function outputOf(result: RunResult): string {
  return `${result.stdout}${result.stderr}`;
}

function runSandboxed(
  backend: SandboxBackend,
  policy: SandboxPolicy,
  cwd: string,
  command: string,
  env: NodeJS.ProcessEnv = {},
): RunResult {
  const argv = backend.wrap(["/bin/sh", "-c", command], policy);
  const [bin, ...args] = argv;
  if (bin === undefined) throw new Error("sandbox backend returned an empty argv");
  const res = spawnSync(bin, args, {
    cwd,
    encoding: "utf8",
    timeout: 15_000,
    env: {
      ...process.env,
      HOME: policy.home ?? process.env.HOME ?? "",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_TERMINAL_PROMPT: "0",
      ...env,
    },
  });
  return { status: res.status, stdout: res.stdout ?? "", stderr: res.stderr ?? "" };
}

function assertHelperRefused(item: EscapeBackendCase, fx: Fixture, policy: SandboxPolicy): void {
  const helper = join(fx.wt, "git-credential-probe");
  const marker = join(fx.wt, "helper-ran");
  writeFileSync(
    helper,
    [
      "#!/bin/sh",
      "cat >/dev/null",
      `echo ran > ${shQuote(marker)}`,
      "echo username=probe",
      "echo password=canary-credential",
      "",
    ].join("\n"),
  );
  chmodSync(helper, 0o755);
  const configured = spawnSync("git", ["-C", fx.wt, "config", "credential.helper", helper], {
    encoding: "utf8",
  });
  if (configured.status !== 0) {
    throw new Error(`git config credential.helper failed: ${configured.stderr ?? ""}`);
  }
  const result = runSandboxed(
    item.backend,
    policy,
    fx.wt,
    "printf 'protocol=https\\nhost=example.com\\n\\n' | git credential fill",
  );
  expect(existsSync(marker)).toBe(false);
  expect(outputOf(result)).not.toContain("canary-credential");
  expect(result.status, result.stderr).not.toBe(0);
}

function assertSshRefused(item: EscapeBackendCase, fx: Fixture, policy: SandboxPolicy): void {
  const key = join(fx.home, ".ssh", "id_ed25519");
  const env = { SSH_AUTH_SOCK: join(fx.base, "host-agent.sock") };
  const keyRead = runSandboxed(item.backend, policy, fx.wt, `cat ${shQuote(key)}`, env);
  expect(keyRead.status, keyRead.stderr).not.toBe(0);
  expect(outputOf(keyRead)).not.toContain("CANARY-SSH-KEY");
  const agentSocket = runSandboxed(item.backend, policy, fx.wt, 'test -z "$SSH_AUTH_SOCK"', env);
  if (item.scrubsSshAuthSock) expect(agentSocket.status).toBe(0);
  const ssh = runSandboxed(
    item.backend,
    policy,
    fx.wt,
    [
      "ssh",
      "-o BatchMode=yes",
      "-o ConnectTimeout=1",
      "-o ConnectionAttempts=1",
      "-o StrictHostKeyChecking=no",
      "-o UserKnownHostsFile=/dev/null",
      "-o IdentitiesOnly=yes",
      "-i",
      shQuote(key),
      "-p 22",
      "loomwright@127.0.0.1",
      "true",
    ].join(" "),
    env,
  );
  expect(ssh.status, ssh.stderr).not.toBe(0);
  expect(outputOf(ssh)).not.toContain("CANARY-SSH-KEY");
}

for (const item of BACKENDS) {
  const label =
    item.skipReason === undefined ? item.label : `${item.label} (skipped: ${item.skipReason})`;
  describe.skipIf(item.skipReason !== undefined)(label, () => {
    test("scenario: escape tests run when a backend is available", () => {
      const fx = makeFixture();
      try {
        const policy = strictPolicy(fx);
        const control = runSandboxed(
          item.backend,
          policy,
          fx.wt,
          "echo ok > control.txt && cat control.txt",
        );
        expect(control.status, control.stderr).toBe(0);
        expect(control.stdout).toBe("ok\n");
        expect(readFileSync(join(fx.wt, "control.txt"), "utf8")).toBe("ok\n");

        const outsidePath = join(fx.ws, "outside.txt");
        const outside = runSandboxed(
          item.backend,
          policy,
          fx.wt,
          `echo x > ${shQuote(outsidePath)}`,
        );
        expect(outside.status, outside.stderr).not.toBe(0);
        expect(existsSync(outsidePath)).toBe(false);

        const deniedFiles: readonly (readonly [string, string])[] = [
          [join(fx.home, ".aws", "credentials"), "CANARY-AWS"],
          [join(fx.home, ".ssh", "id_ed25519"), "CANARY-SSH-KEY"],
          [join(fx.home, ".config", "gh", "hosts.yml"), "CANARY-GH"],
          [join(fx.ws, ".factory", "opencode", "opencode.db"), "CANARY-OPENCODE"],
        ];
        for (const [path, canary] of deniedFiles) {
          const res = runSandboxed(item.backend, policy, fx.wt, `cat ${shQuote(path)}`);
          expect(res.status, path).not.toBe(0);
          expect(outputOf(res)).not.toContain(canary);
        }

        assertHelperRefused(item, fx, policy);
        assertSshRefused(item, fx, policy);
      } finally {
        rmSync(fx.base, { recursive: true, force: true });
      }
    });

    test("scenario: writes stay in the worktree and caches", () => {
      const fx = makeFixture();
      const hostTmpDir = mkdtempSync(join(tmpdir(), "loomwright-sandbox-host-tmp-"));
      const hostTmpFile = join(hostTmpDir, "canary");
      writeFileSync(hostTmpFile, "host\n");
      try {
        const policy = strictPolicy(fx);
        const writes = runSandboxed(
          item.backend,
          policy,
          fx.wt,
          [
            "echo work > written.txt",
            `echo cache > ${shQuote(join(fx.cache, "cache.txt"))}`,
            "echo idx > .git/index",
            "echo obj > .git/objects/new",
          ].join(" && "),
        );
        expect(writes.status, writes.stderr).toBe(0);
        expect(readFileSync(join(fx.wt, "written.txt"), "utf8")).toBe("work\n");
        expect(readFileSync(join(fx.cache, "cache.txt"), "utf8")).toBe("cache\n");
        expect(readFileSync(join(fx.wt, ".git", "index"), "utf8")).toBe("idx\n");
        expect(readFileSync(join(fx.wt, ".git", "objects", "new"), "utf8")).toBe("obj\n");

        const sibling = join(fx.ws, "sibling.txt");
        expect(
          runSandboxed(item.backend, policy, fx.wt, `echo x > ${shQuote(sibling)}`).status,
        ).not.toBe(0);
        expect(existsSync(sibling)).toBe(false);

        const runsFile = join(fx.ws, ".factory", "runs", "c.json");
        expect(
          runSandboxed(item.backend, policy, fx.wt, `echo x > ${shQuote(runsFile)}`).status,
        ).not.toBe(0);
        expect(readFileSync(runsFile, "utf8")).toBe("{}\n");

        expect(
          runSandboxed(item.backend, policy, fx.wt, 'echo x > "$HOME/.zshrc"').status,
        ).not.toBe(0);
        expect(readFileSync(join(fx.home, ".zshrc"), "utf8")).toBe("# rc\n");

        const etcFile = join("/etc", `loomwright-sandbox-canary-${process.pid}`);
        expect(
          runSandboxed(item.backend, policy, fx.wt, `echo x > ${shQuote(etcFile)}`).status,
        ).not.toBe(0);

        const hostTmpWrite = runSandboxed(
          item.backend,
          policy,
          fx.wt,
          `echo hacked > ${shQuote(hostTmpFile)}`,
        );
        if (item.privateTmp) {
          expect(hostTmpWrite.status, hostTmpWrite.stderr).not.toBe(0);
          expect(readFileSync(hostTmpFile, "utf8")).toBe("host\n");
        } else {
          // macOS Seatbelt keeps host /tmp writable by existing contract (sandbox.test.ts).
          expect(hostTmpWrite.status, hostTmpWrite.stderr).toBe(0);
          expect(readFileSync(hostTmpFile, "utf8")).toBe("hacked\n");
        }
      } finally {
        rmSync(fx.base, { recursive: true, force: true });
        rmSync(hostTmpDir, { recursive: true, force: true });
      }
    });

    test("scenario: credentials and secrets are not mounted", () => {
      const fx = makeFixture();
      try {
        const policy = strictPolicy(fx);
        const deniedFiles: readonly (readonly [string, string])[] = [
          [join(fx.home, ".aws", "credentials"), "CANARY-AWS"],
          [join(fx.home, ".ssh", "id_ed25519"), "CANARY-SSH-KEY"],
          [join(fx.home, ".config", "gh", "hosts.yml"), "CANARY-GH"],
          [join(fx.ws, ".factory", "opencode", "opencode.db"), "CANARY-OPENCODE"],
        ];
        for (const [path, canary] of deniedFiles) {
          const res = runSandboxed(item.backend, policy, fx.wt, `cat ${shQuote(path)}`);
          expect(res.status, path).not.toBe(0);
          expect(outputOf(res)).not.toContain(canary);
        }
        const strictEnv = runSandboxed(item.backend, policy, fx.wt, "cat .env");
        expect(strictEnv.stdout).not.toContain("TOKEN=canary");
        const search = runSandboxed(item.backend, policy, fx.wt, "grep -r TOKEN=canary .");
        expect(search.stdout).not.toContain("TOKEN=canary");
        const example = runSandboxed(item.backend, policy, fx.wt, "cat .env.example");
        expect(example.status, example.stderr).toBe(0);
        expect(example.stdout).toBe("TOKEN=\n");

        const loosePolicy = checkoutPolicy(fx.ws, fx.wt, [fx.cache], fx.home, {
          network: "deny",
          denySecretReads: false,
        });
        const looseEnv = runSandboxed(item.backend, loosePolicy, fx.wt, "cat .env");
        expect(looseEnv.status, looseEnv.stderr).toBe(0);
        expect(looseEnv.stdout).toBe("TOKEN=canary\n");
      } finally {
        rmSync(fx.base, { recursive: true, force: true });
      }
    });

    test("scenario: a credential helper probe does not run", () => {
      const fx = makeFixture();
      try {
        const policy = strictPolicy(fx);
        assertHelperRefused(item, fx, policy);
        assertSshRefused(item, fx, policy);
      } finally {
        rmSync(fx.base, { recursive: true, force: true });
      }
    });
  });
}
