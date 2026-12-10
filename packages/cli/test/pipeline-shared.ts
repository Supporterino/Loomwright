import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { factoryScript, type ScriptedTask } from "../../../test/fixtures/factory-script.ts";
import { ScriptedRuntime } from "../../../test/fixtures/scripted-runtime.ts";
import { BACKEND_FILES, type Fixture, fixtureGit } from "../../../test/fixtures/workspaces.ts";

/** Scripted tasks, config and helpers shared by the `pipeline-*.test.ts` files. */
export const ID = "add-health";

export const SUB_TASKS: ScriptedTask[] = [
  {
    id: "1.1",
    title: "Add the health path to the OpenAPI contract",
    repo: "backend",
    deps: [],
    touches: ["api/openapi.yaml"],
    file: "api/openapi.yaml",
    // Compatible: same paths, new version.
    content: (BACKEND_FILES["api/openapi.yaml"] ?? "").replace("version: 1.0.0", "version: 1.1.0"),
  },
  {
    id: "1.2",
    title: "Add the health handler",
    repo: "backend",
    deps: ["1.1"],
    touches: ["internal/http/**"],
    file: "internal/http/health.go",
    content: "package http\n",
  },
  {
    id: "1.3",
    title: "Add a readiness metric",
    repo: "backend",
    deps: ["1.1"],
    touches: ["internal/metrics/**"],
    file: "internal/metrics/ready.go",
    content: "package metrics\n",
  },
  {
    id: "2.1",
    title: "Show the health badge",
    repo: "frontend",
    deps: ["1.1"],
    touches: ["src/components/**"],
    file: "src/components/HealthBadge.tsx",
    content: "export const HealthBadge = () => null;\n",
  },
];

/** Rewrites part of factory.config.jsonc and commits it (the AI repo must be clean to branch). */
export async function configure(root: string, edit: (text: string) => string): Promise<void> {
  const file = join(root, "factory.config.jsonc");
  writeFileSync(file, edit(readFileSync(file, "utf8")));
  await fixtureGit(root, "commit", "-q", "-am", "chore: configure the factory");
}

export const passAll = {
  format: "true",
  lint: "true",
  types: "true",
  test: "true",
  testAffected: "true",
};

export const SINGLE_TASKS: ScriptedTask[] = [
  {
    id: "1.1",
    title: "Add a multiply helper",
    repo: "app",
    deps: [],
    touches: ["src/mul.ts"],
    file: "src/mul.ts",
    content: "export const mul = (a: number, b: number) => a * b;\n",
  },
  {
    id: "1.2",
    title: "Add a divide helper",
    repo: "app",
    deps: [],
    touches: ["src/div.ts"],
    file: "src/div.ts",
    content: "export const div = (a: number, b: number) => a / b;\n",
  },
];

export interface SingleRepoHelpers {
  readonly withGates: (gates: Record<string, string>) => Promise<void>;
  readonly progressRuntime: () => ScriptedRuntime;
}

/** Helpers for the `pipeline: single repo` describe; `fixture` reads that describe's `fx`. */
export function singleRepoHelpers(fixture: () => Fixture): SingleRepoHelpers {
  const withGates = (gates: Record<string, string>) =>
    configure(fixture().root, (t) =>
      t.replace('"overrides": {}', `"overrides": ${JSON.stringify({ app: gates })}`),
    );

  /** A scripted change whose implementers report one tool call and one failed tool call. */
  const progressRuntime = () =>
    new ScriptedRuntime(
      factoryScript({
        changeId: ID,
        summary: "Math helpers",
        repos: ["app"],
        tasks: SINGLE_TASKS,
        implement: (task) => ({
          edits: { [task.file]: task.content },
          handoff: { task: task.id },
          activity: [
            { kind: "tool", tool: "bash", input: { command: "bun test" } },
            { kind: "tool-done", tool: "bash", status: "failed", error: "exit 1" },
          ],
        }),
      }),
    );

  return { withGates, progressRuntime };
}
