import { createServer } from "node:net";
import { join } from "node:path";
import { allModels, type FactoryConfig } from "../../../config/schema.ts";
import { agentGitEnv } from "../../../git/hooks.ts";
import { sandboxEnabled } from "../../../policy/sandbox.ts";
import { PROVIDER_ENV, scrubList } from "../../credentials.ts";

/** System variables the server (and the agents' shells) may see. */
const ENV_ALLOW = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TERM",
  "TMPDIR",
  "TZ",
];
const PROXY_ENV = [
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
];

export function providersOf(config: FactoryConfig): string[] {
  return [...new Set(allModels(config).map((m) => m.split("/")[0] ?? ""))].filter(Boolean);
}

export function serverEnv(
  root: string,
  config: FactoryConfig,
  password: string,
  base: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const env: Record<string, string> = {};
  const keep = [
    ...ENV_ALLOW,
    ...PROXY_ENV,
    ...providersOf(config).flatMap((p) => PROVIDER_ENV[p] ?? []),
  ];
  for (const name of keep) {
    const value = base[name];
    if (value !== undefined) env[name] = value;
  }
  const graph = join(root, "graphify-out", "graph.json");
  return {
    ...env,
    ...agentGitEnv({}),
    OPENCODE_PASSWORD: password,
    OPENCODE_DB: join(root, ".factory", "opencode", "opencode.db"),
    LOOMWRIGHT_WORKSPACE: root,
    AI_FACTORY_WORKSPACE: root,
    // The plugin removes these from every shell it lets run, sandboxes the shell and marks it
    // `AI_FACTORY_SANDBOX=wrapped` so a nested factory run does not wrap it again.
    AI_FACTORY_SCRUB: scrubList().join(","),
    AI_FACTORY_SANDBOX: sandboxEnabled(config.security.sandbox) ? "seatbelt" : "off",
    LOOMWRIGHT_GRAPH: graph,
    AI_FACTORY_GRAPH: graph,
    NO_COLOR: "1",
  };
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const address = srv.address();
      const port = typeof address === "object" && address ? address.port : 0;
      srv.close(() => resolve(port));
    });
  });
}
