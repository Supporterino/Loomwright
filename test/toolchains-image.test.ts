import { describe, expect, test } from "bun:test";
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
import { gateExecutables } from "@loomwright/core/doctor/doctor";
import { DEFAULT_CONTAINER_IMAGE } from "@loomwright/core/policy/sandbox-container";
import { parseScript, type Script } from "@loomwright/core/policy/shell-parse";
import { PROFILES } from "@loomwright/core/profiles/index";
import { parse } from "yaml";
import { parseTimings, TIMINGS_FILE, UNIT_BUDGET_MS } from "../scripts/test-unit.ts";
import {
  buildArgv,
  checkArgv,
  DEFAULT_TAG,
  NO_RUNTIME_MESSAGE,
  parseArgs,
  resolveRuntime,
} from "../scripts/toolchains-image.ts";

const repoRoot = join(import.meta.dir, "..");
const smokeScriptPath = join(repoRoot, "docker/toolchains/smoke.sh");
const dockerfile = readFileSync(join(repoRoot, "docker/toolchains/Dockerfile"), "utf8");
const code = dockerfile
  .split("\n")
  .filter((line) => !line.trimStart().startsWith("#"))
  .join("\n");

const verifyStart = dockerfile.indexOf("# Build-time verification");
const verification = verifyStart === -1 ? "" : dockerfile.slice(verifyStart);

function argValue(name: string): string | undefined {
  const match = new RegExp(`^ARG ${name}=(.+)$`, "m").exec(code);
  return match?.[1];
}

function envValue(name: string): string | undefined {
  const start = code.indexOf("ENV ");
  const end = code.indexOf("\n\n", start);
  const block = start === -1 ? "" : code.slice(start, end === -1 ? undefined : end);
  const match = new RegExp(`(?:^|\\s)${name}=([^\\s\\\\]+)`).exec(block);
  return match?.[1];
}

describe("toolchains Dockerfile", () => {
  test("scenario: Dockerfile declares every required toolchain", () => {
    const tools = [
      "node",
      "npm",
      "bun",
      "pnpm",
      "yarn",
      "python3",
      "uv",
      "ruff",
      "pyright",
      "biome",
      "prettier",
      "eslint",
      "tsc",
      "vitest",
      "jest",
      "mypy",
      "pytest",
      "go",
      "gofmt",
      "golangci-lint",
      "rustup",
      "cargo",
      "rustc",
      "rustfmt",
      "clippy",
      "helm",
      "helm-unittest",
      "yamllint",
      "kubeconform",
    ];
    for (const tool of tools) expect(code).toContain(tool);

    const aptPackages = [
      "git",
      "ca-certificates",
      "build-essential",
      "pkg-config",
      "libssl-dev",
      "libwebkit2gtk-4.1-dev",
      "libgtk-3-dev",
      "libayatana-appindicator3-dev",
      "librsvg2-dev",
      "libxdo-dev",
    ];
    for (const pkg of aptPackages) expect(code).toContain(pkg);

    const checks: Record<string, RegExp> = {
      node: /node --version/,
      npm: /npm --version/,
      bun: /bun --version/,
      pnpm: /pnpm --version/,
      yarn: /yarn --version/,
      python3: /python3 --version/,
      uv: /uv --version/,
      ruff: /ruff --version/,
      pyright: /pyright --version/,
      biome: /biome --version/,
      prettier: /prettier --version/,
      eslint: /eslint --version/,
      tsc: /tsc --version/,
      vitest: /vitest --version/,
      jest: /jest --version/,
      mypy: /mypy --version/,
      pytest: /pytest --version/,
      go: /go version/,
      gofmt: /gofmt/,
      "golangci-lint": /golangci-lint --version/,
      rustup: /rustup --version/,
      cargo: /cargo --version/,
      rustc: /rustc --version/,
      rustfmt: /rustfmt --version/,
      clippy: /cargo clippy --version/,
      helm: /helm version/,
      "helm-unittest": /helm plugin list/,
      yamllint: /yamllint --version/,
      kubeconform: /kubeconform -v/,
    };
    for (const [tool, pattern] of Object.entries(checks)) {
      expect(pattern.test(verification), `${tool} is missing from the verification layer`).toBe(
        true,
      );
    }
    expect(verification).toContain("pkg-config --exists webkit2gtk-4.1");
    expect(verification).toContain("git --version");
  });

  test("scenario: versions are pinned and downloads are not floating", () => {
    expect(code).toMatch(/^FROM .+:\S+@sha256:[0-9a-f]{64}$/m);
    expect(code).not.toMatch(/\blatest\b/);

    const versions = [
      "NODE_VERSION",
      "BUN_VERSION",
      "PNPM_VERSION",
      "YARN_VERSION",
      "PYRIGHT_VERSION",
      "UV_VERSION",
      "RUFF_VERSION",
      "MYPY_VERSION",
      "PYTEST_VERSION",
      "YAMLLINT_VERSION",
      "GO_VERSION",
      "GOLANGCI_LINT_VERSION",
      "RUSTUP_VERSION",
      "RUST_VERSION",
      "HELM_VERSION",
      "HELM_UNITTEST_VERSION",
      "KUBECONFORM_VERSION",
    ];
    for (const name of versions) {
      expect(argValue(name), name).toMatch(/^\d+\.\d+\.\d+$/);
    }
    expect(argValue("BUN_VERSION")).toBe("1.4.4");

    const urls = code.match(/https?:\/\/[^\s"']+/g) ?? [];
    expect(urls.length).toBeGreaterThanOrEqual(9);
    for (const url of urls) {
      expect(url, url).toMatch(/\$\{[A-Z0-9_]+_VERSION\}/);
      expect(url, url).not.toMatch(/\/(latest|main|master)(\/|$)/);
      expect(url, url).not.toMatch(/:latest(?:\/|$)/);
    }

    const downloads = code.match(/curl -fsSL -o /g) ?? [];
    const checksums = code.match(/sha256sum -c -/g) ?? [];
    expect(downloads.length).toBeGreaterThanOrEqual(9);
    expect(checksums.length).toBe(downloads.length);
    const shaArgs = code.match(/^ARG [A-Z0-9_]+_SHA256_(?:AMD64|ARM64)=[0-9a-f]{64}$/gm) ?? [];
    expect(shaArgs.length).toBe(downloads.length * 2);

    expect(code).toMatch(/pnpm@\$\{PNPM_VERSION\}/);
    expect(code).toMatch(/@yarnpkg\/cli-dist@\$\{YARN_VERSION\}/);
    expect(code).toMatch(/pyright@\$\{PYRIGHT_VERSION\}/);
    expect(code).toMatch(/ruff==\$\{RUFF_VERSION\}/);
    expect(code).toMatch(/mypy==\$\{MYPY_VERSION\}/);
    expect(code).toMatch(/pytest==\$\{PYTEST_VERSION\}/);
    expect(code).toMatch(/yamllint==\$\{YAMLLINT_VERSION\}/);
  });

  test("scenario: Swift is excluded and documented", () => {
    expect(dockerfile).toMatch(/Swift profile requires macOS and Xcode/i);
    expect(code).not.toMatch(/\b(swift|xcode|xcodegen|xcodebuild|swiftformat|swiftlint)\b/i);
  });

  test("scenario: the image carries no credentials, sockets or host home", () => {
    expect(code).not.toMatch(/^(COPY|ADD)\s/m);
    expect(code).not.toMatch(/--secret|--ssh|--mount=type=secret/i);
    expect(code).not.toMatch(/docker\.sock|containerd\.sock/i);
    expect(code).not.toMatch(/\/root\b|\/home\b/);
    expect(code).not.toMatch(/opencode|openspec|graphify/i);
    expect(code).not.toMatch(/\.ssh|id_rsa|\.aws|\.git-credentials/i);
    expect(code).not.toMatch(/TOKEN|PASSWORD|SECRET|API_KEY|CREDENTIAL/i);

    for (const match of code.matchAll(/^ARG (\w+)=/gm)) {
      const name = match[1];
      expect(name, name).toMatch(/_(VERSION|SHA256_AMD64|SHA256_ARM64)$/);
    }
  });

  test("scenario: environment defaults point at tool directories and /tmp", () => {
    const path = envValue("PATH");
    expect(path).toBeDefined();
    for (const dir of [
      "/opt/node/bin",
      "/opt/bun/bin",
      "/opt/npm-tools/bin",
      "/opt/uv",
      "/opt/pyvenv/bin",
      "/opt/go/bin",
      "/opt/golangci-lint",
      "/opt/kubeconform",
      "/opt/helm/bin",
      "/opt/cargo/bin",
    ]) {
      expect(path, dir).toContain(dir);
    }

    for (const name of [
      "HOME",
      "TMPDIR",
      "XDG_CACHE_HOME",
      "npm_config_cache",
      "npm_config_store_dir",
      "BUN_INSTALL_CACHE_DIR",
      "YARN_CACHE_FOLDER",
      "UV_CACHE_DIR",
      "GOMODCACHE",
      "GOCACHE",
      "GOLANGCI_LINT_CACHE",
      "CARGO_HOME",
      "CARGO_TARGET_DIR",
      "HELM_CACHE_HOME",
      "HELM_CONFIG_HOME",
      "HELM_DATA_HOME",
    ]) {
      const value = envValue(name);
      expect(value, name).toBeDefined();
      expect(value?.startsWith("/tmp"), name).toBe(true);
    }
    expect(envValue("RUSTUP_HOME")).toBe("/opt/rustup");
    expect(envValue("HELM_PLUGINS")).toBe("/opt/helm/plugins");
  });

  test("scenario: arbitrary uid can run tools on a read-only root", () => {
    expect(code).toContain("chmod -R a+rX /opt");
    expect(code).not.toMatch(/^USER\s/m);
    expect(code).not.toMatch(/\/root\b|\/home\b/);
    expect(code).not.toMatch(/chmod[^\n]*(?:a\+w|o\+w|777)/);
    expect(code).not.toMatch(/^VOLUME\s/m);

    for (const match of code.matchAll(/ln -s (\S+) \/usr\/local\/bin\//g)) {
      const target = match[1];
      expect(target, target).toMatch(/^\/opt\//);
    }
    expect(verification).toContain("node --version");
    expect(envValue("HOME")).toBe("/tmp");
    expect(envValue("TMPDIR")).toBe("/tmp");
  });

  test("scenario: architecture resolves from TARGETARCH or the host uname", () => {
    expect(code).not.toMatch(/TARGETARCH:-amd64/);
    const resolutions = code.match(/arch="\$\{TARGETARCH:-\$\(uname -m\)\}"/g) ?? [];
    expect(resolutions.length).toBe(8);
    const mappings = code.match(
      /case "\$arch" in x86_64\|amd64\) arch=amd64 ;; aarch64\|arm64\) arch=arm64 ;; esac;/g,
    );
    expect(mappings?.length).toBe(8);

    const script = `
set -eu
resolve() {
  arch="\${TARGETARCH:-$(uname -m)}"
  case "$arch" in x86_64|amd64) arch=amd64 ;; aarch64|arm64) arch=arm64 ;; esac
  printf '%s' "$arch"
}
`;
    for (const [target, uname, expected] of [
      ["amd64", "aarch64", "amd64"],
      ["arm64", "x86_64", "arm64"],
      ["", "x86_64", "amd64"],
      ["", "aarch64", "arm64"],
    ] as const) {
      const scriptDir = mkdtempSync(join(tmpdir(), "toolchains-arch-"));
      try {
        const binDir = join(scriptDir, "bin");
        mkdirSync(binDir);
        const stub = join(binDir, "uname");
        writeFileSync(stub, `#!/bin/sh\nprintf '%s\\n' '${uname}'\n`);
        chmodSync(stub, 0o755);
        const run = spawnSync("sh", ["-c", `${script}\nresolve`], {
          env: {
            PATH: `${binDir}:/usr/bin:/bin`,
            ...(target === "" ? {} : { TARGETARCH: target }),
          },
          encoding: "utf8",
        });
        expect(run.status, run.stderr).toBe(0);
        expect(run.stdout).toBe(expected);
      } finally {
        rmSync(scriptDir, { recursive: true, force: true });
      }
    }
  });
});

describe("toolchains smoke script", () => {
  const smokeScript = readFileSync(smokeScriptPath, "utf8");
  const smokeCode = smokeScript
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("#"))
    .join("\n");

  const stubTools = [
    "node",
    "npm",
    "bun",
    "pnpm",
    "yarn",
    "python3",
    "uv",
    "ruff",
    "pyright",
    "biome",
    "prettier",
    "eslint",
    "tsc",
    "vitest",
    "jest",
    "mypy",
    "pytest",
    "go",
    "gofmt",
    "golangci-lint",
    "rustup",
    "cargo",
    "rustc",
    "rustfmt",
    "helm",
    "yamllint",
    "kubeconform",
    "git",
    "pkg-config",
  ];

  const trueBinary =
    ["/usr/bin/true", "/bin/true"].find((path) => existsSync(path)) ?? "/usr/bin/true";
  const chmodBinary =
    ["/bin/chmod", "/usr/bin/chmod"].find((path) => existsSync(path)) ?? "/bin/chmod";

  // The image's PATH has coreutils; the smoke script chmods the TMPDIR exec probe.
  function addChmod(binDir: string): void {
    symlinkSync(chmodBinary, join(binDir, "chmod"));
  }

  function writeStub(binDir: string, name: string, body?: string): void {
    const path = join(binDir, name);
    rmSync(path, { force: true });
    if (body === undefined) {
      // A symlink to true starts far faster than a #!/bin/sh stub per check.
      symlinkSync(trueBinary, path);
      return;
    }
    writeFileSync(path, body);
    chmodSync(path, 0o755);
  }

  function runSmoke(binDir: string, tmpDir: string) {
    return spawnSync("/bin/sh", [smokeScriptPath], {
      env: { PATH: binDir, HOME: tmpDir, TMPDIR: tmpDir },
      encoding: "utf8",
    });
  }

  test("scenario: smoke script covers every required binary", () => {
    expect(smokeScript.split("\n")[0]).toBe("#!/bin/sh");

    const checks: Record<string, RegExp> = {
      node: /node --version/,
      npm: /npm --version/,
      bun: /bun --version/,
      pnpm: /pnpm --version/,
      yarn: /yarn --version/,
      python3: /python3 --version/,
      uv: /uv --version/,
      ruff: /ruff --version/,
      pyright: /pyright --version/,
      biome: /biome --version/,
      prettier: /prettier --version/,
      eslint: /eslint --version/,
      tsc: /tsc --version/,
      vitest: /vitest --version/,
      jest: /jest --version/,
      mypy: /mypy --version/,
      pytest: /pytest --version/,
      go: /go version/,
      gofmt: /printf 'package main\\n' \| gofmt/,
      "golangci-lint": /golangci-lint --version/,
      rustup: /rustup --version/,
      cargo: /cargo --version/,
      rustc: /rustc --version/,
      rustfmt: /rustfmt --version/,
      clippy: /cargo clippy --version/,
      helm: /helm version/,
      "helm-unittest": /helm plugin list/,
      yamllint: /yamllint --version/,
      kubeconform: /kubeconform -v/,
      git: /git --version/,
      "pkg-config": /pkg-config --version/,
      webkit2gtk: /pkg-config --exists webkit2gtk-4\.1/,
    };
    for (const [tool, pattern] of Object.entries(checks)) {
      expect(pattern.test(smokeCode), `${tool} is missing from the smoke script`).toBe(true);
    }
  });

  test("scenario: arbitrary uid can run tools on a read-only root checks TMPDIR exec", () => {
    expect(smokeCode).toContain("smoke-exec.sh");
    expect(smokeCode).toMatch(/--tmpfs \/tmp:rw,exec/);
    expect(smokeCode).toMatch(/exec_output=\$\("\$exec_script" 2>&1\)/);
    expect(smokeCode).not.toMatch(/\bsh\s+"\$exec_script"/);

    const binDir = mkdtempSync(join(tmpdir(), "loomwright-smoke-exec-"));
    const tmpDir = mkdtempSync(join(tmpdir(), "loomwright-smoke-tmp-"));
    try {
      for (const tool of stubTools) writeStub(binDir, tool);
      addChmod(binDir);
      writeStub(
        binDir,
        "helm",
        '#!/bin/sh\nif [ "$1" = "plugin" ] && [ "$2" = "list" ]; then printf "unittest\\t0.0.0\\n"; fi\nexit 0\n',
      );

      const ok = runSmoke(binDir, tmpDir);
      expect(ok.status, ok.stderr).toBe(0);

      // A directory in place of the script makes the write and exec fail.
      rmSync(join(tmpDir, "smoke-exec.sh"), { force: true });
      mkdirSync(join(tmpDir, "smoke-exec.sh"));
      const denied = runSmoke(binDir, tmpDir);
      expect(denied.status).not.toBe(0);
      expect(denied.stderr).toContain("--tmpfs /tmp:rw,exec");
    } finally {
      rmSync(binDir, { recursive: true, force: true });
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("scenario: smoke script fails on a missing tool", () => {
    const binDir = mkdtempSync(join(tmpdir(), "loomwright-smoke-"));
    const tmpDir = mkdtempSync(join(tmpdir(), "loomwright-smoke-tmp-"));
    try {
      for (const tool of stubTools) writeStub(binDir, tool);
      addChmod(binDir);
      writeStub(
        binDir,
        "helm",
        '#!/bin/sh\nif [ "$1" = "plugin" ] && [ "$2" = "list" ]; then printf "unittest\\t0.0.0\\n"; fi\nexit 0\n',
      );

      const ok = runSmoke(binDir, tmpDir);
      expect(ok.status, ok.stderr).toBe(0);

      rmSync(join(binDir, "node"));
      const missingFirst = runSmoke(binDir, tmpDir);
      expect(missingFirst.status).not.toBe(0);
      expect(missingFirst.stderr).toContain("node");

      writeStub(binDir, "node");
      writeStub(binDir, "ruff", '#!/bin/sh\necho "broken ruff" >&2\nexit 9\n');
      const failing = runSmoke(binDir, tmpDir);
      expect(failing.status).not.toBe(0);
      expect(failing.stderr).toContain("ruff");
      expect(failing.stderr).toContain("broken ruff");

      writeStub(binDir, "ruff");
      writeStub(binDir, "helm", "#!/bin/sh\nexit 0\n");
      const missingPlugin = runSmoke(binDir, tmpDir);
      expect(missingPlugin.status).not.toBe(0);
      expect(missingPlugin.stderr).toContain("helm-unittest");
    } finally {
      rmSync(binDir, { recursive: true, force: true });
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("toolchains image documentation", () => {
  const read = (...parts: string[]): string => readFileSync(join(repoRoot, ...parts), "utf8");

  test("scenario: configuration guide documents the build and check commands", () => {
    const page = read("docs/guide/configuration.md");
    const imageRow =
      page.split("\n").find((line) => line.startsWith("| `security.container.image`")) ?? "";
    expect(imageRow).toContain("must contain the repository toolchains");
    expect(imageRow).toContain("does not build images");
    expect(imageRow).toContain("--pull=never");

    expect(page).toContain("## Build the container image");
    const section = page.split("## Build the container image")[1]?.split("\n## ")[0] ?? "";
    for (const term of [
      "bun run image:build",
      "bun run image:check",
      "docker/toolchains/Dockerfile",
      "docker/toolchains/smoke.sh",
    ])
      expect(section, term).toContain(term);
    expect(section).toContain("never builds or pulls images");
    expect(section).toContain("--pull=never");
  });

  test("scenario: install and troubleshooting pages cover the default image", () => {
    const install = read("docs/guide/install.md");
    expect(install).toContain("bun run image:build");
    expect(install).toContain("does not build images");
    expect(install).toContain("never builds or pulls images");
    expect(install).toMatch(/^1\. /m);
    expect(install).toContain("../cli.md");

    const troubleshooting = read("docs/guide/troubleshooting.md");
    const missingImageRow =
      troubleshooting
        .split("\n")
        .find(
          (line) =>
            line.startsWith("|") &&
            line.includes("loomwright/toolchains:latest") &&
            line.includes("image"),
        ) ?? "";
    expect(missingImageRow).toContain("loomwright/toolchains:latest");
    expect(missingImageRow).toContain("bun run image:build");
    expect(missingImageRow).toContain("--pull=never");
    expect(missingImageRow).toContain("never builds or pulls images");
    expect(troubleshooting).toMatch(/^1\. /m);
    expect(troubleshooting).toContain("../cli.md");
  });

  // scenario: ADR-0066 is valid and indexed
  test("scenario: ADR-0066 is valid and indexed", () => {
    const adr = read("docs/decisions/0066-toolchains-container-image.md");
    expect(adr.startsWith("# 0066 — ")).toBe(true);
    for (const section of ["## Context", "## Decision", "## Consequences"])
      expect(adr).toContain(section);
    expect(adr).not.toContain("Loomwright");
    expect(read("docs/decisions/README.md")).toContain(
      "| [0066](0066-toolchains-container-image.md)",
    );
  });

  // scenario: ADR-0066 records contents, pinning, trust and non-goals
  test("scenario: ADR-0066 records contents, pinning, trust and non-goals", () => {
    const adr = read("docs/decisions/0066-toolchains-container-image.md");
    for (const term of [
      "Node 24.24.0",
      "npm",
      "Bun 1.4.4",
      "pnpm",
      "Yarn",
      "python3",
      "uv",
      "ruff",
      "pyright",
      "mypy",
      "pytest",
      "Go",
      "gofmt",
      "golangci-lint",
      "rustup",
      "cargo",
      "rustc",
      "rustfmt",
      "clippy",
      "helm",
      "helm-unittest",
      "yamllint",
      "kubeconform",
      "Tauri",
      "webkit2gtk",
      "pkg-config",
      "Swift",
      "Xcode",
    ])
      expect(adr, term).toContain(term);
    expect(adr).toContain(
      "ubuntu:24.04@sha256:541f4bc68ba6724c7bbf055e3f8e9fd1be134f690a5521a22e7904249ed82f09",
    );
    expect(adr).toContain("pinned");
    expect(adr).toContain("checksum");
    expect(adr).toContain("no credentials");
    expect(adr).toContain("host home");
    expect(adr).toContain("operator-supplied and trusted");
    expect(adr).toContain("never built or pulled by the backend");
    for (const term of [
      "Registry publishing",
      "Swift/macOS/Windows",
      "runtime image build or pull",
      "sandbox config changes",
    ])
      expect(adr, term).toContain(term);
  });
});

interface Step {
  readonly run?: string;
  readonly uses?: string;
  readonly with?: Record<string, unknown>;
}

interface Job {
  readonly "runs-on"?: string;
  readonly "timeout-minutes"?: number;
  readonly permissions?: Record<string, unknown>;
  readonly steps?: readonly Step[];
}

interface Workflow {
  readonly on?: Record<string, unknown>;
  readonly true?: Record<string, unknown>;
  readonly permissions?: Record<string, unknown>;
  readonly jobs: Record<string, Job>;
}

describe("toolchains image wiring", () => {
  const workflowText = readFileSync(
    join(repoRoot, ".github/workflows/toolchains-image.yml"),
    "utf8",
  );
  const workflow = parse(workflowText) as Workflow;
  // YAML 1.1 parsers turn the `on` key into boolean true.
  const triggers = workflow.on ?? workflow.true ?? {};

  test("scenario: package scripts and changeset exist", () => {
    const manifest: unknown = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8"));
    if (
      typeof manifest !== "object" ||
      manifest === null ||
      !("scripts" in manifest) ||
      typeof manifest.scripts !== "object" ||
      manifest.scripts === null
    ) {
      throw new Error("package.json has no scripts map");
    }
    expect(manifest.scripts).toMatchObject({
      "image:build": "bun scripts/toolchains-image.ts build",
      "image:check": "bun scripts/toolchains-image.ts check",
    });

    const changelog = readFileSync(join(repoRoot, "packages/cli/CHANGELOG.md"), "utf8");
    const start = changelog.indexOf("## 1.10.0");
    expect(start).toBeGreaterThan(-1);
    const next = changelog.indexOf("## 1.9.0", start + 1);
    const section = changelog.slice(start, next === -1 ? undefined : next);
    expect(section).toMatch(/### Minor Changes[\s\S]*toolchains image/i);
  });

  test("scenario: workflow triggers cover the image paths", () => {
    const paths = [
      "docker/toolchains/**",
      "scripts/toolchains-image.ts",
      "package.json",
      ".github/workflows/toolchains-image.yml",
    ];
    const pullRequest = triggers.pull_request as { paths?: string[] } | undefined;
    const push = triggers.push as { branches?: string[]; paths?: string[] } | undefined;
    expect(pullRequest?.paths).toEqual(paths);
    expect(push?.branches).toEqual(["main"]);
    expect(push?.paths).toEqual(paths);
    expect(triggers).toHaveProperty("workflow_dispatch");
  });

  test("scenario: workflow runs read-only and never publishes", () => {
    expect(workflow.permissions).toEqual({});
    const jobs = Object.values(workflow.jobs);
    expect(jobs.length).toBeGreaterThan(0);
    const runs = jobs.flatMap((job) => (job.steps ?? []).map((step) => step.run ?? ""));
    expect(runs).toContain("bun run image:build");
    expect(runs).toContain("bun run image:check");
    for (const job of jobs) {
      expect(job["runs-on"]).toBe("ubuntu-24.04");
      expect(job["timeout-minutes"]).toBeGreaterThan(0);
      expect(job.permissions).toEqual({ contents: "read" });
      const steps = job.steps ?? [];
      const checkout = steps.find((step) => step.uses?.startsWith("actions/checkout@"));
      expect(checkout?.uses).toBe("actions/checkout@v7");
      expect(checkout?.with?.["persist-credentials"]).toBe(false);
      expect(steps.some((step) => step.uses === "oven-sh/setup-bun@v2")).toBe(true);
    }
    expect(workflowText).not.toMatch(/docker\/login-action|podman login|docker login/);
    expect(workflowText).not.toMatch(/docker\s+push|podman\s+push|npm\s+publish/);
  });
});

const LINUX_PROFILES = ["typescript", "react", "python", "go", "rust", "helm", "tauri"] as const;

/** Command words of every simple command in a shell string, via the policy shell parser. */
function shellCommands(source: string): string[][] {
  const out: string[][] = [];
  const names = new Set(gateExecutables(source));
  const walk = (script: Script): void => {
    for (const pipeline of script.pipelines) {
      for (const command of pipeline.commands) {
        if (command.kind === "subshell") {
          walk(command.script);
          continue;
        }
        for (const sub of command.substitutions) walk(sub);
        const [name] = command.words;
        if (name !== undefined && names.has(name)) out.push(command.words);
      }
    }
  };
  try {
    walk(parseScript(source));
  } catch {
    // An unparsable command contributes no commands.
  }
  return out;
}

function profileCommands(
  ids: readonly (typeof LINUX_PROFILES)[number][],
  options: { readonly install: boolean; readonly gates: boolean },
): string[][] {
  const out: string[][] = [];
  for (const id of ids) {
    const profile = PROFILES[id];
    if (options.gates) {
      for (const candidates of Object.values(profile.gates)) {
        for (const candidate of candidates) {
          out.push(...shellCommands(candidate.command));
          if (candidate.scoped !== undefined) out.push(...shellCommands(candidate.scoped));
        }
      }
    }
    if (options.install) {
      for (const step of profile.install) out.push(...shellCommands(step.command));
    }
  }
  return out;
}

function programsFromCommands(commands: readonly (readonly string[])[]): Set<string> {
  const programs = new Set<string>();
  for (const tokens of commands) {
    const [command, subcommand] = tokens;
    if (command === undefined) continue;
    programs.add(command);
    if (command === "cargo" && subcommand !== undefined) {
      if (subcommand === "fmt") programs.add("rustfmt");
      else if (subcommand === "clippy") programs.add("clippy");
      else if (subcommand === "check" || subcommand === "test" || subcommand === "build") {
        programs.add("rustc");
      }
    }
    if (command === "helm" && subcommand === "unittest") programs.add("helm-unittest");
  }
  return programs;
}

function hasToken(text: string, token: string): boolean {
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|[^A-Za-z0-9_-])${escaped}(?:$|[^A-Za-z0-9_-])`, "i").test(text);
}

describe("toolchains image profile parity", () => {
  const smokeText = readFileSync(smokeScriptPath, "utf8");
  const smokeCode = smokeText
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("#"))
    .join("\n");

  test("scenario: parity with profile gate commands", () => {
    const commands = profileCommands(LINUX_PROFILES, { install: true, gates: true });
    const programs = programsFromCommands(commands);
    const expected = [
      "biome",
      "prettier",
      "eslint",
      "tsc",
      "vitest",
      "jest",
      "bun",
      "npm",
      "pnpm",
      "yarn",
      "ruff",
      "pyright",
      "mypy",
      "pytest",
      "uv",
      "go",
      "gofmt",
      "golangci-lint",
      "cargo",
      "rustfmt",
      "rustc",
      "clippy",
      "node",
      "yamllint",
      "helm",
      "kubeconform",
      "helm-unittest",
    ];
    expect([...programs].sort()).toEqual([...expected].sort());

    expect(programs).toContain("bun");

    for (const tool of programs) {
      expect(hasToken(code, tool), `${tool} is missing from the Dockerfile`).toBe(true);
      expect(hasToken(smokeCode, tool), `${tool} is missing from the smoke script`).toBe(true);
    }

    for (const tool of ["swift", "xcodebuild", "xcodegen", "swiftformat", "swiftlint"]) {
      expect(hasToken(code, tool), `${tool} is installed in the Dockerfile`).toBe(false);
      expect(hasToken(smokeCode, tool), `${tool} is checked by the smoke script`).toBe(false);
    }
    expect(dockerfile).toMatch(/Swift profile requires macOS and Xcode/i);
  });

  test("scenario: tests never use a container runtime or network", () => {
    const suiteSource = readFileSync(join(repoRoot, "test/toolchains-image.test.ts"), "utf8");
    expect(resolveRuntime(undefined, () => false)).toBeUndefined();
    expect(suiteSource).not.toMatch(/\bfetch\s*\(|node:(?:http|https|net|tls)\b/);
    expect(suiteSource).not.toMatch(
      /(?:spawnSync|execFileSync|execSync|execFile|spawn)\s*\(\s*["'`](?:docker|podman)\b/,
    );
  });

  test("scenario: docs and timings are covered", () => {
    for (const page of [
      "docs/guide/configuration.md",
      "docs/guide/install.md",
      "docs/guide/troubleshooting.md",
    ]) {
      expect(readFileSync(join(repoRoot, page), "utf8"), page).toContain("bun run image:build");
    }
    const timings = parseTimings(readFileSync(join(repoRoot, TIMINGS_FILE), "utf8"));
    const recorded = timings["test/toolchains-image.test.ts"];
    expect(typeof recorded, "test/toolchains-image.test.ts is not recorded in timings").toBe(
      "number",
    );
    if (typeof recorded === "number") {
      expect(Number.isFinite(recorded)).toBe(true);
      expect(recorded).toBeLessThanOrEqual(UNIT_BUDGET_MS);
    }
  });
});

describe("toolchains image script", () => {
  test("scenario: build argv names the Dockerfile and tag", () => {
    expect(DEFAULT_TAG).toBe(DEFAULT_CONTAINER_IMAGE);
    expect(DEFAULT_TAG).toBe("loomwright/toolchains:latest");
    for (const runtime of ["docker", "podman"] as const) {
      expect(buildArgv(runtime)).toEqual([
        runtime,
        "build",
        "-t",
        DEFAULT_TAG,
        "-f",
        "docker/toolchains/Dockerfile",
        "docker/toolchains",
      ]);
    }
  });

  test("scenario: tags and runtimes can be overridden", () => {
    const parsed = parseArgs(["build", "--tag", "repo/toolchains:test", "--runtime", "podman"]);
    expect(parsed).toEqual({
      mode: "build",
      tag: "repo/toolchains:test",
      runtime: "podman",
    });
    const runtime = resolveRuntime(parsed.runtime, () => true);
    expect(runtime).toBe("podman");
    expect(buildArgv(runtime ?? "podman", parsed.tag)).toContain("repo/toolchains:test");
    expect(buildArgv(runtime ?? "podman", parsed.tag)[0]).toBe("podman");

    expect(resolveRuntime(undefined, (binary) => binary === "docker")).toBe("docker");
    expect(resolveRuntime(undefined, (binary) => binary === "podman")).toBe("podman");
    expect(resolveRuntime(undefined, () => false)).toBeUndefined();
    expect(NO_RUNTIME_MESSAGE).toContain("docker");
    expect(NO_RUNTIME_MESSAGE).toContain("podman");

    expect(parseArgs(["check"])).toEqual({ mode: "check", tag: DEFAULT_TAG });
    expect(() => parseArgs(["run"])).toThrow("unknown mode");
    expect(() => parseArgs(["build", "--pull"])).toThrow("unknown option");
    expect(() => parseArgs(["build", "--tag", "--runtime"])).toThrow();
  });

  test("scenario: tags and runtimes can be overridden through the CLI", () => {
    const binDir = mkdtempSync(join(tmpdir(), "loomwright-image-runtime-"));
    try {
      const logPath = join(binDir, "stub.log");
      for (const runtime of ["docker", "podman"]) {
        writeFileSync(
          join(binDir, runtime),
          ["#!/bin/sh", `printf "%s\\n" "${runtime}" "$@" >> "$STUB_LOG"`, "exit 0", ""].join("\n"),
        );
        chmodSync(join(binDir, runtime), 0o755);
      }

      const tag = "repo/toolchains:test";
      const result = spawnSync(
        process.execPath,
        [
          join(repoRoot, "scripts/toolchains-image.ts"),
          "build",
          "--tag",
          tag,
          "--runtime",
          "podman",
        ],
        {
          env: {
            ...process.env,
            PATH: `${binDir}:${process.env.PATH ?? ""}`,
            STUB_LOG: logPath,
          },
          encoding: "utf8",
        },
      );
      expect(result.status).toBe(0);
      const invoked = readFileSync(logPath, "utf8").trim().split("\n");
      expect(invoked).toEqual(["podman", ...buildArgv("podman", tag).slice(1)]);

      const missing = spawnSync(
        process.execPath,
        [join(repoRoot, "scripts/toolchains-image.ts"), "build"],
        { env: { ...process.env, PATH: "" }, encoding: "utf8" },
      );
      expect(missing.status).toBe(1);
      expect(missing.stderr).toContain("docker");
      expect(missing.stderr).toContain("podman");
    } finally {
      rmSync(binDir, { recursive: true, force: true });
    }
  });

  test("scenario: check argv uses the hardened flags", () => {
    for (const runtime of ["docker", "podman"] as const) {
      const argv = checkArgv(runtime, "loomwright/toolchains:test");
      expect(argv[0]).toBe(runtime);
      expect(argv.slice(0, 2)).toEqual([runtime, "run"]);
      expect(argv).toContain("--pull=never");
      expect(argv).toContain("--read-only");
      expect(argv).toContain("--user");
      expect(argv).toContain("1000:1000");
      expect(argv).toContain("--tmpfs");
      expect(argv).toContain("/tmp:rw,exec");
      expect(argv).toContain("--network");
      expect(argv).toContain("none");
      expect(argv).not.toContain("build");
      expect(argv).not.toContain("pull");
      expect(argv).not.toContain("$HOME");
      expect(argv.join(" ")).not.toContain("$HOME");
      const mount = argv[argv.indexOf("-v") + 1] ?? "";
      expect(mount).toMatch(/\/docker\/toolchains\/smoke\.sh:\/smoke\.sh:ro,z$/);
    }
  });

  test("scenario: image check runs hardened and never pulls", () => {
    const argv = checkArgv(
      "docker",
      "loomwright/toolchains:test",
      "/repo/docker/toolchains/smoke.sh",
    );
    expect(argv).toEqual([
      "docker",
      "run",
      "--rm",
      "--pull=never",
      "--read-only",
      "--user",
      "1000:1000",
      "--tmpfs",
      "/tmp:rw,exec",
      "--network",
      "none",
      "-v",
      "/repo/docker/toolchains/smoke.sh:/smoke.sh:ro,z",
      "loomwright/toolchains:test",
      "sh",
      "/smoke.sh",
    ]);
    expect(argv).not.toContain("build");
    expect(argv).not.toContain("pull");
    expect(argv.join(" ")).not.toContain("$HOME");

    const defaultMount = checkArgv("podman")[argv.indexOf("-v") + 1] ?? "";
    expect(defaultMount.startsWith("/")).toBe(true);
    expect(defaultMount.endsWith("docker/toolchains/smoke.sh:/smoke.sh:ro,z")).toBe(true);

    const binDir = mkdtempSync(join(tmpdir(), "loomwright-image-check-"));
    try {
      const logPath = join(binDir, "stub.log");
      writeFileSync(
        join(binDir, "docker"),
        [
          "#!/bin/sh",
          'printf "%s\\n" "$@" >> "$STUB_LOG"',
          'echo "Unable to find image locally" >&2',
          "exit 125",
          "",
        ].join("\n"),
      );
      chmodSync(join(binDir, "docker"), 0o755);

      const result = spawnSync(
        process.execPath,
        [
          join(repoRoot, "scripts/toolchains-image.ts"),
          "check",
          "--runtime",
          "docker",
          "--tag",
          "loomwright/toolchains:missing",
        ],
        {
          env: {
            ...process.env,
            PATH: `${binDir}:${process.env.PATH ?? ""}`,
            STUB_LOG: logPath,
          },
          encoding: "utf8",
        },
      );
      expect(result.status).toBe(125);

      const invoked = readFileSync(logPath, "utf8").trim().split("\n");
      expect(invoked).toEqual(checkArgv("docker", "loomwright/toolchains:missing").slice(1));
      expect(invoked).not.toContain("pull");
      expect(invoked).not.toContain("build");
    } finally {
      rmSync(binDir, { recursive: true, force: true });
    }
  });
});
