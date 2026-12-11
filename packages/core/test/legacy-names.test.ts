import { describe, expect, test } from "bun:test";
import { DEPRECATED_IN, REMOVED_IN, readFactoryEnv } from "../src/legacy-names.ts";

describe("legacy-names", () => {
  test("constants carry the agreed versions", () => {
    expect(DEPRECATED_IN).toBe("1.0.1");
    expect(REMOVED_IN).toBe("2.0.0");
  });

  test("only the old name is set", () => {
    expect(readFactoryEnv({ AI_FACTORY_STRESS: "1" }, "STRESS")).toBe("1");
  });

  test("only the new name is set", () => {
    expect(readFactoryEnv({ LOOMWRIGHT_STRESS: "1" }, "STRESS")).toBe("1");
  });

  test("the new name wins when both are set", () => {
    expect(readFactoryEnv({ LOOMWRIGHT_E2E: "0", AI_FACTORY_E2E: "1" }, "E2E")).toBe("0");
  });

  test("an empty new name falls back to the old one", () => {
    expect(readFactoryEnv({ LOOMWRIGHT_E2E: "", AI_FACTORY_E2E: "1" }, "E2E")).toBe("1");
  });

  test("neither name is set", () => {
    expect(readFactoryEnv({}, "E2E")).toBeUndefined();
  });
});
