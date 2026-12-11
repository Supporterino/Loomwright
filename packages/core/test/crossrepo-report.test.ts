import { describe, expect, test } from "bun:test";
import { reportStepResult } from "../src/crossrepo/report.ts";
import type { StepResult } from "../src/crossrepo/sync.ts";
import type { Pipeline } from "../src/pipeline/context.ts";

type Failed = Extract<StepResult, { status: "failed" }>;

async function failure(over: Partial<Failed>): Promise<string | undefined> {
  const events: unknown[] = [];
  // Only `emit` is reached on the failed path without moved consumers.
  const p = { emit: (_type: string, data: unknown) => events.push(data) } as unknown as Pipeline;
  const result: Failed = {
    status: "failed",
    key: "k",
    name: "sdk",
    provider: "server",
    command: "make sdk",
    exitCode: 2,
    output: "",
    ...over,
  };
  return (await reportStepResult(p, "x", result)).failure;
}

describe("reportStepResult failure reason", () => {
  test("Failed command names the command and exit code", async () => {
    expect(await failure({})).toBe("artifact sdk failed: `make sdk` exited with 2");
  });

  test("Failure without a command uses the first output line", async () => {
    expect(
      await failure({
        command: "",
        exitCode: null,
        output: "server is not on change/x\nmore detail",
      }),
    ).toBe("artifact sdk failed: server is not on change/x");
  });

  test("Exit code 0 uses the first output line", async () => {
    expect(await failure({ exitCode: 0, output: "output glob dist/*.tgz matched nothing" })).toBe(
      "artifact sdk failed: output glob dist/*.tgz matched nothing",
    );
  });

  test("Empty output without a command reports no details", async () => {
    expect(await failure({ command: "", exitCode: null })).toBe("artifact sdk failed: no details");
  });
});
