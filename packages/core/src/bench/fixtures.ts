import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { GateType } from "../config/schema.ts";
import { exec, gitOk } from "../exec.ts";
import { agentProcessEnv } from "../runtime/credentials.ts";

/**
 * Fixtures for `loomwright bench`: file maps plus a builder that materialises one into a
 * temp dir as real git repos. The file contents are copied from `test/fixtures/workspaces.ts`
 * (`SINGLE_TS_FILES`, `BACKEND_FILES`, `FRONTEND_FILES`, `DEPLOY_FILES`); runtime code cannot
 * import `test/`, so keep the two in step by hand where they should match.
 */

export type Files = Readonly<Record<string, string>>;
/** Gate commands per repo; "skip" opts a gate out. */
export type GateOverrides = Partial<Record<GateType, string>>;

export const BENCH_FIXTURE_NAMES = ["single-ts", "ai-submodules"] as const;
export type BenchFixtureName = (typeof BENCH_FIXTURE_NAMES)[number];

export interface BenchRepo {
  /** The repo name `init` detects ("app", "backend", ...). */
  readonly name: string;
  /** "." for a single repo, "repos/<name>" for a submodule. */
  readonly path: string;
  readonly files: Files;
  readonly gates: GateOverrides;
  /** Run in the seed repo before its first commit when building with `install: true`. */
  readonly install?: string;
}

export interface BenchFixture {
  readonly name: string;
  readonly layout: "single" | "submodules";
  /** AI-repo files (submodules layout only). */
  readonly rootFiles?: Files;
  readonly repos: readonly BenchRepo[];
}

const SINGLE_TS_FILES: Files = {
  "package.json": JSON.stringify(
    {
      name: "app",
      private: true,
      scripts: { lint: "biome check .", typecheck: "tsc --noEmit", test: "bun test" },
      devDependencies: { typescript: "5.9.3" },
    },
    null,
    2,
  ),
  "tsconfig.json": JSON.stringify({ compilerOptions: { strict: true, noEmit: true } }, null, 2),
  "src/sum.ts": "export function sum(a: number, b: number): number {\n  return a + b;\n}\n",
  "src/sum.test.ts":
    'import { expect, test } from "bun:test";\nimport { sum } from "./sum";\n\ntest("sum", () => expect(sum(1, 2)).toBe(3));\n',
  "src/index.ts": 'export { pageOf } from "./page";\nexport { sum } from "./sum";\n',
  "bunfig.toml": "[test]\n",
  // The pager is buggy on purpose (golden task `ts-paginate-fix`); the test passes before and after the fix.
  "src/page.ts":
    "export function pageOf<T>(items: readonly T[], page: number, size: number): T[] {\n  const start = page * size;\n  return items.slice(start, start + size);\n}\n",
  "src/page.test.ts":
    'import { expect, test } from "bun:test";\nimport { pageOf } from "./page";\n\ntest("a page holds at most size items", () => expect(pageOf([1, 2, 3, 4, 5], 1, 2).length).toBeLessThanOrEqual(2));\n',
};

const OPENAPI = `openapi: 3.0.3
info:
  title: Backend API
  version: 1.0.0
paths:
  /health:
    get:
      operationId: getHealth
      responses:
        "200":
          description: OK
          content:
            application/json:
              schema:
                type: object
                required: [status]
                properties:
                  status:
                    type: string
`;

const BACKEND_FILES: Files = {
  "go.mod": "module example.com/backend\n\ngo 1.23\n",
  "main.go":
    'package main\n\nimport "net/http"\n\nfunc main() {\n\thttp.HandleFunc("/health", health)\n\t_ = http.ListenAndServe(":8080", nil)\n}\n',
  "health.go":
    'package main\n\nimport "net/http"\n\nfunc health(w http.ResponseWriter, _ *http.Request) {\n\tw.Header().Set("Content-Type", "application/json")\n\t_, _ = w.Write([]byte(`{"status":"ok"}`))\n}\n',
  "health_test.go":
    'package main\n\nimport (\n\t"net/http"\n\t"net/http/httptest"\n\t"strings"\n\t"testing"\n)\n\nfunc TestHealthGet(t *testing.T) {\n\trec := httptest.NewRecorder()\n\thealth(rec, httptest.NewRequest(http.MethodGet, "/health", nil))\n\tif rec.Code != http.StatusOK {\n\t\tt.Fatalf("status %d", rec.Code)\n\t}\n\tif !strings.Contains(rec.Body.String(), `"status":"ok"`) {\n\t\tt.Fatalf("body %q", rec.Body.String())\n\t}\n}\n',
  "api/openapi.yaml": OPENAPI,
  // Test data must not be proposed as a contract.
  "testdata/legacy-openapi.yaml": "openapi: 3.0.0\ninfo: {title: old, version: '0'}\npaths: {}\n",
};

const FRONTEND_FILES: Files = {
  "package.json": JSON.stringify(
    {
      name: "frontend",
      private: true,
      scripts: {
        "gen:api": "openapi-typescript ../backend/api/openapi.yaml -o src/api.d.ts",
        typecheck: "tsc --noEmit",
        test: "bun test",
      },
      dependencies: { react: "19.2.0", "react-dom": "19.2.0" },
      // openapi-typescript 7.13.0 is a published 7.x release (npm registry).
      devDependencies: { "openapi-typescript": "7.13.0", typescript: "5.9.3" },
    },
    null,
    2,
  ),
  "tsconfig.json": JSON.stringify({ compilerOptions: { strict: true, jsx: "react-jsx" } }, null, 2),
  ".gitignore": "node_modules/\n",
  "src/App.tsx": "export function App() {\n  return <h1>Hello</h1>;\n}\n",
  "src/App.test.tsx":
    'import { expect, test } from "bun:test";\nimport { renderToStaticMarkup } from "react-dom/server";\nimport { App } from "./App";\n\ntest("App renders the greeting", () => {\n  expect(renderToStaticMarkup(<App />)).toContain("Hello");\n});\n',
};

const DEPLOY_FILES: Files = {
  "charts/app/Chart.yaml": "apiVersion: v2\nname: app\nversion: 0.1.0\n",
  "charts/app/values.yaml":
    "image:\n  repository: registry.example.com/backend\n  tag: latest\nreplicas: 1\n",
  "charts/app/values.schema.json": JSON.stringify(
    {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      required: ["image", "replicas"],
      properties: {
        image: {
          type: "object",
          properties: { repository: { type: "string" }, tag: { type: "string" } },
        },
        replicas: { type: "integer", minimum: 1 },
      },
    },
    null,
    2,
  ),
  "charts/app/templates/deployment.yaml":
    "apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: {{ .Release.Name }}\nspec:\n  replicas: {{ .Values.replicas }}\n",
};

export const BENCH_FIXTURES: Readonly<Record<BenchFixtureName, BenchFixture>> = {
  "single-ts": {
    name: "single-ts",
    layout: "single",
    repos: [
      {
        name: "app",
        path: ".",
        files: SINGLE_TS_FILES,
        gates: {
          format: "skip",
          lint: "skip",
          types: "skip",
          test: "bun test",
          testAffected: "bun test",
        },
      },
    ],
  },
  "ai-submodules": {
    name: "ai-submodules",
    layout: "submodules",
    rootFiles: { "README.md": "# AI repo\n" },
    repos: [
      {
        name: "backend",
        path: "repos/backend",
        files: BACKEND_FILES,
        gates: {
          format: "skip",
          lint: "skip",
          types: "go vet ./...",
          test: "go test ./...",
          testAffected: "go test ./...",
        },
      },
      {
        name: "frontend",
        path: "repos/frontend",
        files: FRONTEND_FILES,
        install: "bun install",
        gates: {
          format: "skip",
          lint: "skip",
          types: "skip",
          test: "bun test",
          testAffected: "bun test",
        },
      },
      {
        name: "deploy",
        path: "repos/deploy",
        files: DEPLOY_FILES,
        gates: {
          format: "skip",
          types: "skip",
          lint: "helm lint charts/app",
          test: "helm template charts/app",
          testAffected: "helm template charts/app",
        },
      },
    ],
  },
};

export function fixtureRepoNames(fixture: BenchFixture): string[] {
  return fixture.repos.map((repo) => repo.name);
}

/** Repo name → gate overrides. */
export function gateOverrides(fixture: BenchFixture): Record<string, GateOverrides> {
  return Object.fromEntries(fixture.repos.map((repo) => [repo.name, repo.gates]));
}

export interface BuiltWorkspace {
  readonly base: string;
  readonly root: string;
  cleanup(): void;
}

export interface BuildOptions {
  /** Parent for the new temp dir; default os.tmpdir(). */
  readonly tmpRoot?: string;
  /** Prefix of the temp dir name; default "loomwright-bench-". */
  readonly prefix?: string;
  /** Run each repo's `install` and commit the lockfile it writes; default false (needs network). */
  readonly install?: boolean;
}

// Throwaway repos must not depend on the user's global git config.
const IDENTITY = {
  GIT_AUTHOR_NAME: "Loomwright Bench",
  GIT_AUTHOR_EMAIL: "bench@loomwright.invalid",
  GIT_COMMITTER_NAME: "Loomwright Bench",
  GIT_COMMITTER_EMAIL: "bench@loomwright.invalid",
};
const LOCAL_CONFIG: readonly (readonly [string, string])[] = [
  ["user.name", "Loomwright Bench"],
  ["user.email", "bench@loomwright.invalid"],
  ["commit.gpgsign", "false"],
  ["protocol.file.allow", "always"],
];
const INSTALL_TIMEOUT_MS = 300_000;

function writeFiles(dir: string, files: Files): void {
  for (const [rel, content] of Object.entries(files)) {
    const file = join(dir, rel);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
}

async function configureRepo(dir: string): Promise<void> {
  for (const [key, value] of LOCAL_CONFIG) {
    await gitOk(["config", key, value], { cwd: dir });
  }
}

async function commitAll(dir: string, message: string): Promise<void> {
  await gitOk(["add", "-A"], { cwd: dir, env: IDENTITY });
  await gitOk(["commit", "-q", "-m", message], { cwd: dir, env: IDENTITY });
}

async function seedRepo(
  dir: string,
  files: Files,
  message: string,
  install?: string,
): Promise<void> {
  writeFiles(dir, files);
  await gitOk(["init", "-q", "-b", "main"], { cwd: dir });
  await configureRepo(dir);
  if (install !== undefined) {
    const res = await exec(["sh", "-c", install], {
      cwd: dir,
      timeoutMs: INSTALL_TIMEOUT_MS,
      env: agentProcessEnv(),
      replaceEnv: true,
    });
    if (res.code !== 0) {
      throw new Error(`bench install "${install}" failed in ${dir}: ${res.stderr.slice(-500)}`);
    }
  }
  await commitAll(dir, message);
}

async function buildSubmodules(
  fixture: BenchFixture,
  base: string,
  install: boolean,
): Promise<string> {
  const remotes = new Map<string, string>();
  for (const repo of fixture.repos) {
    const seed = join(base, "seed", repo.name);
    mkdirSync(seed, { recursive: true });
    await seedRepo(seed, repo.files, "chore: bench fixture", install ? repo.install : undefined);
    const bare = join(base, "remotes", `${repo.name}.git`);
    mkdirSync(dirname(bare), { recursive: true });
    await gitOk(["clone", "-q", "--bare", seed, bare], { cwd: base });
    remotes.set(repo.name, bare);
  }
  rmSync(join(base, "seed"), { recursive: true, force: true });

  const root = join(base, "ai");
  mkdirSync(root, { recursive: true });
  await seedRepo(root, fixture.rootFiles ?? {}, "chore: bench fixture");
  for (const repo of fixture.repos) {
    await gitOk(
      [
        "-c",
        "protocol.file.allow=always",
        "submodule",
        "add",
        "-q",
        remotes.get(repo.name) ?? "",
        repo.path,
      ],
      { cwd: root, env: IDENTITY },
    );
    await configureRepo(join(root, repo.path));
  }
  await commitAll(root, "chore: add submodules");
  return root;
}

/** Materialises a fixture into a fresh temp dir as real git repos. */
export async function buildFixture(
  fixture: BenchFixture,
  opts: BuildOptions = {},
): Promise<BuiltWorkspace> {
  const base = mkdtempSync(join(opts.tmpRoot ?? tmpdir(), opts.prefix ?? "loomwright-bench-"));
  const install = opts.install ?? false;
  try {
    let root: string;
    if (fixture.layout === "single") {
      const repo = fixture.repos[0];
      if (repo === undefined) throw new Error(`bench fixture ${fixture.name} has no repo`);
      // `init` names a single repo after its directory, so the root dir is the repo name.
      root = join(base, repo.name);
      mkdirSync(root, { recursive: true });
      await seedRepo(root, repo.files, "chore: bench fixture", install ? repo.install : undefined);
    } else {
      root = await buildSubmodules(fixture, base, install);
    }
    return { base, root, cleanup: () => rmSync(base, { recursive: true, force: true }) };
  } catch (err: unknown) {
    rmSync(base, { recursive: true, force: true });
    throw err;
  }
}
