import { describe, expect, test } from "bun:test";
import { type ContractRef, contractOrderIssues, type DagTask } from "../src/tasks/dag.ts";

const server: DagTask = {
  id: "1.1",
  title: "API",
  repo: "server",
  deps: [],
  touches: ["openapi.yaml"],
};
const pinned: ContractRef = {
  provider: "server",
  path: "openapi.yaml",
  consumers: ["client"],
  pin: { client: { to: "contracts/openapi.yaml", reads: ["src/api/**"] } },
};
const clientTask = (id: string, touches: string[]): DagTask => ({
  id,
  title: id,
  repo: "client",
  deps: [],
  touches,
});

describe("contract order honours pins", () => {
  test("Unrelated consumer task needs no dependency", () => {
    expect(contractOrderIssues([server, clientTask("2.3", ["src/ui/**"])], [pinned])).toEqual([]);
  });

  test("Reading consumer task still needs it", () => {
    expect(
      contractOrderIssues([server, clientTask("2.1", ["src/api/client.ts"])], [pinned]),
    ).toEqual([
      {
        task: "2.1",
        message:
          "consumes server:openapi.yaml, so it must depend on 1.1 (contract changes come first)",
      },
    ]);
  });

  test("a task touching the pinned copy needs the dependency", () => {
    const issues = contractOrderIssues(
      [server, clientTask("2.2", ["contracts/openapi.yaml"])],
      [pinned],
    );
    expect(issues.map((i) => i.task)).toEqual(["2.2"]);
  });

  test("a broad glob over the reads needs the dependency", () => {
    const issues = contractOrderIssues([server, clientTask("2.4", ["src/**"])], [pinned]);
    expect(issues.map((i) => i.task)).toEqual(["2.4"]);
  });

  test("Unpinned consumer keeps the strict rule", () => {
    const unpinned: ContractRef = {
      provider: "server",
      path: "openapi.yaml",
      consumers: ["client"],
    };
    const issues = contractOrderIssues([server, clientTask("2.3", ["src/ui/**"])], [unpinned]);
    expect(issues.map((i) => i.task)).toEqual(["2.3"]);
  });
});
