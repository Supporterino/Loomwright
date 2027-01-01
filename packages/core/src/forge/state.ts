import { relative } from "node:path";
import { z } from "zod";
import { CorruptStateError, factoryDir, readState, writeJsonAtomic } from "../state/files.ts";

/** `.factory/forge/<id>.json`: the stored PR record of one change, versioned and strict. */
export const FORGE_STATE_VERSION = 1;

export const ForgeRepoState = z.strictObject({
  remote: z.string(),
  branch: z.string(),
  base: z.string(),
  number: z.int().min(1),
  url: z.string(),
  state: z.enum(["open", "merged", "closed"]),
  draft: z.boolean(),
});
export type ForgeRepoState = z.infer<typeof ForgeRepoState>;

export const ForgeState = z.strictObject({
  version: z.literal(FORGE_STATE_VERSION),
  change: z.string(),
  provider: z.string(),
  repos: z.record(z.string(), ForgeRepoState),
});
export type ForgeState = z.infer<typeof ForgeState>;

/** The state file path of change `id`. */
export const forgeStateFile = (root: string, id: string): string =>
  factoryDir(root, "forge", `${id}.json`);

const FIX =
  "fix or delete .factory/forge/<id>.json; it holds only the change, provider and per-repo PR fields";

const VersionHeader = z.object({ version: z.unknown() });

export function loadForgeState(root: string, id: string): ForgeState | undefined {
  const file = forgeStateFile(root, id);
  const header = readState(root, file, VersionHeader, FIX);
  if (header === undefined) return undefined;
  if (header.version !== FORGE_STATE_VERSION) {
    throw new CorruptStateError(
      relative(root, file),
      `unsupported version ${String(header.version)} (this Loomwright reads version ${FORGE_STATE_VERSION})`,
      `upgrade Loomwright to read this file, or delete ${relative(root, file)} to forget the forge state`,
    );
  }
  return readState(root, file, ForgeState, FIX);
}

export function saveForgeState(root: string, state: ForgeState): void {
  const file = forgeStateFile(root, state.change);
  // A state file from a newer Loomwright (or a corrupt one) is reported, never overwritten.
  loadForgeState(root, state.change);
  writeJsonAtomic(file, ForgeState.parse(state));
}
