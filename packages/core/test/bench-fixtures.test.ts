import { afterEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { cli } from "../../../test/helpers.ts";
import {
  BENCH_FIXTURES,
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
