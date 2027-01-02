import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { bundlePlugin } from "../scripts/build-plugin.ts";
import { headerLine } from "../scripts/e2e-header.ts";

const ROOT = join(import.meta.dir, "..");
const RENAME_VERSION = "0.12.0";

/** Runs git in the repository root and returns trimmed stdout. */
function git(...args: string[]): string {
  return execFileSync("git", args, { cwd: ROOT, encoding: "utf8" }).trim();
}

const CHANGE_ID = "fix-correctness-and-guard-gaps";

/**
 * The commit before the change added its proposal. The historical-file assertion compares
 * against it so a later ADR or index row cannot accidentally look like a change to history.
 */
function changeBase(changeId = CHANGE_ID): string {
  const dir = `openspec/changes/${changeId}`;
  // `--full-history` disables path-limited history simplification: on a pull-request merge ref
  // git otherwise walks only the parent that differs for this path and never reaches the commit
  // that added it. Locally on a linear branch the flag changes nothing.
  const added = git(
    "log",
    "--full-history",
    "--diff-filter=A",
    "--format=%H",
    "--",
    `${dir}/proposal.md`,
  )
    .split("\n")
    .filter(Boolean);
  const first = added[added.length - 1];
  if (first === undefined) throw new Error("the change proposal is not in history");
  return git("rev-parse", `${first}^`);
}

/**
 * The change's own last commit: the newest commit carrying its `Change-Id`, or for a squash
 * landing the newest that touched its directory. Bounding the range here keeps a later change
 * that edits an ADR from looking like a change to history.
 */
function changeTip(changeId = CHANGE_ID): string {
  const dir = `openspec/changes/${changeId}`;
  const [trailer] = git(
    "log",
    "--extended-regexp",
    "--format=%H",
    `--grep=^Change-Id: ${changeId}$`,
  )
    .split("\n")
    .filter(Boolean);
  if (trailer !== undefined) return trailer;
  const [touching] = git("log", "--full-history", "--format=%H", "--", dir)
    .split("\n")
    .filter(Boolean);
  if (touching === undefined) throw new Error("the change is not in history");
  return touching;
}

function read(...parts: string[]): string {
  return readFileSync(join(ROOT, ...parts), "utf8");
}

function filesUnder(dir: string): string[] {
  return readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}/${entry.name}`;
    return entry.isDirectory() ? filesUnder(path) : [path];
  });
}

function isIdentifierChar(char: string): boolean {
  return /[A-Za-z0-9_$]/.test(char);
}

function skipIdentifier(source: string, start: number): number {
  let index = start;
  while (isIdentifierChar(source.charAt(index))) index += 1;
  return index;
}

function skipQuoted(source: string, start: number, quote: string): number {
  let index = start + 1;
  while (index < source.length) {
    const char = source.charAt(index);
    if (char === "\\") index += 2;
    else if (char === quote) return index + 1;
    else index += 1;
  }
  return index;
}

function skipLineComment(source: string, start: number): number {
  const end = source.indexOf("\n", start + 2);
  return end === -1 ? source.length : end;
}

function skipBlockComment(source: string, start: number): number {
  const end = source.indexOf("*/", start + 2);
  return end === -1 ? source.length : end + 2;
}

function skipRegex(source: string, start: number): number {
  let index = start + 1;
  let inClass = false;
  while (index < source.length) {
    const char = source.charAt(index);
    if (char === "\\") {
      index += 2;
    } else if (char === "[") {
      inClass = true;
      index += 1;
    } else if (char === "]") {
      inClass = false;
      index += 1;
    } else if (char === "/" && !inClass) {
      index += 1;
      while (/[a-z]/i.test(source.charAt(index))) index += 1;
      return index;
    } else {
      index += 1;
    }
  }
  return index;
}

function canStartRegex(previous: string): boolean {
  return previous === "" || "([{,;:=!&|?+-*%<>".includes(previous);
}

function skipTemplate(source: string, start: number): number {
  let index = start + 1;
  while (index < source.length) {
    const char = source.charAt(index);
    if (char === "\\") {
      index += 2;
    } else if (char === "`") {
      return index + 1;
    } else if (char === "$" && source.charAt(index + 1) === "{") {
      index = balancedEnd(source, index + 1);
    } else {
      index += 1;
    }
  }
  return index;
}

/** Returns the index just past the balanced bracket that opens at start. */
function balancedEnd(source: string, start: number): number {
  const opener = source.charAt(start);
  const closer = opener === "(" ? ")" : opener === "{" ? "}" : "]";
  let depth = 0;
  let previous = "";
  let index = start;
  while (index < source.length) {
    const char = source.charAt(index);
    if (char === "'" || char === '"') {
      index = skipQuoted(source, index, char);
      previous = "literal";
      continue;
    }
    if (char === "`") {
      index = skipTemplate(source, index);
      previous = "literal";
      continue;
    }
    if (char === "/") {
      const next = source.charAt(index + 1);
      if (next === "/") {
        index = skipLineComment(source, index);
        continue;
      }
      if (next === "*") {
        index = skipBlockComment(source, index);
        continue;
      }
      if (canStartRegex(previous)) {
        index = skipRegex(source, index);
        previous = "literal";
        continue;
      }
    }
    if (char === opener) depth += 1;
    else if (char === closer) {
      depth -= 1;
      if (depth === 0) return index + 1;
    }
    if (!/\s/.test(char)) previous = char;
    index += 1;
  }
  throw new Error(`unbalanced ${opener}`);
}

function skipTrivia(source: string, start: number): number {
  let index = start;
  while (index < source.length) {
    const char = source.charAt(index);
    if (/\s/.test(char)) {
      index += 1;
    } else if (char === "/" && source.charAt(index + 1) === "/") {
      index = skipLineComment(source, index);
    } else if (char === "/" && source.charAt(index + 1) === "*") {
      index = skipBlockComment(source, index);
    } else {
      return index;
    }
  }
  return index;
}

/** Extracts each balanced `expect(...)` assertion expression, including its call chain. */
function expectExpressions(source: string): string[] {
  const expressions: string[] = [];
  let previous = "";
  let index = 0;
  while (index < source.length) {
    const char = source.charAt(index);
    if (char === "'" || char === '"') {
      index = skipQuoted(source, index, char);
      previous = "literal";
      continue;
    }
    if (char === "`") {
      index = skipTemplate(source, index);
      previous = "literal";
      continue;
    }
    if (char === "/") {
      const next = source.charAt(index + 1);
      if (next === "/") {
        index = skipLineComment(source, index);
        continue;
      }
      if (next === "*") {
        index = skipBlockComment(source, index);
        continue;
      }
      if (canStartRegex(previous)) {
        index = skipRegex(source, index);
        previous = "literal";
        continue;
      }
    }
    if (
      source.startsWith("expect(", index) &&
      !isIdentifierChar(source.charAt(index - 1)) &&
      source.charAt(index - 1) !== "."
    ) {
      let end = balancedEnd(source, index + "expect".length);
      while (true) {
        let next = skipTrivia(source, end);
        if (source.charAt(next) === ".") {
          next += 1;
        } else if (source.charAt(next) === "?" && source.charAt(next + 1) === ".") {
          next += 2;
        } else {
          break;
        }
        const nameStart = next;
        next = skipIdentifier(source, next);
        if (next === nameStart) break;
        end = source.charAt(next) === "(" ? balancedEnd(source, next) : next;
      }
      expressions.push(source.slice(index, end));
      index = end;
      previous = ")";
      continue;
    }
    if (!/\s/.test(char)) previous = char;
    index += 1;
  }
  return expressions;
}

// Only snapshots written before the rename are historical; later releases may use the new name.
function isHistoricalSnapshot(file: string): boolean {
  const version = /^test\/fixtures\/install-(.+)\.json$/.exec(file)?.[1];
  return version !== undefined && Bun.semver.order(version, RENAME_VERSION) <= 0;
}

const TRANSCRIPT_HEADER = /^Recorded .+ \(([^)]+?) ([\w.\-+]+)\)\.?$/m;
const LEGACY_HEADER =
  "Recorded 2026-10-26 with `bun scripts/e2e-transcript.ts single` (ai-factory 0.2.0).";
const E2E_TRANSCRIPTS: ReadonlyArray<readonly [file: string, layout: string]> = [
  ["docs/e2e/single.md", "single"],
  ["docs/e2e/submodules.md", "submodules"],
];

// The version in the header's parenthesis, whatever product recorded it.
function transcriptVersion(text: string): string | undefined {
  return TRANSCRIPT_HEADER.exec(text)?.[2];
}

// Transcripts recorded at or before the rename — or without a parseable version — are historical.
function isHistoricalTranscript(text: string): boolean {
  const version = transcriptVersion(text);
  if (version === undefined) return true;
  try {
    return Bun.semver.order(version, RENAME_VERSION) <= 0;
  } catch {
    // An unparseable version is history, like a missing one.
    return true;
  }
}

// Only docs/e2e/ is gated by the recorded version; every other scanned directory stays strict.
function historyViolation(file: string, text: string): boolean {
  const historical = file.startsWith("docs/e2e/") ? isHistoricalTranscript(text) : true;
  return historical && text.includes("Loomwright");
}

describe("documentation", () => {
  test("the README header carries the brand", () => {
    const header = read("README.md").split("\n").slice(0, 15).join("\n");
    expect(header).toContain("brand/icons/mark-on-light-512.png");
    expect(header).toContain("# Loomwright");
    expect(header).toContain("Spec in. Woven software out.");
    expect(header).toContain("brand/BRAND.md");
    expect(header).toContain("Renamed from ai-factory");
  });

  test("README commands use the new package and binary", () => {
    const readme = read("README.md");
    expect(readme).toContain("bunx @loomwright/cli init");
    expect(readme).toContain("npx @loomwright/cli init");
    expect(readme).not.toContain("@loomwright/cli@0.3.0");
    expect(readme).toContain("loomwright doctor");
    expect(readme).toContain("@loomwright/cli@<new> update");
    expect(readme).toContain("@loomwright/cli@<new> rollback");
    expect(readme).toContain("deprecated alias");
  });

  // scenario: README keeps the landing content
  test("README keeps the landing content", () => {
    const readme = read("README.md");
    for (const term of [
      "brand/icons/mark-on-light-512.png",
      "# Loomwright",
      "Spec in. Woven software out.",
      "Renamed from ai-factory",
      "brand/BRAND.md",
      "[![CI](https://github.com/Supporterino/Loomwright/actions/workflows/ci.yml/badge.svg)](https://github.com/Supporterino/Loomwright/actions/workflows/ci.yml)",
      "https://supporterino.github.io/Loomwright/",
      "bunx @loomwright/cli init",
      "npx @loomwright/cli init",
      "loomwright doctor",
      "@loomwright/cli@<new> update",
      "@loomwright/cli@<new> rollback",
      "deprecated alias",
      "](docs/guide/index.md)",
      "](docs/cli.md)",
      "](docs/architecture.md)",
      "](docs/decisions/)",
      "](CHANGELOG.md)",
    ])
      expect(readme, term).toContain(term);
  });

  // scenario: README removes duplicated sections
  test("README removes duplicated sections", () => {
    const readme = read("README.md");
    for (const heading of [
      "## Install",
      "### Shell completion",
      "### Adopting an existing OpenSpec workspace",
      "## Layouts",
      "## The flow",
      "### Refinement and quick tasks",
      "## Watching and driving from the terminal",
      "## Configuration reference",
      "## Updating",
      "## Ponytail",
      "## Troubleshooting",
      "## Adding a language profile",
      "## Development",
      "### Releasing",
    ])
      expect(readme, heading).not.toContain(heading);
    const header = readme.split("\n").slice(0, 15).join("\n");
    for (const term of [
      "brand/icons/mark-on-light-512.png",
      "# Loomwright",
      "Spec in. Woven software out.",
      "Renamed from ai-factory",
      "brand/BRAND.md",
    ])
      expect(header, term).toContain(term);
  });

  // scenario: CLI facts and anchors are preserved
  // scenario: the CLI reference names the new package
  test("the CLI reference names the new package", () => {
    const cli = read("docs/cli.md");
    expect(cli.split("\n\n")[1]).toContain("`loomwright [-C <dir>] <command> [options]`");
    expect(cli.split("\n\n")[1]).toContain("`@loomwright/cli`");
    expect(cli).not.toMatch(/^ai-factory /m);
  });

  // scenario: package paths and diagram label are preserved
  test("the architecture and plan name Loomwright", () => {
    const architecture = read("docs/architecture.md");
    expect(architecture.split("\n").slice(0, 5).join("\n")).toContain("Loomwright is a CLI");
    expect(architecture).toContain("subgraph cli[Loomwright CLI]");
    expect(read("docs/plan.md").startsWith("# Loomwright v1 build plan")).toBe(true);
  });

  // scenario: the architecture page holds the moved content
  test("the architecture page holds the moved content", () => {
    const architecture = read("docs/architecture.md");
    expect(architecture.startsWith("# Architecture\n")).toBe(true);
    for (const heading of [
      "## Components",
      "### Files in a workspace",
      "## Pipeline state machine",
      "### Task state machine",
      "## Enforcement matrix",
      "## Git model",
      "### Submodule worktree commands",
      "## Agents and the runtime",
      "## Updates",
    ])
      expect(architecture, heading).toContain(`${heading}\n`);
    expect(architecture).toContain("```mermaid\nflowchart LR");
    expect(architecture.match(/```mermaid\nstateDiagram-v2/g)).toHaveLength(2);
  });

  // scenario: the architecture page follows the STE rules
  test("the architecture page follows the STE rules", () => {
    const architecture = read("docs/architecture.md");
    const style = read("docs/writing-style.md");
    for (const rule of [
      "Use active voice.",
      "Write instructions as imperative steps.",
      "Put one action per step.",
      "Use short sentences.",
      "Use present tense.",
      "Put the condition before the action.",
      "Use stable terms for the same thing.",
    ])
      expect(style, rule).toContain(rule);

    // Active voice and present tense in place of the previous passive phrasing.
    expect(architecture).toContain(
      "The factory never pushes unless `forge.enabled` is set and you run `publish`.",
    );
    expect(architecture).toContain("The CLI records the current and remaining questions");
    expect(architecture).toContain("The CLI rewrites both clarification files");
    expect(architecture).toContain(
      "The factory stashes uncommitted work with `-u` and restores it.",
    );
    expect(architecture).toContain(
      "The factory records the base in `task.started` and `task.rebased`.",
    );
    expect(architecture).toContain(
      "The factory records the result per step in `RunState.artifacts`",
    );
    expect(architecture).toContain(
      "the CLI moves its stored finding to `specFindings` and drops the task",
    );
    for (const passive of [
      "Nothing is pushed",
      "Uncommitted work is stashed",
      "The base is recorded",
      "The result is recorded",
      "task checkboxes are normalised",
      "both clarification files are rewritten",
    ])
      expect(architecture, passive).not.toContain(passive);

    // Conditions come before actions.
    expect(architecture).toContain(
      "When a factory commit, merge or rebase exceeds the commit timeout, it raises `CommitTimeoutError`.",
    );
    expect(architecture).toContain("When Ctrl-C interrupts a change-bound wait, the CLI prints");
    expect(architecture).toContain("When `commits.sign` is `false`, `git()`");
    expect(architecture).toContain("When the two differ, `resume` only warns.");

    // Long merged paragraphs are split into short sentences.
    expect(architecture).toContain("`refine` is a pre-intake interview.");
    expect(architecture).toContain(
      "A pause (gate budget exhausted, a blocked task, design not converging, an interrupt) keeps everything on disk.",
    );
    expect(architecture).toContain(
      "The CLI applies the queued `reword` at the next phase boundary, between phase steps.",
    );
    expect(architecture).toContain("This interrupts no task, gate or agent turn.");
    expect(architecture).toContain(
      "The step builds in a temporary worktree of the provider's `change/<id>` head.",
    );
    expect(architecture).toContain("It runs `after` there.");

    // Procedures are imperative command steps with one action per line.
    const commands =
      architecture
        .split("### Submodule worktree commands")[1]
        ?.split("```sh")[1]
        ?.split("```")[0] ?? "";
    const commandLines = commands
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.startsWith("git "));
    expect(commandLines.length).toBeGreaterThan(0);
    for (const line of commandLines) {
      expect(line).not.toMatch(/&&|;/);
    }
  });

  // scenario: technical facts and diagrams are preserved
  test("technical facts and diagrams are preserved", () => {
    const base = changeBase("move-architecture-page");
    const before = git("show", `${base}:ARCHITECTURE.md`);
    const after = read("docs/architecture.md");

    const tableRows = (text: string) => text.split("\n").filter((line) => line.startsWith("|"));
    const beforeRows = tableRows(before);
    const afterRows = tableRows(after);
    const forgeRows = afterRows.filter(
      (row) => row.startsWith("| Forge") || row.startsWith("| `.factory/forge/<id>.json`"),
    );
    expect(forgeRows).toHaveLength(2);
    const keptRows = afterRows.filter((row) => !forgeRows.includes(row));
    expect(keptRows).toHaveLength(beforeRows.length);
    const headerRow =
      "| Rule                                                                                                                          | Plugin                                                                                      | opencode permissions                   | OS sandbox (macOS, Linux, containers)                                                          | CLI                                                                                                        | git                                  |";
    const pushRow =
      "| No `git push`                                                                                                                 | parsed blocklist (incl. `-c`/env/option evasions)                                           | `git push*` deny                       | no credential helpers or port 22 (macOS); helpers and SSH disabled (Linux, containers)         | gates and installs get the push block too                                                                  | push URLs rewritten, `pre-push` hook |";
    // The token-spend row changed under ADR-0067; padding varies with the CLI column width.
    const normalizeRow = (row: string | undefined) => (row ?? "").replace(/\s+/g, " ").trim();
    const tokenRow =
      '| Token spend (ADR-0067) | — | — | — | ledger records usage; `"report"` (default) is non-blocking, `"warn"` warns and `"enforce"` pauses on an exceeded cap | — |';
    for (const [index, row] of beforeRows.entries()) {
      if (row.startsWith("| Rule")) {
        expect(normalizeRow(keptRows[index])).toBe(normalizeRow(headerRow));
      } else if (row.startsWith("| No `git push`")) {
        expect(normalizeRow(keptRows[index])).toBe(normalizeRow(pushRow));
      } else if (row.startsWith("| Usage never blocks")) {
        expect(normalizeRow(keptRows[index])).toBe(tokenRow);
      } else if (/^\|[-| ]+\|$/.test(row)) {
        expect(keptRows[index]).toMatch(/^\|[-| ]+\|$/);
      } else {
        expect(normalizeRow(keptRows[index])).toBe(normalizeRow(row));
      }
    }

    const fences = (text: string) => text.match(/```[^\n]*\n[\s\S]*?```/g) ?? [];
    expect(fences(after)).toEqual(fences(before));

    const transitions = (text: string) =>
      fences(text).flatMap((block) =>
        block.split("\n").filter((line) => /-->|---|-\.->/.test(line)),
      );
    expect(transitions(after)).toEqual(transitions(before));

    const inlineTokens = (text: string) => [...new Set(text.match(/`[^`\n]+`/g) ?? [])].sort();
    expect(inlineTokens(after)).toEqual(
      [
        ...new Set([
          ...inlineTokens(before),
          '`"allow"`',
          '`"auto"`',
          "`/tmp`",
          "`build`",
          "`bwrap`",
          "`security.container.image`",
          "`security.network`",
          '`"report"`',
          '`"warn"`',
          '`"enforce"`',
          "`change`",
          "`task`",
          "`tokens.mode`",
          "`tokens.budgets`",
          "`tokens.budgets.warnAt`",
          "`tokens.prices`",
          "`forge.enabled`",
          "`publish`",
          "`forge sync`",
          "`packages/core/src/forge/`",
          "`.factory/forge/<id>.json`",
        ]),
      ].sort(),
    );

    const links = (text: string) =>
      [...text.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)].map((match) => match[1]);
    expect(links(before)).toEqual(["docs/decisions/", "docs/cli.md", "CHANGELOG.md"]);
    expect(links(after)).toEqual(["decisions/", "cli.md", "forge.md", "../CHANGELOG.md"]);
  });

  // scenario: root ARCHITECTURE.md redirects to the docs page
  test("root ARCHITECTURE.md redirects to the docs page", () => {
    const redirect = read("ARCHITECTURE.md");
    expect(redirect).toContain("](docs/architecture.md)");
    expect(redirect).not.toContain("## Components");
    expect(redirect).not.toContain("subgraph cli[Loomwright CLI]");
    expect(redirect).not.toContain("flowchart LR");
  });

  // scenario: the README link follows the slim rule
  test("the README link follows the slim rule", () => {
    const readme = read("README.md");
    // A slim README omits the configuration reference; the full README keeps the root link.
    const slim = !readme.includes("## Configuration reference");
    const target = slim ? "docs/architecture.md" : "ARCHITECTURE.md";
    expect(readme).toContain(`](${target})`);
    expect(existsSync(join(ROOT, target))).toBe(true);
    if (!slim) expect(read("ARCHITECTURE.md")).toContain("](docs/architecture.md)");
  });

  // scenario: package paths and diagram label are preserved
  test("current-facing docs use the new paths", () => {
    const development = read("docs/development.md");
    expect(development).toContain("packages/protocol");
    expect(development).toContain("packages/core");
    expect(development).toContain("packages/cli");
    expect(development).toContain("packages/cli/test/opencode-runtime.e2e.test.ts");
    expect(development).toContain("packages/cli/dist/cli.js");
    expect(development).not.toMatch(/`src\//);
    expect(development).not.toMatch(/`test\//);

    const profile = read("docs/adding-a-language-profile.md");
    expect(profile).toContain("packages/core/src/config/schema.ts");
    expect(profile).toContain("packages/core/test/detect-units.test.ts");
    expect(profile).not.toMatch(/`src\//);
    expect(profile).not.toMatch(/`test\//);

    const releasing = read("docs/releasing.md");
    expect(releasing).toContain("packages/cli/CHANGELOG.md");
    expect(releasing).toContain("packages/core/src/version.ts");
    expect(releasing).not.toMatch(/`src\//);
    expect(releasing).not.toMatch(/`test\//);

    const readme = read("README.md");
    expect(readme).not.toMatch(/`src\//);
    expect(readme).not.toMatch(/`test\//);

    const architecture = read("docs/architecture.md");
    expect(architecture).toContain("packages/cli/src/");
    expect(architecture).toContain("packages/cli/dist/cli.js");
    expect(architecture).toContain("packages/core/src/pipeline/");
    expect(architecture).toContain("packages/core/src/plugin/entry.ts");
    expect(architecture).toContain("packages/core/src/migrations/NNN-*.ts");
    expect(architecture).toContain("cli → core → protocol");
    expect(architecture).not.toMatch(/`src\//);

    expect(read("docs/cli.md")).toContain("packages/core/src/exit-codes.ts");

    const plan = read("docs/plan.md");
    expect(plan).toContain("## Modules (`packages/`)");
    expect(plan).toContain("packages/cli/src/");
    expect(plan).toContain("packages/core/src/plugin/entry.ts");
    expect(plan).not.toMatch(/`src\//);
  });

  test("ADR-0043 records the layout and the rule", () => {
    const adr = read("docs/decisions/0043-bun-workspaces.md");
    expect(adr.startsWith("# 0043 — ")).toBe(true);
    expect(adr).toContain("## Context");
    expect(adr).toContain("## Decision");
    expect(adr).toContain("## Consequences");
    expect(adr).toContain("packages/protocol");
    expect(adr).toContain("packages/core");
    expect(adr).toContain("packages/cli");
    expect(adr).toContain("cli → core → protocol");
    expect(adr).toContain("packages/core/src/plugin/entry.ts");
    expect(adr).not.toContain("Loomwright");

    const index = read("docs/decisions/README.md");
    expect(index).toContain("| [0043](0043-bun-workspaces.md)");
    expect(index).toContain("Bun workspaces: protocol, core and cli packages");
  });

  test("the recorder's header classifies as current", () => {
    const header = headerLine("single", "1.0.0", "2026-01-01");
    expect(header).toContain("bun scripts/e2e-transcript.ts single");
    expect(header).toContain("(Loomwright 1.0.0)");
    expect(isHistoricalTranscript(header)).toBe(false);
  });

  test("the re-recorded transcripts are current", () => {
    for (const [file, layout] of E2E_TRANSCRIPTS) {
      const text = read(file);
      const header = text.split("\n").find((line) => line.startsWith("Recorded ")) ?? "";
      expect(header, file).toContain(`bun scripts/e2e-transcript.ts ${layout}`);
      const version = transcriptVersion(text);
      expect(version, file).toBeDefined();
      if (version === undefined) continue;
      expect(Bun.semver.order(version, RENAME_VERSION), file).toBeGreaterThan(0);
      expect(isHistoricalTranscript(text), file).toBe(false);
      expect(historyViolation(file, text), file).toBe(false);
      expect(text, file).toContain("Loomwright");
      expect(text, file).toContain("$ loomwright");
    }
  });

  test("the real tree passes", () => {
    const files = [
      ...filesUnder("docs/decisions"),
      ...filesUnder("docs/research"),
      ...filesUnder("docs/audit"),
      ...filesUnder("docs/e2e"),
      ...filesUnder("test/fixtures").filter(isHistoricalSnapshot),
    ];
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) expect(historyViolation(file, read(file)), file).toBe(false);
  });

  test("the current ADR stays name-free", () => {
    const files = readdirSync(join(ROOT, "docs/decisions")).filter((name) =>
      name.startsWith("0044-"),
    );
    expect(files).toHaveLength(1);
    const [file] = files;
    if (file === undefined) throw new Error("no 0044 ADR");
    const adr = read("docs/decisions", file);
    expect(adr.startsWith("# 0044 — ")).toBe(true);
    expect(adr).toContain("## Context");
    expect(adr).toContain("## Decision");
    expect(adr).toContain("## Consequences");
    expect(adr).not.toContain("Loomwright");
    expect(read("docs/decisions/README.md")).toContain(`| [0044](${file})`);
  });

  test("ADR-0045 records the opencode feature floors", () => {
    const adr = read("docs/decisions/0045-opencode-feature-floors.md");
    expect(adr.startsWith("# 0045 — opencode feature version floors")).toBe(true);
    expect(adr).toContain("## Context");
    expect(adr).toContain("## Decision");
    expect(adr).toContain("## Consequences");
    expect(adr).toContain(">= 2.1.2 < 3.0.0");
    expect(adr).toContain("mcp.roles");
    expect(adr).not.toContain("Loomwright");
    expect(read("docs/decisions/README.md")).toContain("| [0045](0045-opencode-feature-floors.md)");
  });

  // scenario: the ADR is valid and indexed
  test("ADR-0046 records the event stream", () => {
    const adr = read("docs/decisions/0046-typed-event-stream.md");
    expect(adr.startsWith("# 0046 — ")).toBe(true);
    expect(adr).toContain("## Context");
    expect(adr).toContain("## Decision");
    expect(adr).toContain("## Consequences");
    expect(adr).toContain("JSONL");
    expect(adr).toContain("`seq` is allocated in the driving process");
    expect(adr).toContain("The protocol is versioned (`PROTOCOL_VERSION = 1`)");
    expect(adr).toContain("There is one writer");
    expect(adr).toContain("minimal file inbox");
    expect(adr).toContain("(`answer`, `pause`)");
    expect(adr).not.toContain("Loomwright");
    expect(read("docs/decisions/README.md")).toContain("| [0046](0046-typed-event-stream.md)");
  });

  // scenario: the ADR is valid and indexed
  test("ADR-0050 records the immediate answer path", () => {
    const adr = read("docs/decisions/0050-answer-without-driver.md");
    expect(adr.startsWith("# 0050 — ")).toBe(true);
    expect(adr).toContain("## Context");
    expect(adr).toContain("## Decision");
    expect(adr).toContain("## Consequences");
    expect(adr).toContain("ADR-0046");
    expect(adr).toContain("This ADR extends ADR-0046");
    expect(adr).toContain(
      "With no live driver the writing process persists the answer immediately",
    );
    expect(adr).toContain("a live follower drops the late duplicate");
    expect(adr).not.toContain("Loomwright");
    expect(read("docs/decisions/README.md")).toContain("| [0050](0050-answer-without-driver.md)");
  });

  test("ADR-0054 records the rewords mode and is indexed", () => {
    const adr = read("docs/decisions/0054-rewords-mode.md");
    expect(adr.startsWith("# 0054 — ")).toBe(true);
    expect(adr).toContain("## Context");
    expect(adr).toContain("## Decision");
    expect(adr).toContain("## Consequences");
    expect(adr).toContain("workflow.rewords");
    expect(adr).toContain("RunState.rewords");
    expect(adr).toContain("--rewords");
    expect(adr).toContain("M rewords on|off");
    expect(adr).not.toContain("Loomwright");
    expect(read("docs/decisions/README.md")).toContain("| [0054](0054-rewords-mode.md)");

    expect(read("docs/cli.md")).toContain("--rewords");
    expect(read("docs/tui.md")).toContain("Toggle the rewords mode for the selected run");
  });

  test("ADR-0056 records the opt-in stress tests and is indexed", () => {
    const adr = read("docs/decisions/0056-opt-in-stress-tests.md");
    expect(adr.startsWith("# 0056 — ")).toBe(true);
    for (const s of ["## Context", "## Decision", "## Consequences"]) expect(adr).toContain(s);
    expect(adr).toContain("AI_FACTORY_STRESS=1");
    expect(adr).not.toContain("Loomwright");
    expect(read("docs/decisions/README.md")).toContain("| [0056](0056-opt-in-stress-tests.md)");
    expect(read("AGENTS.md").split(/<!-- (?:loomwright|ai-factory):start/)[0]).toMatch(
      /(?:LOOMWRIGHT|AI_FACTORY)_STRESS=1/,
    );
  });

  // scenario: bench commands, tables and links are preserved
  test("ADR-0060 records the bench eval harness, is indexed and the bench docs exist", () => {
    const adr = read("docs/decisions/0060-bench-eval-harness.md");
    expect(adr.startsWith("# 0060 — ")).toBe(true);
    for (const s of ["## Context", "## Decision", "## Consequences"]) expect(adr).toContain(s);
    for (const term of ["specQuality", "firstAttemptPass", "specHash", "auto-approv"])
      expect(adr).toContain(term);
    expect(adr).not.toContain("Loomwright");
    expect(read("docs/decisions/README.md")).toContain("| [0060](0060-bench-eval-harness.md)");

    const cli = read("docs/cli.md");
    for (const term of ["bench run", "bench compare", "bench list", "--max-cost"])
      expect(cli).toContain(term);
    const bench = read("docs/bench/README.md");
    expect(bench).toContain(".txt");
    expect(bench).toContain("--repeat 3");
  });

  // scenario: bench commands, tables and links are preserved
  test("bench reference keeps its commands, tables and links", () => {
    const bench = read("docs/bench/README.md");
    for (const term of [
      "loomwright bench run --repeat 3 --max-cost 40",
      "loomwright bench run --task ts-paginate-fix --yes",
      "loomwright bench compare 2026-12-11-golden 2026-12-18-golden",
      "loomwright bench compare <runA> <runB>",
      "packages/core/test/bench/tasks/<id>/",
      "packages/core/test/bench/bench.config.jsonc",
      "docs/bench/<utc-date>-<suite>[-n].json",
      "`.md`",
      ".github/workflows/bench.yml",
      "ADR 0060",
      "docs/decisions/0060-bench-eval-harness.md",
      ".txt",
      "--repeat 3",
      "Exit code 0 means no regression, 1 at least one regression, 2 an unknown run.",
      "| `schemaVersion`",
      "| `expectedTasks`",
      "| `requires`",
      "| `acceptTimeoutSeconds`",
    ])
      expect(bench, term).toContain(term);
  });

  // scenario: README lists the config key
  test("README lists the config key for commit subjects", () => {
    const config = read("docs/guide/configuration.md");
    const commitsRow = config.split("\n").find((line) => line.startsWith("| `commits."));
    expect(commitsRow).toBeDefined();
    expect(commitsRow).toContain("subjectMaxLength");
    expect(commitsRow).toContain("72");
  });

  // scenario: configuration guide lists the key and default
  // scenario: the code mode row shows its default
  test("configuration guide lists the code mode key and default", () => {
    const config = read("docs/guide/configuration.md");
    const codeModeRow = config.split("\n").find((line) => line.startsWith("| `codeMode.enabled`"));
    expect(codeModeRow).toBeDefined();
    expect(codeModeRow).toContain("codeMode.enabled");
    expect(codeModeRow).toContain("false");
  });

  // scenario: README mentions the key and default
  test("README mentions the code mode key and default", () => {
    const readme = read("README.md");
    expect(readme).toContain("codeMode.enabled");
    expect(readme).toContain("false");

    // packages/cli/README.md is a build-time copy produced from README.md by prepare-package.ts.
    const row = readme.split("\n").find((line) => line.includes("codeMode.enabled"));
    expect(row).toBeDefined();
    expect(row).toContain("codeMode.enabled");
    expect(row).toContain("false");
  });

  // scenario: ADR 0064 is valid and indexed
  test("ADR 0064 is valid and indexed", () => {
    const adr = read("docs/decisions/0064-code-mode.md");
    expect(adr.startsWith("# 0064 — ")).toBe(true);
    for (const section of ["## Context", "## Decision", "## Consequences"])
      expect(adr).toContain(section);
    for (const term of ["codeMode.enabled", "execute", "false"]) expect(adr, term).toContain(term);
    expect(adr).not.toContain("Loomwright");
    expect(read("docs/decisions/README.md")).toContain("| [0064](0064-code-mode.md)");
  });

  // scenario: the changeset is minor
  test("the code mode release is minor", () => {
    const changelog = read("packages/cli/CHANGELOG.md");
    const start = changelog.indexOf("## 1.9.0");
    const end = changelog.indexOf("## 1.8.0");
    expect(start).toBeGreaterThan(-1);
    const section = changelog.slice(start, end === -1 ? undefined : end);
    const minor = section.split("### Patch Changes")[0] ?? "";
    expect(minor).toContain("### Minor Changes");
    expect(minor).toContain("Code Mode");
    expect(minor).toContain("codeMode.enabled");
  });

  // scenario: ADR-0061 is indexed
  test("ADR-0061 is indexed and records the subject rules", () => {
    const adr = read("docs/decisions/0061-task-commit-subjects.md");
    expect(adr.startsWith("# 0061 — ")).toBe(true);
    for (const s of ["## Context", "## Decision", "## Consequences"]) expect(adr).toContain(s);
    expect(adr).toContain("subjectMaxLength");
    expect(adr).not.toContain("Loomwright");

    expect(read("docs/decisions/README.md")).toContain("| [0061](0061-task-commit-subjects.md)");
  });

  test("CLI reference explains the subject rules", () => {
    const cli = read("docs/cli.md");
    expect(cli).toContain("commits.subjectMaxLength");
    expect(cli).toContain("default `72`");
    expect(cli).toContain("full title is placed in the commit body");
    expect(cli).toContain("fix(<path>):");
    expect(cli).toContain("strips a known Conventional Commit prefix");
    expect(cli).toContain("An area or package prefix (`<area>: <text>`) becomes the scope");
    expect(cli).toContain("fix(<path>): <first clause>");
    expect(cli).toContain(
      "The full finding (severity, what, problem, fix, impact, location) goes in the commit body",
    );
  });

  // scenario: event stream facts and anchors are preserved
  test("The docs describe the waiting state", () => {
    const events = read("docs/events.md");
    const cli = read("docs/cli.md");
    const tui = read("docs/tui.md");
    const refinement = read("docs/guide/refinement-and-quick-tasks.md");
    const docs: ReadonlyArray<readonly [file: string, text: string]> = [
      ["docs/events.md", events],
      ["docs/cli.md", cli],
      ["docs/tui.md", tui],
      ["docs/guide/refinement-and-quick-tasks.md", refinement],
    ];
    for (const [file, text] of docs) {
      for (const term of [
        "pending",
        "waiting for your answer",
        "clarifyTimeoutMinutes",
        "answer in loomwright tui (Q)",
      ])
        expect(text, `${file}: ${term}`).toContain(term);
    }

    // Awaiting-question behaviour: pending rendering, upsert replay, status/TUI and inbox answers.
    expect(events).toContain("_(awaiting answer)_");
    expect(events).toContain("upserts");
    expect(events).toContain("question.raised");
    expect(cli).toContain("awaiting answer");
    expect(cli).toContain("loomwright tui (Q)");
    expect(cli).toContain("resume");
    expect(tui).toContain("awaiting answer");
    expect(tui).toContain("Factory.answer");
    expect(tui).toContain("`Q` selects the first pending record");

    const workflowRow = read("docs/guide/configuration.md")
      .split("\n")
      .find((line) => line.startsWith("| `workflow."));
    expect(workflowRow).toBeDefined();
    expect(workflowRow).toContain("clarifyTimeoutMinutes");
    expect(workflowRow).toContain("`0`");
  });

  test("ADR-0062 is valid and indexed", () => {
    const adr = read("docs/decisions/0062-clarify-waiting-state.md");
    expect(adr.startsWith("# 0062 — ")).toBe(true);
    for (const section of ["## Context", "## Decision", "## Consequences"])
      expect(adr).toContain(section);
    for (const term of [
      "pending",
      "waiting for your answer",
      "clarifyTimeoutMinutes",
      "question.raised",
      "Factory.answer",
    ])
      expect(adr, term).toContain(term);
    expect(adr).not.toContain("Loomwright");

    expect(read("docs/decisions/README.md")).toContain("| [0062](0062-clarify-waiting-state.md)");
  });

  test("the waiting-state release is a minor release", () => {
    const changelog = read("packages/cli/CHANGELOG.md");
    const start = changelog.indexOf("## 1.8.0");
    const end = changelog.indexOf("## 1.7.0");
    expect(start).toBeGreaterThan(-1);
    const section = changelog.slice(start, end === -1 ? undefined : end);
    expect(section).toContain("### Minor Changes");
    expect(section).toContain("Surface clarify waits");
  });

  test("ADR indexed: ADR-0057 records the multi-repo operator fixes", () => {
    const adr = read("docs/decisions/0057-multi-repo-operator-fixes.md");
    expect(adr.startsWith("# 0057 — ")).toBe(true);
    for (const s of ["## Context", "## Decision", "## Consequences"]) expect(adr).toContain(s);
    for (const s of ["crossRepoArtifacts", "CommitTimeoutError", "stash"]) expect(adr).toContain(s);
    expect(adr).not.toContain("Loomwright");
    expect(read("docs/decisions/README.md")).toContain(
      "| [0057](0057-multi-repo-operator-fixes.md)",
    );
  });

  // scenario: CLI facts and anchors are preserved
  test("Every new flag and key is documented in the CLI reference", () => {
    const cli = read("docs/cli.md");
    for (const s of [
      "loomwright discard",
      "gates refresh",
      "--add-touch",
      "--answer-file",
      "--allow-plan-change",
      "--request-file",
      "crossRepoArtifacts",
      "pin",
      "direction",
      "commits.sign",
      "commits.subjectMaxLength",
      "nonBlockingWarnings",
    ])
      expect(cli).toContain(s);
  });

  // scenario: CLI facts and anchors are preserved
  test("Plan-source section names tasks.md before approval and retry --add-touch after", () => {
    const cli = read("docs/cli.md");
    const section = cli.split("### Which file holds the task plan")[1]?.split("\n### ")[0] ?? "";
    expect(section).toContain("tasks.md");
    expect(section).toMatch(/retry <id> --task <n> --add-touch/);
  });

  // scenario: CLI facts and anchors are preserved
  test("Answer and operator-commit guidance is in the CLI reference", () => {
    const cli = read("docs/cli.md");
    expect(cli).toContain("retry <id> --task <n> --answer");
    const section =
      cli.split("### Operator commits on a change branch")[1]?.split("\n### ")[0] ?? "";
    expect(section).toContain("repos/<repo>");
    expect(section).toContain("change/<id>");
  });

  // scenario: CLI facts and anchors are preserved
  test("Examples present: the full-suite e2e gate and the --request-file note", () => {
    const cli = read("docs/cli.md");
    // The extra e2e gate example carries both the phase and the repo limit.
    expect(cli).toMatch(/phases: \["full"\], repos: \["client"\]/);
    const section = cli.split("### Requests with backticks or quotes")[1]?.split("\n### ")[0] ?? "";
    expect(section).toContain("--request-file");
    expect(section).toContain("backticks");
  });

  test("the ADR exists and is indexed (ADR-0049)", () => {
    const adr = read("docs/decisions/0049-package-runner-aliases.md");
    expect(adr.startsWith("# 0049 — ")).toBe(true);
    expect(adr).toContain("## Context");
    expect(adr).toContain("## Decision");
    expect(adr).toContain("## Consequences");
    expect(adr).toContain("npx");
    expect(adr).toContain("pnpx");
    expect(adr).toContain("routed, not blocked");
    expect(adr).not.toContain("Loomwright");
    expect(read("docs/decisions/README.md")).toContain("| [0049](0049-package-runner-aliases.md)");
  });

  // scenario: event stream facts and anchors are preserved
  // scenario: the event docs cover the contract
  test("docs/events.md covers the contract", () => {
    const events = read("docs/events.md");
    for (const topic of [
      "v",
      "seq",
      "event families",
      "truncated",
      "redact",
      "single writer",
      "fromSeq",
      "tailEvents",
      "pause",
      "additive evolution checklist",
    ])
      expect(events).toContain(topic);
    expect(events).toContain("loomwright events");
    expect(events).toContain("--json");
    expect(events).toContain("status --watch");
    expect(events).toContain("8 KiB");
    expect(events).toContain("additive");
    expect(events).toContain("live driver");
    expect(events).toContain("persisted immediately");
    expect(events).toContain("drops the late duplicate");
    // `reword` is an applied inbox command, and the driver drains the inbox after a phase step.
    expect(events).toContain("Only `answer`, `pause` and `reword`");
    expect(events).toContain("again after a phase step");
    // `answer` uses the inbox only for a live driver and is persisted immediately otherwise.
    expect(events).toContain("uses the inbox only while a live driver");
    // The missing-run exception: an answer for a run id with no run file keeps the inbox write.
    expect(events).toContain("the one exception: that missing-run case keeps the inbox write");
    expect(events).toContain("leaves the file");
    expect(read("docs/cli.md")).toContain("docs/events.md");

    // The contract clauses the scenario names.
    expect(events).toContain("six-field envelope");
    expect(events).toContain("## The sequence rule");
    expect(events).toContain("## The event families");
    expect(events).toContain("## The 8 KiB cap and truncation references");
    expect(events).toContain("## Redaction");
    expect(events).toContain("## The single writer");
    expect(events).toContain("## Reader semantics");
    expect(events).toContain("The reader ignores a trailing partial line.");
    expect(events).toContain("duplicates are not gaps");
    expect(events).toContain("## The command inbox");
    expect(events).toContain("`pause` stays an inbox request consumed at a safe point.");
    expect(events).toContain("## The additive evolution checklist");
    expect(events).toContain("## The two consumers");
    expect(events).toContain("`loomwright events <runId> --json`");
    expect(events).toContain("`loomwright status <runId> --watch`");
    expect(events).toContain("With no live driver, the writing process writes the answer directly");
    expect(events).toContain("keeps the inbox write and leaves the file");
  });

  // scenario: deprecation rows and sections are preserved
  test("deprecation rows and sections are preserved", () => {
    const doc = read("docs/deprecations.md");
    for (const term of [
      "ai-factory is deprecated and will be removed in 2.0.0; use loomwright instead",
      "LOOMWRIGHT_NO_DEPRECATION_WARNINGS=1",
      "## Internal names kept for now",
      "## Remaining `ai-factory` references",
      "### Intentional",
      "### Fixed",
    ])
      expect(doc, term).toContain(term);
    const rows = doc.split("\n").filter((row) => row.startsWith("|"));
    expect(rows[0]).toContain("Surface");
    expect(rows[0]).toContain("Replacement");
    for (const row of rows.filter((line) => !line.includes("---") && !line.includes("Surface"))) {
      expect(row, row).toContain("`1.6.1`");
      expect(row, row).toContain("`2.0.0`");
    }
  });

  // scenario: event stream and plugin anchors are preserved
  // scenario: the architecture and README mention the stream
  test("the architecture and README mention the event stream", () => {
    const architecture = read("docs/architecture.md");
    expect(architecture).toContain(".factory/events/");
    expect(architecture).toContain(".factory/events/<id>.jsonl");
    expect(architecture).toContain(".factory/commands/");
    expect(architecture).toContain("live-driver");
    expect(architecture).toContain("packages/core/src/events/");
    expect(read("docs/guide/change-flow.md")).toContain("loomwright events");

    // The file table and module table name the stream and its writer path.
    const lines = architecture.split("\n");
    const eventsFileRow = lines.find((line) => line.startsWith("| `.factory/events/<id>.jsonl`"));
    expect(eventsFileRow).toBeDefined();
    expect(eventsFileRow).toContain("typed `RunEvent` stream");
    const eventsModuleRow = lines.find((line) => line.startsWith("| Events"));
    expect(eventsModuleRow).toBeDefined();
    expect(eventsModuleRow).toContain("packages/core/src/events/");
    const commandsRow = lines.find((line) => line.startsWith("| `.factory/commands/<id>/`"));
    expect(commandsRow).toBeDefined();
    expect(commandsRow).toContain("live-driver");
    expect(commandsRow).toContain("`answer`");
  });

  test("the docs describe the 2.x range and the mcp.roles floor", () => {
    const install = read("docs/guide/install.md");
    expect(install).toContain("2.x, 2.1.2 or later and earlier than 3.0.0");
    expect(install).toContain("@opencode/cli@2.2.0");
    const cli = read("docs/cli.md");
    expect(cli).toContain("`mcp.roles` needs 2.2.0");
    expect(cli).toContain(
      "The opencode floor is the higher of the base floor and the enabled features' floors",
    );
    expect(cli).toContain("a lock whose opencode floor is behind the config is a warning");
  });

  test("historical material is untouched", () => {
    expect(read("docs/decisions/0042-fewer-git-processes.md")).toContain(
      "`test/pipeline.test.ts` ran 7,215 git processes",
    );
    const snapshot = read("test/fixtures/install-0.12.0.json");
    expect(snapshot).toContain("# Managed by ai-factory");
    expect(snapshot).not.toContain("packages/");
  });

  // scenario: event stream and plugin anchors are preserved
  test("the plugin output path and id are unchanged", () => {
    const plan = read("docs/plan.md");
    expect(plan).toContain("`.opencode/plugins/factory.js`");
    expect(plan).toContain("`bun scripts/build-plugin.ts`");

    const architecture = read("docs/architecture.md");
    expect(architecture).toContain("packages/core/src/plugin/entry.ts");
    expect(architecture).toContain("`.opencode/plugins/factory.js`");

    const bundle = read("templates/plugin/factory-plugin.txt");
    expect(bundle).toContain("generated from packages/core/src/plugin/entry.ts");
    expect(bundle).toContain('id: "ai-factory"');
  });

  test("the fleet update example uses the new package", () => {
    const fleet = read("docs/fleet-update.sh");
    expect(fleet).toMatch(/bunx "@loomwright\/cli@\$\{version\}"/);
    expect(fleet).toContain("loomwright rollback");
  });

  test("the README rows describe the override precedence", () => {
    const config = read("docs/guide/configuration.md");
    const gatesRow = config.split("\n").find((l) => l.startsWith("| `gates.*`"));
    expect(gatesRow).toBeDefined();
    expect(gatesRow).toContain("gates.overrides.<repo>.<gate>");
    expect(gatesRow).toContain("replaces the script lookup");
    expect(gatesRow).toContain("write-mode script warning is skipped for that pair");

    const troubleshooting = read("docs/guide/troubleshooting.md");
    const doctorRow = troubleshooting
      .split("\n")
      .find((l) => l.includes("`doctor` / `gate`: `no format gate`"));
    expect(doctorRow).toBeDefined();
    expect(doctorRow).toContain("replaces the script lookup");
    expect(doctorRow).toContain("write-mode script warning");
  });

  test("the CLI reference describes the override precedence", () => {
    const cli = read("docs/cli.md");

    const doctorBullet = cli.split("\n").find((l) => l.startsWith("- **Gates:**"));
    expect(doctorBullet).toBeDefined();
    expect(doctorBullet).toContain("skips the write-mode script warning");
    expect(doctorBullet).toContain("replaces the script lookup");

    const gateBullet = cli.split("\n").find((l) => l.startsWith("- Gates resolve as"));
    expect(gateBullet).toBeDefined();
    expect(gateBullet).toContain("replaces the script lookup");
  });

  // scenario: runtime adapter terms and anchors are preserved
  test("the guide covers a second adapter", () => {
    const guide = read("docs/runtime-adapters.md");
    for (const term of [
      "lifecycle",
      "turns",
      "cancellation",
      "events",
      "permission",
      "MCP",
      "skills",
      "model-id parsing",
      "listModels",
      "listCredentials",
      "capabilities",
      "availability",
      "doctor",
      "ask",
      "registry registration",
      "stub testing",
      "second-adapter checklist",
    ])
      expect(guide, term).toContain(term);
    expect(guide).toContain("StubRuntime");
    expect(guide).toContain(".opencode/agents");
    expect(guide).toContain(".opencode/opencode.jsonc");
    expect(guide).toContain("plugin");
    expect(guide).toContain("standards");
    expect(guide).toContain("opencode-specific");
  });

  test("the ADR is valid and indexed", () => {
    const adr = read("docs/decisions/0063-agent-runtime-port.md");
    expect(adr.startsWith("# 0063 — ")).toBe(true);
    for (const section of ["## Context", "## Decision", "## Consequences"])
      expect(adr).toContain(section);
    for (const term of ["runtime.kind", "AgentRuntime", "capabilities", "StubRuntime"])
      expect(adr, term).toContain(term);
    expect(adr).not.toContain("Loomwright");
    expect(read("docs/decisions/README.md")).toContain("| [0063](0063-agent-runtime-port.md)");
  });

  test("config key docs are updated", () => {
    const config = read("docs/guide/configuration.md");
    const runtimeRow = config.split("\n").find((line) => line.startsWith("| `runtime."));
    expect(runtimeRow).toBeDefined();
    expect(runtimeRow).toContain('kind: "opencode"');
    const cli = read("docs/cli.md");
    expect(cli).toContain("runtime.kind");
    expect(cli).toContain('"opencode"');
  });

  test("the runtime port release is a patch", () => {
    const changelog = read("packages/cli/CHANGELOG.md");
    const start = changelog.indexOf("## 1.9.0");
    const end = changelog.indexOf("## 1.8.0");
    expect(start).toBeGreaterThan(-1);
    const section = changelog.slice(start, end === -1 ? undefined : end);
    const patch = section.split("### Patch Changes")[1] ?? "";
    expect(patch).toContain("Internal agent runtime port");
    expect(patch.toLowerCase()).toContain("opencode adapter");
    expect(patch.toLowerCase()).toContain("refactor");
  });

  // scenario: changeset marks the CLI as patch
  test("the docs-upkeep release is a patch", () => {
    const changelog = read("packages/cli/CHANGELOG.md");
    const start = changelog.indexOf("## 1.9.0");
    const end = changelog.indexOf("## 1.8.0");
    expect(start).toBeGreaterThan(-1);
    const section = changelog.slice(start, end === -1 ? undefined : end);
    const patch = section.split("### Patch Changes")[1] ?? "";
    const body = patch.toLowerCase();
    for (const term of ["documentation", "implementer", "reviewer", "architect"])
      expect(body, term).toContain(term);
  });

  // scenario: rendered and protected files are unchanged
  test("rendered and protected files are unchanged by the docs-upkeep change", () => {
    const changeId = "require-docs-updates-in-agents";
    const base = changeBase(changeId);
    const tip = changeTip(changeId);
    // Only the committed change range counts: post-landing `bun run build` + `loomwright update`
    // regenerate AGENTS.md and .opencode/agents/*.md in the working tree.
    const committed = git("diff", "--name-only", base, tip).split("\n").filter(Boolean);
    expect(committed.length).toBeGreaterThan(0);
    const changed = committed.filter((file) => !file.startsWith(`openspec/changes/${changeId}/`));
    expect(changed).not.toContain("AGENTS.md");
    expect(changed.filter((file) => file.startsWith(".opencode/"))).toEqual([]);
    expect(
      changed.filter(
        (file) =>
          file.startsWith("packages/core/src/plugin/") ||
          file.startsWith("packages/core/src/policy/"),
      ),
    ).toEqual([]);
  });

  // scenario: change report names the regeneration follow-up
  test("the docs-upkeep change report names the regeneration follow-up", () => {
    const active = "openspec/changes/require-docs-updates-in-agents";
    const changeDir = existsSync(join(ROOT, active))
      ? active
      : (readdirSync(join(ROOT, "openspec/changes/archive"))
          .filter((name) => name.endsWith("-require-docs-updates-in-agents"))
          .map((name) => `openspec/changes/archive/${name}`)[0] ?? active);
    const design = read(changeDir, "design.md");
    for (const term of [
      "change report names the human follow-up",
      "after landing",
      "bun run build",
      "loomwright update",
      "base branch",
      ".opencode/agents/*.md",
      "AGENTS.md",
    ])
      expect(design, term).toContain(term);
    const lines = read(changeDir, "tasks.md").split("\n");
    const start = lines.findIndex((line) => /^- \[.\] 1\.2 /.test(line));
    expect(start).toBeGreaterThanOrEqual(0);
    const next = lines.findIndex((line, index) => index > start && /^- \[.\] /.test(line));
    const task12 = lines.slice(start, next === -1 ? undefined : next).join("\n");
    for (const term of [
      "handoff",
      "risks",
      "after landing",
      "bun run build",
      "loomwright update",
      "base branch",
      ".opencode/agents/*.md",
      "AGENTS.md",
    ])
      expect(task12, term).toContain(term);
  });

  // scenario: docs test checks the code mode material
  test("docs test checks the code mode material", () => {
    const source = read("test", "docs.test.ts");
    const cut = source.indexOf('test("docs test checks the code mode material"');
    expect(cut).toBeGreaterThan(0);
    const before = source.slice(0, cut);
    for (const term of [
      '"codeMode.enabled"',
      "packages/cli/README.md",
      "| [0064](0064-code-mode.md)",
      '"the code mode release is minor"',
    ])
      expect(before, term).toContain(term);
  });

  // scenario: docs tests cover config completion
  test("the guides and CLI reference document config completion", () => {
    // scenario: configuration page documents completion
    const config = read("docs/guide/configuration.md");
    for (const term of [
      "`init` and `update` write the complete `factory.config.jsonc`",
      "missing keys",
      "comments",
      "existing values and comments",
      "idempotent",
    ])
      expect(config, term).toContain(term);
    expect(config).toContain("keeps your comments");

    // scenario: update page documents completion and rollback
    const update = read("docs/guide/update.md");
    for (const term of [
      "missing keys",
      "comments",
      "even when no migration runs",
      "existing values and comments",
      "backs up every file it may touch, including `factory.config.jsonc`",
      "previous\nlock and `factory.config.jsonc`",
      "restores the previous config",
    ])
      expect(update, term).toContain(term);

    // scenario: CLI reference documents init completion
    const cli = read("docs/cli.md");
    const init = cli.split("## init")[1]?.split("\n## ")[0] ?? "";
    for (const term of [
      "complete it on every run",
      "missing keys",
      "comments",
      "existing values and comments",
      "would write factory.config.jsonc",
    ])
      expect(init, term).toContain(term);

    // scenario: CLI reference documents update and rollback completion
    const rest = cli.split("## update")[1] ?? "";
    const updateSection = rest.split("\n## ")[0] ?? "";
    for (const term of [
      "migrates `factory.config.jsonc`",
      "missing keys, blocks and comments",
      "even when no migration runs",
      "existing values and comments",
      "`--dry-run` report `update: factory.config.jsonc`",
      "update: factory.config.jsonc",
    ])
      expect(updateSection, term).toContain(term);

    const rollbackSection = rest.split("## rollback")[1]?.split("\n## ")[0] ?? "";
    for (const term of [
      "previous lock and `factory.config.jsonc`",
      "restores the previous config",
      "completed or migrated it",
    ])
      expect(rollbackSection, term).toContain(term);
  });

  // scenario: the changeset records a minor bump
  test("the config completion release is a minor bump", () => {
    const changelog = read("packages/cli/CHANGELOG.md");
    const start = changelog.indexOf("## 1.9.0");
    const end = changelog.indexOf("## 1.8.0");
    expect(start).toBeGreaterThan(-1);
    const section = changelog.slice(start, end === -1 ? undefined : end);
    const minor = section.split("### Patch Changes")[0] ?? "";
    expect(minor).toContain("### Minor Changes");
    for (const term of ["factory.config.jsonc", "`init`", "`update`"])
      expect(minor, term).toContain(term);
  });

  // scenario: runtime adapter terms and anchors are preserved
  test("rendering stays opencode-specific for now", () => {
    const adr = read("docs/decisions/0063-agent-runtime-port.md");
    const guide = read("docs/runtime-adapters.md");
    for (const [file, text] of [
      ["docs/decisions/0063-agent-runtime-port.md", adr],
      ["docs/runtime-adapters.md", guide],
    ] as const) {
      for (const term of [
        ".opencode/agents",
        ".opencode/opencode.jsonc",
        "plugin",
        "standards",
        "opencode-specific",
      ])
        expect(text, `${file}: ${term}`).toContain(term);
      expect(text.toLowerCase(), file).toContain("generalis");
    }
  });
});

describe("compatibility surface", () => {
  test("the replay snapshot stays historical", () => {
    const snapshot = read("test/fixtures/install-0.12.0.json");
    expect(snapshot).toContain("# Managed by ai-factory");
    expect(snapshot).toContain("<!-- ai-factory:start");
    expect(snapshot).not.toContain("Loomwright");
  });

  test("past changelog entries are preserved", () => {
    const changelog = read("CHANGELOG.md");
    const start = changelog.indexOf("## 0.12.0");
    const end = changelog.indexOf("\n## ", start + 1);
    expect(start).toBeGreaterThanOrEqual(0);
    const section = changelog.slice(start, end === -1 ? undefined : end);
    expect(section).toContain(
      "Reviewers and contract reviewers are now told to set `file` to the change's spec path",
    );
    expect(section).not.toContain("Loomwright");
  });

  test("historical docs do not mention Loomwright", () => {
    const files = [
      ...filesUnder("docs/decisions"),
      ...filesUnder("docs/research"),
      ...filesUnder("docs/e2e"),
      ...filesUnder("docs/audit"),
      ...filesUnder("test/fixtures").filter(isHistoricalSnapshot),
    ];
    for (const file of files) {
      expect(historyViolation(file, read(file)), file).toBe(false);
    }
  });

  test("the pre-rename transcripts are re-recorded, not kept", () => {
    for (const [file] of E2E_TRANSCRIPTS) {
      const text = read(file);
      const version = transcriptVersion(text);
      expect(version, file).toBeDefined();
      if (version === undefined) continue;
      expect(Bun.semver.order(version, RENAME_VERSION), file).toBeGreaterThan(0);
      expect(text, file).toContain("(Loomwright ");
      expect(isHistoricalTranscript(text), file).toBe(false);
    }
  });

  test("a pre-rename transcript stays historical", () => {
    const text = `${LEGACY_HEADER}\n# E2E: single repo\n`;
    expect(transcriptVersion(text)).toBe("0.2.0");
    expect(isHistoricalTranscript(text)).toBe(true);
    expect(historyViolation("docs/e2e/single.md", text)).toBe(false);
  });

  test("a historical transcript naming the product fails", () => {
    const text = `${LEGACY_HEADER}\nLoomwright\n`;
    expect(historyViolation("docs/e2e/single.md", text)).toBe(true);
  });

  test("a current transcript may name the product", () => {
    const text = `${headerLine("single", "1.0.0", "2026-01-01")}\n\n$ loomwright init\n\nLoomwright\n`;
    expect(isHistoricalTranscript(text)).toBe(false);
    expect(historyViolation("docs/e2e/single.md", text)).toBe(false);
  });

  test("a transcript without a version is history", () => {
    const text = "# E2E: single repo\n\nLoomwright\n";
    expect(transcriptVersion(text)).toBeUndefined();
    expect(historyViolation("docs/e2e/single.md", text)).toBe(true);
    expect(
      isHistoricalTranscript("Recorded 2026-01-01 with `bun scripts/x.ts` (Loomwright main)"),
    ).toBe(true);
  });

  test("decisions, research and audit stay strict", () => {
    const text = `${headerLine("single", "1.0.0", "2026-01-01")}\n\nLoomwright\n`;
    for (const file of [
      "docs/decisions/0099-x.md",
      "docs/research/transcripts.md",
      "docs/audit/report.md",
    ]) {
      expect(historyViolation(file, text), file).toBe(true);
    }
  });

  test("release snapshots after 0.12.0 may name Loomwright", () => {
    expect(isHistoricalSnapshot("test/fixtures/install-0.12.0.json")).toBe(true);
    expect(isHistoricalSnapshot("test/fixtures/install-0.13.0.json")).toBe(false);
  });

  test("the ADR says superseded and the setting stays off (ADR-0041)", () => {
    const config = read("factory.config.jsonc");
    expect(config).toContain('"sandbox": "off"');
    expect(config).toContain("ADR-0041");

    const adr = read("docs/decisions/0041-unsandboxed-workspace.md");
    expect(adr).toContain("The nesting guard supersedes this exception");
    expect(adr).toContain("manual, post-landing edit of the protected `factory.config.jsonc`");
    expect(adr).not.toContain("Loomwright");
  });

  test("ADR-0026 names the off-macOS residual", () => {
    const adr = read("docs/decisions/0026-hardening-and-sandbox.md");
    expect(adr).toContain("heuristic");
    expect(adr).toContain("glob expansion and other-language source scans");
    expect(adr).toContain(
      "the shell parser and the edit-scope check are the only backstop on hosts without a sandbox",
    );
    expect(adr).not.toContain("Loomwright");
  });

  test("the named ADRs are corrected", () => {
    const named: ReadonlyArray<readonly [file: string, sections: readonly string[]]> = [
      ["0026-hardening-and-sandbox.md", ["**Context.**", "**Decision.**", "**Consequences.**"]],
      ["0041-unsandboxed-workspace.md", ["**Context.**", "**Decision.**", "**Consequences.**"]],
      ["0047-tui.md", ["## Context", "## Decision", "## Consequences"]],
      ["0049-package-runner-aliases.md", ["## Context", "## Decision", "## Consequences"]],
    ];
    for (const [file, sections] of named) {
      const adr = read("docs/decisions", file);
      expect(adr.length, file).toBeGreaterThan(0);
      for (const section of sections) expect(adr, file).toContain(section);
      expect(adr, file).not.toContain("Loomwright");
    }
  });

  test("every other historical file keeps its text", () => {
    const base = changeBase();
    const historical = git(
      "ls-tree",
      "-r",
      "--name-only",
      base,
      "--",
      "docs/decisions",
      "docs/research",
      "docs/audit",
    )
      .split("\n")
      .filter((file) => file.length > 0 && file !== "docs/decisions/README.md");
    expect(historical.length).toBeGreaterThan(0);

    // 0049 is new, so it is not in the base tree; the named-ADR test above covers it.
    const changed = git("diff", "--name-only", base, changeTip(), "--", ...historical)
      .split("\n")
      .filter(Boolean)
      .sort();
    expect(changed).toEqual([
      "docs/decisions/0026-hardening-and-sandbox.md",
      "docs/decisions/0041-unsandboxed-workspace.md",
      "docs/decisions/0047-tui.md",
    ]);
  });
});

describe("terminal UI documentation", () => {
  // scenario: TUI keys and anchors are preserved
  test("the docs cover the UI", () => {
    const tui = read("docs/tui.md");
    for (const heading of [
      "# The terminal UI",
      "## The run list",
      "## The run view",
      "## Findings and reword",
      "## The activity log",
      "## Layout",
      "## Keys",
      "## Starting a change",
      "## Approving",
      "## Questions and answers",
      "## Flags",
      "## Accessibility",
      "## Replay",
    ])
      expect(tui).toContain(heading);
    expect(tui).toContain("loomwright tui");
    expect(tui).toContain("recorded — applies at the next step");
    expect(tui).toContain("`l`");
    expect(tui).toContain("`L`");
    expect(tui).toContain("`w`");
    expect(tui).toContain("every run event");
    expect(tui).toContain("full-height");

    // The long actions are detached children; answer, abort and retry are in-process writes.
    expect(tui).toContain("detached CLI children");
    expect(tui).toContain("in-process");

    // The scenario's flow and rule clauses.
    expect(tui).toContain("Press `Tab` to switch between text mode and file mode.");
    expect(tui).toContain("The UI persists an answer immediately when no driver owns the run.");
    expect(tui).toContain("The panel lists every spec finding 1-based");
    expect(tui).toContain("Confirming launches the reword child detached");
    expect(tui).toContain("When a line's event names a `.factory/logs/` file");
    expect(tui).toContain("The UI never opens the file.");
    expect(tui).toContain("A task's scope is its own step lines only.");
    expect(tui).toContain("collapses the overlay to the coral banner");
    expect(tui).toContain("removes the run's worktrees and run state");
    expect(tui).toContain("landing pushes nothing");
    expect(tui).toContain("loomwright tui [--replay <file>] [--once] [--ascii]");
    expect(tui).toContain(
      "Every state carries a glyph and a label and never relies on colour alone.",
    );
    expect(tui).toContain("Nothing paints a background.");
    expect(tui).toContain("The UI writes no colour outside the token module.");
    expect(tui).toContain(
      "`--replay` renders a recorded stream through the same tree and view-model as a live run",
    );
    expect(tui).toContain("The UI never claims the answer was applied");

    const readme = read("README.md");
    expect(readme).not.toContain("## Watching and driving from the terminal");

    const cli = read("docs/cli.md");
    expect(cli).toContain("## tui");
    expect(cli).toContain("loomwright tui [--replay <file>] [--once] [--ascii]");
    expect(cli).toContain("status --watch");
    expect(cli).toContain("events --follow");
    expect(cli).toContain("in-process");
    expect(cli).toContain("`l`");
    expect(cli).toContain("docs/tui.md");

    const architectureDocs = read("docs/architecture.md");
    const tuiRow = architectureDocs.split("\n").find((line) => line.startsWith("| TUI"));
    expect(tuiRow).toBeDefined();
    expect(tuiRow).toContain("packages/tui/src/");

    const events = read("docs/events.md");
    const approvalFamily = events.split("### approval")[1]?.split("\n### ")[0] ?? "";
    expect(approvalFamily).toContain("approval.pending");
  });

  test("the size is measured, not estimated, and the ADR is valid and indexed", () => {
    const adr = read("docs/decisions/0047-tui.md");
    expect(adr.startsWith("# 0047 — ")).toBe(true);
    expect(adr).toContain("## Context");
    expect(adr).toContain("## Decision");
    expect(adr).toContain("## Consequences");
    expect(adr).toContain("Ink **6.4.0**");
    expect(adr).toContain("React **19.3.1**");
    expect(adr).toContain("A second lazy bundle");
    expect(adr).toContain("Detached children");
    expect(adr).toContain("Approval is an overlay driven by the run phase");
    expect(adr).toContain("approval.pending");
    expect(adr).toContain("`--replay <file>` renders a recorded JSONL event stream");
    expect(adr).toContain("`l` lands a `done` run only");
    expect(adr.replace(/\s+/g, " ")).toContain("merge happens locally and nothing is pushed");
    expect(adr).toContain("--replay");
    expect(adr).not.toContain("about 1 MB");
    expect(adr).toMatch(/\d{1,3}(,\d{3})* bytes/);
    expect(adr).toContain("bun run build");
    expect(adr).toContain("wc -c");
    expect(adr).not.toContain("Loomwright");

    const next = read("docs/decisions/0048-tui-scroll-log-and-reword.md");
    expect(next.startsWith("# 0048 — ")).toBe(true);
    expect(next).toContain("## Context");
    expect(next).toContain("## Decision");
    expect(next).toContain("## Consequences");
    expect(next).toContain("Ink 6.4.0");
    expect(next).toContain("React 19.3.1");
    expect(next).toContain("Scroll is view state.");
    expect(next).toContain("One scope derivation.");
    expect(next).toContain("The approval overlay collapses to its coral banner");
    expect(next).not.toContain("[");
    expect(next).not.toContain("Loomwright");

    const index = read("docs/decisions/README.md");
    expect(index).toContain("| [0047](0047-tui.md)");
    expect(index).toContain("| [0048](0048-tui-scroll-log-and-reword.md)");
  });

  // scenario: TUI keys and anchors are preserved
  test("the keys are documented", () => {
    const tui = read("docs/tui.md");
    const hints: ReadonlyArray<readonly [key: string, label: string]> = [
      ["n", "new change"],
      ["Tab", "file mode"],
      ["Tab", "text mode"],
      ["Tab", "scope"],
      ["a", "approve and run"],
      ["A", "approve only"],
      ["w", "reword"],
      ["R", "reapprove"],
      ["r", "resume"],
      ["x", "abort"],
      ["t", "retry task"],
      ["d", "diff"],
      ["l", "land"],
      ["Q", "questions"],
      ["PgUp/PgDn", "page"],
      ["g/G", "ends"],
      ["f", "follow on"],
      ["Ctrl-J", "newline"],
      ["Esc", "collapse"],
      ["?", "help"],
      ["q", "quit"],
    ];
    for (const [key] of hints)
      for (const part of key.split("/")) expect(tui).toContain(`\`${part}\``);
    expect(tui).toContain("`L`");

    // `q` quits from the list, the run view, help and the approval overlay; an open panel or a
    // text field owns the key, so the table must not promise "Everywhere".
    const quitRow = tui.split("\n").find((line) => line.startsWith("| `q`"));
    expect(quitRow).toContain("Run list, run view, help and the approval overlay");

    // The footer is built from these pure hints, so checking them covers the rendered footer.
    const sources = [
      read("packages/tui/src/model/view-model.ts"),
      read("packages/tui/src/intake/dialog.tsx"),
      read("packages/tui/src/approval/overlay.ts"),
      read("packages/tui/src/controls/activity-pane.ts"),
    ].join("\n");
    for (const [key, label] of hints)
      if (key === "f") expect(sources).toContain('keyHint("f"');
      else expect(sources).toContain(`keyHint("${key}", "${label}")`);
    expect(read("packages/tui/src/help.ts")).toContain("L open the activity log");

    // The honest answer wording is shared with the questions pane.
    expect(read("packages/tui/src/strings.ts")).toContain("recorded — applies at the next step");
    expect(tui).toContain("never claims the answer was applied");
  });

  // scenario: TUI keys and anchors are preserved
  test("the docs describe the task-scoped log and the done diff", () => {
    const tui = read("docs/tui.md");
    expect(tui).toContain("A task's scope is its own step lines only");
    expect(tui).toContain("`Tab` moves to the repo scope");
    expect(tui).toContain("`d diff`");
    expect(tui).toContain("before `l land`");
    expect(tui).toContain("Diff — <id>");
    expect(tui).toContain("answer, diff\nand land are disabled");
  });

  // scenario: TUI keys and anchors are preserved
  test("the report lists the follow-ups", () => {
    const tui = read("docs/tui.md").toLowerCase();
    for (const followUp of ["web ui", "daemon", "remote nodes", "mouse", "themes", "pause"])
      expect(tui).toContain(followUp);
  });
});

describe("docs site", () => {
  function navText(toml: string): string {
    const start = toml.indexOf("nav = [");
    const end = toml.indexOf("[project.theme]");
    if (start < 0 || end < start) throw new Error("zensical.toml has no nav before the theme");
    return toml.slice(start, end);
  }

  function navPaths(toml: string): string[] {
    return navText(toml).match(/[A-Za-z0-9_./-]+\.md/g) ?? [];
  }

  test("site identity and directories are configured", () => {
    const toml = read("zensical.toml");
    expect(toml).toContain('site_name = "Loomwright"');
    expect(toml).toContain('site_url = "https://supporterino.github.io/Loomwright/"');
    expect(toml).toContain('docs_dir = "docs"');
    expect(toml).toContain('site_dir = "site"');
  });

  test("navigation theme features are enabled", () => {
    const toml = read("zensical.toml");
    const theme = toml.slice(toml.indexOf("[project.theme]"));
    expect(theme).toContain("features");
    expect(theme).toContain('"navigation.sections"');
    expect(theme).toContain('"navigation.path"');
    expect(theme).toContain('"navigation.top"');
  });

  // scenario: navigation sections list the docs pages
  test("navigation sections list the docs pages", () => {
    const toml = read("zensical.toml");
    const nav = navText(toml);
    expect(navPaths(toml)[0]).toBe("index.md");

    let cursor = -1;
    for (const token of [
      '"Guide"',
      "guide/index.md",
      "guide/install.md",
      "guide/workspaces.md",
      "guide/change-flow.md",
      "guide/refinement-and-quick-tasks.md",
      "guide/configuration.md",
      "guide/update.md",
      "guide/troubleshooting.md",
      '"Reference"',
      "architecture.md",
      "cli.md",
      "tui.md",
      "events.md",
      "deprecations.md",
      "runtime-adapters.md",
      "forge.md",
      '"Development"',
      "writing-style.md",
      "development.md",
      "adding-a-language-profile.md",
      "releasing.md",
      "releasing-checklist.md",
      "bench/README.md",
      '"Decisions"',
      "decisions/README.md",
    ]) {
      const index = nav.indexOf(token, cursor + 1);
      expect(index, token).toBeGreaterThan(cursor);
      cursor = index;
    }
  });

  test("every nav path exists", () => {
    const paths = navPaths(read("zensical.toml"));
    expect(paths.length).toBeGreaterThan(0);
    for (const path of paths) {
      expect(existsSync(join(ROOT, "docs", path)), path).toBe(true);
    }
  });

  test("internal notes are left out of the nav", () => {
    const nav = navText(read("zensical.toml"));
    for (const internal of ["plan.md", "research/", "audit/", "e2e/"]) {
      expect(nav, internal).not.toContain(internal);
    }
  });

  test("internal notes are excluded from the built site", () => {
    const match = read("zensical.toml").match(/exclude_docs = """\n([\s\S]*?)"""/);
    expect(match).not.toBeNull();
    const patterns = (match?.[1] ?? "").split("\n").map((line) => line.trim());
    for (const pattern of ["/plan.md", "/research/", "/audit/", "/e2e/"]) {
      expect(patterns, pattern).toContain(pattern);
    }
  });

  // scenario: landing page links the documentation sections and repository
  test("landing page links the documentation sections and repository", () => {
    const index = read("docs/index.md");
    for (const path of [
      "guide/index.md",
      "guide/troubleshooting.md",
      "architecture.md",
      "cli.md",
      "tui.md",
      "events.md",
      "deprecations.md",
      "runtime-adapters.md",
      "writing-style.md",
      "development.md",
      "adding-a-language-profile.md",
      "releasing.md",
      "releasing-checklist.md",
      "bench/README.md",
      "decisions/README.md",
    ]) {
      expect(index, path).toContain(`](${path})`);
    }
    expect(index).toContain("https://github.com/Supporterino/Loomwright");
  });

  // scenario: nav and indexes link the moved pages
  test("nav and indexes link the moved pages", () => {
    const toml = read("zensical.toml");
    const nav = navText(toml);
    const update = nav.indexOf("guide/update.md");
    const troubleshooting = nav.indexOf("guide/troubleshooting.md");
    expect(update).toBeGreaterThanOrEqual(0);
    expect(troubleshooting).toBeGreaterThan(update);
    expect(troubleshooting).toBeLessThan(nav.indexOf('"Reference"'));
    const writingStyle = nav.indexOf("writing-style.md");
    const development = nav.indexOf("development.md");
    const profile = nav.indexOf("adding-a-language-profile.md");
    const releasing = nav.indexOf("releasing.md");
    expect(writingStyle).toBeGreaterThanOrEqual(0);
    expect(development).toBeGreaterThan(writingStyle);
    expect(profile).toBeGreaterThan(development);
    expect(releasing).toBeGreaterThan(profile);
    for (const path of navPaths(toml)) {
      expect(existsSync(join(ROOT, "docs", path)), path).toBe(true);
    }
  });

  // scenario: landing page, guide index and checklist link the moved pages
  test("landing page, guide index and checklist link the moved pages", () => {
    const index = read("docs/index.md");
    for (const path of [
      "guide/troubleshooting.md",
      "development.md",
      "adding-a-language-profile.md",
      "releasing.md",
    ])
      expect(index, path).toContain(`](${path})`);
    const guide = read("docs/guide/index.md");
    expect(guide).toContain("](troubleshooting.md)");
    const checklist = read("docs/releasing-checklist.md");
    expect(checklist).toContain("releasing.md#releasing");
    expect(checklist).not.toContain("../README.md#releasing");
  });

  test("STE rules are documented", () => {
    const style = read("docs/writing-style.md").toLowerCase();
    for (const term of [
      "active voice",
      "imperative",
      "one action",
      "short sentences",
      "present tense",
      "condition",
      "stable terms",
    ]) {
      expect(style, term).toContain(term);
    }
  });

  test("user-visible changes update the docs", () => {
    const style = read("docs/writing-style.md").toLowerCase();
    expect(style).toContain("user-visible change");
    expect(style).toContain("updates the matching docs page");
  });

  test("decision records are exempt", () => {
    const style = read("docs/writing-style.md");
    for (const term of ["`Context`", "`Decision`", "`Consequences`"])
      expect(style, term).toContain(term);
    expect(style.toLowerCase()).toContain("decision records are not rewritten");
  });

  test("docs workflow triggers on main pushes and manual runs", () => {
    const workflow = read(".github/workflows/docs.yml");
    expect(workflow).toMatch(/^\s*push:/m);
    expect(workflow).toMatch(/branches:\s*\[main\]/);
    expect(workflow).toMatch(/^\s*workflow_dispatch:/m);
  });

  test("docs workflow has Pages permissions", () => {
    const workflow = read(".github/workflows/docs.yml");
    expect(workflow).toContain("contents: read");
    expect(workflow).toContain("pages: write");
    expect(workflow).toContain("id-token: write");
  });

  test("deploy job builds and publishes the site", () => {
    const workflow = read(".github/workflows/docs.yml");
    expect(workflow).toMatch(/^\s*deploy:/m);
    expect(workflow).toContain("environment:");
    expect(workflow).toContain("github-pages");

    const tokens = [
      "actions/configure-pages",
      "actions/checkout",
      "actions/setup-python",
      "pip install zensical",
      "zensical build --clean",
      "actions/upload-pages-artifact",
      "actions/deploy-pages",
    ];
    let cursor = -1;
    for (const token of tokens) {
      const index = workflow.indexOf(token, cursor + 1);
      expect(index, token).toBeGreaterThan(cursor);
      cursor = index;
    }
    const upload = workflow.indexOf("actions/upload-pages-artifact");
    const deploy = workflow.indexOf("actions/deploy-pages");
    const path = workflow.indexOf("path: site");
    expect(path).toBeGreaterThan(upload);
    expect(path).toBeLessThan(deploy);
  });

  test("the docs workflow does not cache", () => {
    const workflow = read(".github/workflows/docs.yml");
    expect(workflow).not.toContain("actions/cache");
    expect(workflow).not.toMatch(/\bcache\s*:/);
  });

  test("docs workflow serialises Pages deploys", () => {
    const workflow = read(".github/workflows/docs.yml");
    expect(workflow).toMatch(/^concurrency:\n\s+group: pages\n\s+cancel-in-progress: false$/m);
  });

  test("site is ignored outside the managed block", () => {
    const lines = read(".gitignore").split("\n");
    const siteLine = lines.findIndex((line) => line.trim() === "site/");
    const managed = lines.findIndex((line) => line.trim() === "# loomwright:start (managed)");
    expect(siteLine).toBeGreaterThanOrEqual(0);
    expect(managed).toBeGreaterThanOrEqual(0);
    expect(siteLine).toBeLessThan(managed);
  });

  test("README links the documentation site", () => {
    const lines = read("README.md").split("\n");
    const linkLine = lines.find((line) =>
      line.includes("https://supporterino.github.io/Loomwright/"),
    );
    expect(linkLine).toBeDefined();
  });

  test("refinement and quick task commands are documented", () => {
    const guide = read("docs/guide/refinement-and-quick-tasks.md");
    for (const term of [
      "loomwright refine",
      "loomwright run --request",
      "loomwright quick",
      "openQuestions",
      "--no-interactive",
      "clarifyTimeoutMinutes",
      "loomwright tui (Q)",
      "loomwright resume <id>",
      "(../cli.md)",
    ])
      expect(guide, term).toContain(term);
    expect(guide).toContain("`0` disables the timeout");
    expect(guide).toContain("Spec approval remains the only hard gate");
  });

  test("docs test assertions cover the site files", () => {
    // Slice before this test so the needle list itself cannot satisfy the check.
    const source = read("test", "docs.test.ts");
    const cut = source.indexOf('test("docs test assertions cover the site files"');
    expect(cut).toBeGreaterThan(0);
    const before = source.slice(0, cut);
    for (const needle of [
      "zensical.toml",
      "index.md",
      "writing-style.md",
      "docs.yml",
      "site/",
      "https://supporterino.github.io/Loomwright/",
    ]) {
      expect(before, needle).toContain(needle);
    }
  });

  // scenario: reference pages use the STE rules
  test("reference pages use the STE rules: known passive sentences are active", () => {
    const events = read("docs/events.md");
    expect(events).toContain("The emitter serialises and measures a payload before it writes it.");
    expect(events).toContain(
      "The emitter redacts every payload before it measures, caps and writes it",
    );
    expect(events).toContain("the `touches` globs that the operator added to the task");
    expect(events).toContain("`reset` when the factory discards stale work");
    expect(events).toContain("Its final records replay when the factory creates the run.");
    expect(events).toContain("If Ctrl-C interrupts a wait tied to a change, the CLI prints");
    expect(events).toContain("a reword that the operator queued while `implementing` ran");
    expect(read("docs/cli.md")).toContain("raise opencode's floor");
    const cli = read("docs/cli.md");
    expect(cli).toContain(
      "When the mode is `git` but the directory is gitignored or missing, it warns.",
    );
    expect(cli).toContain(
      "the factory rebases the worktree onto the current head of `change/<id>`.",
    );
    expect(cli).toContain("the factory records questions beyond the cap as unanswered.");
    expect(cli).toContain(
      "An implementer cannot fix review findings that point at `openspec/changes/<id>/`.",
    );
    expect(cli).toContain("While the driver is alive, the factory still refuses `reapprove`.");
    expect(cli).toContain("You cannot combine `--resume` with `--dry-run`.");
    expect(cli).toContain("`resume` uses the recorded answer and does not ask the question again.");
    expect(cli).toContain(
      "If the factory cannot replay the stale work, it saves that work to `.factory/runs/<id>/stale/<task>-<attempt>.patch`.",
    );
    const tui = read("docs/tui.md");
    expect(tui).toContain("The UI persists an answer immediately when no driver owns the run.");
    expect(tui).toContain("`R` only appears after the factory records an approval.");
    expect(tui).toContain("the dialog says the factory drafts the change under");
    expect(tui).toContain(
      "When Ctrl-C or SIGTERM interrupts a wait tied to a change, the CLI prints",
    );
    const bench = read("docs/bench/README.md");
    expect(bench).toContain("`compare` marks the row `REGRESSION`");
    expect(bench).toContain("the bench splits the tokens over the roles by `roleShare`");
    expect(bench).toContain(
      "Repos the change is expected to touch; each must be a repo of the fixture",
    );
    expect(bench).toContain("empty when the factory creates no change");
  });

  // scenario: relative links still resolve
  // scenario: the moved page links resolve
  test("reference pages: relative links still resolve", () => {
    const expectedTargets: Readonly<Record<string, readonly string[]>> = {
      "docs/architecture.md": ["../CHANGELOG.md", "cli.md", "decisions/", "forge.md"],
      "docs/cli.md": [
        "../CHANGELOG.md",
        "#operator-commits-on-a-change-branch",
        "#requests-with-backticks-or-quotes",
        "#which-file-holds-the-task-plan",
        "deprecations.md",
        "events.md",
        "fleet-update.sh",
        "forge.md",
        "tui.md",
      ],
      "docs/tui.md": ["#approving", "cli.md#land"],
      "docs/events.md": ["#the-sequence-rule", "cli.md", "decisions/0046-typed-event-stream.md"],
      "docs/deprecations.md": ["decisions/0059-legacy-name-deprecation.md"],
      "docs/runtime-adapters.md": [
        "#ask",
        "#capabilities",
        "#model-id-parsing",
        "decisions/0063-agent-runtime-port.md",
      ],
      "docs/bench/README.md": [],
    };
    for (const [file, expected] of Object.entries(expectedTargets)) {
      const page = read(file);
      const targets = [...page.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)]
        .map((match) => match[1])
        .filter((target): target is string => target !== undefined && !target.startsWith("http"));
      expect([...new Set(targets)].sort(), `${file} targets`).toEqual([...expected].sort());
      for (const target of targets) {
        const path = target.split("#")[0];
        if (path === undefined || path === "") continue;
        expect(existsSync(join(ROOT, dirname(file), path)), `${file}: ${target}`).toBe(true);
      }
    }
  });

  // scenario: only the six reference pages and the docs test change
  test("only the six reference pages and the docs test change", () => {
    const changeId = "rewrite-reference-pages-ste100";
    const base = changeBase(changeId);
    const tip = changeTip(changeId);
    const changed = git("diff", "--name-only", base, tip)
      .split("\n")
      .filter(Boolean)
      .filter((file) => !file.startsWith("openspec/") && !file.startsWith("factory-records/"))
      .sort();
    expect(changed).toEqual([
      "docs/bench/README.md",
      "docs/cli.md",
      "docs/deprecations.md",
      "docs/events.md",
      "docs/runtime-adapters.md",
      "docs/tui.md",
      "test/docs.test.ts",
    ]);

    const before = git("show", `${base}:test/docs.test.ts`);
    const after = git("show", `${tip}:test/docs.test.ts`);
    for (const expression of expectExpressions(before)) {
      expect(after, expression).toContain(expression);
    }
    for (const line of before.split("\n")) {
      if (line.startsWith('  test("')) {
        expect(after, line).toContain(line);
      }
    }
    expect(git("show", `${tip}:test/rename-cleanup-docs.test.ts`)).toBe(
      git("show", `${base}:test/rename-cleanup-docs.test.ts`),
    );
  });

  // scenario: only the six reference pages and the docs test change
  test("only the six reference pages and the docs test change: multi-line assertions are extracted", () => {
    const source = [
      "expect(cli).toContain(",
      '  "a multi-line argument",',
      ");",
      "expect(section).not.toMatch(/`src\\//);",
      'test("not an expect", () => {',
      "  expect(nested()).toBe(`value`);",
      "});",
    ].join("\n");
    expect(expectExpressions(source)).toEqual([
      'expect(cli).toContain(\n  "a multi-line argument",\n)',
      "expect(section).not.toMatch(/`src\\//)",
      "expect(nested()).toBe(`value`)",
    ]);
  });

  // scenario: docs tests cover the moved page and site nav
  test("docs tests cover the moved page and site nav", () => {
    const changeId = "move-architecture-page";
    const base = changeBase(changeId);
    const beforeSource = git("show", `${base}:test/docs.test.ts`);
    const afterSource = read("test", "docs.test.ts");

    // The slim README moved these assertions to the docs pages that now hold the content.
    const retired = new Set([
      'expect(readme).toContain("packages/core/src/config/schema.ts")',
      'expect(readme).toContain("packages/core/test/detect-units.test.ts")',
      'expect(readme).toContain("packages/cli/test/opencode-runtime.e2e.test.ts")',
      'expect(readme).toContain("packages/cli/dist/cli.js")',
      'expect(readme).toContain("packages/core/src/version.ts")',
      'expect(readme).toContain("packages/protocol")',
      'expect(read("README.md")).toContain("loomwright events")',
      'expect(readme).toContain("2.x (≥ 2.1.2, < 3.0.0; tested 2.2.0)")',
      'expect(readme).toContain("`mcp.roles` needs 2.2.0")',
      "expect(scriptsRow).toBeDefined()",
      'expect(scriptsRow).toContain("replaces the script lookup")',
      'expect(scriptsRow).toContain("write-mode script warning")',
      "expect(doctorRow).toBeDefined()",
      'expect(doctorRow).toContain("replaces the script lookup")',
      'expect(doctorRow).toContain("write-mode script warning")',
      'expect(runtimeRow).toContain("runtime.kind")',
      "expect(runtimeRow).toContain('\"opencode\"')",
      'expect(readme).toContain("## Watching and driving from the terminal")',
      'expect(readme).toContain("loomwright tui")',
      'expect(readme).toContain("recorded — applies at the next step")',
      'expect(readme).toContain("in-process")',
      'expect(readme).toContain("`l`")',
      'expect(readme).toContain("docs/tui.md")',
      "expect(frontmatter).toContain('\"@loomwright/cli\": patch')",
      'expect(text.toLowerCase()).toContain("runtime")',
      'expect(text.toLowerCase()).toContain("port")',
      'expect(text.toLowerCase()).toContain("adapter")',
      'expect(text.toLowerCase()).toContain("refactor")',
      'expect(config).toContain(\'"security": { "sandbox": "off" }\')',
    ]);
    const renamedTests = new Set(['  test("the changeset exists and is a patch", () => {']);
    for (const expression of expectExpressions(beforeSource)) {
      if (afterSource.includes(expression)) continue;
      if (retired.has(expression)) continue;
      if (expression === "expect(pages.length).toBe(7)") {
        expect(afterSource).toContain("expect(pages.length).toBe(8)");
        continue;
      }
      // The redirect assertion now requires the Markdown link target.
      expect(expression).toBe('expect(redirect).toContain("docs/architecture.md")');
      expect(afterSource).toContain('expect(redirect).toContain("](docs/architecture.md)")');
    }
    for (const line of beforeSource.split("\n")) {
      if (line.startsWith('  test("') && !renamedTests.has(line))
        expect(afterSource, line).toContain(line);
    }
    expect(afterSource).toContain('expect(plan).toContain("`bun scripts/build-plugin.ts`")');
    expect(afterSource).toContain('read("docs/architecture.md")');
    expect(afterSource).toContain('expect(redirect).toContain("](docs/architecture.md)")');
    expect(afterSource.match(/"architecture\.md",/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
  });

  // scenario: only docs, site config and tests change
  test("move-architecture-page touches only the allowed docs, site config and test files", () => {
    const changeId = "move-architecture-page";
    const base = changeBase(changeId);
    const tip = changeTip(changeId);
    const changed = git("diff", "--name-only", base, tip)
      .split("\n")
      .filter(Boolean)
      .filter((file) => !file.startsWith("openspec/") && !file.startsWith("factory-records/"))
      .sort();
    expect(changed).toEqual([
      "ARCHITECTURE.md",
      "docs/architecture.md",
      "docs/index.md",
      "test/docs.test.ts",
      "zensical.toml",
    ]);
  });
});

describe("guide change flow", () => {
  test("the entry page links every guide page", () => {
    const page = read("docs/guide/index.md");
    for (const file of [
      "install.md",
      "workspaces.md",
      "change-flow.md",
      "refinement-and-quick-tasks.md",
      "configuration.md",
      "update.md",
      "troubleshooting.md",
    ])
      expect(page, file).toContain(`](${file})`);
    expect(page).toContain("new users");
    expect(page).toContain("](../cli.md)");
  });

  test("install steps use the documented requirements", () => {
    const page = read("docs/guide/install.md");
    for (const term of [
      "macOS",
      "Linux",
      "20",
      "1.3",
      "2.31",
      "2.1.2",
      "3.0.0",
      "1.10.0",
      "0.9.93",
      "bunx @loomwright/cli init",
      "npx @loomwright/cli init",
      "loomwright doctor",
      "loomwright completion",
      "../cli.md",
    ])
      expect(page, term).toContain(term);
    for (const step of [1, 2, 3, 4, 5, 6, 7]) expect(page).toMatch(new RegExp(`^${step}\\. `, "m"));
  });

  test("adopt flags and prerequisites are covered", () => {
    const page = read("docs/guide/install.md");
    for (const term of [
      "loomwright adopt",
      "--all",
      "--dry-run",
      "--normalize",
      "--preserve-progress",
    ])
      expect(page, term).toContain(term);
    expect(page).toContain("leaves `openspec/changes/` untouched");
    expect(page).toContain("openspec archive <id>");
    expect(page).toContain("spends tokens");
    expect(page).toContain("requires a clean AI repo");
  });

  test("both layouts and factory-owned paths are documented", () => {
    const page = read("docs/guide/workspaces.md");
    for (const term of [
      "single",
      "submodules",
      "repos/",
      "orchestration",
      ".opencode/",
      ".factory/",
      "factory-records/",
      "openspec/specs/",
      "factory.config.jsonc",
      "factory.lock.json",
      "AGENTS.md",
    ])
      expect(page, term).toContain(term);
    expect(page).toContain("Agents may not edit these paths");
  });

  test("branch model and contracts are described", () => {
    const page = read("docs/guide/workspaces.md");
    for (const term of [
      "change/<id>",
      "repoint",
      "values.schema.json",
      "OpenAPI",
      "JSON Schema",
      "Helm",
      "proto",
      "../cli.md",
    ])
      expect(page, term).toContain(term);
  });

  test("every README key appears with its default", () => {
    const page = read("docs/guide/configuration.md");
    for (const term of [
      "$schema",
      "schemaVersion",
      "layout",
      "repos[]",
      "models.*",
      "instructions.*",
      "skills.*",
      "mcp.roles.*",
      "agents[]",
      "routing[]",
      "gates.*",
      "contracts[]",
      "commits.*",
      "workflow.*",
      "release.detect",
      "parallel.*",
      "runtime.*",
      "tokens.*",
      "addons.ponytail.*",
      "logs.*",
      "artifacts.*",
      "graph.exclude",
      "security.sandbox",
      "security.network",
      "security.container.image",
      "bubblewrap",
      "docker",
      "podman",
      "macos",
      '"off"',
      '"allow"',
      '"install-only"',
      '"deny"',
      "loomwright/toolchains:latest",
      ".factory/cache",
      "websearch",
      "codeMode.enabled",
      "unmanaged[]",
      "4",
      '"conventional"',
      "72",
      "3",
      "2",
      "1",
      "true",
      "false",
      '"report"',
      '"opencode"',
      '"auto"',
      '"local"',
      "14",
      "60",
      "8000",
      "80",
      ".opencode/schemas/factory.config.schema.json",
    ])
      expect(page, term).toContain(term);
    expect(page).toContain("keeps your comments");
    expect(page).toContain("never touches");
  });

  // scenario: configuration guide lists the new keys and defaults
  test("configuration guide lists the sandbox keys and defaults", () => {
    const page = read("docs/guide/configuration.md");
    const keyRow = (key: string): string => {
      const line = page.split("\n").find((candidate) => candidate.startsWith(`| \`${key}\``));
      expect(line, key).toBeDefined();
      return line ?? "";
    };
    const sandbox = keyRow("security.sandbox");
    for (const term of ['"auto"', '"bubblewrap"', '"docker"', '"podman"', '"macos"', '"off"'])
      expect(sandbox, term).toContain(term);
    const network = keyRow("security.network");
    for (const term of ['"allow"', '"install-only"', '"deny"', "macOS does not enforce"])
      expect(network, term).toContain(term);
    const image = keyRow("security.container.image");
    expect(image).toContain("loomwright/toolchains:latest");
    expect(image).toContain("must contain the repository toolchains");
    for (const cache of [
      "npm_config_cache",
      "npm_config_store_dir",
      "BUN_INSTALL_CACHE_DIR",
      "YARN_CACHE_FOLDER",
      "UV_CACHE_DIR",
      "GOMODCACHE",
      "GOCACHE",
      "GOLANGCI_LINT_CACHE",
      "CARGO_TARGET_DIR",
    ])
      expect(page, cache).toContain(cache);
    expect(page).toContain(".factory/cache");
    expect(page).toContain("absent protected path");
    expect(page).toContain("Seatbelt denies those writes by path even when absent");
  });

  // scenario: the image requirement is documented
  test("configuration guide documents the container image requirement", () => {
    const page = read("docs/guide/configuration.md");
    const image =
      page.split("\n").find((line) => line.startsWith("| `security.container.image`")) ?? "";
    expect(image).toContain("must contain the repository toolchains");
    expect(image).toContain("does not build images");
    expect(image).toContain("--pull=never");
  });

  // scenario: macOS documentation is honest
  test("configuration guide states the macOS network limit honestly", () => {
    const page = read("docs/guide/configuration.md");
    const network = page.split("\n").find((line) => line.startsWith("| `security.network`")) ?? "";
    expect(network).toContain("macOS does not enforce `security.network`");
    expect(network).toContain("port-22");
    expect(network).toContain("credential-helper denies");
  });

  // scenario: troubleshooting covers Linux denial text
  // scenario: troubleshooting table carries Linux denials
  test("troubleshooting covers Linux sandbox denial text", () => {
    const page = read("docs/guide/troubleshooting.md");
    const row = page.split("\n").find((line) => line.includes("`Operation not permitted`")) ?? "";
    for (const term of [
      "Operation not permitted",
      "macOS",
      "Permission denied",
      "Read-only file system",
      "security.sandbox",
      "ADR-0065",
    ])
      expect(row, term).toContain(term);
  });

  // scenario: install page mentions the Linux and container prerequisites
  test("install guide names the sandbox prerequisites", () => {
    const page = read("docs/guide/install.md");
    expect(page).toContain("bubblewrap");
    expect(page).toContain("container backend");
    expect(page).toContain("must contain the repository toolchains");
  });

  // scenario: the ADR exists, is valid and indexed
  test("ADR-0065 is valid and indexed", () => {
    const adr = read("docs/decisions/0065-linux-and-container-sandbox-backends.md");
    expect(adr.startsWith("# 0065 — ")).toBe(true);
    for (const section of ["## Context", "## Decision", "## Consequences"])
      expect(adr).toContain(section);
    for (const term of [
      "sandbox-exec",
      "bwrap",
      "docker",
      "podman",
      "ADR-0026",
      "security.sandbox",
      "security.network",
      "security.container.image",
    ])
      expect(adr, term).toContain(term);
    expect(adr).not.toContain("Loomwright");
    expect(read("docs/decisions/README.md")).toContain(
      "| [0065](0065-linux-and-container-sandbox-backends.md)",
    );
  });

  // scenario: the ADR states the limits honestly
  test("ADR-0065 states the threat model and limits honestly", () => {
    const adr = read("docs/decisions/0065-linux-and-container-sandbox-backends.md");
    expect(adr).toContain("not a boundary against a malicious model with root-equivalent access");
    expect(adr).toContain('`security.network: "allow"`');
    expect(adr).toContain("network exfiltration");
    expect(adr).toContain("Windows has no backend");
    expect(adr).toContain("macOS does not enforce `security.network` beyond the existing port-22");
    expect(adr).toContain("credential-helper");
    expect(adr).toContain("Protected worktree paths that do not exist");
    expect(adr).toContain("Seatbelt denies writes by path even when the path is absent");
  });

  // scenario: ADR-0065 supersedes the platform consequence
  test("ADR-0065 supersedes the ADR-0026 platform consequence", () => {
    const adr = read("docs/decisions/0065-linux-and-container-sandbox-backends.md");
    expect(adr).toContain("Linux runs bubblewrap");
    expect(adr).toContain("macOS and Linux can select");
    expect(adr).toContain("Docker or Podman");
    expect(adr).toContain("fall back to the shell parser and edit-scope check");
    expect(adr).toContain("extends and supersedes");
    expect(adr).not.toContain("Loomwright");
    const older = read("docs/decisions/0026-hardening-and-sandbox.md");
    expect(older).toContain("extended by ADR-0065");
    expect(older).not.toContain("Loomwright");
  });

  // scenario: architecture page names every backend family
  test("architecture page names every sandbox backend family", () => {
    const architecture = read("docs/architecture.md");
    expect(architecture).toContain("sandbox-exec");
    expect(architecture).toContain("bwrap");
    expect(architecture).toContain("Docker/Podman");
    expect(architecture).not.toContain("No sandbox outside macOS");
    expect(architecture).not.toContain("where there is no sandbox (Linux today)");
  });

  // scenario: the changeset is minor
  test("the sandbox backend release is minor", () => {
    const changelog = read("packages/cli/CHANGELOG.md");
    const start = changelog.indexOf("## 1.10.0");
    const end = changelog.indexOf("## 1.9.0");
    expect(start).toBeGreaterThan(-1);
    const section = changelog.slice(start, end === -1 ? undefined : end);
    const minor = section.split("### Patch Changes")[0] ?? "";
    expect(minor).toContain("### Minor Changes");
    for (const term of ["bubblewrap", "containers", "security.network"])
      expect(minor, term).toContain(term);
  });

  // scenario: the plugin bundle is current and docs tests assert the change
  test("scenario: the plugin bundle is current and docs tests assert the change", async () => {
    expect(read("templates", "plugin", "factory-plugin.txt")).toBe(await bundlePlugin());
    const source = read("test", "docs.test.ts");
    const cut = source.indexOf(
      'test("scenario: the plugin bundle is current and docs tests assert the change"',
    );
    expect(cut).toBeGreaterThan(0);
    const before = source.slice(0, cut);
    for (const term of [
      '"security.network"',
      '"security.container.image"',
      "docs/decisions/0065-linux-and-container-sandbox-backends.md",
      "the sandbox backend release is minor",
    ])
      expect(before, term).toContain(term);
  });

  // scenario: docs tests include the new keys
  test("scenario: docs tests include the new keys", () => {
    const source = read("test", "docs.test.ts");
    const cut = source.indexOf('test("scenario: docs tests include the new keys"');
    expect(cut).toBeGreaterThan(0);
    const before = source.slice(0, cut);
    for (const term of [
      '"security.sandbox"',
      '"security.network"',
      '"security.container.image"',
      '"auto"',
      '"bubblewrap"',
      '"docker"',
      '"podman"',
      '"macos"',
      '"off"',
    ])
      expect(before, term).toContain(term);
  });

  test("deprecations documents the sandbox handshake names", () => {
    const doc = read("docs/deprecations.md");
    expect(doc).toContain("AI_FACTORY_SANDBOX_NETWORK");
    expect(doc).toContain("AI_FACTORY_SANDBOX_IMAGE");
    for (const token of ["seatbelt", "bubblewrap", "docker", "podman"])
      expect(doc, token).toContain(token);
  });

  test("omitted keys are documented and the mismatch is noted", () => {
    const page = read("docs/guide/configuration.md");
    const keyRow = (key: string): string => {
      const line = page.split("\n").find((candidate) => candidate.startsWith(`| \`${key}\``));
      expect(line, key).toBeDefined();
      return line ?? "";
    };
    expect(keyRow("workflow.*")).toContain("workflow.rewords");
    expect(keyRow("workflow.*")).toContain("rewords: false");
    expect(keyRow("commits.*")).toContain("commits.sign");
    expect(keyRow("commits.*")).toContain('sign: "inherit"');
    expect(keyRow("crossRepoArtifacts[]")).toContain("`[]`");
    expect(keyRow("openspec.nonBlockingWarnings")).toContain("`[]`");
    expect(keyRow("gates.extra[].cwd")).toContain('`"."`');
    expect(keyRow("gates.extra[].repos")).toContain("optional");
    expect(page).not.toContain("README.md` configuration table omits");
    expect(page).not.toContain("omits these keys");
  });

  test("update commands and machine move steps are present", () => {
    const page = read("docs/guide/update.md");
    for (const term of [
      "bunx @loomwright/cli@<new> update --dry-run",
      "bunx @loomwright/cli@<new> update",
      "bunx @loomwright/cli@<new> rollback",
      "git clone --recurse-submodules",
      "loomwright init",
      "loomwright doctor",
      "worktrees",
      "run state",
      "session context",
      "opencode's database",
      "caches",
      "logs",
      "do not travel",
      "../cli.md",
    ])
      expect(page, term).toContain(term);
  });

  test("Ponytail overview links the bench", () => {
    const page = read("docs/guide/update.md");
    for (const term of [
      "Ponytail",
      "v5.3.2@16352ac2",
      "addons.ponytail",
      "shortcutComments",
      "loomwright bench ponytail",
      "../bench/README.md",
    ])
      expect(page, term).toContain(term);
  });

  test("the change flow lists each step", () => {
    const page = read("docs/guide/change-flow.md");
    expect(page).toContain("loomwright run");
    expect(page).toContain("loomwright approve <id>");
    for (const term of ["Implement", "Review", "contracts", "full suite", "Close"])
      expect(page, term).toContain(term);
    expect(page).toContain("only human gate");
    expect(page).toContain("Explorers map each repo");
    expect(page).toContain("architect writes the spec");
    expect(page).toContain("continues automatically");
    expect(page).not.toContain("Start the implementation");
    expect(page).toContain("commits stay local");
    expect(page).toContain("nothing is pushed");
    expect(page).toContain("forge.enabled");
    expect(page).toContain("loomwright publish <id>");
    expect(page).toContain("../forge.md");
    expect(page).toContain("loomwright land <id>");
  });

  test("every status and recovery command is listed", () => {
    const page = read("docs/guide/change-flow.md");
    for (const command of [
      "loomwright status",
      "loomwright usage",
      "loomwright events",
      "loomwright retry <id> --task <n>",
      "loomwright resume <id>",
      "loomwright reword <id>",
      "loomwright reapprove <id>",
      "loomwright abort <id>",
      "loomwright gate <id>",
      "loomwright repoint <id>",
      "loomwright publish <id>",
      "loomwright forge sync <id>",
      "loomwright land <id>",
      "loomwright artifacts sync <id>",
    ])
      expect(page, command).toContain(command);
    expect(page).toContain("../cli.md");
  });

  test("the exit code list is complete", () => {
    const page = read("docs/guide/change-flow.md");
    for (const [code, name] of [
      ["0", "Ok"],
      ["1", "Failure"],
      ["2", "Usage"],
      ["3", "ConfigInvalid"],
      ["4", "Precondition"],
      ["5", "GateFailed"],
      ["6", "Paused"],
      ["10", "Drift"],
    ] as const)
      expect(page).toMatch(new RegExp(`\\|\\s*${code}\\s*\\|\\s*${name}\\s*\\|`));
    expect(page).toContain("../cli.md#exit-codes");
  });

  test("guide pages satisfy the style and link rules", () => {
    const pages = filesUnder("docs/guide");
    expect(pages.length).toBe(8);
    expect(pages).toContain("docs/guide/troubleshooting.md");
    for (const file of pages) {
      const page = read(file);
      // The entry page is an overview, not a procedure.
      if (file !== "docs/guide/index.md") expect(page, file).toMatch(/^1\. /m);
      expect(page, file).not.toMatch(/^\s*(?:\$ )?ai-factory\b/m);
      expect(page, file).toContain("../cli.md");
      for (const match of page.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
        const target = match[1];
        if (target === undefined || target.startsWith("http")) continue;
        const path = target.split("#")[0];
        if (path !== undefined)
          expect(existsSync(join(ROOT, "docs/guide", path)), `${file}: ${target}`).toBe(true);
      }
    }
  });

  // scenario: troubleshooting content moves
  test("troubleshooting content moves", () => {
    const page = read("docs/guide/troubleshooting.md");
    for (const term of [
      "schemaVersion",
      "is not available to opencode",
      "no format gate",
      "gate is not check-only",
      "the spec changed after approval",
      "The change paused",
      "is the active change",
      "stopped with conflicts",
      "Ponytail add-on files were modified",
      "pre-push hook",
      "Tauri",
      "Operation not permitted",
      "you changed how your work is checked",
      "submodule is missing or empty",
      "signing error",
      "re-read the same files",
      ".factory/logs/<id>/",
      ".factory/runs/<id>.json",
      "../cli.md",
    ])
      expect(page, term).toContain(term);
  });

  // scenario: troubleshooting page meets the guide rules
  test("troubleshooting page meets the guide rules", () => {
    const page = read("docs/guide/troubleshooting.md");
    expect(page).toMatch(/^1\. /m);
    expect(page).toContain("../cli.md");
    expect(page).not.toMatch(/^\s*(?:\$ )?ai-factory\b/m);
    for (const match of page.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
      const target = match[1];
      if (target === undefined || target.startsWith("http")) continue;
      const path = target.split("#")[0];
      if (path !== undefined) expect(existsSync(join(ROOT, "docs/guide", path)), target).toBe(true);
    }
  });

  // scenario: development content moves
  test("development content moves", () => {
    const page = read("docs/development.md");
    for (const term of [
      "bun install",
      "bun run check",
      "bun run build",
      "bun run changeset",
      "AI_FACTORY_E2E=1 bun test packages/cli/test/opencode-runtime.e2e.test.ts",
      "bun scripts/e2e-transcript.ts single",
      "packages/cli/dist/cli.js",
      "packages/protocol",
      "packages/core",
      "packages/cli",
      "docs/e2e/",
      "ADR-0023",
      "Ubuntu and macOS",
      "Node 20.3, 22 and 24",
      "2.1.2 and 2.2.0",
    ])
      expect(page, term).toContain(term);
    expect(page).not.toMatch(/`(?:src|test)\//);
  });

  // scenario: language profile steps move
  test("language profile steps move", () => {
    const page = read("docs/adding-a-language-profile.md");
    for (const term of [
      "`LANGUAGES` in `packages/core/src/config/schema.ts`",
      "`packages/core/src/detect/languages.ts`",
      "`templates/standards/<id>.md`",
      "`PROFILES` in `packages/core/src/profiles/index.ts`",
      "`cacheEnv` in `packages/core/src/gates/install.ts`",
      "<!-- Sources: [key] Title — URL -->",
      "## Summary",
      "<!-- factory -->",
      "`packages/core/test/detect-units.test.ts`",
      "`packages/core/test/gates-resolve.test.ts`",
      "bun run changeset",
      "loomwright update",
      "loomwright detect --apply",
    ])
      expect(page, term).toContain(term);
    expect(page).not.toMatch(/`(?:src|test)\//);
  });

  // scenario: releasing content moves
  test("releasing content moves", () => {
    const page = read("docs/releasing.md");
    expect(page.startsWith("# Releasing\n")).toBe(true);
    for (const term of [
      "1. Create `release/vX.Y.Z`",
      "bun run release:version",
      "packages/cli/CHANGELOG.md",
      "packages/core/src/version.ts",
      "bun run check",
      "5. Merge the PR",
      "releasing-checklist.md",
      "RELEASE_ENABLED",
      "ADR-0029",
      "Node 24",
      "Node >=20.3",
    ])
      expect(page, term).toContain(term);
    expect(page).not.toContain("after publishing 0.2.0");
  });

  // scenario: docs tests repoint the moved assertions
  test("docs tests repoint the moved assertions", () => {
    const source = read("test", "docs.test.ts");
    const cut = source.indexOf('test("docs tests repoint the moved assertions"');
    expect(cut).toBeGreaterThan(0);
    const before = source.slice(0, cut);
    for (const term of [
      'test("the README header carries the brand"',
      'test("README commands use the new package and binary"',
      'test("README keeps the landing content"',
      'test("README links the documentation site"',
      'read("docs/guide/configuration.md")',
      'read("docs/guide/troubleshooting.md")',
      'read("docs/guide/refinement-and-quick-tasks.md")',
      'read("docs/guide/change-flow.md")',
      'expect(read("docs/guide/change-flow.md")).toContain("loomwright events")',
      'read("docs/events.md")',
      'read("docs/guide/install.md")',
      'expect(doctorRow).toContain("replaces the script lookup")',
      'expect(workflowRow).toContain("clarifyTimeoutMinutes")',
      'read("docs/tui.md")',
      'expect(read("docs/tui.md")).toContain("Toggle the rewords mode for the selected run")',
      'read("docs/development.md")',
      'read("docs/adding-a-language-profile.md")',
      'read("docs/releasing.md")',
      'expect(development).toContain("packages/protocol")',
      'expect(profile).toContain("packages/core/src/config/schema.ts")',
      'expect(releasing).toContain("packages/cli/CHANGELOG.md")',
      "expect(pages.length).toBe(8)",
      'expect(pages).toContain("docs/guide/troubleshooting.md")',
    ])
      expect(before, term).toContain(term);
  });

  // scenario: only docs, site config and tests change
  test("only docs, site config and tests change", () => {
    const changeId = "slim-readme-into-docs";
    const base = changeBase(changeId);
    const tip = changeTip(changeId);
    const changed = git("diff", "--name-only", base, tip)
      .split("\n")
      .filter(Boolean)
      .filter(
        (file) =>
          !file.startsWith(`openspec/changes/${changeId}/`) &&
          !file.startsWith("openspec/changes/archive/") &&
          !file.startsWith("openspec/specs/"),
      )
      .filter((file) => !file.startsWith("factory-records/"))
      .sort();
    expect(changed.length).toBeGreaterThan(0);
    for (const file of changed) {
      const allowed =
        file === "README.md" ||
        file === "zensical.toml" ||
        file === "test/docs.test.ts" ||
        file === "test/rename-cleanup-docs.test.ts" ||
        file.startsWith("docs/");
      expect(allowed, file).toBe(true);
    }
    for (const untouched of [
      "docs/cli.md",
      "docs/tui.md",
      "docs/events.md",
      "docs/deprecations.md",
      "docs/runtime-adapters.md",
      "ARCHITECTURE.md",
    ]) {
      expect(changed, untouched).not.toContain(untouched);
    }
    for (const prefix of ["docs/decisions/", "packages/", "templates/", ".changeset/"]) {
      expect(
        changed.filter((file) => file.startsWith(prefix)),
        prefix,
      ).toEqual([]);
    }
    expect(
      changed.filter((file) => file === "package.json" || file.endsWith("/package.json")),
    ).toEqual([]);
  });

  // scenario: Docs describe the budget behaviour
  test("scenario: Docs describe the budget behaviour", () => {
    for (const file of [
      "docs/cli.md",
      "docs/guide/configuration.md",
      "README.md",
      "docs/events.md",
    ]) {
      const text = read(file);
      for (const term of [
        "budget.warning",
        "budget.exceeded",
        "budget.raised",
        "--max-cost",
        "--raise-budget",
        "budgets.warnAt",
        "exit code 6",
        "budget pause",
      ])
        expect(text, `${file}: ${term}`).toContain(term);
    }

    const cli = read("docs/cli.md");
    const exitRow = cli.split("\n").find((line) => line.startsWith("| 6 "));
    expect(exitRow).toBeDefined();
    expect(exitRow).toContain("budget");
    expect(cli).toContain("--max-cost <usd>");
    expect(cli).toContain("--raise-budget <tokens|cost>");
    expect(cli).toContain("loomwright resume <id> --raise-budget <tokens|cost>");
    expect(cli).toContain(".factory/reports/<id>-paused.md");
    expect(cli).toContain('"stoppedReason": "cost-cap"');

    const config = read("docs/guide/configuration.md");
    for (const term of [
      "schemaVersion` `5`",
      "tokens.mode",
      "tokens.prices",
      "tokens.budgets.warnAt",
      "contextPackMaxTokens",
      "gateOutputMaxLines",
      "8000",
      "80",
    ])
      expect(config, term).toContain(term);

    const events = read("docs/events.md");
    expect(events).toContain("display-only");
    expect(events).toContain("RunSnapshot");
    expect(events).toContain("role?");
    expect(events).toContain("previousCap");

    const tui = read("docs/tui.md");
    expect(tui).toContain("Factory.status()");
    expect(tui).toContain("never reads budget or usage files directly");
    expect(tui).toContain("budget warning");
  });

  // scenario: ADR-0067 is valid and indexed
  test("scenario: ADR-0067 is valid and indexed", () => {
    const adr = read("docs/decisions/0067-token-cost-budgets.md");
    expect(adr.startsWith("# 0067 — ")).toBe(true);
    for (const section of ["## Context", "## Decision", "## Consequences"])
      expect(adr).toContain(section);
    for (const term of [
      "tokens.mode",
      "tokens.budgets",
      "tokens.prices",
      "budget.warning",
      "budget.exceeded",
      "budget.raised",
      "--raise-budget",
      ".factory/reports/<id>-paused.md",
      "display-only",
      "exit code 6",
    ])
      expect(adr, term).toContain(term);
    expect(adr).not.toContain("Loomwright");
    const index = read("docs/decisions/README.md");
    expect(index).toContain("| [0067](0067-token-cost-budgets.md)");
    expect(index).toContain("Token and cost budgets");
  });

  // scenario: A minor changeset is present
  test("scenario: A minor changeset is present", () => {
    const changelog = read("packages/cli/CHANGELOG.md");
    const start = changelog.indexOf("## 1.10.0");
    const end = changelog.indexOf("## 1.9.0");
    expect(start).toBeGreaterThan(-1);
    const section = changelog.slice(start, end === -1 ? undefined : end);
    const minor = section.split("### Patch Changes")[0] ?? "";
    expect(minor).toContain("### Minor Changes");
    for (const term of [
      "tokens.mode",
      "tokens.budgets",
      "tokens.prices",
      "--max-cost",
      "--raise-budget",
      "exit code 6",
    ])
      expect(minor, term).toContain(term);
  });

  // scenario: ADR-0068 is indexed and names the escape hatch
  test("scenario: ADR-0068 is indexed and names the escape hatch", () => {
    const adr = read("docs/decisions/0068-finding-scoped-fix-touches.md");
    expect(adr.startsWith("# 0068 — ")).toBe(true);
    for (const section of ["## Context", "## Decision", "## Consequences"])
      expect(adr).toContain(section);
    for (const term of ["findingTouches", '["**"]', "--add-touch"])
      expect(adr, term).toContain(term);
    expect(adr).not.toContain("Loomwright");
    const index = read("docs/decisions/README.md");
    expect(index).toContain("| [0068](0068-finding-scoped-fix-touches.md)");
    expect(index).toContain("Finding-scoped fix touches");
  });

  // scenario: ADR-0068 records the finding touches field
  test("scenario: ADR-0068 records the finding touches field", () => {
    const adr = read("docs/decisions/0068-finding-scoped-fix-touches.md");
    for (const term of [
      "Finding.touches",
      "z.array(z.string()).optional()",
      "findingTouches",
      "`touches`",
    ])
      expect(adr, term).toContain(term);
    const changelog = read("packages/cli/CHANGELOG.md");
    const start = changelog.indexOf("## 1.11.0");
    const end = changelog.indexOf("## 1.10.0");
    expect(start).toBeGreaterThan(-1);
    const section = changelog.slice(start, end === -1 ? undefined : end);
    const minor = section.split("### Patch Changes")[0] ?? "";
    expect(minor).toContain("### Minor Changes");
    for (const term of ["touches", "findingTouches"]) expect(minor, term).toContain(term);
  });

  // scenario: ADR-0019 and a changeset are amended
  test("scenario: ADR-0019 and a changeset are amended", () => {
    const adr = read("docs/decisions/0019-pipeline.md");
    expect(adr).toContain("findingTouches");
    expect(adr).toContain('["**"]');
    const changelog = read("packages/cli/CHANGELOG.md");
    const start = changelog.indexOf("## 1.10.0");
    const end = changelog.indexOf("## 1.9.0");
    expect(start).toBeGreaterThan(-1);
    const section = changelog.slice(start, end === -1 ? undefined : end);
    const minor = section.split("### Patch Changes")[0] ?? "";
    expect(minor).toContain("### Minor Changes");
    expect(minor).toContain("findingTouches");
  });
});

describe("forge integration documentation", () => {
  // scenario: docs/forge.md names the operational facts
  test("docs/forge.md names the operational facts", () => {
    const forge = read("docs/forge.md");
    for (const term of [
      "forge.enabled",
      "gh-cli",
      "GITHUB_TOKEN",
      "loomwright publish",
      "loomwright forge sync",
      "loomwright land --local",
      "repoint",
      "agent push block",
      "GitLab",
    ])
      expect(forge, term).toContain(term);
  });

  // scenario: The extension point is documented
  test("The extension point is documented", () => {
    const forge = read("docs/forge.md");
    for (const method of [
      "ForgeProvider",
      "pushBranch",
      "openChange",
      "getChangeState",
      "updateDescription",
      "listMergedSince",
    ])
      expect(forge, method).toContain(method);
    expect(forge).toContain(
      "A GitLab implementation is a new provider module plus a new `forge.provider` value",
    );
  });

  // scenario: Docs guards cover the new page
  test("Docs guards cover the new page", () => {
    const index = read("docs/index.md");
    expect(index).toContain("](forge.md)");
    expect(index).toContain("By default");
    expect(index).not.toContain("Nothing is pushed.");
    const cli = read("docs/cli.md");
    for (const term of ["publish", "forge sync", "--local"]) expect(cli, term).toContain(term);
    const events = read("docs/events.md");
    expect(events).toContain("### forge");
    const architecture = read("docs/architecture.md");
    expect(architecture).toContain("](forge.md)");
    expect(architecture).toContain("packages/core/src/forge/");
    expect(architecture).toContain(".factory/forge/<id>.json");
    expect(architecture).toContain("forge.enabled");
    expect(architecture).toContain("publish");
    expect(architecture).toContain("agents still cannot push or open pull requests");
    expect(architecture).not.toContain(
      "Everything happens in local git. The factory never pushes.",
    );
  });

  // scenario: The event docs list the family
  test("The event docs list the family", () => {
    const events = read("docs/events.md");
    const family = events.split("### forge")[1]?.split("\n### ")[0] ?? "";
    for (const term of [
      "forge.published",
      "forge.pr.opened",
      "forge.pr.merged",
      "provider",
      "remote",
      "branch",
      "number",
      "url",
      "draft",
      "base",
      "commit",
      "redacted",
    ])
      expect(family, term).toContain(term);
  });

  // scenario: The ADR is indexed
  test("The ADR is indexed", () => {
    const adr = read("docs/decisions/0069-opt-in-forge-integration.md");
    expect(adr.startsWith("# 0069 — ")).toBe(true);
    for (const section of ["## Context", "## Decision", "## Consequences"])
      expect(adr).toContain(section);
    for (const term of [
      "forge.enabled",
      "gh-cli",
      "GITHUB_TOKEN",
      "ForgeProvider",
      ".factory/forge/<id>.json",
      "git push",
    ])
      expect(adr, term).toContain(term);
    expect(adr).not.toContain("Loomwright");
    expect(read("docs/decisions/README.md")).toContain(
      "| [0069](0069-opt-in-forge-integration.md)",
    );
  });

  // scenario: Land help documents the flag
  test("Land help documents the flag", () => {
    const cli = read("docs/cli.md");
    const landing = cli.split("## land")[1]?.split("\n## ")[0] ?? "";
    expect(landing).toContain("--local");
    expect(landing).toContain("forge sync");
    expect(landing).toContain("not merged");
  });

  test("the forge release is a minor changeset", () => {
    const changelog = read("packages/cli/CHANGELOG.md");
    const start = changelog.indexOf("## 1.11.0");
    const end = changelog.indexOf("## 1.10.0");
    expect(start).toBeGreaterThan(-1);
    const section = changelog.slice(start, end === -1 ? undefined : end);
    const minor = section.split("### Patch Changes")[0] ?? "";
    expect(minor).toContain("### Minor Changes");
    for (const term of ["publish", "forge sync", "land --local", "ForgeProvider"])
      expect(minor, term).toContain(term);
  });
});

describe("shell approval re-validation documentation", () => {
  // scenario: the ADR exists and is indexed
  test("ADR-0070 records shell approval re-validation and is indexed", () => {
    const adr = read("docs/decisions/0070-shell-approval-revalidation.md");
    expect(adr.startsWith("# 0070 — ")).toBe(true);
    for (const section of ["## Context", "## Decision", "## Consequences"])
      expect(adr).toContain(section);
    for (const term of ["shell.create.before", "checkShell", "graphify", "exit 126"])
      expect(adr, term).toContain(term);
    expect(adr).not.toContain("Loomwright");
    expect(read("docs/decisions/README.md")).toContain(
      "| [0070](0070-shell-approval-revalidation.md)",
    );
  });

  // scenario: the architecture and troubleshooting docs state the coexistence
  test("the architecture and troubleshooting docs state the coexistence", () => {
    const architecture = read("docs/architecture.md");
    expect(architecture).toContain("another plugin may rewrite a shell command");
    expect(architecture).toContain("the final command is validated");
    expect(read("docs/decisions/0026-hardening-and-sandbox.md")).toContain(
      "another opencode plugin may rewrite a shell command",
    );
    const troubleshooting = read("docs/guide/troubleshooting.md");
    const row =
      troubleshooting
        .split("\n")
        .find((line) =>
          line.includes("shell commands run only through a factory agent's shell tool"),
        ) ?? "";
    expect(row).toContain("shell commands run only through a factory agent's shell tool");
    expect(row).toContain("Step interrupted");
    expect(row).toContain("loomwright update");
  });

  test("the shell re-validation release is a patch changeset", () => {
    const changelog = read("packages/cli/CHANGELOG.md");
    const start = changelog.indexOf("## 1.11.0");
    const end = changelog.indexOf("## 1.10.0");
    expect(start).toBeGreaterThan(-1);
    const section = changelog.slice(start, end === -1 ? undefined : end);
    expect(section).toContain("### Patch Changes");
    const patch = section.split("### Patch Changes")[1] ?? "";
    for (const term of ["rewrite", "failing tool result", "loomwright update"])
      expect(patch, term).toContain(term);
  });

  // scenario: the rendered workspace files are untouched
  test("scenario: the rendered workspace files are untouched", () => {
    const changeId = "fix-shell-approval-mismatch";
    const changed = git("diff", "--name-only", changeBase(changeId), changeTip(changeId))
      .split("\n")
      .filter(Boolean);
    expect(changed.filter((file) => file.startsWith(".opencode/"))).toEqual([]);
    expect(changed).not.toContain("factory.lock.json");
  });
});
