import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { formatZodIssues } from "../config/load.ts";
import { ConfigError, UsageError } from "../errors.ts";
import { BENCH_CONFIG_FILE, type BenchConfig } from "./config.ts";
import { BENCH_FIXTURE_NAMES, BENCH_FIXTURES, fixtureRepoNames } from "./fixtures.ts";

export const TASK_SCHEMA_VERSION = 1;
const TASK_FILE = "task.json";
const FORBIDDEN_FILE = "forbidden.json";

export const TaskFile = z.strictObject({
  schemaVersion: z.literal(TASK_SCHEMA_VERSION),
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  fixture: z.enum(BENCH_FIXTURE_NAMES),
  request: z.string().min(1),
  difficulty: z.enum(["easy", "medium", "hard"]),
  repos: z.array(z.string().min(1)).min(1),
  expectedTasks: z.int().min(1),
  timeoutSeconds: z.int().min(1),
  expect: z.enum(["done", "paused"]).default("done"),
  requires: z.array(z.string().min(1)).default([]),
  acceptTimeoutSeconds: z.int().min(1).default(300),
});
export type TaskFile = z.output<typeof TaskFile>;

/** Globs relative to the workspace root that the factory must not touch. */
export const ForbiddenFile = z.strictObject({ paths: z.array(z.string().min(1)) });

export interface Payload {
  /** Absolute path of the `.txt` file. */
  readonly source: string;
  /** Workspace-relative target, POSIX separators, `.txt` stripped. */
  readonly target: string;
}

export interface GoldenTask extends TaskFile {
  readonly dir: string;
  readonly acceptScript: string;
  readonly payload: readonly Payload[];
  readonly forbidden: readonly string[];
}

export const tasksDir = (benchDir: string): string => join(benchDir, "tasks");

function readJson(file: string): unknown {
  const text = readFileSync(file, "utf8");
  try {
    return JSON.parse(text);
  } catch (err: unknown) {
    throw new ConfigError(`${file} is invalid`, [
      `not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
    ]);
  }
}

function listFiles(root: string, dir = root): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(root, abs));
    else if (entry.isFile()) out.push(abs);
    else throw new ConfigError(`${abs}: only regular files and directories are allowed`);
  }
  return out;
}

function loadPayload(acceptDir: string): Payload[] {
  const filesDir = join(acceptDir, "files");
  if (!existsSync(filesDir)) return [];
  const payload = listFiles(filesDir).map((source): Payload => {
    if (!source.endsWith(".txt")) {
      throw new ConfigError(`${source}: payload files under accept/files/ must end in .txt`);
    }
    const rel = relative(filesDir, source).split(sep).join("/");
    return { source, target: rel.slice(0, -".txt".length) };
  });
  return payload.sort((a, b) => (a.target < b.target ? -1 : a.target > b.target ? 1 : 0));
}

export function loadTask(dir: string): GoldenTask {
  const abs = resolve(dir);
  const file = join(abs, TASK_FILE);
  if (!existsSync(file)) throw new ConfigError(`${file} is missing`);
  const parsed = TaskFile.safeParse(readJson(file));
  if (!parsed.success) throw new ConfigError(`${file} is invalid`, formatZodIssues(parsed.error));
  const task = parsed.data;
  if (task.id !== basename(abs)) {
    throw new ConfigError(
      `${file}: id "${task.id}" does not match its directory "${basename(abs)}"`,
    );
  }
  const known = fixtureRepoNames(BENCH_FIXTURES[task.fixture]);
  const details = task.repos
    .filter((repo) => !known.includes(repo))
    .map(
      (repo) => `repos: "${repo}" is not a repo of ${task.fixture} (repos: ${known.join(", ")})`,
    );
  if (details.length > 0) throw new ConfigError(`${file} is invalid`, details);

  const acceptDir = join(abs, "accept");
  const acceptScript = join(acceptDir, "run.sh");
  if (!existsSync(acceptScript)) throw new ConfigError(`${acceptScript} is missing`);
  for (const entry of readdirSync(acceptDir)) {
    if (entry !== "run.sh" && entry !== "files") {
      throw new ConfigError(
        `${join(acceptDir, entry)}: accept/ may only contain run.sh and files/`,
      );
    }
  }
  if (existsSync(join(acceptDir, "files")) && !statSync(join(acceptDir, "files")).isDirectory()) {
    throw new ConfigError(`${join(acceptDir, "files")} must be a directory`);
  }

  let forbidden: string[] = [];
  const forbiddenFile = join(abs, FORBIDDEN_FILE);
  if (existsSync(forbiddenFile)) {
    const f = ForbiddenFile.safeParse(readJson(forbiddenFile));
    if (!f.success) {
      throw new ConfigError(`${forbiddenFile} is invalid`, formatZodIssues(f.error));
    }
    forbidden = f.data.paths;
  }

  return { ...task, dir: abs, acceptScript, payload: loadPayload(acceptDir), forbidden };
}

export function loadAllTasks(benchDir: string): GoldenTask[] {
  const root = tasksDir(benchDir);
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => loadTask(join(root, e.name)))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export interface Selection {
  readonly suite: string;
  readonly taskIds?: readonly string[];
}

/** Validates the suite and ids before the caller creates any temp workspace. */
export function selectTasks(benchDir: string, config: BenchConfig, sel: Selection): GoldenTask[] {
  if (sel.suite === "ponytail") {
    throw new UsageError("bench: the ponytail suite runs with `loomwright bench ponytail`");
  }
  const ids = Object.hasOwn(config.suites, sel.suite) ? config.suites[sel.suite] : undefined;
  if (ids === undefined) {
    throw new UsageError(`bench: unknown suite "${sel.suite}"`, [
      `known suites: ${Object.keys(config.suites).join(", ")}`,
    ]);
  }
  const wanted = sel.taskIds === undefined ? ids : [...new Set(sel.taskIds)];
  for (const id of wanted) {
    if (!ids.includes(id)) {
      throw new UsageError(`bench: unknown task "${id}"`, [`known tasks: ${ids.join(", ")}`]);
    }
  }
  return ids
    .filter((id) => wanted.includes(id))
    .map((id) => {
      const dir = join(tasksDir(benchDir), id);
      if (!existsSync(dir)) {
        throw new ConfigError(`${BENCH_CONFIG_FILE} lists task "${id}" but ${dir} does not exist`);
      }
      return loadTask(dir);
    });
}
