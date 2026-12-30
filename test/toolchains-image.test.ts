import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const repoRoot = join(import.meta.dir, "..");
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
});
