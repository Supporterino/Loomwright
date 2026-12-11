import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { GRAPHIFY, OPENSPEC } from "@loomwright/core/versions";
import { parse } from "yaml";

const WORKFLOWS = join(import.meta.dir, "..", ".github", "workflows");

interface Step {
  readonly run?: string;
  readonly uses?: string;
  readonly env?: Record<string, string>;
  readonly with?: Record<string, unknown>;
}

interface Job {
  readonly uses?: string;
  readonly steps?: readonly Step[];
}

interface Workflow {
  readonly on?: Record<string, unknown>;
  readonly true?: Record<string, unknown>;
  readonly permissions?: Record<string, string>;
  readonly jobs: Record<string, Job>;
}

function read(name: string): string {
  return readFileSync(join(WORKFLOWS, name), "utf8");
}

function load(name: string): Workflow {
  return parse(read(name)) as Workflow;
}

function steps(doc: Workflow): readonly Step[] {
  return Object.values(doc.jobs).flatMap((job) => job.steps ?? []);
}

describe("bench workflow", () => {
  const doc = load("bench.yml");
  // YAML 1.1 parsers turn the `on` key into boolean true.
  const triggers = doc.on ?? doc.true ?? {};

  test("scenario: the workflow is manual and capped", () => {
    expect(Object.keys(triggers)).toEqual(["workflow_dispatch"]);
    const inputs = (
      triggers.workflow_dispatch as { inputs: Record<string, { required?: boolean }> }
    ).inputs;
    expect(Object.keys(inputs)).toEqual(
      expect.arrayContaining(["suite", "task", "repeat", "cost_cap"]),
    );
    expect(inputs.cost_cap?.required).toBe(true);
    expect(doc.permissions).toEqual({ contents: "read" });

    const bench = steps(doc).find((s) => s.run?.includes("bench run"));
    expect(bench?.run).toContain("--yes");
    expect(bench?.run).toContain("--max-cost");
    const direct = bench?.run?.includes("inputs.cost_cap") ?? false;
    const viaEnv = Object.entries(bench?.env ?? {}).some(
      ([key, value]) =>
        value.replaceAll(" ", "") === `\${{inputs.cost_cap}}` &&
        bench?.run?.includes(`--max-cost "$${key}"`),
    );
    expect(direct || viaEnv).toBe(true);

    for (const step of steps(doc)) expect(step.run ?? "").not.toMatch(/git\s+push/);
  });

  test("scenario: the workflow uploads docs/bench as an artifact", () => {
    const upload = steps(doc).find((s) => s.uses?.startsWith("actions/upload-artifact"));
    expect(String(upload?.with?.path)).toContain("docs/bench");
  });

  test("scenario: the workflow installs graphify at the tested version", () => {
    const all = steps(doc);
    const install = all.findIndex((s) => s.run?.includes(`uv tool install graphifyy==`));
    const bench = all.findIndex((s) => s.run?.includes("bench run"));
    expect(install).toBeGreaterThanOrEqual(0);
    expect(install).toBeLessThan(bench);
    expect(all[install]?.run).toContain(`graphifyy==${GRAPHIFY.tested}`);
    expect(all.slice(0, install).some((s) => s.uses?.startsWith("astral-sh/setup-uv@"))).toBe(true);
  });

  test("scenario: the workflow installs openspec at the tested version", () => {
    const all = steps(doc);
    const install = all.findIndex((s) => s.run?.includes(`npm install --global ${OPENSPEC.npm}@`));
    const bench = all.findIndex((s) => s.run?.includes("bench run"));
    expect(install).toBeGreaterThanOrEqual(0);
    expect(install).toBeLessThan(bench);
    expect(all[install]?.run).toContain(`${OPENSPEC.npm}@${OPENSPEC.tested}`);
  });

  test("scenario: default CI never runs the bench", () => {
    expect(read("ci.yml")).not.toMatch(/\bbench\b/);
    for (const job of Object.values(load("ci.yml").jobs)) {
      expect(job.uses ?? "").not.toContain("bench.yml");
    }
    for (const file of readdirSync(WORKFLOWS)) {
      if (file === "bench.yml") continue;
      const text = read(file);
      expect(text).not.toContain("bench.yml");
      expect(text).not.toMatch(/bench\s+run/);
    }
  });
});
