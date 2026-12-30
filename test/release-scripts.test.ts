import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_CONTAINER_IMAGE } from "@loomwright/core/policy/sandbox-container";
import { changelogSection } from "../scripts/changelog-section.ts";
import { checkTarball } from "../scripts/check-tarball.ts";
import { syncVersionText } from "../scripts/sync-version.ts";
import {
  buildArgv,
  checkArgv,
  DEFAULT_TAG,
  NO_RUNTIME_MESSAGE,
  parseArgs,
  resolveRuntime,
} from "../scripts/toolchains-image.ts";

const CI_WORKFLOW = readFileSync(join(import.meta.dir, "../.github/workflows/ci.yml"), "utf8");
const RELEASE_WORKFLOW = readFileSync(
  join(import.meta.dir, "../.github/workflows/release.yml"),
  "utf8",
);
const E2E_WORKFLOW = readFileSync(join(import.meta.dir, "../.github/workflows/e2e.yml"), "utf8");

const CHANGELOG = `# Changelog

## 0.3.0

### Minor Changes

- Add a thing.

## 0.2.0

### Added

- Older thing.
`;

describe("release scripts", () => {
  test("changelogSection returns the section without its heading", () => {
    expect(changelogSection(CHANGELOG, "0.3.0")).toBe("### Minor Changes\n\n- Add a thing.");
    expect(changelogSection(CHANGELOG, "0.2.0")).toBe("### Added\n\n- Older thing.");
  });

  test("changelogSection rejects missing and empty sections", () => {
    expect(() => changelogSection(CHANGELOG, "9.9.9")).toThrow("no section");
    expect(() => changelogSection("## 1.0.0\n\n## 0.9.0\n", "1.0.0")).toThrow("is empty");
  });

  test("syncVersionText rewrites only FACTORY_VERSION", () => {
    const source = `/** Version. */\nexport const FACTORY_VERSION = "0.2.0";\nexport const NAME = "0.2.0";\n`;
    expect(syncVersionText(source, "0.3.0")).toBe(
      `/** Version. */\nexport const FACTORY_VERSION = "0.3.0";\nexport const NAME = "0.2.0";\n`,
    );
    expect(() => syncVersionText("export const NAME = 'x';", "1.0.0")).toThrow(
      "no FACTORY_VERSION",
    );
  });
});

describe("release workflows", () => {
  test("the release jobs check out full history so the docs tests can read the change base", () => {
    const checkouts = RELEASE_WORKFLOW.split(/^ {6}- /m).filter((step) =>
      step.startsWith("uses: actions/checkout@"),
    );
    expect(checkouts.length).toBeGreaterThan(0);
    for (const step of checkouts) expect(step).toContain("fetch-depth: 0");
  });

  test("sync-version keeps the version file in lockstep and the release plan checks the new package", () => {
    expect(RELEASE_WORKFLOW).toContain('npm view "@loomwright/cli@$VERSION"');
    expect(RELEASE_WORKFLOW).toContain("require('./packages/cli/package.json')");
    expect(RELEASE_WORKFLOW).toContain("packages/core/src/version.ts");
    expect(RELEASE_WORKFLOW).not.toContain("@supporterino/ai-factory");
    expect(RELEASE_WORKFLOW).not.toContain("git diff --exit-code -- src/version.ts");
  });

  test("CI packs and smoke-tests the new paths: pack from the package root", () => {
    expect(CI_WORKFLOW).toContain("working-directory: packages/cli");
    expect(CI_WORKFLOW).toContain('node: ["20.3.0", "22", "24"]');
  });

  test("CI packs and smoke-tests the new paths: artifact uses the new dist paths", () => {
    expect(CI_WORKFLOW).toContain("packages/cli/dist/cli.js");
    expect(CI_WORKFLOW).toContain("packages/cli/dist/tui.js");
    expect(CI_WORKFLOW).toContain("packages/cli/dist/package.json");
    expect(CI_WORKFLOW).not.toMatch(/^\s+dist\/cli\.js$/m);
    expect(CI_WORKFLOW).not.toMatch(/^\s+dist\/package\.json$/m);
  });

  test("CI packs and smoke-tests the new paths: the replay smoke runs per node", () => {
    expect(CI_WORKFLOW).toContain("name: tui-replay");
    expect(CI_WORKFLOW).toContain("path: test/fixtures/tui/approval-gate.jsonl");
    expect(CI_WORKFLOW).toContain(
      "node dist/cli.js tui --replay dist/approval-gate.jsonl --once > /dev/null",
    );
  });

  test("both workflows use the one tarball check", () => {
    for (const workflow of [CI_WORKFLOW, RELEASE_WORKFLOW]) {
      expect(workflow).toContain("bun scripts/check-tarball.ts");
      expect(workflow).not.toContain('grep -qx "package/dist/');
    }
  });

  test("a good tarball listing passes", () => {
    const listing = [
      "package/dist/cli.js",
      "package/dist/tui.js",
      "package/dist/package.json",
      "package/README.md",
    ].join("\n");
    expect(checkTarball(listing)).toEqual([]);
  });

  test("a missing lazy entry fails", () => {
    const listing = ["package/dist/cli.js", "package/dist/package.json"].join("\n");
    expect(checkTarball(listing)).toContain("missing required entry: package/dist/tui.js");
  });

  test("source files fail", () => {
    const listing = [
      "package/dist/cli.js",
      "package/dist/tui.js",
      "package/dist/package.json",
      "package/src/main.ts",
    ].join("\n");
    const problems = checkTarball(listing);
    expect(problems.some((problem) => problem.includes("package/src/main.ts"))).toBe(true);
  });

  test("the e2e workflow runs the moved runtime test", () => {
    expect(E2E_WORKFLOW).toContain("bun test packages/cli/test/opencode-runtime.e2e.test.ts");
    expect(E2E_WORKFLOW).toContain('LOOMWRIGHT_E2E: "1"');
    expect(E2E_WORKFLOW).not.toContain("AI_FACTORY_E2E");
    for (const workflow of [CI_WORKFLOW, RELEASE_WORKFLOW]) {
      expect(workflow).toContain('PREFIX="$RUNNER_TEMP/loomwright"');
      expect(workflow).not.toContain("$RUNNER_TEMP/ai-factory");
    }
    expect(E2E_WORKFLOW).toContain('opencode: ["2.1.2", "2.2.0"]');
  });

  test("the tarball smoke test runs the new binary", () => {
    expect(CI_WORKFLOW).toContain('"$PREFIX/bin/loomwright" --version');
    expect(RELEASE_WORKFLOW).toContain('"$PREFIX/bin/loomwright" --version');
  });

  test("Ubuntu CI installs bubblewrap before bun run test and keeps macos-latest", () => {
    const install = CI_WORKFLOW.indexOf("apt-get install -y bubblewrap");
    const testStep = CI_WORKFLOW.indexOf("run: bun run test");
    expect(install).toBeGreaterThan(-1);
    expect(testStep).toBeGreaterThan(install);
    expect(CI_WORKFLOW).toContain("if: runner.os == 'Linux'");
    expect(CI_WORKFLOW).toContain("kernel.apparmor_restrict_unprivileged_userns=0");
    expect(CI_WORKFLOW).toContain("os: [ubuntu-24.04, macos-latest]");
  });

  test("trusted publishing is untouched", () => {
    expect(RELEASE_WORKFLOW).toMatch(/^\s+environment: npm$/m);
    expect(RELEASE_WORKFLOW).toMatch(/^\s+id-token: write$/m);
    expect(RELEASE_WORKFLOW).toContain("--provenance --access public");
  });
});

describe("toolchains image script", () => {
  test("scenario: build argv names the Dockerfile and tag", () => {
    expect(DEFAULT_TAG).toBe(DEFAULT_CONTAINER_IMAGE);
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

  test("scenario: check argv uses the hardened flags", () => {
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
      "/tmp",
      "--network",
      "none",
      "-v",
      "/repo/docker/toolchains/smoke.sh:/smoke.sh:ro",
      "loomwright/toolchains:test",
      "sh",
      "/smoke.sh",
    ]);
    expect(argv).not.toContain("build");
    expect(argv).not.toContain("pull");
    expect(argv.join(" ")).not.toContain("$HOME");

    const defaultMount = checkArgv("podman")[argv.indexOf("-v") + 1] ?? "";
    expect(defaultMount.startsWith("/")).toBe(true);
    expect(defaultMount.endsWith("docker/toolchains/smoke.sh:/smoke.sh:ro")).toBe(true);
  });
});
