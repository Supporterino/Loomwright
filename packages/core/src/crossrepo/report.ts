import type { Pipeline } from "../pipeline/context.ts";
import type { ConsumerSync, StepResult } from "./sync.ts";
import { applyMoved, applySync } from "./sync.ts";

export interface StepReport {
  /** Set when the step failed: the reason, as shown to the operator. */
  readonly failure?: string;
  /** Consumers whose change branch moved. */
  readonly changed: readonly ConsumerSync[];
}

const consumerPayload = (consumers: readonly ConsumerSync[]) =>
  consumers.map(({ repo, changed, commit, paths }) => ({
    repo,
    changed,
    ...(commit === undefined ? {} : { commit }),
    paths,
  }));

/**
 * Records a sync result in the run and emits its artifact events; the one place that shapes
 * them, so the merge-time sync and the drift check cannot diverge. With `drift`, the sync
 * re-ran a settled step: an unchanged result is ignored and every changed consumer also gets
 * an `artifact.drift` event. Callers print their own progress from the returned report.
 */
export async function reportStepResult(
  p: Pipeline,
  id: string,
  result: Exclude<StepResult, { status: "skipped" }>,
  opts: { readonly drift?: boolean } = {},
): Promise<StepReport> {
  const drift = opts.drift === true;
  const emitDrift = (consumers: readonly ConsumerSync[]): ConsumerSync[] => {
    const changed = consumers.filter((c) => c.changed);
    if (drift) {
      for (const c of changed) {
        p.emit("artifact.drift", { name: result.name, repo: c.repo, paths: c.paths });
      }
    }
    return changed;
  };

  if (result.status === "failed") {
    const moved = result.moved ?? [];
    let changed: ConsumerSync[] = [];
    if (moved.length > 0) {
      await p.update(id, (d) => {
        applyMoved(d, result.key, moved);
      });
      changed = emitDrift(moved);
      p.emit("artifact.synced", {
        name: result.name,
        provider: result.provider,
        providerHead: "",
        changed: true,
        consumers: consumerPayload(moved),
      });
    }
    // No command, or one that exited 0 (e.g. an output glob matched nothing): the output says why.
    const cause =
      result.command === "" || result.exitCode === 0
        ? result.output.split("\n", 1)[0]?.trim()
        : undefined;
    const detail =
      cause ||
      (result.command === ""
        ? "no details"
        : `\`${result.command}\` exited with ${result.exitCode ?? "no exit code"}`);
    const reason = `artifact ${result.name} failed: ${detail}`;
    p.emit("artifact.failed", {
      name: result.name,
      provider: result.provider,
      command: result.command,
      exitCode: result.exitCode,
      reason: result.output === "" ? reason : `${reason}\n${result.output}`,
    });
    return { failure: reason, changed };
  }

  if (drift && !result.changed) return { changed: [] };
  await p.update(id, (d) => {
    applySync(d, result);
  });
  const changed = emitDrift(result.consumers);
  p.emit("artifact.synced", {
    name: result.name,
    provider: result.provider,
    providerHead: result.providerHead,
    changed: result.changed,
    consumers: consumerPayload(result.consumers),
  });
  return { changed };
}
