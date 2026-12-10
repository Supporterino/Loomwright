import { afterEach, beforeEach, expect } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { factoryScript, type ScriptedTask } from "../../../test/fixtures/factory-script.ts";
import { type Script, ScriptedRuntime } from "../../../test/fixtures/scripted-runtime.ts";
import {
  createInitialisedSingleRepoFixture,
  type Fixture,
  fixtureGit,
} from "../../../test/fixtures/workspaces.ts";
import { writeCommand } from "../src/events/inbox.ts";
import { readEvents } from "../src/events/reader.ts";
import { type Factory, open, type RunOutcome } from "../src/factory.ts";
import { factoryDir } from "../src/state/files.ts";
import { newRun, saveRun, updateRun } from "../src/state/run.ts";

export const ID = "add-health";
export const RUN_REQUEST = "Add math helpers";

const PASS_ALL = {
  format: "true",
  lint: "true",
  types: "true",
  test: "true",
  testAffected: "true",
} as const;

export const TASKS: ScriptedTask[] = [
  {
    id: "1.1",
    title: "Add a multiply helper",
    repo: "app",
    deps: [],
    touches: ["src/mul.ts"],
    file: "src/mul.ts",
    content: "export const mul = (a: number, b: number): number => a * b;\n",
  },
];

export let fx: Fixture;

/** Registers the per-test fixture hooks the Factory commands files share. */
export function useFactoryFixture(): void {
  beforeEach(async () => {
    fx = await createInitialisedSingleRepoFixture(["init"]);
  });

  afterEach(() => fx.cleanup());
}

/** The scripted team, optionally asking a question in design and delaying implementers. */
export function script(options: { delayMs?: number; questions?: readonly string[] } = {}): Script {
  const team = factoryScript({
    changeId: ID,
    summary: "Math helpers",
    repos: ["app"],
    tasks: TASKS,
    ...(options.delayMs === undefined ? {} : { delayMs: options.delayMs }),
  });
  if (options.questions === undefined) return team;
  const questions = options.questions;
  return async (call) => {
    const step = await team(call);
    if (call.agent === "architect" && call.prompt.startsWith("Write the OpenSpec change")) {
      return {
        ...step,
        handoff: { ...(step.handoff ?? {}), openQuestions: [...questions] },
      };
    }
    return step;
  };
}

export interface Harness {
  readonly factory: Factory;
  readonly runtime: ScriptedRuntime;
  readonly out: string[];
  readonly err: string[];
}

export async function harness(team: Script): Promise<Harness> {
  const runtime = new ScriptedRuntime(team);
  const out: string[] = [];
  const err: string[] = [];
  const factory = await open(fx.root, {
    runtime: () => runtime,
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    heartbeatMs: 0,
  });
  return { factory, runtime, out, err };
}

/** Gates must pass for a complete run; the fixture's real toolchain is irrelevant here. */
async function configureGates(): Promise<void> {
  const file = join(fx.root, "factory.config.jsonc");
  writeFileSync(
    file,
    readFileSync(file, "utf8").replace(
      '"overrides": {}',
      `"overrides": ${JSON.stringify({ app: PASS_ALL })}`,
    ),
  );
  await fixtureGit(fx.root, "commit", "-q", "-am", "chore: configure the factory");
}

/** Designs the change and stops at approval, without approving it. */
export async function readyToApprove(team: Script): Promise<Harness> {
  await configureGates();
  const h = await harness(team);
  const outcome = await h.factory.run(RUN_REQUEST);
  expect(outcome.phase).toBe("awaiting-approval");
  return h;
}

/** Designs and approves without continuing: the starting point of the drive tests. */
export async function designed(team: Script): Promise<Harness> {
  const h = await readyToApprove(team);
  await h.factory.approve(ID, { continue: false });
  return h;
}

/** A designed run paused on the design question a reader would answer. */
export async function pausedOnQuestion(team: Script): Promise<Harness> {
  const h = await harness(team);
  await h.factory.run(RUN_REQUEST);
  await updateRun(fx.root, ID, (draft) => {
    draft.phase = "paused";
    draft.pausedReason = "needs an answer";
  });
  return h;
}

/** A run awaiting approval with one unanswered question and no event log yet. */
export function seedQuestion(options: { draft?: string } = {}): void {
  const run = newRun(ID, RUN_REQUEST, "awaiting-approval");
  run.clarifications = [
    { step: "design", question: "Ship it?", status: "unanswered", at: "2026-01-01T00:00:00.000Z" },
  ];
  if (options.draft !== undefined) run.draft = options.draft;
  // The change folder exists before an answer; the writer only adds questions.md to it.
  const specDir = options.draft === undefined ? fx.root : join(fx.root, options.draft);
  mkdirSync(join(specDir, "openspec", "changes", ID), { recursive: true });
  saveRun(fx.root, run);
}

/** A stale answer with a fixed name that sorts before the `Date.now()` names `writeCommand` makes. */
export function writeStaleAnswer(answer: string): void {
  mkdirSync(inboxOf(), { recursive: true });
  writeFileSync(
    join(inboxOf(), "answer-0.json"),
    JSON.stringify({ command: "answer", runId: ID, question: "Ship it?", answer }),
  );
}

export const questionEvents = () =>
  readEvents(fx.root, ID).events.filter((event) => event.type === "question.answered");

/** Starts `resume` and pauses while the first implementer turn is in flight. */
export async function pauseDuringImplement(h: Harness): Promise<RunOutcome> {
  const driving = h.factory.resume(ID);
  const deadline = Date.now() + 15_000;
  const inImplementer = (): boolean =>
    h.runtime.calls.some((call) => call.agent.startsWith("implementer-"));
  while (!inImplementer() && Date.now() < deadline) await Bun.sleep(10);
  expect(inImplementer()).toBe(true);
  await h.factory.pause(ID);
  return driving;
}

export const SPEC = `openspec/changes/${ID}/specs/health/spec.md`;
export const TASKS_MD = `openspec/changes/${ID}/tasks.md`;

/** Starts `resume`, waits for the first implementer, then queues a reword for the driver. */
export async function queueRewordDuringImplement(
  h: Harness,
  command: { prompt?: string; finding?: number[] },
): Promise<RunOutcome> {
  const driving = h.factory.resume(ID);
  const deadline = Date.now() + 15_000;
  const inImplementer = (): boolean =>
    h.runtime.calls.some((call) => call.agent.startsWith("implementer-"));
  while (!inImplementer() && Date.now() < deadline) await Bun.sleep(10);
  expect(inImplementer()).toBe(true);
  writeCommand(fx.root, { command: "reword", runId: ID, ...command });
  return driving;
}

export function inboxOf(): string {
  return factoryDir(fx.root, "commands", ID);
}
