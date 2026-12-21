import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const DOCS = join(ROOT, "docs");
const DOCS_SITE_URL = "https://supporterino.github.io/Loomwright/";

function read(...parts: string[]): string {
  return readFileSync(join(ROOT, ...parts), "utf8");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asArray(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error("expected an array");
  return value;
}

function project(): Record<string, unknown> {
  const parsed: unknown = Bun.TOML.parse(read("zensical.toml"));
  if (!isRecord(parsed)) throw new Error("zensical.toml is not a TOML table");
  const section = parsed.project;
  if (!isRecord(section)) throw new Error("zensical.toml has no [project] table");
  return section;
}

function navEntries(): unknown[] {
  return asArray(project().nav);
}

function entryPaths(entry: unknown): string[] {
  if (typeof entry === "string") return [entry];
  if (Array.isArray(entry)) return entry.flatMap(entryPaths);
  if (!isRecord(entry)) return [];
  const paths: string[] = [];
  for (const value of Object.values(entry)) paths.push(...entryPaths(value));
  return paths;
}

function navPaths(): string[] {
  return navEntries().flatMap(entryPaths);
}

function navSection(name: string): string[] {
  for (const entry of navEntries()) {
    if (!isRecord(entry)) continue;
    const value = entry[name];
    if (value !== undefined) return entryPaths(value);
  }
  throw new Error(`nav section ${name} is missing`);
}

function markdownLinks(text: string): string[] {
  return [...text.matchAll(/\]\(([^)]+)\)/g)].map((match) => match[1] ?? "");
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

describe("Zensical site configuration", () => {
  test("site identity and directories are configured", () => {
    const text = read("zensical.toml");
    expect(text).toContain('site_name = "Loomwright"');
    expect(text).toContain('site_url = "https://supporterino.github.io/Loomwright/"');
    expect(text).toContain('docs_dir = "docs"');
    expect(text).toContain('site_dir = "site"');
  });

  test("navigation theme features are enabled", () => {
    const theme = project().theme;
    if (!isRecord(theme)) throw new Error("zensical.toml has no [project.theme] table");
    const features = asArray(theme.features);
    expect(features).toContain("navigation.sections");
    expect(features).toContain("navigation.path");
    expect(features).toContain("navigation.top");
  });
});

describe("Explicit navigation structure", () => {
  test("navigation sections list the docs pages", () => {
    const entries = navEntries();
    expect(entryPaths(entries[0])).toEqual(["index.md"]);
    expect(entries.slice(1).map((entry) => (isRecord(entry) ? Object.keys(entry) : []))).toEqual([
      ["Reference"],
      ["Development"],
      ["Decisions"],
    ]);
    expect(navSection("Reference")).toEqual([
      "cli.md",
      "tui.md",
      "events.md",
      "deprecations.md",
      "runtime-adapters.md",
    ]);
    expect(navSection("Development")).toEqual([
      "writing-style.md",
      "releasing-checklist.md",
      "bench/README.md",
    ]);
    expect(navSection("Decisions")).toEqual(["decisions/README.md"]);
  });

  test("every nav path exists", () => {
    for (const path of navPaths()) {
      expect(existsSync(join(DOCS, path)), path).toBe(true);
    }
  });

  test("internal notes are left out of the nav", () => {
    for (const path of navPaths()) {
      expect(path, path).not.toBe("plan.md");
      expect(path.startsWith("research/"), path).toBe(false);
      expect(path.startsWith("audit/"), path).toBe(false);
      expect(path.startsWith("e2e/"), path).toBe(false);
    }
  });
});

describe("Landing page", () => {
  test("landing page links the documentation sections and repository", () => {
    const links = markdownLinks(read("docs/index.md"));
    for (const target of [
      "cli.md",
      "tui.md",
      "events.md",
      "deprecations.md",
      "runtime-adapters.md",
      "writing-style.md",
      "releasing-checklist.md",
      "bench/README.md",
      "decisions/README.md",
      "https://github.com/Supporterino/Loomwright",
    ]) {
      expect(links, target).toContain(target);
    }
  });
});

describe("Writing style guide", () => {
  test("STE rules are documented", () => {
    const guide = read("docs/writing-style.md").toLowerCase();
    for (const rule of [
      "active voice",
      "imperative steps",
      "one action per step",
      "short sentences",
      "present tense",
      "condition before the action",
      "stable terms",
    ]) {
      expect(guide, rule).toContain(rule);
    }
  });

  test("user-visible changes update the docs", () => {
    expect(read("docs/writing-style.md").toLowerCase()).toContain(
      "a user-visible change updates the matching docs page",
    );
  });

  test("decision records are exempt", () => {
    const guide = read("docs/writing-style.md");
    expect(guide).toContain("Context");
    expect(guide).toContain("Decision");
    expect(guide).toContain("Consequences");
    expect(guide.toLowerCase()).toContain("decision records are not rewritten");
  });
});
