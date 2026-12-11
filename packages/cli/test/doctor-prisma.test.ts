import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  createInitialisedSingleRepoFixture,
  type Fixture,
} from "../../../test/fixtures/workspaces.ts";
import { cli } from "../../../test/helpers.ts";
import { configure } from "./pipeline-shared.ts";

const schema = (preview: string): string => `generator client {
  provider        = "prisma-client"
  output          = "../src/generated/prisma"
  ${preview}
}
`;

describe("doctor prisma typedSql", () => {
  let fx: Fixture;
  afterEach(() => fx.cleanup());

  async function doctorOut(schemaText: string, command: string): Promise<string> {
    fx = await createInitialisedSingleRepoFixture(["init", "--no-graph"]);
    mkdirSync(join(fx.root, "prisma"), { recursive: true });
    writeFileSync(join(fx.root, "prisma", "schema.prisma"), schemaText);
    const gate = {
      name: "prisma-drift",
      command,
      phases: ["full"],
      outputs: ["src/generated/prisma/**"],
      checkOnly: false,
    };
    await configure(fx.root, (text) =>
      text.replace(/"extra":\s*\[[^\n]*\]/, `"extra": ${JSON.stringify([gate])}`),
    );
    return (await cli(fx.root, "doctor")).out;
  }

  test("TypedSQL with plain generate warns naming the gate, typedSql and sql/**", async () => {
    const out = await doctorOut(schema('previewFeatures = ["typedSql"]'), "bunx prisma generate");
    expect(out).toContain("prisma-drift");
    expect(out).toContain("typedSql");
    expect(out).toContain("sql/**");
  });

  test("No TypedSQL gives no Prisma warning", async () => {
    const out = await doctorOut(
      schema('previewFeatures = ["driverAdapters"]'),
      "bunx prisma generate",
    );
    expect(out).not.toContain("typedSql");
  });

  test("a generate command with --sql gives no warning", async () => {
    const out = await doctorOut(
      schema('previewFeatures = ["typedSql"]'),
      "bunx prisma generate --sql",
    );
    expect(out).not.toContain("typedSql");
  });
});
