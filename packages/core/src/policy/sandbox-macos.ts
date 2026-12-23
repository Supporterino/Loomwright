import { existsSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import { realPathOf } from "./realpath.ts";
import type { SandboxBackend, SandboxPolicy } from "./sandbox.ts";

export const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

const regexPath = (p: string): string => realPathOf(p).replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

/** Seatbelt regexes for secret files under the workspace, and the example files re-allowed. */
function secretReadRules(workspace: string): string[] {
  const ws = regexPath(workspace);
  const under = `^${ws}/(.*/)?`;
  const secret = [
    "\\.env(\\.[^/]*)?",
    "\\.netrc",
    "\\.git-credentials",
    "\\.pypirc",
    "id_(rsa|dsa|ecdsa|ed25519)[^/]*",
    "[^/]*kubeconfig[^/]*",
    "[^/]*\\.tfstate(\\.backup)?",
    // The private opencode DB holds copies of the user's provider credentials.
    "\\.factory/opencode(/.*)?",
  ];
  return [
    `(deny file-read-data ${secret.map((s) => `(regex #"${under}${s}$")`).join(" ")})`,
    `(allow file-read-data (regex #"${under}\\.env\\.(example|sample|template|dist|defaults)$"))`,
  ];
}

/** User files that would run code later or hand out identity if an agent rewrote them. */
const HOME_WRITE_DENY = [
  ".zshrc",
  ".zshenv",
  ".zprofile",
  ".zlogin",
  ".bashrc",
  ".bash_profile",
  ".bash_login",
  ".profile",
  ".gitconfig",
  ".config/git",
  ".config/fish",
  ".ssh",
  ".npmrc",
  ".config/opencode",
  ".local/share/opencode",
  ".opencode",
  "Library/LaunchAgents",
  ".config/autostart",
  ".config/systemd",
  ".local/bin",
  "bin",
  ".bun/bin",
  ".cargo/bin",
  "go/bin",
];

/** Directories on PATH where a planted binary would shadow a tool the factory runs. */
const SYSTEM_WRITE_DENY = ["/opt/homebrew", "/usr/local/bin", "/usr/local/sbin"];

/** Credentials no agent program may read. */
const HOME_READ_DENY = [
  ".ssh",
  ".aws",
  ".azure",
  ".kube",
  ".gnupg",
  ".config/gcloud",
  ".config/gh",
  ".config/op",
  ".local/share/opencode",
  ".docker/config.json",
  ".netrc",
  ".npmrc",
  ".pypirc",
  ".git-credentials",
  ".vault-token",
  ".pgpass",
  ".cargo/credentials",
  ".cargo/credentials.toml",
  ".terraform.d/credentials.tfrc.json",
  "Library/Keychains",
];

const sbString = (s: string): string => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
const subpath = (p: string): string => `(subpath ${sbString(realPathOf(p))})`;

const isStrictAncestor = (parent: string, child: string): boolean => {
  const rel = relative(parent, child);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
};

/** A Seatbelt profile: everything allowed except the writes, reads and exits below. */
export function seatbeltProfile(policy: SandboxPolicy): string {
  const home = policy.home;
  const lines = [
    "(version 1)",
    "(allow default)",
    // The workspace holds run state, approvals, other worktrees and the AI repo itself.
    `(deny file-write* ${subpath(policy.workspace)})`,
  ];
  if (policy.writable.length > 0)
    lines.push(`(allow file-write* ${policy.writable.map(subpath).join(" ")})`);
  // Rules are last-match-wins: a readOnly ancestor would override a writable folder inside it.
  const writable = policy.writable.map(realPathOf);
  const readOnly = (policy.readOnly ?? []).filter(
    (path) => !writable.some((child) => isStrictAncestor(realPathOf(path), child)),
  );
  if (readOnly.length > 0) lines.push(`(deny file-write* ${readOnly.map(subpath).join(" ")})`);
  if ((policy.writableInside ?? []).length > 0)
    lines.push(`(allow file-write* ${(policy.writableInside ?? []).map(subpath).join(" ")})`);
  if (home !== undefined) {
    lines.push(
      `(deny file-write* ${HOME_WRITE_DENY.map((p) => subpath(join(home, p))).join(" ")})`,
    );
    lines.push(`(deny file-read* ${HOME_READ_DENY.map((p) => subpath(join(home, p))).join(" ")})`);
  }
  lines.push(`(deny file-write* ${SYSTEM_WRITE_DENY.map(subpath).join(" ")})`);
  if (policy.denySecretReads === true) lines.push(...secretReadRules(policy.workspace));
  // Pushing needs credentials or ssh: no credential helpers, no ssh connections.
  lines.push('(deny process-exec (regex #"/git-credential-[^/]*$"))');
  lines.push('(deny network-outbound (remote tcp "*:22"))');
  return lines.join("\n");
}

/** `argv` run under the profile. */
export function sandboxArgv(profile: string, argv: readonly string[]): string[] {
  return [SANDBOX_EXEC, "-p", profile, ...argv];
}

/** macOS Seatbelt (`sandbox-exec`); ignores `policy.network` beyond the port-22 and helper denies. */
export const macosBackend: SandboxBackend = {
  id: "macos",
  detect: () => process.platform === "darwin" && existsSync(SANDBOX_EXEC),
  wrap: (command, policy) => sandboxArgv(seatbeltProfile(policy), command),
  describe: (policy) =>
    `macOS sandbox-exec (Seatbelt): denies writes under ${policy.workspace} except writable paths, ` +
    "denies HOME credential reads and PATH writes, denies git credential helpers and port 22; " +
    "security.network is not enforced on macOS",
};
