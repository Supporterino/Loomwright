import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { deflateSync } from "node:zlib";
import { exec, execOk } from "../exec.ts";
import type { LockEntry } from "../lock/lock.ts";
import {
  BLOCK_MARKERS,
  type BlockMarkers,
  LEGACY_BLOCK_MARKERS,
  type ManagedFile,
} from "../render/workspace.ts";
import { FACTORY_VERSION } from "../version.ts";

/**
 * Writes managed files without ever overwriting a user's edit silently (§10):
 * - unchanged since the last render → overwritten with the new render;
 * - edited by the user → kept (`update` merges it later);
 * - deleted by the user → not recreated unless `restore`;
 * - existing but never rendered by the factory → conflict unless `force`.
 */

export type SyncAction =
  | "create"
  | "update"
  | "unchanged"
  | "keep-user-edit"
  | "keep-deleted"
  | "skip-unmanaged"
  | "conflict"
  | "overwrite"
  | "remove"
  | "keep-removed-edit";

export interface PlannedChange {
  readonly path: string;
  readonly action: SyncAction;
  /** For create/update/overwrite/unchanged: what to render. */
  readonly file?: ManagedFile;
}

export interface SyncOptions {
  /** Paths the user owns completely (`unmanaged` in the config). */
  readonly unmanaged: readonly string[];
  /** Recreate files the user deleted. */
  readonly restore?: boolean;
  /** Overwrite pre-existing files the factory never rendered. */
  readonly force?: boolean;
  /** Paths created moments ago by a tool the factory ran: take them over. */
  readonly adopt?: readonly string[];
  /** Previous entries kept as they are (not rendered this time, not removed). */
  readonly carry?: readonly string[];
  /** Rendered paths that, edited and without a lock entry yet, are the user's edit, not a conflict. */
  readonly ownEdits?: readonly string[];
}

export function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function markersFor(path: string): BlockMarkers {
  const markers = BLOCK_MARKERS[path.slice(path.lastIndexOf("/") + 1)];
  if (markers === undefined) throw new Error(`no block markers for ${path}`);
  return markers;
}

/** Character range of the managed block (marker lines included), if present. */
function findBlock(
  text: string,
  markers: BlockMarkers,
): { start: number; end: number } | undefined {
  const start = text.indexOf(markers.start);
  if (start === -1) return undefined;
  const endMarker = text.indexOf(markers.end, start);
  if (endMarker === -1) return undefined;
  return { start, end: endMarker + markers.end.length };
}

/** Finds the block by its current markers first, then by the legacy ones. */
function findManagedBlock(text: string, path: string): { start: number; end: number } | undefined {
  const legacy = LEGACY_BLOCK_MARKERS[path.slice(path.lastIndexOf("/") + 1)];
  return (
    findBlock(text, markersFor(path)) ??
    (legacy === undefined ? undefined : findBlock(text, legacy))
  );
}

function readOptional(abs: string): string | undefined {
  return existsSync(abs) ? readFileSync(abs, "utf8") : undefined;
}

/** The text the factory owns in a file as it is now, or undefined when absent. */
function currentOwned(root: string, path: string, mode: "file" | "block"): string | undefined {
  const text = readOptional(join(root, path));
  if (text === undefined || mode === "file") return text;
  const block = findManagedBlock(text, path);
  return block ? text.slice(block.start, block.end) : undefined;
}

export function planSync(
  root: string,
  files: readonly ManagedFile[],
  previous: Readonly<Record<string, LockEntry>>,
  options: SyncOptions,
): PlannedChange[] {
  const unmanaged = new Set(options.unmanaged);
  const plan: PlannedChange[] = [];

  for (const file of files) {
    if (unmanaged.has(file.path)) {
      plan.push({ path: file.path, action: "skip-unmanaged" });
      continue;
    }
    const prev = previous[file.path];
    const current = currentOwned(root, file.path, file.mode);
    let action: SyncAction;
    if (current === undefined) {
      action = prev !== undefined && !options.restore ? "keep-deleted" : "create";
    } else if (current === file.content) {
      action = "unchanged";
    } else if (prev !== undefined) {
      action = sha256(current) === prev.sha256 ? "update" : "keep-user-edit";
    } else if (options.ownEdits?.includes(file.path)) {
      action = "keep-user-edit";
    } else if (options.adopt?.includes(file.path)) {
      action = "create";
    } else {
      action = options.force ? "overwrite" : "conflict";
    }
    plan.push({ path: file.path, action, file });
  }

  const rendered = new Set(files.map((f) => f.path));
  const carried = new Set(options.carry);
  for (const [path, prev] of Object.entries(previous)) {
    if (rendered.has(path) || unmanaged.has(path) || carried.has(path)) continue;
    const current = currentOwned(root, path, prev.mode);
    if (current === undefined) continue; // already gone; the entry is dropped
    plan.push({ path, action: sha256(current) === prev.sha256 ? "remove" : "keep-removed-edit" });
  }
  return plan.sort((a, b) => a.path.localeCompare(b.path));
}

function writeAtomic(abs: string, text: string): void {
  mkdirSync(dirname(abs), { recursive: true });
  const tmp = `${abs}.loomwright-tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, abs);
}

/** Inserts or replaces the managed block, leaving the rest of the file alone. */
function writeBlock(abs: string, path: string, block: string): void {
  const text = readOptional(abs) ?? "";
  const range = findManagedBlock(text, path);
  let next: string;
  if (range) {
    next = text.slice(0, range.start) + block + text.slice(range.end);
  } else if (text === "") {
    next = `${block}\n`;
  } else {
    next = `${text.replace(/\n*$/, "\n")}\n${block}\n`;
  }
  writeAtomic(abs, next);
}

function removeOwned(root: string, path: string, mode: "file" | "block"): void {
  const abs = join(root, path);
  if (mode === "file") {
    rmSync(abs, { force: true });
    return;
  }
  const text = readFileSync(abs, "utf8");
  const range = findManagedBlock(text, path);
  if (range === undefined) return;
  const rest = (text.slice(0, range.start) + text.slice(range.end)).replace(/\n{3,}/g, "\n\n");
  writeAtomic(abs, rest.trim() === "" ? "" : rest);
}

/**
 * Writes the git blobs the lock records as merge bases. A loose object is just
 * `"blob <size>\0" + content` deflated into `.git/objects/ab/cdef…`, so the factory writes it
 * itself: one `rev-parse` per sync instead of one `git hash-object` process per managed file
 * (init and update touch dozens of files, and that dominated the test suite).
 */
class BlobStore {
  readonly #root: string;
  readonly #pending: Promise<string | undefined>;
  #seq = 0;

  constructor(root: string) {
    this.#root = root;
    this.#pending = this.#objectDir();
  }

  async #objectDir(): Promise<string | undefined> {
    const res = await exec(["git", "rev-parse", "--git-path", "objects", "--show-object-format"], {
      cwd: this.#root,
    });
    const [dir = "", format = ""] = res.stdout.split("\n").map((line) => line.trim());
    // Older gits have no --show-object-format; SHA-256 repositories hash differently.
    if (res.code !== 0 || dir === "" || format !== "sha1") return undefined;
    return resolve(this.#root, dir);
  }

  async write(content: string): Promise<string> {
    const dir = await this.#pending;
    if (dir === undefined) {
      return execOk(["git", "hash-object", "-w", "--stdin"], { cwd: this.#root, input: content });
    }
    const body = Buffer.from(content, "utf8");
    const header = Buffer.from(`blob ${body.length}\0`, "utf8");
    const oid = createHash("sha1").update(header).update(body).digest("hex");
    const file = join(dir, oid.slice(0, 2), oid.slice(2));
    if (!existsSync(file)) {
      mkdirSync(dirname(file), { recursive: true });
      // Unique temp name, then rename: a concurrent writer must never see a partial object.
      const tmp = join(dir, `tmp_loomwright_${process.pid}_${this.#seq++}`);
      writeFileSync(tmp, deflateSync(Buffer.concat([header, body])));
      renameSync(tmp, file);
    }
    return oid;
  }
}

export interface SyncOutcome {
  /** New lock entries for every managed path. */
  readonly managed: Record<string, LockEntry>;
  /** User-edited files that were merged cleanly with the new template. */
  readonly merged: string[];
  /** User-edited files now holding conflict markers (`update` does not commit them). */
  readonly conflicts: string[];
}

async function blobText(root: string, blob: string): Promise<string | undefined> {
  const res = await exec(["git", "cat-file", "-p", blob], { cwd: root });
  return res.code === 0 ? res.stdout : undefined;
}

/**
 * Three-way merge (§10): base = the template as last rendered (its git blob, recorded in
 * the lock), ours = the user's version, theirs = the new render.
 */
async function mergeThree(
  root: string,
  ours: string,
  base: string,
  theirs: string,
): Promise<{ text: string; conflicts: boolean }> {
  const dir = mkdtempSync(join(tmpdir(), "loomwright-merge-"));
  try {
    const files = { ours: join(dir, "ours"), base: join(dir, "base"), theirs: join(dir, "theirs") };
    writeFileSync(files.ours, ours);
    writeFileSync(files.base, base);
    writeFileSync(files.theirs, theirs);
    const res = await exec(
      [
        "git",
        "merge-file",
        "-p",
        "-L",
        "yours",
        "-L",
        "previous template",
        "-L",
        "new template",
        files.ours,
        files.base,
        files.theirs,
      ],
      { cwd: root },
    );
    if (res.code === null || res.code < 0) throw new Error(`git merge-file failed: ${res.stderr}`);
    return { text: res.stdout, conflicts: res.code > 0 };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Applies a plan. With `merge`, files the user edited are three-way merged with the new
 * render instead of kept as they are.
 */
export async function executeSync(
  root: string,
  plan: readonly PlannedChange[],
  previous: Readonly<Record<string, LockEntry>>,
  options: { merge?: boolean } = {},
): Promise<SyncOutcome> {
  const managed: Record<string, LockEntry> = {};
  const merged: string[] = [];
  const conflicts: string[] = [];
  const blobs = new BlobStore(root);
  const entry = async (file: ManagedFile): Promise<LockEntry> => ({
    template: file.template,
    templateVersion: FACTORY_VERSION,
    mode: file.mode,
    sha256: sha256(file.content),
    blob: await blobs.write(file.content),
  });
  for (const change of plan) {
    const prev = previous[change.path];
    const file = change.file;
    switch (change.action) {
      case "create":
      case "update":
      case "overwrite":
      case "unchanged": {
        if (file === undefined) throw new Error(`no render for ${change.path}`);
        if (change.action !== "unchanged") {
          const abs = join(root, file.path);
          if (file.mode === "block") writeBlock(abs, file.path, file.content);
          else writeAtomic(abs, file.content);
        }
        managed[file.path] = await entry(file);
        break;
      }
      case "keep-user-edit": {
        const base = options.merge && prev && file ? await blobText(root, prev.blob) : undefined;
        const ours = file ? currentOwned(root, file.path, file.mode) : undefined;
        if (file === undefined || base === undefined || ours === undefined) {
          // Not merging (init), or no merge base: keep the old entry for a later update.
          if (prev !== undefined) managed[change.path] = prev;
          break;
        }
        const result = await mergeThree(root, ours, base, file.content);
        const abs = join(root, file.path);
        if (file.mode === "block") writeBlock(abs, file.path, result.text.replace(/\n$/, ""));
        else writeAtomic(abs, result.text);
        // The lock records the new render: it is the merge base of the next update.
        managed[file.path] = await entry(file);
        (result.conflicts ? conflicts : merged).push(file.path);
        break;
      }
      case "keep-deleted":
        // Keep the old entry: deletion is respected until `--restore`.
        if (prev !== undefined) managed[change.path] = prev;
        break;
      case "remove":
        if (prev !== undefined) removeOwned(root, change.path, prev.mode);
        break;
      case "skip-unmanaged":
      case "keep-removed-edit":
      case "conflict":
        break;
    }
  }
  return { managed, merged, conflicts };
}
