import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { readEventLines } from "@loomwright/core/events/reader";
import { ExitCode } from "@loomwright/core/exit-codes";
import {
  ARTIFACT,
  ARTIFACT_TASKS,
  crossRepoConfig,
  TARBALL,
} from "../../../test/fixtures/cross-repo/index.ts";
import { factoryScript } from "../../../test/fixtures/factory-script.ts";
import { ScriptedRuntime } from "../../../test/fixtures/scripted-runtime.ts";
import {
  createInitialisedSubmoduleFixture,
  type Fixture,
} from "../../../test/fixtures/workspaces.ts";
import { cliWith, gitOut } from "../../../test/helpers.ts";
import { configure, ID } from "./pipeline-shared.ts";

setDefaultTimeout(60_000);

const BRANCH = `change/${ID}`;

describe("artifact drift check before the full suite", () => {
  let fx: Fixture;
  beforeEach(async () => {
    fx = await createInitialisedSubmoduleFixture(["init"]);
    const flag = join(fx.base, "build-ok");
    writeFileSync(flag, "");
    await configure(fx.root, crossRepoConfig({ flag }));
  });
  afterEach(() => fx.cleanup());

  const frontend = () => join(fx.root, "repos", "frontend");
  const events = () =>
    readEventLines(fx.root, ID).lines.flatMap((line) => (line.event ? [line.event] : []));
  const artifactCommits = async () =>
    (await gitOut(frontend(), "log", BRANCH, "--format=%(trailers:key=Artifact)"))
      .split("\n")
      .filter((l) => l.includes(ARTIFACT)).length;

  /** Drives the change to done; `tamper` runs once the frontend's tasks are merged. */
  async function drive(tamper: boolean) {
    const team = factoryScript({
      changeId: ID,
      summary: "Vendor the backend pack into the UI",
      repos: ["backend", "frontend"],
      tasks: ARTIFACT_TASKS,
    });
    let done = false;
    const runtime = new ScriptedRuntime(async (call) => {
      if (tamper && !done && call.agent === "reviewer" && call.spec.context.repo === "frontend") {
        done = true;
        writeFileSync(join(frontend(), TARBALL), "hand-edited\n");
        await gitOut(frontend(), "add", TARBALL);
        await gitOut(frontend(), "commit", "-q", "-m", "chore: edit the vendored pack by hand");
      }
      return team(call);
    });
    expect((await cliWith(runtime, fx.root, "run", "Vendor the pack")).code).toBe(ExitCode.Ok);
    return cliWith(runtime, fx.root, "approve", ID);
  }

  test("Drift found re-syncs the consumer and gates it afterwards", async () => {
    const approve = await drive(true);
    expect(approve.code).toBe(ExitCode.Ok);

    expect(approve.out).toContain(`⚠ artifact ${ARTIFACT} drifted in frontend`);
    const all = events();
    const drift = all.flatMap((e) => (e.type === "artifact.drift" ? [e.data] : []));
    expect(drift).toHaveLength(1);
    expect(drift[0]).toMatchObject({ name: ARTIFACT, repo: "frontend", paths: [TARBALL] });
    // One sync commit from the task merges, one from the drift re-sync.
    expect(await artifactCommits()).toBe(2);
    const built = await gitOut(frontend(), "show", `${BRANCH}:${TARBALL}`);
    expect(built).not.toBe("hand-edited");

    const driftAt = all.findIndex((e) => e.type === "artifact.drift");
    const suiteAt = all.findLastIndex(
      (e) => e.type === "gate.report" && e.data.step === "frontend",
    );
    expect(driftAt).toBeGreaterThan(-1);
    expect(suiteAt).toBeGreaterThan(driftAt);
  });

  test("No drift emits no event and makes no commit", async () => {
    const approve = await drive(false);
    expect(approve.code).toBe(ExitCode.Ok);

    expect(approve.out).not.toContain("drifted in");
    expect(events().some((e) => e.type === "artifact.drift")).toBe(false);
    expect(await artifactCommits()).toBe(1);
  });
});
