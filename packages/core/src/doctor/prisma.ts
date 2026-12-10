import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import type { FactoryConfig } from "../config/schema.ts";
import { opencodeGlobRegExp } from "../tasks/glob.ts";

export interface PrismaWarning {
  repo: string;
  gate: string;
  detail: string;
  fix: string;
}

const TYPED_SQL = /previewFeatures\s*=\s*\[[^\]]*["']typedSql["']/;
const PLAIN_GENERATE = /\bprisma\s+generate\b/;
const WITH_SQL = /--sql\b/;
const DEFAULT_CLIENT_OUTPUT = "node_modules/.prisma/client";

interface Schema {
  /** Repo-relative POSIX dir of the schema file. */
  dir: string;
  text: string;
}

function readSchemas(repoDir: string): Schema[] {
  const files: { dir: string; file: string }[] = [
    { dir: "prisma", file: "prisma/schema.prisma" },
    { dir: ".", file: "schema.prisma" },
  ];
  const multi = join(repoDir, "prisma", "schema");
  if (existsSync(multi)) {
    for (const name of readdirSync(multi).sort())
      if (name.endsWith(".prisma"))
        files.push({ dir: "prisma/schema", file: `prisma/schema/${name}` });
  }
  const out: Schema[] = [];
  for (const { dir, file } of files) {
    const abs = join(repoDir, file);
    if (existsSync(abs)) out.push({ dir, text: readFileSync(abs, "utf8") });
  }
  return out;
}

/** Repo-relative client output dir; `undefined` when it cannot be resolved inside the repo. */
function clientOutput(schemas: readonly Schema[]): string | undefined {
  for (const { dir, text } of schemas) {
    const block = /generator\s+client\s*\{([^}]*)\}/.exec(text)?.[1];
    if (block === undefined) continue;
    const output = /\boutput\s*=\s*["']([^"']+)["']/.exec(block)?.[1];
    if (output === undefined) {
      if (/\boutput\s*=/.test(block)) return undefined; // e.g. env("…")
      return DEFAULT_CLIENT_OUTPUT;
    }
    const resolved = posix.normalize(posix.join(dir, output));
    return resolved.startsWith("..") || posix.isAbsolute(resolved) ? undefined : resolved;
  }
  return DEFAULT_CLIENT_OUTPUT;
}

function coversSql(globs: readonly string[], cwd: string, output: string | undefined): boolean {
  const repoGlobs = globs.map((g) => (cwd === "." ? g : posix.join(cwd, g)));
  if (output === undefined)
    return repoGlobs.some((g) => g.endsWith("/**") && g.includes("generated"));
  const sqlDir = `${output}/sql`;
  const probe = `${sqlDir}/index.ts`;
  return repoGlobs.some((g) => {
    if (opencodeGlobRegExp(g).test(probe)) return true;
    const dir = g.replace(/\/+$/, "");
    return !/[*?]/.test(dir) && (sqlDir === dir || sqlDir.startsWith(`${dir}/`));
  });
}

/** Gates and generated contracts that run a plain `prisma generate` over a TypedSQL schema. */
export function prismaTypedSqlWarnings(root: string, config: FactoryConfig): PrismaWarning[] {
  const warnings: PrismaWarning[] = [];
  for (const repo of config.repos) {
    if (repo.role !== "code") continue;
    const schemas = readSchemas(join(root, repo.path));
    if (!schemas.some((s) => TYPED_SQL.test(s.text))) continue;
    const output = clientOutput(schemas);
    const plain = (...cmds: (string | undefined)[]): boolean =>
      cmds.some((c) => c !== undefined && PLAIN_GENERATE.test(c) && !WITH_SQL.test(c));
    const candidates: { name: string; cwd: string; outputs: readonly string[] }[] = [];
    for (const g of config.gates.extra) {
      if (g.repos !== undefined && !g.repos.includes(repo.name)) continue;
      if (plain(g.command, g.setup))
        candidates.push({ name: g.name, cwd: g.cwd, outputs: g.outputs });
    }
    for (const k of config.contracts) {
      if (k.provider !== repo.name || !plain(k.command)) continue;
      candidates.push({ name: `contract ${k.path}`, cwd: ".", outputs: k.outputs ?? [k.path] });
    }
    for (const cand of candidates) {
      if (!coversSql(cand.outputs, cand.cwd, output)) continue;
      warnings.push({
        repo: repo.name,
        gate: cand.name,
        detail: `gate ${cand.name} runs \`prisma generate\` without --sql while schema.prisma enables typedSql; a plain generate deletes the generated sql/** output, so the gate always reports drift`,
        fix: "run the gate through a database-backed script (prisma generate --sql against a test database), or exclude sql/** from the gate's outputs",
      });
    }
  }
  return warnings;
}
