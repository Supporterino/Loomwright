import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const DOCS_SITE_URL = "https://supporterino.github.io/Loomwright/";

function read(...parts: string[]): string {
  return readFileSync(join(ROOT, ...parts), "utf8");
}

describe("docs site", () => {
  // scenario: site is ignored outside the managed block
  test("site is ignored outside the managed block", () => {
    const lines = read(".gitignore").split("\n");
    const managedStart = lines.indexOf("# loomwright:start (managed)");
    const siteLine = lines.indexOf("site/");
    expect(managedStart).toBeGreaterThan(-1);
    expect(siteLine).toBeGreaterThan(-1);
    expect(siteLine).toBeLessThan(managedStart);
  });

  // scenario: README links the documentation site
  test("README links the documentation site", () => {
    const lines = read("README.md")
      .split("\n")
      .filter((line) => line.includes(DOCS_SITE_URL));
    expect(lines).toHaveLength(1);
  });
});
