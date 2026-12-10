import { afterAll, afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createInitialisedSingleRepoFixture,
  createInitialisedSubmoduleFixture,
  createSingleRepoFixture,
  createSubmoduleFixture,
  type Fixture,
  fixtureGit,
  initialisedTemplateDir,
} from "./fixtures/workspaces.ts";
import { cli } from "./helpers.ts";

// Set at module scope on purpose: the lazy-build scenario needs the template's `init` to run
// after this point, with the variable in place. The graphify stub appends to this log.
const logDir = mkdtempSync(join(tmpdir(), "ai-factory-initialised-log-"));
const graphLog = join(logDir, "graphify.log");
writeFileSync(graphLog, "");
const previousLog = process.env.GRAPHIFY_STUB_LOG;
process.env.GRAPHIFY_STUB_LOG = graphLog;

const fixtures: Fixture[] = [];
function track(fx: Fixture): Fixture {
  fixtures.push(fx);
  return fx;
}
afterEach(() => {
  for (const fx of fixtures.splice(0)) fx.cleanup();
});
afterAll(() => {
  if (previousLog === undefined) delete process.env.GRAPHIFY_STUB_LOG;
  else process.env.GRAPHIFY_STUB_LOG = previousLog;
  rmSync(logDir, { recursive: true, force: true });
});

const graphRuns = (): number =>
  readFileSync(graphLog, "utf8")
    .split("\n")
    .filter((line) => line.startsWith("start")).length;

// Argv that `init` accepts but no other suite passes, so a serial run (one process for every
// file) cannot have built these templates before this file.
const LAZY_ARGV = ["init", "--allow-downgrade"] as const;
const ONCE_ARGV = ["init", "--allow-downgrade", "--force"] as const;

type Kind = "single" | "submodules";
const create = (kind: Kind, argv: readonly string[]): Promise<Fixture> =>
  kind === "single"
    ? createInitialisedSingleRepoFixture(argv)
    : createInitialisedSubmoduleFixture(argv);

describe("initialised fixture variants", () => {
  // Keep first: it needs a process that has not built `LAZY_ARGV` yet.
  test("the template is built lazily, after module scope set the environment", async () => {
    expect(readFileSync(graphLog, "utf8")).toBe("");
    track(await createInitialisedSingleRepoFixture(LAZY_ARGV));
    expect(graphRuns()).toBeGreaterThan(0);
  });

  test("init runs once per shape and each call gets its own directory", async () => {
    const a = track(await createInitialisedSingleRepoFixture(ONCE_ARGV));
    const runs = graphRuns();
    const b = track(await createInitialisedSingleRepoFixture(ONCE_ARGV));
    expect(graphRuns()).toBe(runs);
    expect(a.root).not.toBe(b.root);
    const tmpl = await initialisedTemplateDir("single", ONCE_ARGV);
    expect(tmpl).toBeDefined();

    writeFileSync(join(a.root, "only-in-a.txt"), "a\n");
    expect(existsSync(join(b.root, "only-in-a.txt"))).toBe(false);
    expect(existsSync(join(tmpl ?? "", "app", "only-in-a.txt"))).toBe(false);
  });

  test("different argv gets a different template", async () => {
    const withGraph = track(await createInitialisedSingleRepoFixture(["init"]));
    const noGraph = track(await createInitialisedSingleRepoFixture(["init", "--no-graph"]));
    expect(await initialisedTemplateDir("single", ["init"])).not.toBe(
      await initialisedTemplateDir("single", ["init", "--no-graph"]),
    );
    expect(existsSync(join(withGraph.root, "graphify-out", "graph.json"))).toBe(true);
    expect(existsSync(join(noGraph.root, "graphify-out", "graph.json"))).toBe(false);
  });

  // The regression test: every file of a copy, `.git` and binaries included, is scanned.
  const copies: readonly (readonly [Kind, readonly string[]])[] = [
    ["single", ["init"]],
    ["single", ["init", "--no-graph"]],
    ["submodules", ["init"]],
  ];
  for (const [kind, argv] of copies) {
    test(`a copy contains no template path: ${kind} ${argv.join(" ")}`, async () => {
      const fx = track(await create(kind, argv));
      const tmpl = await initialisedTemplateDir(kind, argv);
      if (tmpl === undefined) throw new Error("no template was built");
      const needles = [...new Set([tmpl, realpathSync(tmpl)])].map((p) => Buffer.from(p));
      const offenders: string[] = [];
      const walk = (dir: string): void => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
          const abs = join(dir, entry.name);
          if (entry.isDirectory()) walk(abs);
          else if (entry.isFile()) {
            const buf = readFileSync(abs);
            if (needles.some((n) => buf.includes(n))) offenders.push(abs.slice(fx.base.length));
          }
        }
      };
      walk(fx.base);
      expect(offenders).toEqual([]);
    });
  }

  const norm = (text: string, fx: Fixture): string =>
    text.split(fx.base).join("<base>").split(realpathSync(fx.base)).join("<base>");
  const doctorChecks = async (fx: Fixture): Promise<string[]> => {
    const res = await cli(fx.root, "doctor", "--json");
    const report: unknown = JSON.parse(res.out);
    if (typeof report !== "object" || report === null || !("checks" in report)) return [];
    const checks = Array.isArray(report.checks) ? report.checks : [];
    return checks.map((c: unknown) =>
      typeof c === "object" && c !== null && "name" in c && "status" in c
        ? `${String(c.name)}=${String(c.status)}`
        : "?",
    );
  };

  const fresh: readonly (readonly [Kind, readonly string[], () => Promise<Fixture>])[] = [
    ["single", ["init"], createSingleRepoFixture],
    ["submodules", ["init"], createSubmoduleFixture],
  ];
  for (const [kind, argv, make] of fresh) {
    test(`a copy behaves like a fresh init: ${kind}`, async () => {
      const copy = track(await create(kind, argv));
      const reference = track(await make());
      const init = await cli(reference.root, ...argv);
      expect(init.code).toBe(0);

      const status = (fx: Fixture): Promise<string> =>
        fixtureGit(fx.root, "status", "--porcelain").then((t) => norm(t, fx));
      expect(await status(copy)).toBe(await status(reference));
      const checks = await doctorChecks(copy);
      expect(checks.length).toBeGreaterThan(0);
      expect(checks).toEqual(await doctorChecks(reference));
    });
  }
});
