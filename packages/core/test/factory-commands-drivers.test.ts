import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureGit, writeFiles } from "../../../test/fixtures/workspaces.ts";
import { cli } from "../../../test/helpers.ts";
import { readApproval, specHash } from "../src/approval/approval.ts";
import { PreconditionError } from "../src/errors.ts";
import { reduce } from "../src/events/protocol.ts";
import { readEvents } from "../src/events/reader.ts";
import { git } from "../src/exec.ts";
import { type Factory, open } from "../src/factory.ts";
import { claimActive, readActive, readQueue } from "../src/state/active.ts";
import { newRun, saveRun, TaskState } from "../src/state/run.ts";
import {
  fx,
  harness,
  ID,
  RUN_REQUEST,
  readyToApprove,
  script,
  useFactoryFixture,
} from "./factory-commands-shared.ts";

setDefaultTimeout(60_000);

useFactoryFixture();

describe("Factory commands", () => {
  test("the API surface is complete", async () => {
    const factory: Factory = await open(fx.root);

    expect(Object.keys(factory).sort()).toEqual(
      [
        "abort",
        "answer",
        "approve",
        "events",
        "listRuns",
        "pause",
        "retry",
        "resume",
        "run",
        "setRewords",
        "status",
      ].sort(),
    );
    const writes = [
      "run",
      "resume",
      "approve",
      "retry",
      "abort",
      "setRewords",
      "answer",
      "pause",
    ] as const;
    for (const member of writes) {
      expect(factory[member]).toBeInstanceOf(Function);
      expect(factory[member].constructor.name).toBe("AsyncFunction");
    }
  });

  test("approve keeps the hash and commit rules", async () => {
    const h = await readyToApprove(script());

    const approval = await h.factory.approve(ID, { continue: false });
    expect(existsSync(join(fx.root, ".factory", "approvals", `${ID}.json`))).toBe(true);
    const stored = readApproval(fx.root, ID);
    if (stored === undefined) throw new Error("approve did not record an approval");
    expect(stored).toEqual(approval);
    expect(stored.approver).toBe("fixture@example.com");
    expect(stored.specCommit).toMatch(/^[0-9a-f]{40}$/);
    expect(stored.hash).toBe(specHash(fx.root, ID));
    const onBranch = await git(["merge-base", "--is-ancestor", stored.specCommit, `change/${ID}`], {
      cwd: fx.root,
    });
    expect(onBranch.code).toBe(0);

    // An edit after approval fails the same verifyApproval check the CLI runs.
    const file = join(fx.root, "openspec", "changes", ID, "proposal.md");
    writeFileSync(file, `${readFileSync(file, "utf8")}\nA late edit.\n`);
    try {
      await h.factory.resume(ID);
      throw new Error("resume should have rejected the edited spec");
    } catch (err: unknown) {
      if (!(err instanceof PreconditionError)) throw err;
      expect(err.message).toBe(`the spec of ${ID} changed after approval`);
    }
  });

  test("an adopted change approved without a log starts at seq 1 with run.started", async () => {
    const dir = `openspec/changes/${ID}`;
    writeFiles(fx.root, {
      [`${dir}/.openspec.yaml`]: "schema: spec-driven\n",
      [`${dir}/proposal.md`]:
        "## Why\nExisting teams already use OpenSpec and want the factory to finish their changes.\n\n## What Changes\n- Add the endpoint\n",
      [`${dir}/design.md`]:
        "## Context\nSmall change.\n\n## Decisions\n- Reuse the existing server.\n",
      [`${dir}/specs/health/spec.md`]:
        "## ADDED Requirements\n\n### Requirement: Health endpoint\nThe service SHALL expose GET /health.\n\n#### Scenario: Healthy\n- **WHEN** a client calls GET /health\n- **THEN** the response is 200\n",
      [`${dir}/tasks.md`]:
        "## 1. app\n\n- [ ] 1.1 Add the endpoint\n  - repo: app\n  - deps: none\n  - touches: src/**\n",
    });
    await fixtureGit(fx.root, "add", "-A");
    await fixtureGit(fx.root, "commit", "-q", "-m", `docs(spec): ${ID}`);
    expect((await cli(fx.root, "adopt", ID)).code).toBe(0);
    expect(existsSync(join(fx.root, ".factory", "events", `${ID}.jsonl`))).toBe(false);

    const h = await harness(script());
    await h.factory.approve(ID, { continue: false });

    const events = readEvents(fx.root, ID).events;
    expect(events[0]?.type).toBe("run.started");
    expect(events[0]?.seq).toBe(1);
    expect(events[0]?.data).toMatchObject({ phase: "awaiting-approval" });
    const snapshot = reduce(events);
    expect(snapshot.phase).toBe("queued");
    expect(snapshot.lastSeq).toBe(events.length);
  });

  test("a second driver is rejected", async () => {
    const run = newRun(ID, RUN_REQUEST, "implementing");
    run.tasks = [
      TaskState.parse({
        id: "1.1",
        title: "Task 1.1",
        repo: "app",
        deps: [],
        touches: ["src/**"],
        status: "pending",
      }),
    ];
    saveRun(fx.root, run);
    await claimActive(fx.root, ID, process.ppid);
    const before = readActive(fx.root);
    const h = await harness(script());

    try {
      await h.factory.resume(ID);
      throw new Error("resume should have rejected the live driver");
    } catch (err: unknown) {
      if (!(err instanceof PreconditionError)) throw err;
      expect(err.message).toBe(`${ID} is already being driven by pid ${process.ppid}`);
    }
    expect(readActive(fx.root)).toEqual(before);
    expect(h.runtime.calls).toHaveLength(0);
  });

  test("a command for a second change keeps the active change's driver claimed", async () => {
    const h = await readyToApprove(script());
    saveRun(fx.root, newRun("other-change", "Someone else's change", "implementing"));
    await claimActive(fx.root, "other-change");
    const before = readActive(fx.root);

    await h.factory.approve(ID);

    expect(readActive(fx.root)).toEqual(before);
    expect(readQueue(fx.root).entries.map((entry) => entry.changeId)).toEqual([ID]);
  });

  test("the driver of the change a command drove is released when it fails", async () => {
    const h = await readyToApprove(script());
    await h.factory.approve(ID, { continue: false });
    const file = join(fx.root, "openspec", "changes", ID, "proposal.md");
    writeFileSync(file, `${readFileSync(file, "utf8")}\nA late edit.\n`);

    await expect(h.factory.resume(ID)).rejects.toThrow(/changed after approval/);

    expect(readActive(fx.root)).toMatchObject({ changeId: ID, pid: null });
  });
});
