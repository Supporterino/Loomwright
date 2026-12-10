import type { ScriptedTask } from "../factory-script.ts";

/** Fixtures for the cross-repo artifact tests: `backend` provides, `frontend` consumes. */

export const ARTIFACT = "backend-tgz";
/** What the build writes in the provider and the sync copies into `frontend/vendor/`. */
export const TARBALL = "vendor/pkg.tgz";

const PASS = { format: "true", lint: "true", types: "true", test: "true", testAffected: "true" };

export interface CrossRepoOptions {
  /** The build fails with exit code 3 while this file does not exist. */
  readonly flag: string;
  /** Pin the OpenAPI contract into `frontend` at this path, instead of an artifact. */
  readonly pin?: string;
}

/** Edits `factory.config.jsonc`: gate overrides plus an artifact (or a contract pin). */
export function crossRepoConfig(options: CrossRepoOptions): (text: string) => string {
  return (text) => {
    let out = text.replace(
      '"overrides": {}',
      `"overrides": ${JSON.stringify({ backend: PASS, frontend: PASS })}`,
    );
    if (options.pin !== undefined) {
      const contract = '"consumers":["frontend"]}';
      const pinned = `"consumers":["frontend"],"pin":{"frontend":{"to":${JSON.stringify(options.pin)}}}}`;
      out = out.replace(
        `"path":"api/openapi.yaml",${contract}`,
        `"path":"api/openapi.yaml",${pinned}`,
      );
      return out;
    }
    const artifact = {
      name: ARTIFACT,
      provider: "backend",
      build: `test -f '${options.flag}' || exit 3; mkdir -p dist && git rev-parse --short HEAD > dist/pkg.tgz`,
      output: "dist/*.tgz",
      consumers: [{ repo: "frontend", to: "vendor/", after: "true" }],
    };
    return out.replace(
      '"parallel":',
      `"crossRepoArtifacts": ${JSON.stringify([artifact])},\n  "parallel":`,
    );
  };
}

/** Provider task 1.1, then consumer tasks 2.1 (needs 1.1) and 2.2 (needs 2.1). */
export const ARTIFACT_TASKS: ScriptedTask[] = [
  {
    id: "1.1",
    title: "Add the pack source",
    repo: "backend",
    deps: [],
    touches: ["internal/**"],
    file: "internal/pack.go",
    content: "package internal\n",
  },
  {
    id: "2.1",
    title: "Use the pack in the UI",
    repo: "frontend",
    deps: ["1.1"],
    touches: ["src/components/**"],
    file: "src/components/A.tsx",
    content: "export const A = () => null;\n",
  },
  {
    id: "2.2",
    title: "Show the pack version",
    repo: "frontend",
    deps: ["2.1"],
    touches: ["src/components/**"],
    file: "src/components/B.tsx",
    content: "export const B = () => null;\n",
  },
];
