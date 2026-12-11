import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FactoryConfig } from "../config/schema.ts";
import { exec } from "../exec.ts";
import { SIGNING_KEYS } from "../git/signing.ts";
import { readFactoryEnv } from "../legacy-names.ts";

export interface SigningCheck {
  status: "ok" | "warn" | "fail";
  detail: string;
  fix?: string;
}

const FIX =
  'unlock the signer (e.g. gpg-agent / ssh-agent), or set "commits": { "sign": false } in factory.config.jsonc';

/** Keys copied into the temporary repository so it signs the way the workspace would. */
const COPIED_KEYS = [
  ...SIGNING_KEYS,
  "user.signingkey",
  "gpg.ssh.allowedSignersFile",
  // Without user.signingkey gpg picks the key by committer identity; the "doctor" identity
  // below is only a fallback when the workspace has none.
  "user.name",
  "user.email",
];

async function configValue(root: string, key: string): Promise<string | undefined> {
  const res = await exec(["git", "-C", root, "config", "--get", key], {
    cwd: root,
    timeoutMs: 10_000,
  });
  const value = res.stdout.trim();
  return res.code === 0 && value !== "" ? value : undefined;
}

const DEFAULT_SIGN_TIMEOUT_MS = 15_000;

/** `LOOMWRIGHT_DOCTOR_SIGN_TIMEOUT_MS` (or deprecated `AI_FACTORY_` name); default 15 s. */
export function doctorSignTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  const value = Number(readFactoryEnv(env, "DOCTOR_SIGN_TIMEOUT_MS"));
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_SIGN_TIMEOUT_MS;
}

/** Makes a signed commit in a temporary repository; a hanging signer fails fast with a fix. */
export async function checkCommitSigning(
  root: string,
  config: FactoryConfig,
  timeoutMs = doctorSignTimeoutMs(),
): Promise<SigningCheck> {
  if (config.commits.sign === false)
    return {
      status: "ok",
      detail: "skipped: commits.sign is false (the factory commits unsigned)",
    };
  const enabled = await exec(
    ["git", "-C", root, "config", "--type=bool", "--get", "commit.gpgsign"],
    { cwd: root, timeoutMs: 10_000 },
  );
  if (enabled.stdout.trim() !== "true")
    return { status: "ok", detail: "skipped: commit.gpgsign is not enabled" };

  const overrides: string[] = [];
  const values = new Map<string, string>();
  for (const key of COPIED_KEYS) {
    const value = await configValue(root, key);
    if (value === undefined) continue;
    values.set(key, value);
    if (key !== "commit.gpgsign") overrides.push("-c", `${key}=${value}`);
  }
  const format = values.get("gpg.format");
  const program =
    (format === "ssh" ? values.get("gpg.ssh.program") : undefined) ??
    values.get("gpg.program") ??
    (format !== undefined ? `gpg.format=${format}` : "gpg");

  const tmp = mkdtempSync(join(tmpdir(), "loomwright-sign-"));
  try {
    const init = await exec(["git", "init", "-q"], { cwd: tmp, timeoutMs: 10_000 });
    if (init.code !== 0)
      return { status: "fail", detail: `git init failed: ${init.stderr.trim().slice(-200)}` };
    const res = await exec(
      [
        "git",
        "-c",
        "user.name=doctor",
        "-c",
        "user.email=doctor@localhost",
        "-c",
        "commit.gpgsign=true",
        ...overrides,
        "commit",
        "-q",
        "--allow-empty",
        "-S",
        "-m",
        "loomwright doctor signing check",
      ],
      { cwd: tmp, timeoutMs },
    );
    if (res.timedOut)
      return {
        status: "fail",
        detail: `commit signing timed out after ${Math.round(timeoutMs / 1000)}s (gpg.program=${values.get("gpg.program") ?? program})`,
        fix: FIX,
      };
    if (res.code !== 0)
      return {
        status: "fail",
        detail: `signed test commit failed (${program}): ${res.stderr.trim().slice(-300)}`,
        fix: FIX,
      };
    return { status: "ok", detail: `signed test commit with ${program}` };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
