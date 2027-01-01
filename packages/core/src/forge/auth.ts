import { PreconditionError } from "../errors.ts";
import { exec } from "../exec.ts";
import { readFactoryEnv } from "../legacy-names.ts";

/** How the GitHub client obtains its token. */
export type ForgeAuthMode = "gh-cli" | "env";

const ghTokens = new Map<string, string>();

/** Clears cached `gh auth token` results (tests point the binary at a stub). */
export function resetForgeAuthCache(): void {
  ghTokens.clear();
}

function tokenFromEnv(env: Readonly<Record<string, string | undefined>>): string {
  const token = env.GITHUB_TOKEN;
  if (token === undefined || token === "") {
    throw new PreconditionError('GITHUB_TOKEN is not set (forge.auth is "env")', [
      'export GITHUB_TOKEN, or set "forge.auth" to "gh-cli"',
    ]);
  }
  return token;
}

function childEnv(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) out[key] = value;
  }
  return out;
}

async function tokenFromGh(env: Readonly<Record<string, string | undefined>>): Promise<string> {
  const bin = readFactoryEnv(env, "GH_BIN") ?? "gh";
  const cached = ghTokens.get(bin);
  if (cached !== undefined) return cached;
  const result = await exec([bin, "auth", "token"], {
    cwd: process.cwd(),
    env: childEnv(env),
    timeoutMs: 15_000,
  });
  const token = result.stdout.trim();
  if (result.code !== 0 || token === "") {
    throw new PreconditionError('forge auth "gh-cli" could not read a token from `gh auth token`', [
      'run `gh auth login`, or set "forge.auth" to "env" and export GITHUB_TOKEN',
    ]);
  }
  ghTokens.set(bin, token);
  return token;
}

/**
 * Resolves the forge token for `mode`. `gh-cli` runs `gh auth token` once per process;
 * `env` reads `GITHUB_TOKEN`. The token is never included in an error message.
 */
export async function resolveToken(
  mode: ForgeAuthMode,
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<string> {
  switch (mode) {
    case "env":
      return tokenFromEnv(env);
    case "gh-cli":
      return await tokenFromGh(env);
    default: {
      const unhandled: never = mode;
      throw new PreconditionError(`unknown forge auth mode: ${String(unhandled)}`);
    }
  }
}
