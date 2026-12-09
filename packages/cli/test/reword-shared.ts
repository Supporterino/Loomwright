import { expect } from "bun:test";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { loadConfig } from "@loomwright/core/config/load";
import { ExitCode } from "@loomwright/core/exit-codes";
import type { Finding } from "@loomwright/core/handoff/schema";
import { Pipeline } from "@loomwright/core/pipeline/context";
import { loadRun, updateRun } from "@loomwright/core/state/run";
import { factoryScript, type ScriptedTask } from "../../../test/fixtures/factory-script.ts";
import {
  type ScriptCall,
  ScriptedRuntime,
  type ScriptStep,
} from "../../../test/fixtures/scripted-runtime.ts";
import { type Fixture, fixtureGit } from "../../../test/fixtures/workspaces.ts";
import { cliWith } from "../../../test/helpers.ts";

export const ID = "add-health";

export const TASKS: ScriptedTask[] = [
  {
    id: "1.1",
    title: "Add a multiply helper",
    repo: "app",
    deps: [],
    touches: ["src/mul.ts"],
    file: "src/mul.ts",
    content: "export const mul = (a: number, b: number) => a * b;\n",
  },
];

export const passAll = {
  format: "true",
  lint: "true",
  types: "true",
  test: "true",
  testAffected: "true",
};
export const SPEC = `openspec/changes/${ID}/specs/health/spec.md`;
export const TASKS_MD = `openspec/changes/${ID}/tasks.md`;
const BASE_SPEC = "openspec/specs/health/spec.md";

// OpenSpec only reports `omits scenario(s)` against a main spec that already exists, so these
// suites seed `openspec/specs/health/spec.md` and write a `MODIFIED` delta.
const HEALTH_BASE_SPEC = `# health Specification

## Purpose
Health of the service.

## Requirements

### Requirement: Health endpoint
The service SHALL expose GET /health returning 200 with status ok.

#### Scenario: Healthy service
- **WHEN** a client calls GET /health
- **THEN** the response is 200 with body status ok
`;

export const DESIGN_SPEC = `## MODIFIED Requirements

### Requirement: Health endpoint
The service SHALL expose GET /health returning 200 with status ok.

#### Scenario: Healthy service
- **WHEN** a client calls GET /health
- **THEN** the response is 200 with body status ok
`;

export const REWORDED_SPEC = `## MODIFIED Requirements

### Requirement: Health endpoint
The service SHALL expose GET /health returning 200 with a body that carries \`status\`.

#### Scenario: Healthy service
- **WHEN** a client calls GET /health
- **THEN** the response is 200 with body {"status":"ok"}
`;

export const WITHOUT_SCENARIO = `## MODIFIED Requirements

### Requirement: Health endpoint
The service SHALL expose GET /health returning 200 with a body that carries \`status\`.
`;

export const specFinding: Finding = {
  severity: "must",
  file: SPEC,
  line: 5,
  what: "The requirement says the body carries `status`.",
  problem: "The handler returns a bare 200 and the spec does not say what the body is.",
  fix: "State the response body explicitly.",
  impact: "Tests cannot agree on the response shape.",
};

export async function configureGates(root: string): Promise<void> {
  const file = join(root, "factory.config.jsonc");
  const text = readFileSync(file, "utf8").replace(
    '"overrides": {}',
    `"overrides": ${JSON.stringify({ app: passAll })}`,
  );
  writeFileSync(file, text);
  await fixtureGit(root, "commit", "-q", "-am", "chore: configure the factory");
}

/** Commits a main health spec before a run, so a `MODIFIED` delta can be validated. */
export async function seedHealthSpec(root: string): Promise<void> {
  const file = join(root, BASE_SPEC);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, HEALTH_BASE_SPEC);
  await fixtureGit(root, "add", BASE_SPEC);
  await fixtureGit(root, "commit", "-q", "-m", "docs: seed the health capability");
}

/** Every file under a folder, so a rollback can be compared byte-for-byte. */
export function snapshotFolder(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string, rel: string): void => {
    for (const name of readdirSync(d)) {
      const abs = join(d, name);
      const next = rel === "" ? name : `${rel}/${name}`;
      if (statSync(abs).isDirectory()) walk(abs, next);
      else out[next] = readFileSync(abs, "utf8");
    }
  };
  walk(dir, "");
  return out;
}

export const isRewordPrompt = (call: ScriptCall): boolean =>
  call.agent === "architect" &&
  (call.prompt.startsWith("Revise the OpenSpec change") ||
    call.prompt.startsWith("The reword does not validate yet"));

/** Describe-scoped helpers for the `spec findings, reword and reapprove` files. */
export function rewordHelpers(fixture: () => Fixture) {
  const approval = () =>
    JSON.parse(readFileSync(join(fixture().root, `.factory/approvals/${ID}.json`), "utf8")) as {
      hash: string;
      specCommit: string;
      history?: { hash: string; reason: string }[];
    };

  /** A team that reports one spec finding and (optionally) rewrites the spec. */
  const team = (reword?: (directory: string) => Record<string, string | null>) =>
    new ScriptedRuntime(
      factoryScript({
        changeId: ID,
        summary: "Math helpers",
        repos: ["app"],
        tasks: TASKS,
        findings: { app: [specFinding] },
        reword: (call) =>
          reword === undefined
            ? { handoff: { task: "reword" } }
            : {
                edits: reword(call.directory),
                handoff: { task: "reword" },
              },
      }),
    );

  /** A team with no review findings, for the reapprove paths. */
  const plainTeam = () =>
    new ScriptedRuntime(
      factoryScript({
        changeId: ID,
        summary: "Math helpers",
        repos: ["app"],
        tasks: TASKS,
      }),
    );

  const rewritten = (directory: string): Record<string, string> => ({
    [SPEC]: readFileSync(join(directory, SPEC), "utf8").replace(
      "returning 200 with status ok.",
      "returning 200 with a body that carries `status`.",
    ),
  });

  /** A team whose design writes a `MODIFIED` delta against a seeded main spec. */
  const modifiedTeam = (reword: (call: ScriptCall) => ScriptStep) =>
    new ScriptedRuntime(
      factoryScript({
        changeId: ID,
        summary: "Math helpers",
        repos: ["app"],
        tasks: TASKS,
        findings: { app: [specFinding] },
        specs: () => ({ [SPEC]: DESIGN_SPEC }),
        reword,
      }),
    );

  return { approval, team, plainTeam, rewritten, modifiedTeam };
}

/** Describe-scoped helpers for the `queued rewords while a driver is alive` files. */
export function queuedHelpers(fixture: () => Fixture) {
  const findings: Finding[] = [
    specFinding,
    { ...specFinding, problem: "A second spec issue." },
    { ...specFinding, problem: "A third spec issue." },
  ];

  /** An approved run paused on three spec findings, as a real driver would leave it. */
  const pausedWithFindings = async (): Promise<void> => {
    const runtime = new ScriptedRuntime(
      factoryScript({
        changeId: ID,
        summary: "Math helpers",
        repos: ["app"],
        tasks: TASKS,
        findings: { app: findings },
      }),
    );
    await cliWith(runtime, fixture().root, "run", "Add math helpers");
    expect((await cliWith(runtime, fixture().root, "approve", ID)).code).toBe(ExitCode.Paused);
    expect(loadRun(fixture().root, ID)?.specFindings).toHaveLength(3);
  };

  /** An approved run paused with the mode on and nothing left to reword. */
  const pausedWithoutFindings = async (): Promise<void> => {
    await pausedWithFindings();
    await updateRun(fixture().root, ID, (d) => {
      d.specFindings = [];
      d.rewords = true;
    });
  };

  /** An approved run paused on one spec finding, against a `MODIFIED` delta and main spec. */
  const pausedWithScenarioFinding = async (): Promise<void> => {
    await seedHealthSpec(fixture().root);
    const runtime = new ScriptedRuntime(
      factoryScript({
        changeId: ID,
        summary: "Math helpers",
        repos: ["app"],
        tasks: TASKS,
        findings: { app: [specFinding] },
        specs: () => ({ [SPEC]: DESIGN_SPEC }),
      }),
    );
    await cliWith(runtime, fixture().root, "run", "Add math helpers");
    expect((await cliWith(runtime, fixture().root, "approve", ID)).code).toBe(ExitCode.Paused);
    expect(loadRun(fixture().root, ID)?.specFindings).toHaveLength(1);
    await updateRun(fixture().root, ID, (d) => {
      d.rewords = true;
    });
  };

  /** The runtime that resumes a queued reword: turn 1 breaks the delta, turn 2 repairs it. */
  const repairingRuntime = (alwaysInvalid = false): ScriptedRuntime =>
    new ScriptedRuntime(
      factoryScript({
        changeId: ID,
        summary: "Math helpers",
        repos: ["app"],
        tasks: TASKS,
        findings: { app: [] },
        specs: () => ({ [SPEC]: DESIGN_SPEC }),
        reword: (call) => ({
          edits: {
            [SPEC]: alwaysInvalid || call.turn === 1 ? WITHOUT_SCENARIO : REWORDED_SPEC,
          },
          handoff: { task: "reword" },
        }),
      }),
    );

  /** A runtime whose every session would fail: a queued reword must not open one. */
  const closedRuntime = (): ScriptedRuntime =>
    new ScriptedRuntime(() => {
      throw new Error("queueReword must not open an architect session");
    });

  const pipeline = (runtime: ScriptedRuntime): Pipeline =>
    new Pipeline(fixture().root, loadConfig(fixture().root).config, {
      runtime,
      out: () => {},
      signal: new AbortController().signal,
    });

  /** Another live process owns `.factory/active.lock`, as a running driver would. */
  const liveDriver = (changeId = ID) => {
    const driver = Bun.spawn(["sleep", "60"]);
    writeFileSync(
      join(fixture().root, ".factory/active.lock"),
      JSON.stringify({ changeId, pid: driver.pid, host: hostname(), since: "now" }),
    );
    return driver;
  };

  const specText = (): string => readFileSync(join(fixture().root, SPEC), "utf8");
  const approvalHash = (): string =>
    (
      JSON.parse(readFileSync(join(fixture().root, `.factory/approvals/${ID}.json`), "utf8")) as {
        hash: string;
      }
    ).hash;

  return {
    pausedWithFindings,
    pausedWithoutFindings,
    pausedWithScenarioFinding,
    repairingRuntime,
    closedRuntime,
    pipeline,
    liveDriver,
    specText,
    approvalHash,
  };
}
