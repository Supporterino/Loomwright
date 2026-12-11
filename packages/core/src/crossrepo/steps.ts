import type { FactoryConfig } from "../config/schema.ts";
import { contractKey } from "../contracts/gate.ts";
import { opencodeGlobRegExp } from "../tasks/glob.ts";

/**
 * One cross-repo sync: an artifact built in the provider, or a contract pin (an artifact with
 * no build step whose output is the contract `path`), copied into its consumers.
 */
export interface SyncStep {
  /** Artifact name, or `pin:<contractKey>:<consumer>`; keys `RunState.artifacts`. */
  readonly key: string;
  readonly name: string;
  readonly kind: "artifact" | "pin";
  readonly provider: string;
  readonly build?: string;
  /** A glob relative to the provider checkout (artifact), or the contract path (pin). */
  readonly output: string;
  /** `to` is a directory for an artifact and a file path for a pin. */
  readonly consumers: readonly { repo: string; to: string; after?: string | undefined }[];
  /** Provider paths whose change triggers the step. */
  readonly when: readonly string[];
}

export function artifactSteps(config: FactoryConfig): SyncStep[] {
  const steps: SyncStep[] = config.crossRepoArtifacts.map((a) => ({
    key: a.name,
    name: a.name,
    kind: "artifact",
    provider: a.provider,
    build: a.build,
    output: a.output,
    consumers: a.consumers,
    when: a.when.changed,
  }));
  for (const contract of config.contracts) {
    for (const [repo, pin] of Object.entries(contract.pin ?? {})) {
      steps.push({
        key: `pin:${contractKey(contract)}:${repo}`,
        name: `pin ${contract.provider}:${contract.path}`,
        kind: "pin",
        provider: contract.provider,
        output: contract.path,
        consumers: [{ repo, to: pin.to }],
        when: [contract.path],
      });
    }
  }
  return steps;
}

/** Steps of `providerRepo` that a change to `changedPaths` (provider-relative) triggers. */
export function triggeredSteps(
  steps: readonly SyncStep[],
  providerRepo: string,
  changedPaths: readonly string[],
): SyncStep[] {
  return steps.filter(
    (s) =>
      s.provider === providerRepo &&
      s.when.some((glob) => {
        const re = opencodeGlobRegExp(glob);
        return changedPaths.some((p) => re.test(p));
      }),
  );
}
