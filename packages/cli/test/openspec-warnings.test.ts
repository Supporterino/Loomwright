import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FactoryConfig, type FactoryConfigInput } from "@loomwright/core/config/schema";
import { ExitCode } from "@loomwright/core/exit-codes";
import { splitIssues } from "@loomwright/core/openspec/cli";
import { renderWorkspace } from "@loomwright/core/render/workspace";
import { factoryScript } from "../../../test/fixtures/factory-script.ts";
import { ScriptedRuntime } from "../../../test/fixtures/scripted-runtime.ts";
import {
  createInitialisedSingleRepoFixture,
  type Fixture,
  fixtureGit,
} from "../../../test/fixtures/workspaces.ts";
import { cli, cliWith } from "../../../test/helpers.ts";
import { configureGates, ID, TASKS } from "./reword-shared.ts";

setDefaultTimeout(60_000);

const LONG = "Requirement text is very long (>500 characters)";
const warning = (path: string) => ({ level: "WARNING", path, message: LONG });
const error = { level: "ERROR", path: "specs/c/spec.md", message: "missing scenario" };

describe("non-blocking OpenSpec warnings", () => {
  // test/setup.ts pins this to the real devDependency; restore that exact value, never delete it.
  const saved = process.env.AI_FACTORY_OPENSPEC_BIN;
  let fx: Fixture;

  beforeEach(async () => {
    fx = await createInitialisedSingleRepoFixture(["init"]);
    await configureGates(fx.root);
  });

  afterEach(async () => {
    if (saved === undefined) delete process.env.AI_FACTORY_OPENSPEC_BIN;
    else process.env.AI_FACTORY_OPENSPEC_BIN = saved;
    await fx.cleanup();
  });

  const team = () =>
    new ScriptedRuntime(
      factoryScript({
        changeId: ID,
        summary: "Math helpers",
        repos: ["app"],
        tasks: TASKS,
      }),
    );

  /** Points OpenSpec at a stub that reports `issues` for `validate` and delegates the rest. */
  function stubValidate(issues: readonly object[]): void {
    const real = saved ?? "openspec";
    const path = join(fx.root, ".factory", "openspec-stub.sh");
    const json = JSON.stringify({ items: [{ id: ID, valid: false, issues }] });
    writeFileSync(
      path,
      `#!/bin/sh
if [ "$1" = "validate" ]; then
  printf '%s\\n' '${json}'
  exit 0
fi
exec '${real}' "$@"
`,
    );
    chmodSync(path, 0o755);
    process.env.AI_FACTORY_OPENSPEC_BIN = path;
  }

  async function setOption(): Promise<void> {
    const file = join(fx.root, "factory.config.jsonc");
    const before = readFileSync(file, "utf8");
    const text = before.replace(
      '"openspec": { "nonBlockingWarnings": [] }',
      '"openspec": { "nonBlockingWarnings": ["very long"] }',
    );
    expect(text).not.toBe(before);
    writeFileSync(file, text);
    await fixtureGit(fx.root, "commit", "-q", "-am", "chore: non-blocking warnings");
  }

  async function approved(): Promise<void> {
    const runtime = team();
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    expect((await cliWith(runtime, fx.root, "approve", ID, "--no-continue")).code).toBe(
      ExitCode.Ok,
    );
  }

  test("Reapprove lists the long-requirement warnings", async () => {
    await approved();
    stubValidate([warning("specs/a/spec.md"), warning("specs/b/spec.md")]);
    const res = await cli(fx.root, "reapprove", ID);
    expect(res.code).toBe(ExitCode.Precondition);
    const lines = res.err.split("\n");
    const at = lines.findIndex((l) => l.includes(`error: ${ID} does not validate`));
    expect(at).toBeGreaterThanOrEqual(0);
    expect(lines[at + 1]).toContain("Requirement text is very long");
    expect(lines[at + 2]).toContain("Requirement text is very long");
  });

  test("Matching warning passes", async () => {
    await approved();
    await setOption();
    stubValidate([warning("specs/a/spec.md")]);
    const res = await cli(fx.root, "reapprove", ID);
    expect(res.err).toBe("");
    expect(res.code).toBe(ExitCode.Ok);
    expect(res.out).toContain("⚠ openspec warning (non-blocking):");
    expect(res.out).toContain("very long");
  });

  test("Errors still block", async () => {
    await approved();
    await setOption();
    stubValidate([warning("specs/a/spec.md"), error]);
    const res = await cli(fx.root, "reapprove", ID);
    expect(res.code).toBe(ExitCode.Precondition);
    expect(res.err).toContain(`error: ${ID} does not validate`);
    expect(res.err).toContain("missing scenario");
    expect(res.err).not.toContain("very long");
  });

  test("Default config keeps strict behaviour on approve", async () => {
    const runtime = team();
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    stubValidate([warning("specs/a/spec.md")]);
    const res = await cliWith(runtime, fx.root, "approve", ID, "--no-continue");
    expect(res.code).toBe(ExitCode.Precondition);
    expect(res.err).toContain("Requirement text is very long");
  });

  test("approve with a matching warning is not blocked", async () => {
    await setOption();
    const runtime = team();
    await cliWith(runtime, fx.root, "run", "Add math helpers");
    stubValidate([warning("specs/a/spec.md")]);
    const res = await cliWith(runtime, fx.root, "approve", ID, "--no-continue");
    expect(res.code).toBe(ExitCode.Ok);
    expect(res.out).toContain("⚠ openspec warning (non-blocking):");
  });

  test("splitIssues matches case-insensitively and never softens errors", () => {
    const split = splitIssues(
      [
        "openspec warning: a: Requirement text is Very Long",
        "openspec error: a: Requirement text is very long",
        "openspec warning: a: other",
      ],
      ["very long"],
    );
    expect(split.warnings).toEqual(["openspec warning: a: Requirement text is Very Long"]);
    expect(split.blocking).toHaveLength(2);
  });

  test("Rendered architect prompt states the requirement length limit", () => {
    const cfg = FactoryConfig.parse({
      schemaVersion: 2,
      layout: "single",
      repos: [{ name: "app", path: ".", languages: ["typescript"] }],
      models: {
        orchestrator: "a/b",
        architect: "a/b",
        reviewer: "a/b",
        implementer: "a/b",
        tester: "a/b",
        explorer: "a/b",
      },
    } satisfies FactoryConfigInput);
    const text =
      renderWorkspace(cfg).find((f) => f.path === ".opencode/agents/architect.md")?.content ?? "";
    expect(text).toContain("500 characters");
  });
});
