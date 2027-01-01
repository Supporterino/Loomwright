import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PreconditionError } from "../src/errors.ts";
import {
  FORGE_STATE_VERSION,
  ForgeState,
  forgeStateFile,
  loadForgeState,
  saveForgeState,
} from "../src/forge/state.ts";
import { CorruptStateError } from "../src/state/files.ts";

function sampleState(): ForgeState {
  return {
    version: 1,
    change: "h1",
    provider: "github",
    repos: {
      api: {
        remote: "origin",
        branch: "change/h1",
        base: "main",
        number: 12,
        url: "https://github.com/acme/api/pull/12",
        state: "open",
        draft: true,
      },
      web: {
        remote: "upstream",
        branch: "change/h1",
        base: "develop",
        number: 3,
        url: "https://github.com/acme/web/pull/3",
        state: "merged",
        draft: false,
      },
    },
  };
}

describe("forge state", () => {
  let root: string | undefined;

  afterEach(() => {
    if (root !== undefined) rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  function tempRoot(): string {
    root = mkdtempSync(join(tmpdir(), "forge-state-"));
    return root;
  }

  test("saveForgeState writes .factory/forge/<id>.json and loadForgeState reads it", () => {
    const dir = tempRoot();
    const state = sampleState();
    expect(state.version).toBe(FORGE_STATE_VERSION);
    expect(forgeStateFile(dir, "h1")).toBe(join(dir, ".factory", "forge", "h1.json"));
    saveForgeState(dir, state);
    expect(loadForgeState(dir, "h1")).toEqual(state);
    const written: unknown = JSON.parse(readFileSync(forgeStateFile(dir, "h1"), "utf8"));
    expect(written).toEqual(state);
  });

  test("loadForgeState returns undefined when no state exists", () => {
    const dir = tempRoot();
    expect(loadForgeState(dir, "missing")).toBeUndefined();
  });

  test("State has no secret fields", () => {
    const dir = tempRoot();
    const token = "gho_secret_token_value";
    const state = sampleState();
    saveForgeState(dir, state);
    const text = readFileSync(forgeStateFile(dir, "h1"), "utf8");
    expect(text).not.toContain(token);
    const parsed: unknown = JSON.parse(text);
    expect(ForgeState.safeParse(parsed).success).toBe(true);
    // The strict schema rejects an extra key at the root and inside a repo entry.
    expect(ForgeState.safeParse({ ...state, token }).success).toBe(false);
    const withRepoToken = {
      ...state,
      repos: {
        api: {
          remote: "origin",
          branch: "change/h1",
          base: "main",
          number: 12,
          url: "https://github.com/acme/api/pull/12",
          state: "open",
          draft: true,
          token,
        },
      },
    };
    expect(ForgeState.safeParse(withRepoToken).success).toBe(false);
    // ...and a file carrying one is rejected on load.
    writeFileSync(forgeStateFile(dir, "h1"), JSON.stringify({ ...state, token }, null, 2));
    expect(() => loadForgeState(dir, "h1")).toThrow(CorruptStateError);
  });

  test("an unknown state version is reported and never silently overwritten", () => {
    const dir = tempRoot();
    const file = forgeStateFile(dir, "h1");
    mkdirSync(dirname(file), { recursive: true });
    const future = JSON.stringify({ version: 2, change: "h1", provider: "github", repos: {} });
    writeFileSync(file, future);
    let caught: unknown;
    try {
      loadForgeState(dir, "h1");
    } catch (err) {
      caught = err;
    }
    if (!(caught instanceof CorruptStateError)) throw new Error("expected CorruptStateError");
    expect(caught).toBeInstanceOf(PreconditionError);
    expect(caught.message).toContain("version 2");
    expect(() => saveForgeState(dir, sampleState())).toThrow(CorruptStateError);
    expect(readFileSync(file, "utf8")).toBe(future);
  });

  test("a corrupt state file is a CorruptStateError", () => {
    const dir = tempRoot();
    const file = forgeStateFile(dir, "h1");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "{not json");
    expect(() => loadForgeState(dir, "h1")).toThrow(CorruptStateError);
  });
});
