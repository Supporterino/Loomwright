import { createServer } from "node:net";
import { join } from "node:path";
import { allModels, type FactoryConfig } from "../../../config/schema.ts";
import { agentGitEnv } from "../../../git/hooks.ts";
import {
  type SandboxAvailability,
  type SandboxSetting,
  selectSandboxBackend,
} from "../../../policy/sandbox.ts";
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

/** Backend token the plugin understands, or `"off"` when no backend is active. */
function serverSandboxMarker(
  setting: SandboxSetting,
  platform: NodeJS.Platform,
  availability: SandboxAvailability | undefined,
  base: NodeJS.ProcessEnv,
): string {
  const parent = base.AI_FACTORY_SANDBOX;
  if (parent === "wrapped" || parent === "off") return "off";
  const backend = selectSandboxBackend(setting, platform, availability, base).backend;
  if (backend === undefined) return "off";
  // Plugins know macOS Seatbelt by its historical token.
  return backend.id === "macos" ? "seatbelt" : backend.id;
}

export function serverEnv(
  root: string,
  config: FactoryConfig,
  password: string,
  base: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  availability?: SandboxAvailability,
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
    // The plugin removes these from every shell it lets run, wraps the shell in the selected
    // backend and marks it `AI_FACTORY_SANDBOX=wrapped` so a nested factory run does not wrap
    // it again. Network and image are config, not markers.
    AI_FACTORY_SCRUB: scrubList().join(","),
    AI_FACTORY_SANDBOX: serverSandboxMarker(config.security.sandbox, platform, availability, base),
    AI_FACTORY_SANDBOX_NETWORK: config.security.network,
    AI_FACTORY_SANDBOX_IMAGE: config.security.container.image,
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
