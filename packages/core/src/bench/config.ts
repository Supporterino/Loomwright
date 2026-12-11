import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";
import { parseJsonc } from "../config/jsonc.ts";
import { formatZodIssues } from "../config/load.ts";
import { FactoryConfig, ROLES, type Role } from "../config/schema.ts";
import { ConfigError, PreconditionError } from "../errors.ts";

export const BENCH_CONFIG_FILE = "bench.config.jsonc";
export const BENCH_CONFIG_SCHEMA_VERSION = 1;

/** Regression thresholds: rates are absolute drops, the rest relative increases. */
export const DEFAULT_THRESHOLDS = {
  finalPassRate: 0.1,
  acceptPassRate: 0.1,
  specQualityRate: 0.1,
  firstAttemptPassRate: 0.15,
  tokens: 0.25,
  costUsd: 0.25,
  wallTimeSeconds: 0.5,
} as const;

/** USD per 1M tokens. */
export const Price = z.strictObject({ input: z.number().min(0), output: z.number().min(0) });

const Threshold = (key: keyof typeof DEFAULT_THRESHOLDS) =>
  z.number().min(0).default(DEFAULT_THRESHOLDS[key]);

export const BenchConfig = z.strictObject({
  $schema: z.string().optional(),
  schemaVersion: z.literal(BENCH_CONFIG_SCHEMA_VERSION),
  // Same schema object as factory.config.jsonc, so the model-id rules cannot drift.
  models: FactoryConfig.shape.models,
  /** Key = model id "provider/model". */
  prices: z.record(z.string(), Price).default({}),
  estimate: z
    .strictObject({
      baseTokens: z.int().min(0),
      tokensPerTask: z.int().min(0),
      roleShare: z.partialRecord(z.enum(ROLES), z.number().min(0).max(1)),
      outputRatio: z.number().min(0).max(1),
    })
    .refine(
      (e) =>
        Math.abs(Object.values(e.roleShare).reduce((sum, share) => sum + share, 0) - 1) <= 0.001,
      { message: "roleShare must sum to 1", path: ["roleShare"] },
    ),
  suites: z
    .record(z.string().regex(/^[a-z0-9][a-z0-9-]*$/), z.array(z.string().min(1)).min(1))
    .refine((s) => !Object.hasOwn(s, "ponytail"), {
      message: '"ponytail" is a reserved suite name; use `bench ponytail`',
    }),
  thresholds: z
    .strictObject({
      finalPassRate: Threshold("finalPassRate"),
      acceptPassRate: Threshold("acceptPassRate"),
      specQualityRate: Threshold("specQualityRate"),
      firstAttemptPassRate: Threshold("firstAttemptPassRate"),
      tokens: Threshold("tokens"),
      costUsd: Threshold("costUsd"),
      wallTimeSeconds: Threshold("wallTimeSeconds"),
    })
    .prefault({}),
});
export type BenchConfig = z.output<typeof BenchConfig>;

export interface LoadedBenchConfig {
  readonly dir: string;
  readonly file: string;
  readonly text: string;
  readonly config: BenchConfig;
  /** sha256 hex of `text`. */
  readonly hash: string;
}

/** True when running from `packages/core/src/bench` source; a bundle's `import.meta.dir` is elsewhere. */
export function runsFromSource(): boolean {
  return import.meta.dir.endsWith(join("packages", "core", "src", "bench"));
}

/** `packages/core/test/bench` when running from a checkout's source; undefined in a bundle. */
export function defaultBenchDir(): string | undefined {
  return runsFromSource() ? join(import.meta.dir, "..", "..", "test", "bench") : undefined;
}

export function resolveBenchDir(dir: string | undefined, cwd: string): string {
  const abs = dir === undefined ? defaultBenchDir() : resolve(cwd, dir);
  if (abs === undefined) {
    throw new PreconditionError("bench: no default bench directory outside a source checkout", [
      "pass --dir <path> or run from a Loomwright checkout",
    ]);
  }
  if (!existsSync(abs) || !statSync(abs).isDirectory()) {
    throw new PreconditionError(`bench: no bench directory at ${abs}`, [
      "pass --dir <path> or run from a Loomwright checkout",
    ]);
  }
  return abs;
}

export function parseBenchConfigText(text: string, file: string): BenchConfig {
  const { value, errors } = parseJsonc(text);
  if (errors.length > 0) {
    throw new ConfigError(`${file} is not valid JSONC`, errors);
  }
  const version =
    typeof value === "object" && value !== null && "schemaVersion" in value
      ? value.schemaVersion
      : undefined;
  if (typeof version === "number" && version !== BENCH_CONFIG_SCHEMA_VERSION) {
    throw new ConfigError(
      `${file} uses bench schemaVersion ${version}; this factory supports ${BENCH_CONFIG_SCHEMA_VERSION}`,
    );
  }
  const parsed = BenchConfig.safeParse(value);
  if (!parsed.success) {
    throw new ConfigError(`${file} is invalid`, formatZodIssues(parsed.error));
  }
  return parsed.data;
}

export function loadBenchConfig(dir: string): LoadedBenchConfig {
  const file = join(dir, BENCH_CONFIG_FILE);
  if (!existsSync(file)) {
    throw new ConfigError(`no ${BENCH_CONFIG_FILE} in ${dir}`);
  }
  const text = readFileSync(file, "utf8");
  return {
    dir,
    file,
    text,
    config: parseBenchConfigText(text, BENCH_CONFIG_FILE),
    hash: createHash("sha256").update(text).digest("hex"),
  };
}

/** Role-wide override, else the flat field; the contract reviewer falls back to the reviewer. */
export function modelForRole(config: BenchConfig, role: Role): string {
  const { models } = config;
  if (role === "contractReviewer") {
    return (
      models.roles.contractReviewer ?? models.contractReviewer ?? modelForRole(config, "reviewer")
    );
  }
  return models.roles[role] ?? models[role];
}

export function pinnedModels(config: BenchConfig): Record<string, string> {
  return Object.fromEntries(ROLES.map((role) => [role, modelForRole(config, role)]));
}
