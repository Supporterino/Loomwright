import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { cli } from "../../../test/helpers.ts";
import {
  BENCH_FIXTURES,
  type BenchFixture,
  type BuiltWorkspace,
  buildFixture,
  fixtureRepoNames,
  gateOverrides,
} from "../src/bench/fixtures.ts";
import { loadConfig } from "../src/config/load.ts";
import { exec } from "../src/exec.ts";

const built: BuiltWorkspace[] = [];
afterEach(() => {
  for (const ws of built.splice(0)) ws.cleanup();
});

describe("bench fixtures", () => {
  test("repo names and gate overrides line up", () => {
    const single = BENCH_FIXTURES["single-ts"];
    const multi = BENCH_FIXTURES["ai-submodules"];
    expect(fixtureRepoNames(single)).toEqual(["app"]);
    expect(fixtureRepoNames(multi)).toEqual(["backend", "frontend", "deploy"]);
    expect(Object.keys(gateOverrides(multi))).toEqual(fixtureRepoNames(multi));
  });

  test("scenario: single-ts gates pass on the pristine fixture", async () => {
    const fixture = BENCH_FIXTURES["single-ts"];
    const ws = await buildFixture(fixture, { install: false });
    built.push(ws);
    const gate = gateOverrides(fixture).app?.test;
    if (gate === undefined) throw new Error("single-ts has no test gate");
    const res = await exec(["sh", "-c", gate], { cwd: ws.root });
    expect(res.stderr + res.stdout).toContain("pass");
    expect(res.code).toBe(0);
  });

  test("scenario: fixture install does not see provider keys or forge tokens", async () => {
    const prev = { key: process.env.ANTHROPIC_API_KEY, tok: process.env.GITHUB_TOKEN };
    process.env.ANTHROPIC_API_KEY = "sk-secret";
    process.env.GITHUB_TOKEN = "gh-secret";
    try {
      const fixture = {
        name: "env-probe",
        layout: "single",
        repos: [
          {
            name: "app",
            path: ".",
            files: { "README.md": "x\n" },
            gates: {},
            install: 'printf "%s|%s" "$ANTHROPIC_API_KEY" "$GITHUB_TOKEN" > probe.txt',
          },
        ],
      } satisfies BenchFixture;
      const ws = await buildFixture(fixture, { install: true });
      built.push(ws);
      expect(readFileSync(join(ws.root, "probe.txt"), "utf8")).toBe("|");
    } finally {
      if (prev.key === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = prev.key;
      if (prev.tok === undefined) delete process.env.GITHUB_TOKEN;
      else process.env.GITHUB_TOKEN = prev.tok;
    }
  });

  test("scenario: ai-submodules is a submodules workspace with a contract", async () => {
    const ws = await buildFixture(BENCH_FIXTURES["ai-submodules"], { install: false });
    built.push(ws);
    const init = await cli(ws.root, "init", "--no-graph");
    expect(init.code).toBe(0);
    const { config } = loadConfig(ws.root);
    expect(config.layout).toBe("submodules");
    const names = config.repos.map((repo) => repo.name);
    expect(names).toEqual(expect.arrayContaining(["backend", "frontend", "deploy"]));
    expect(existsSync(join(ws.root, "repos/backend/api/openapi.yaml"))).toBe(true);
    expect(existsSync(join(ws.root, "repos/deploy/charts/app/values.schema.json"))).toBe(true);
  });
});
