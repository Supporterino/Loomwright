import { expect, test } from "bun:test";
import { createGitHubProvider } from "@loomwright/core/forge";

test("@loomwright/core/forge resolves the provider seam entry point", () => {
  expect(typeof createGitHubProvider).toBe("function");
});
