import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FactoryConfig } from "../../../config/schema.ts";
import { exec } from "../../../exec.ts";
import { checkTool, toolBin } from "../../../tools.ts";
import type { Availability, CredentialListing, ModelListing } from "../../types.ts";
import { credentialProviders, readStoredCredentials, scopeCredentials } from "./auth.ts";
import { serverEnv } from "./env.ts";
import { opencodeRequirement } from "./features.ts";

/** Checks the installed opencode version and feature floor without starting the server. */
export async function checkOpencodeAvailability(
  root: string,
  config: FactoryConfig,
): Promise<Availability> {
  const status = await checkTool("opencode", root, opencodeRequirement(config));
  if (status.ok) return { ok: true, version: status.version };
  return {
    ok: false,
    problem: status.problem,
    fix: status.fix,
    ...(status.version === undefined ? {} : { version: status.version }),
  };
}

/** Stored credential summaries, never their keys or tokens. */
export async function listOpencodeCredentials(
  root: string,
  config: FactoryConfig,
  baseEnv: NodeJS.ProcessEnv = process.env,
): Promise<CredentialListing> {
  const exported = await readStoredCredentials(root, baseEnv);
  if (exported === undefined) {
    return {
      ok: false,
      problem: "could not read opencode's stored credentials; environment variables still work",
    };
  }
  const scoped = scopeCredentials(exported, credentialProviders(config));
  return {
    ok: true,
    credentials: scoped.map((entry) => ({
      provider: entry.integrationID,
      label: entry.label,
      active: entry.active,
    })),
  };
}

/** Lists models through a throwaway database; stored credentials never leave the probe. */
export async function listOpencodeModels(
  root: string,
  config: FactoryConfig,
  baseEnv: NodeJS.ProcessEnv = process.env,
): Promise<ModelListing> {
  const exported = await readStoredCredentials(root, baseEnv);
  const stored =
    exported === undefined ? [] : scopeCredentials(exported, credentialProviders(config));
  const tmp = mkdtempSync(join(tmpdir(), "loomwright-doctor-"));
  let warning: string | undefined;
  try {
    const env = {
      ...serverEnv(root, config, "doctor", baseEnv),
      OPENCODE_DB: join(tmp, "opencode.db"),
    };
    if (stored.length > 0) {
      const imported = await exec([toolBin("opencode"), "auth", "import", "--standalone"], {
        cwd: root,
        env,
        replaceEnv: true,
        input: JSON.stringify(stored),
        timeoutMs: 60_000,
      });
      if (imported.code !== 0)
        warning = `could not import stored credentials into the check database: ${(imported.stderr || imported.stdout).trim().split("\n")[0] ?? ""}`;
    }
    const res = await exec([toolBin("opencode"), "models", "--standalone"], {
      cwd: root,
      env,
      replaceEnv: true,
      timeoutMs: 60_000,
    });
    if (res.code !== 0) {
      return {
        ok: false,
        problem: `could not list opencode's models: ${(res.stderr || res.stdout).trim().split("\n")[0] ?? ""}`,
        ...(warning === undefined ? {} : { warning }),
      };
    }
    const models = res.stdout
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    return { ok: true, models, ...(warning === undefined ? {} : { warning }) };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
