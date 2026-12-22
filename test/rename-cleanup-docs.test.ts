import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const CHANGESET_TERMS = [
  "2.0.0",
  "LOOMWRIGHT_NO_DEPRECATION_WARNINGS",
  "LOOMWRIGHT_AGENT",
  "ai-factory",
];
const OLD_REPO = "supporterino/ai-factory";
const NEW_REPO_URL = "git+https://github.com/Supporterino/Loomwright.git";

/** Reads a repository file as UTF-8 text. */
function read(...parts: string[]): string {
  return readFileSync(join(ROOT, ...parts), "utf8");
}

/** Returns the text from a heading to the next heading of the same or higher level. */
function section(text: string, heading: string): string {
  const start = text.indexOf(heading);
  expect(start, heading).toBeGreaterThanOrEqual(0);
  const rest = text.slice(start + heading.length);
  const next = rest.search(/\n#{1,3} /);
  return next === -1 ? rest : rest.slice(0, next);
}

/** Returns the first index of a line containing every needle, or -1. */
function indexOfLine(lines: readonly string[], ...needles: string[]): number {
  return lines.findIndex((line) => needles.every((needle) => line.includes(needle)));
}

describe("release-readiness", () => {
  const readme = read("README.md");

  test("badge targets the new workflow", () => {
    const url = "https://github.com/Supporterino/Loomwright/actions/workflows/ci.yml";
    expect(readme).toContain(`![CI](${url}/badge.svg)`);
    expect(readme).toContain(`](${url})`);
  });

  test("no old repository URL remains", () => {
    expect(readme.toLowerCase()).not.toContain(OLD_REPO);
  });

  // scenario: release test reads the moved page
  test("link present and prose shortened", () => {
    const releasing = section(read("docs", "releasing.md"), "# Releasing");
    expect(releasing).toContain("releasing-checklist.md");
    expect(releasing).toContain("RELEASE_ENABLED");
    expect(releasing).toContain("ADR-0029");
    expect(releasing).not.toContain("after publishing 0.2.0");
    const lines = releasing.split("\n");
    expect(lines.some((line) => line.startsWith("1. Create `release/vX.Y.Z`"))).toBe(true);
    expect(lines.some((line) => line.startsWith("5. Merge the PR"))).toBe(true);
  });

  const checklist = read("docs", "releasing-checklist.md");
  const steps = checklist.split("\n").filter((line) => /^\d+\. /.test(line));

  test("steps appear in order", () => {
    const order = [
      indexOfLine(steps, "npm publish", "@loomwright/cli"),
      indexOfLine(steps, "release.yml"),
      indexOfLine(steps, "repository.url"),
      indexOfLine(steps, "RELEASE_ENABLED=true"),
      indexOfLine(steps, "protection"),
      indexOfLine(steps, "reviewer"),
    ];
    expect(order[0]).toBeGreaterThanOrEqual(0);
    for (let i = 1; i < order.length; i++) {
      expect(order[i], `step ${i + 1}`).toBeGreaterThan(order[i - 1] ?? Number.MAX_SAFE_INTEGER);
    }
  });

  // scenario: release test reads the moved page
  test("README release steps are linked", () => {
    expect(checklist).toContain("releasing.md#releasing");
    expect(checklist).not.toContain("../README.md#releasing");
  });

  test("trusted-publisher details are exact", () => {
    expect(checklist).toContain("release.yml");
    expect(checklist).toContain("`npm`");
    expect(steps[indexOfLine(steps, "repository.url")]).toContain(NEW_REPO_URL);
  });

  test("changeset content", () => {
    const dir = join(ROOT, ".changeset");
    const bodies = readdirSync(dir)
      .filter((name) => name.endsWith(".md") && name !== "README.md")
      .map((name) => readFileSync(join(dir, name), "utf8"))
      .flatMap((text) => {
        const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(text);
        const patches = match?.[1]?.split(/\r?\n/).includes('"@loomwright/cli": patch') ?? false;
        return patches ? [match?.[2] ?? ""] : [];
      })
      .filter((body) => CHANGESET_TERMS.every((term) => body.includes(term)));
    // Releasing deletes the changeset; the released changelog section then carries the same note.
    if (bodies.length === 0) {
      const changelog = read("CHANGELOG.md");
      for (const term of CHANGESET_TERMS) expect(changelog, term).toContain(term);
    } else {
      expect(bodies).toHaveLength(1);
    }
  });
});

describe("legacy-name-deprecation", () => {
  const doc = read("docs", "deprecations.md");
  const rows = doc.split("\n").filter((line) => line.startsWith("|"));

  test("every renamed surface has a row", () => {
    const header = rows[0] ?? "";
    for (const column of ["Surface", "Replacement", "Deprecated in", "Removed in"]) {
      expect(header).toContain(column);
    }
    const expected: readonly (readonly [string, string])[] = [
      ["`ai-factory` binary", "`loomwright`"],
      ["`AI_FACTORY_AGENT`", "`LOOMWRIGHT_AGENT`"],
      ["`AI_FACTORY_GRAPH`", "`LOOMWRIGHT_GRAPH`"],
      ["`AI_FACTORY_WORKSPACE`", "`LOOMWRIGHT_WORKSPACE`"],
      ["`AI_FACTORY_E2E`", "`LOOMWRIGHT_E2E`"],
      ["`AI_FACTORY_STRESS`", "`LOOMWRIGHT_STRESS`"],
      ["`AI_FACTORY_<TOOL>_BIN`", "`LOOMWRIGHT_<TOOL>_BIN`"],
      ["`AI_FACTORY_COMMIT_TIMEOUT_MS`", "`LOOMWRIGHT_COMMIT_TIMEOUT_MS`"],
      ["`AI_FACTORY_DOCTOR_SIGN_TIMEOUT_MS`", "`LOOMWRIGHT_DOCTOR_SIGN_TIMEOUT_MS`"],
      ["ai-factory-hook", "loomwright-hook"],
      ["pre-push.ai-factory-chained", "pre-push.loomwright-chained"],
      ["ai-factory:start", "loomwright:start"],
      ["ai-factory:questions", "loomwright:questions"],
      ["ai-factory completion", "loomwright completion"],
    ];
    for (const [surface, replacement] of expected) {
      const row = rows.find((line) => line.includes(surface));
      expect(row, surface).toBeDefined();
      expect(row, surface).toContain(replacement);
      expect(row, surface).toContain("1.6.1");
      expect(row, surface).toContain("2.0.0");
    }
  });

  test("suppression env var is documented", () => {
    expect(doc).toContain("LOOMWRIGHT_NO_DEPRECATION_WARNINGS=1");
  });

  test("internal names are listed", () => {
    const internal = section(doc, "## Internal names kept for now");
    const lines = internal.split("\n");
    for (const name of ["`AI_FACTORY_SANDBOX`", "`AI_FACTORY_SCRUB`", "plugin id `ai-factory`"]) {
      const line = lines.find((entry) => entry.includes(name));
      expect(line, name).toBeDefined();
      expect(line, name).toMatch(/because|bundle|handshake|reason/);
    }
    expect(internal).toContain("plugin");
  });

  test("audit groups are present", () => {
    const start = doc.search(/^## Remaining `ai-factory` references/m);
    expect(start).toBeGreaterThanOrEqual(0);
    const rest = doc.slice(start);
    const end = rest.slice(1).search(/\n## /);
    const audit = end === -1 ? rest : rest.slice(0, end + 1);
    const intentional = audit.search(/^### Intentional$/m);
    const fixed = audit.search(/^### Fixed$/m);
    expect(intentional).toBeGreaterThanOrEqual(0);
    expect(fixed).toBeGreaterThan(intentional);
    const group = audit.slice(intentional, fixed);
    for (const word of ["alias", "changelog", "ADR", "audit", "research", "fixture"]) {
      expect(group.toLowerCase(), word).toContain(word.toLowerCase());
    }
  });

  test("ADR is indexed and name-free", () => {
    const adr = read("docs", "decisions", "0059-legacy-name-deprecation.md");
    expect(adr.startsWith("# 0059 — ")).toBe(true);
    for (const heading of ["## Context", "## Decision", "## Consequences"]) {
      expect(adr).toContain(heading);
    }
    expect(adr).not.toContain("Loomwright");
    expect(read("docs", "decisions", "README.md")).toContain(
      "| [0059](0059-legacy-name-deprecation.md)",
    );
  });
});

describe("package-identity", () => {
  test("no old repository URL remains in either manifest", () => {
    for (const file of [["package.json"], ["packages", "cli", "package.json"]]) {
      expect(read(...file).toLowerCase(), file.join("/")).not.toContain(OLD_REPO);
    }
  });

  test("the published manifest points at the Loomwright repository", () => {
    const manifest: unknown = JSON.parse(read("packages", "cli", "package.json"));
    expect(manifest).toMatchObject({
      repository: { url: NEW_REPO_URL },
      homepage: "https://github.com/Supporterino/Loomwright#readme",
      bugs: { url: "https://github.com/Supporterino/Loomwright/issues" },
    });
  });

  test("the root manifest points at the Loomwright repository", () => {
    const manifest: unknown = JSON.parse(read("package.json"));
    expect(manifest).toMatchObject({
      repository: { url: NEW_REPO_URL },
      homepage: "https://github.com/Supporterino/Loomwright#readme",
      bugs: { url: "https://github.com/Supporterino/Loomwright/issues" },
    });
  });
});
