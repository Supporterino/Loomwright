/**
 * Commit signing control (`commits.sign`). Kept free of imports from `exec.ts` (which uses
 * it) to avoid a cycle. The mode is process-global: the pipeline and `land` set it from the
 * config before they run any git command.
 */

import { readFactoryEnv } from "../legacy-names.ts";

let mode: "inherit" | false = "inherit";

export function setCommitSigning(m: "inherit" | false): void {
  mode = m;
}

/** `-c` overrides placed before the git subcommand; empty when the repo's signing is kept. */
export function signingArgs(): string[] {
  return mode === false ? ["-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false"] : [];
}

const DEFAULT_COMMIT_TIMEOUT_MS = 120_000;

/** Tests shorten it: LOOMWRIGHT_COMMIT_TIMEOUT_MS (or deprecated AI_FACTORY_COMMIT_TIMEOUT_MS). Default 120 s (the exec default). */
export function commitTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  const value = Number(readFactoryEnv(env, "COMMIT_TIMEOUT_MS"));
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_COMMIT_TIMEOUT_MS;
}

/** The git settings a hanging signer is diagnosed by. */
export const SIGNING_KEYS = [
  "commit.gpgsign",
  "gpg.format",
  "gpg.program",
  "gpg.ssh.program",
] as const;
