import { describe, expect, test } from "bun:test";
import { sandboxDenialHint } from "../src/policy/sandbox-hint.ts";

const SIGNATURES = ["Operation not permitted", "Permission denied", "Read-only file system"];

describe("sandboxDenialHint", () => {
  test("scenario: denial signatures map per backend", () => {
    const seatbelt = ["macos", "seatbelt"] as const;
    for (const backend of seatbelt) {
      expect(sandboxDenialHint("Operation not permitted", backend)).toBeDefined();
      expect(sandboxDenialHint("Permission denied", backend)).toBeUndefined();
      expect(sandboxDenialHint("Read-only file system", backend)).toBeUndefined();
    }

    const others = ["bubblewrap", "docker", "podman"] as const;
    for (const backend of others) {
      for (const signature of SIGNATURES) {
        expect(sandboxDenialHint(`sh: touch: ${signature}`, backend)).toBeDefined();
      }
    }

    for (const backend of [...seatbelt, ...others]) {
      expect(sandboxDenialHint("type error", backend)).toBeUndefined();
      expect(sandboxDenialHint("ERR_MODULE_NOT_FOUND", backend)).toBeUndefined();
      expect(sandboxDenialHint("", backend)).toBeUndefined();
    }
  });

  test("scenario: denial hint names the troubleshooting row and ADR-0065 in one line", () => {
    for (const backend of ["macos", "seatbelt", "bubblewrap", "docker", "podman"] as const) {
      const hint = sandboxDenialHint("Operation not permitted", backend);
      expect(hint).toBeDefined();
      expect(hint).toContain("Operation not permitted");
      expect(hint).toContain("docs/guide/troubleshooting.md");
      expect(hint).toContain("ADR-0065");
      expect(hint ?? "").not.toContain("\n");
    }
  });
});
