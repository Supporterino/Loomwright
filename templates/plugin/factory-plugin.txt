// Loomwright opencode plugin — generated from packages/core/src/plugin/entry.ts; do not edit.
// @bun
// packages/core/src/plugin/entry.ts
import { existsSync as existsSync8, readdirSync as readdirSync5, readFileSync as readFileSync3, statSync as statSync5 } from "fs";
import { isAbsolute as isAbsolute9, join as join12, relative as relative8, resolve as resolve9 } from "path";

// packages/core/src/approval/approval.ts
import { createHash } from "crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "fs";
import { dirname, join } from "path";

// packages/core/src/tasks/parse.ts
var TASK_LINE = /^- \[( |x|X)\] (\d+(?:\.\d+)+)\s+(.+?)\s*$/;
function normalizeCheckboxes(text) {
  return text.split(`
`).map((l) => TASK_LINE.test(l) ? l.replace(/^- \[[xX]\]/, "- [ ]") : l).join(`
`);
}

// packages/core/src/approval/approval.ts
function parseApproval(value) {
  if (typeof value !== "object" || value === null)
    return;
  const v = value;
  const ok = typeof v.changeId === "string" && typeof v.approver === "string" && typeof v.specCommit === "string" && /^[0-9a-f]{40,64}$/.test(v.specCommit) && typeof v.hash === "string" && /^[0-9a-f]{64}$/.test(v.hash) && typeof v.approvedAt === "string";
  if (!ok)
    return;
  if (v.history !== undefined) {
    if (!Array.isArray(v.history))
      return;
    for (const entry of v.history) {
      if (typeof entry !== "object" || entry === null)
        return;
      const e = entry;
      if (typeof e.hash !== "string" || !/^[0-9a-f]{64}$/.test(e.hash) || typeof e.specCommit !== "string" || !/^[0-9a-f]{40,64}$/.test(e.specCommit) || typeof e.at !== "string" || typeof e.reason !== "string")
        return;
    }
  }
  return value;
}
var changeDir = (root, id) => join(root, "openspec", "changes", id);
var approvalFile = (root, id) => join(root, ".factory", "approvals", `${id}.json`);
function filesUnder(dir, prefix = "") {
  if (!existsSync(dir))
    return [];
  return readdirSync(dir).sort().flatMap((name) => {
    const rel = prefix === "" ? name : `${prefix}/${name}`;
    const abs = join(dir, name);
    return statSync(abs).isDirectory() ? filesUnder(abs, rel) : [rel];
  });
}
function approvedFiles(root, id) {
  const dir = changeDir(root, id);
  const top = ["proposal.md", "design.md", "tasks.md"].filter((f) => existsSync(join(dir, f)));
  const specs = filesUnder(join(dir, "specs"), "specs").filter((f) => f.endsWith(".md"));
  return [...top, ...specs].sort();
}
function specHash(root, id) {
  const hash = createHash("sha256");
  const dir = changeDir(root, id);
  for (const rel of approvedFiles(root, id)) {
    let content = readFileSync(join(dir, rel), "utf8").replace(/\r\n/g, `
`);
    if (rel === "tasks.md")
      content = normalizeCheckboxes(content);
    hash.update(rel).update("\x00").update(content).update("\x00");
  }
  return hash.digest("hex");
}
function readApproval(root, id) {
  const file = approvalFile(root, id);
  if (!existsSync(file))
    return;
  try {
    return parseApproval(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    return;
  }
}
function checkApprovalHash(root, id) {
  const approval = readApproval(root, id);
  if (approval === undefined)
    return { valid: false, reason: `change ${id} is not approved` };
  if (approvedFiles(root, id).length === 0)
    return { valid: false, reason: `change ${id} has no spec files` };
  if (specHash(root, id) !== approval.hash) {
    return { valid: false, reason: `the spec of ${id} changed after approval; approve it again` };
  }
  return { valid: true, approval };
}

// packages/core/src/logs/log.ts
import {
  appendFileSync,
  existsSync as existsSync2,
  mkdirSync as mkdirSync2,
  readdirSync as readdirSync2,
  rmdirSync,
  rmSync,
  statSync as statSync2
} from "fs";
import { join as join2 } from "path";

// packages/core/src/logs/redact.ts
var MARK = (kind) => `[REDACTED:${kind}]`;
var PATTERNS = [
  [
    /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
    MARK("private-key")
  ],
  [/\bAKIA[0-9A-Z]{16}\b/g, MARK("aws-key")],
  [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b/g, MARK("github-token")],
  [/\bgithub_pat_[A-Za-z0-9_]{40,}\b/g, MARK("github-token")],
  [/\bglpat-[A-Za-z0-9_-]{20,}\b/g, MARK("gitlab-token")],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}\b/g, MARK("slack-token")],
  [/\bsk-(?:ant-)?[A-Za-z0-9_-]{20,}\b/g, MARK("api-key")],
  [/\bAIza[0-9A-Za-z_-]{35}\b/g, MARK("google-key")],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, MARK("jwt")],
  [/\b([a-z][a-z0-9+.-]*:\/\/)[^/\s:@]+:[^/\s@]+@/gi, `$1${MARK("credentials")}@`],
  [/\b(https?:\/\/)[A-Za-z0-9_-]{20,}@/g, `$1${MARK("credentials")}@`],
  [
    /\b(authorization["']?\s*[:=]\s*["']?(?:bearer|basic|token|digest|bot)?\s*)([^\s"',;]{6,})/gi,
    `$1${MARK("auth")}`
  ],
  [/\b(bearer\s+)([A-Za-z0-9._~+/=-]{12,})/gi, `$1${MARK("auth")}`],
  [
    /((?:^|\s)(?:-u\s*|--user[=\s]|--proxy-user[=\s])["']?[^\s:"']+:)([^\s"']+)/g,
    `$1${MARK("credentials")}`
  ],
  [
    /\b((?:[A-Za-z0-9_]*_)?(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret)["']?\s*[:=]\s*["']?)([^\s"',;]{6,})/gi,
    `$1${MARK("secret")}`
  ]
];
var SECRET_ENV_NAME = /(TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|ACCESS_?KEY|PRIVATE_?KEY|CREDENTIAL|AUTH)/i;
function secretEnvValues(env) {
  return Object.entries(env).filter(([name, value]) => SECRET_ENV_NAME.test(name) && value !== undefined && value.length >= 8).map(([, value]) => value).sort((a, b) => b.length - a.length);
}
function redact(text, envValues = [], options = {}) {
  let out = text;
  for (const value of envValues)
    out = out.split(value).join(MARK("env"));
  const patterns = options.heuristic === false ? PATTERNS.slice(0, -1) : PATTERNS;
  for (const [re, replacement] of patterns)
    out = out.replace(re, replacement);
  return out;
}

// packages/core/src/logs/log.ts
function redactValue(value, env, heuristic) {
  if (typeof value === "string")
    return redact(value, env, { heuristic });
  if (Array.isArray(value))
    return value.map((v) => redactValue(v, env, heuristic));
  if (typeof value === "object" && value !== null)
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactValue(v, env, heuristic)]));
  return value;
}
var logDir = (root, changeId) => join2(root, ".factory", "logs", changeId);
function appendLog(root, changeId, entry, options = {}) {
  const dir = logDir(root, changeId);
  mkdirSync2(dir, { recursive: true });
  const at = new Date;
  const env = secretEnvValues(options.env ?? process.env);
  const line = JSON.stringify({
    at: at.toISOString(),
    ...redactValue(entry, env, options.redact ?? true)
  });
  appendFileSync(join2(dir, `${at.toISOString().slice(0, 10)}.jsonl`), `${line}
`);
}

// packages/core/src/policy/paths.ts
var PROTECTED = [
  /^openspec\/specs(\/|$)/i,
  /^\.opencode(\/|$)/i,
  /^\.agents\/skills(\/|$)/i,
  /^\.factory(\/|$)/i,
  /^factory-records(\/|$)/i,
  /^factory\.config\.jsonc$/i,
  /^factory\.lock\.json$/i,
  /(^|\/)AGENTS\.md$/i,
  /(^|\/)\.git(\/|$)/i,
  /^\.gitmodules$/i
];
function isProtectedPath(rel) {
  const p = rel.replace(/^\.\//, "");
  return PROTECTED.some((re) => re.test(p));
}
var SECRET_BASENAMES = [
  /^\.env$/i,
  /^\.env\.(?!(example|sample|template|dist|defaults)$).+/i,
  /\.pem$/i,
  /\.key$/i,
  /\.p12$/i,
  /\.pfx$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)(\..*)?$/i,
  /kubeconfig/i,
  /^\.netrc$/i,
  /^\.npmrc$/i,
  /^\.pypirc$/i,
  /^\.git-credentials$/i,
  /\.tfstate(\.backup)?$/i
];
var SECRET_SEGMENTS = [
  /(^|\/)\.kube\/(config|[^/]+\.ya?ml)$/i,
  /(^|\/)\.aws\/(credentials|config)$/i,
  /(^|\/)\.config\/gcloud(\/|$)/i,
  /(^|\/)\.azure(\/|$)/i,
  /(^|\/)\.docker\/config\.json$/i,
  /(^|\/)\.config\/gh\/hosts\.ya?ml$/i,
  /(^|\/)\.ssh(\/|$)/i,
  /(^|\/)\.factory\/opencode(\/|$)/i
];
function isSecretPath(path) {
  const p = path.replace(/\\/g, "/");
  const base = p.slice(p.lastIndexOf("/") + 1);
  return SECRET_BASENAMES.some((re) => re.test(base)) || SECRET_SEGMENTS.some((re) => re.test(p));
}
var GENERATED_LOCKFILES = new Set([
  "bun.lock",
  "bun.lockb",
  "cargo.lock",
  "cartfile.resolved",
  "chart.lock",
  "composer.lock",
  "conda-lock.yml",
  "deno.lock",
  "flake.lock",
  "gemfile.lock",
  "go.sum",
  "gopkg.lock",
  "gradle.lockfile",
  "mix.lock",
  "npm-shrinkwrap.json",
  "package-lock.json",
  "package.resolved",
  "packages.lock.json",
  "pdm.lock",
  "pipfile.lock",
  "pnpm-lock.yaml",
  "podfile.lock",
  "poetry.lock",
  "pubspec.lock",
  "uv.lock",
  "yarn.lock"
]);
function isGeneratedLockfile(path) {
  const p = path.replace(/\\/g, "/");
  return GENERATED_LOCKFILES.has(p.slice(p.lastIndexOf("/") + 1).toLowerCase());
}

// packages/core/src/policy/realpath.ts
import { lstatSync, readlinkSync, realpathSync } from "fs";
import { basename, dirname as dirname2, join as join3, resolve } from "path";
function realPathOf(abs, depth = 0) {
  if (depth > 40)
    return abs;
  const missing = [];
  let current = abs;
  for (let i = 0;i < 4096; i++) {
    const st = lstatSync(current, { throwIfNoEntry: false });
    if (st !== undefined) {
      try {
        return join3(realpathSync.native(current), ...missing.reverse());
      } catch {
        if (st.isSymbolicLink()) {
          const target = resolve(dirname2(current), readlinkSync(current));
          return realPathOf(join3(target, ...missing.reverse()), depth + 1);
        }
        return abs;
      }
    }
    const parent = dirname2(current);
    if (parent === current)
      return abs;
    missing.push(basename(current));
    current = parent;
  }
  return abs;
}

// packages/core/src/policy/sandbox.ts
import { existsSync as existsSync7, mkdirSync as mkdirSync3, readdirSync as readdirSync4, readFileSync as readFileSync2, statSync as statSync4 } from "fs";
import { isAbsolute as isAbsolute6, join as join8, resolve as resolve6 } from "path";

// packages/core/src/policy/sandbox-home-deny.ts
var SANDBOX_HOME_READ_DENY = [
  ".ssh",
  ".aws",
  ".azure",
  ".kube",
  ".gnupg",
  ".config/gcloud",
  ".config/gh",
  ".config/op",
  ".local/share/opencode",
  ".docker",
  ".netrc",
  ".npmrc",
  ".pypirc",
  ".git-credentials",
  ".vault-token",
  ".pgpass",
  ".cargo/credentials",
  ".cargo/credentials.toml",
  ".terraform.d/credentials.tfrc.json",
  "Library/Keychains"
];

// packages/core/src/policy/sandbox-macos.ts
import { existsSync as existsSync3 } from "fs";
import { isAbsolute, join as join4, relative } from "path";
var SANDBOX_EXEC = "/usr/bin/sandbox-exec";
var regexPath = (p) => realPathOf(p).replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
function secretReadRules(workspace) {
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
    "\\.factory/opencode(/.*)?"
  ];
  return [
    `(deny file-read-data ${secret.map((s) => `(regex #"${under}${s}$")`).join(" ")})`,
    `(allow file-read-data (regex #"${under}\\.env\\.(example|sample|template|dist|defaults)$"))`
  ];
}
var HOME_WRITE_DENY = [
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
  "go/bin"
];
var SYSTEM_WRITE_DENY = ["/opt/homebrew", "/usr/local/bin", "/usr/local/sbin"];
var sbString = (s) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, "\\\"")}"`;
var subpath = (p) => `(subpath ${sbString(realPathOf(p))})`;
var isStrictAncestor = (parent, child) => {
  const rel = relative(parent, child);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
};
function seatbeltProfile(policy) {
  const home = policy.home;
  const lines = [
    "(version 1)",
    "(allow default)",
    `(deny file-write* ${subpath(policy.workspace)})`
  ];
  if (policy.writable.length > 0)
    lines.push(`(allow file-write* ${policy.writable.map(subpath).join(" ")})`);
  const writable = policy.writable.map(realPathOf);
  const readOnly = (policy.readOnly ?? []).filter((path) => !writable.some((child) => isStrictAncestor(realPathOf(path), child)));
  if (readOnly.length > 0)
    lines.push(`(deny file-write* ${readOnly.map(subpath).join(" ")})`);
  if ((policy.writableInside ?? []).length > 0)
    lines.push(`(allow file-write* ${(policy.writableInside ?? []).map(subpath).join(" ")})`);
  if (home !== undefined) {
    lines.push(`(deny file-write* ${HOME_WRITE_DENY.map((p) => subpath(join4(home, p))).join(" ")})`);
    lines.push(`(deny file-read* ${SANDBOX_HOME_READ_DENY.map((p) => subpath(join4(home, p))).join(" ")})`);
  }
  lines.push(`(deny file-write* ${SYSTEM_WRITE_DENY.map(subpath).join(" ")})`);
  if (policy.denySecretReads === true)
    lines.push(...secretReadRules(policy.workspace));
  lines.push('(deny process-exec (regex #"/git-credential-[^/]*$"))');
  lines.push('(deny network-outbound (remote tcp "*:22"))');
  return lines.join(`
`);
}
function sandboxArgv(profile, argv) {
  return [SANDBOX_EXEC, "-p", profile, ...argv];
}
var macosBackend = {
  id: "macos",
  detect: () => process.platform === "darwin" && existsSync3(SANDBOX_EXEC),
  wrap: (command, policy) => sandboxArgv(seatbeltProfile(policy), command),
  describe: (policy) => `macOS sandbox-exec (Seatbelt): denies writes under ${policy.workspace} except writable paths, ` + "denies HOME credential reads and PATH writes, denies git credential helpers and port 22; " + "security.network is not enforced on macOS"
};

// packages/core/src/policy/sandbox-mask.ts
import { existsSync as existsSync4, readdirSync as readdirSync3, statSync as statSync3 } from "fs";
import { isAbsolute as isAbsolute2, relative as relative2, resolve as resolve2, sep } from "path";
function maskHostFrom(options = {}) {
  return {
    exists: options.exists ?? existsSync4,
    isDirectory: options.isDirectory ?? ((path) => {
      try {
        return statSync3(path).isDirectory();
      } catch {
        return false;
      }
    }),
    readdir: options.readdir ?? ((path) => {
      try {
        return readdirSync3(path, { withFileTypes: true }).map((entry) => ({
          name: entry.name,
          directory: entry.isDirectory(),
          symlink: entry.isSymbolicLink()
        }));
      } catch {
        return [];
      }
    })
  };
}
var ENV_EXAMPLES = new Set(["example", "sample", "template", "dist", "defaults"]);
var SECRET_DIR = /(^|\/)\.factory\/opencode$/i;
var SKIP_SCAN_NAMES = new Set([
  ".git",
  "node_modules",
  "vendor",
  "target",
  "dist",
  "build",
  ".cache"
]);
var SKIP_SCAN_DIRS = new Set([
  ".factory/cache",
  ".factory/runs",
  ".factory/logs",
  ".factory/build",
  ".factory/worktrees"
]);
function isSecretBasename(name) {
  const lower = name.toLowerCase();
  if (lower === ".env")
    return true;
  if (lower.startsWith(".env."))
    return !ENV_EXAMPLES.has(lower.slice(5));
  if (lower === ".netrc" || lower === ".git-credentials" || lower === ".pypirc")
    return true;
  if (/^id_(rsa|dsa|ecdsa|ed25519)/.test(lower))
    return true;
  if (lower.includes("kubeconfig"))
    return true;
  return lower.endsWith(".tfstate") || lower.endsWith(".tfstate.backup");
}
function workspaceScanCovers(root, path) {
  const rel = relative2(resolve2(root), resolve2(path));
  if (rel === "")
    return true;
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute2(rel))
    return false;
  let relPath = "";
  for (const part of rel.split(sep)) {
    relPath = relPath === "" ? part : `${relPath}/${part}`;
    if (SKIP_SCAN_NAMES.has(part) || SKIP_SCAN_DIRS.has(relPath))
      return false;
  }
  return true;
}
function collectSecretPaths(host, root, rel, add) {
  const dir = rel === "" ? root : resolve2(root, rel);
  const entries = [...host.readdir(dir)].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  for (const entry of entries) {
    const relPath = rel === "" ? entry.name : `${rel}/${entry.name}`;
    const path = resolve2(root, relPath);
    if (SECRET_DIR.test(relPath)) {
      add(path);
      continue;
    }
    if (isSecretBasename(entry.name)) {
      add(path);
      continue;
    }
    if (!entry.directory || entry.symlink === true)
      continue;
    if (SKIP_SCAN_NAMES.has(entry.name) || SKIP_SCAN_DIRS.has(relPath))
      continue;
    collectSecretPaths(host, root, relPath, add);
  }
}
function createSecretScanCache(host) {
  const entries = new Map;
  return {
    scan(root) {
      const resolved = resolve2(root);
      const cached = entries.get(resolved);
      if (cached?.dirs.every((dir) => host.mtimeMs(dir.path) === dir.mtimeMs) === true) {
        return cached.secrets;
      }
      const dirs = [];
      const secrets = [];
      const recording = {
        exists: (path) => host.exists(path),
        isDirectory: (path) => host.isDirectory(path),
        readdir: (path) => {
          const mtimeMs = host.mtimeMs(path);
          dirs.push({ path, mtimeMs });
          return host.readdir(path);
        }
      };
      collectSecretPaths(recording, resolved, "", (path) => {
        secrets.push(path);
      });
      entries.set(resolved, { dirs, secrets });
      return secrets;
    }
  };
}
function isUnder(path, parent) {
  const rel = relative2(resolve2(parent), resolve2(path));
  return rel === "" || rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute2(rel);
}
function isVisible(path, mounts) {
  return mounts.some((mount) => isUnder(path, mount.path) || isUnder(mount.path, path));
}
function collectMaskPaths(policy, mounts, host, secretRoots = policy.writable) {
  const normalizedMounts = mounts.map((mount) => ({ path: resolve2(mount.path) }));
  const masked = [];
  const maskedSet = new Set;
  const addMask = (raw) => {
    const path = resolve2(raw);
    if (maskedSet.has(path) || !host.exists(path))
      return;
    maskedSet.add(path);
    masked.push(path);
  };
  for (const raw of policy.readDenied ?? []) {
    const path = resolve2(raw);
    if (isVisible(path, normalizedMounts))
      addMask(path);
  }
  if (policy.denySecretReads === true && policy.readDeniedScanned !== true) {
    for (const raw of secretRoots) {
      const root = resolve2(raw);
      if (host.exists(root))
        collectSecretPaths(host, root, "", addMask);
    }
  }
  return masked;
}

// packages/core/src/policy/sandbox-bubblewrap.ts
import { existsSync as existsSync5 } from "fs";
import { isAbsolute as isAbsolute4, join as join6, relative as relative4, resolve as resolve4 } from "path";

// node_modules/.bun/zod@4.6.7/node_modules/zod/v4/core/util.js
function getEnumValues(entries) {
  const numericValues = Object.values(entries).filter((v) => typeof v === "number");
  const values = Object.entries(entries).filter(([k, _]) => numericValues.indexOf(+k) === -1).map(([_, v]) => v);
  return values;
}
function joinValues(array, separator = "|") {
  return array.map((val) => stringifyPrimitive(val)).join(separator);
}
function jsonStringifyReplacer(_, value) {
  if (typeof value === "bigint")
    return value.toString();
  return value;
}

class Cached {
  constructor(getter) {
    this._getter = getter;
    this._value = undefined;
  }
  get value() {
    const getter = this._getter;
    if (getter !== undefined) {
      this._value = getter();
      this._getter = undefined;
    }
    return this._value;
  }
}
function cached(getter) {
  return new Cached(getter);
}
function nullish(input) {
  return input === null || input === undefined;
}
function cleanRegex(source) {
  const start = source.startsWith("^") ? 1 : 0;
  const end = source.endsWith("$") ? source.length - 1 : source.length;
  return source.slice(start, end);
}
function floatSafeRemainder(val, step) {
  const ratio = val / step;
  const roundedRatio = Math.round(ratio);
  const tolerance = 4 * Number.EPSILON * Math.max(Math.abs(ratio), 1);
  if (Math.abs(ratio - roundedRatio) < tolerance)
    return 0;
  return ratio - roundedRatio;
}
function assignProp(target, prop, value) {
  Object.defineProperty(target, prop, {
    value,
    writable: true,
    enumerable: true,
    configurable: true
  });
}
function rawShape(def) {
  const desc = Object.getOwnPropertyDescriptor(def, "shape");
  return desc?.get ? desc.get.raw : desc?.value;
}
function sourceShape(schema) {
  return rawShape(schema._zod.def) ?? schema._zod.def.shape;
}
function deferProp(target, key, getter) {
  Object.defineProperty(target, key, {
    get() {
      const value = getter();
      assignProp(this, key, value);
      return value;
    },
    enumerable: true,
    configurable: true
  });
}
function putProp(target, key, value) {
  if (key in target)
    assignProp(target, key, value);
  else
    target[key] = value;
}
function mirrorShape(target, source, keys, wrap) {
  const raw = sourceShape(source);
  for (const key of keys) {
    const desc = Object.getOwnPropertyDescriptor(raw, key);
    if (!desc.enumerable)
      continue;
    if (desc.get) {
      deferProp(target, key, () => {
        const value = source._zod.def.shape[key];
        return wrap ? wrap(value, key) : value;
      });
    } else
      putProp(target, key, wrap ? wrap(desc.value, key) : desc.value);
  }
}
function mirrorProps(target, source) {
  for (const key of Reflect.ownKeys(source)) {
    const desc = Object.getOwnPropertyDescriptor(source, key);
    if (!desc.enumerable)
      continue;
    if (desc.get)
      deferProp(target, key, () => source[key]);
    else
      putProp(target, key, desc.value);
  }
}
function mergeDefs(...defs) {
  const mergedDescriptors = {};
  for (const def of defs) {
    const descriptors = Object.getOwnPropertyDescriptors(def);
    Object.assign(mergedDescriptors, descriptors);
  }
  return Object.defineProperties({}, mergedDescriptors);
}
function esc(str) {
  return JSON.stringify(str);
}
function slugify(input) {
  return input.toLowerCase().trim().replace(/[^\w\s-]/g, "").replace(/[\s_-]+/g, "-").replace(/^-+|-+$/g, "");
}
var captureStackTrace = "captureStackTrace" in Error ? Error.captureStackTrace : (..._args) => {};
function isObject(data) {
  return typeof data === "object" && data !== null && !Array.isArray(data);
}
var allowsEval = cached(() => {
  if (globalConfig.jitless) {
    return false;
  }
  if (typeof navigator !== "undefined" && navigator?.userAgent?.includes("Cloudflare")) {
    return false;
  }
  try {
    const F = Function;
    new F("");
    return true;
  } catch (_) {
    return false;
  }
});
function isPlainObject(o) {
  if (isObject(o) === false)
    return false;
  const ctor = o.constructor;
  if (ctor === undefined)
    return true;
  if (typeof ctor !== "function")
    return true;
  const prot = ctor.prototype;
  if (isObject(prot) === false)
    return false;
  if (Object.prototype.hasOwnProperty.call(prot, "isPrototypeOf") === false) {
    return false;
  }
  return true;
}
function shallowClone(o) {
  if (isPlainObject(o))
    return { ...o };
  if (Array.isArray(o))
    return [...o];
  if (o instanceof Map)
    return new Map(o);
  if (o instanceof Set)
    return new Set(o);
  return o;
}
var propertyKeyTypes = new Set(["string", "number", "symbol"]);
function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
function clone(inst, def, params) {
  const cl = new inst._zod.constr(def ?? inst._zod.def);
  if (!def || params?.parent)
    cl._zod.parent = inst;
  return cl;
}
function normalizeParams(_params) {
  const params = _params;
  if (!params)
    return {};
  if (typeof params === "string")
    return { error: () => params };
  if (params?.message !== undefined) {
    if (params?.error !== undefined)
      throw new Error("Cannot specify both `message` and `error` params");
    params.error = params.message;
  }
  delete params.message;
  if (typeof params.error === "string")
    return { ...params, error: () => params.error };
  return params;
}
function stringifyPrimitive(value) {
  if (typeof value === "bigint")
    return value.toString() + "n";
  if (typeof value === "string")
    return `"${value}"`;
  return `${value}`;
}
function optionalKeys(shape) {
  return Object.keys(shape).filter((k) => {
    return shape[k]._zod.optin !== undefined && shape[k]._zod.optout === "optional";
  });
}
var NUMBER_FORMAT_RANGES = (() => ({
  safeint: [Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
  int32: [-2147483648, 2147483647],
  uint32: [0, 4294967295],
  float32: [-3.4028234663852886e38, 3.4028234663852886e38],
  float64: [-Number.MAX_VALUE, Number.MAX_VALUE]
}))();
var BIGINT_FORMAT_RANGES = {
  int64: [BigInt("-9223372036854775808"), BigInt("9223372036854775807")],
  uint64: [BigInt(0), BigInt("18446744073709551615")]
};
function pick(schema, mask) {
  const currDef = schema._zod.def;
  const checks = currDef.checks;
  const hasChecks = checks && checks.length > 0;
  if (hasChecks) {
    throw new Error(".pick() cannot be used on object schemas containing refinements");
  }
  const newShape = {};
  mirrorShape(newShape, schema, maskedKeys(schema, mask));
  return clone(schema, mergeDefs(currDef, { shape: newShape, checks: [] }));
}
function maskedKeys(schema, mask) {
  const raw = sourceShape(schema);
  const keys = [];
  for (const key of Reflect.ownKeys(mask)) {
    if (!Object.getOwnPropertyDescriptor(raw, key)?.enumerable) {
      throw new Error(`Unrecognized key: "${String(key)}"`);
    }
    if (mask[key])
      keys.push(key);
  }
  return keys;
}
function omit(schema, mask) {
  const currDef = schema._zod.def;
  const checks = currDef.checks;
  const hasChecks = checks && checks.length > 0;
  if (hasChecks) {
    throw new Error(".omit() cannot be used on object schemas containing refinements");
  }
  const omitted = new Set(maskedKeys(schema, mask));
  const newShape = {};
  mirrorShape(newShape, schema, Reflect.ownKeys(sourceShape(schema)).filter((key) => !omitted.has(key)));
  return clone(schema, mergeDefs(currDef, { shape: newShape, checks: [] }));
}
function extend(schema, shape) {
  if (!isPlainObject(shape)) {
    throw new Error("Invalid input to extend: expected a plain object");
  }
  const checks = schema._zod.def.checks;
  const hasChecks = checks && checks.length > 0;
  if (hasChecks) {
    const existingShape = sourceShape(schema);
    for (const key of Reflect.ownKeys(shape)) {
      if (Object.getOwnPropertyDescriptor(existingShape, key) !== undefined) {
        throw new Error("Cannot overwrite keys on object schemas containing refinements. Use `.safeExtend()` instead.");
      }
    }
  }
  return clone(schema, mergeDefs(schema._zod.def, { shape: extended(schema, shape) }));
}
function extended(schema, shape) {
  const newShape = {};
  mirrorShape(newShape, schema, Reflect.ownKeys(sourceShape(schema)));
  mirrorProps(newShape, shape);
  return newShape;
}
function safeExtend(schema, shape) {
  if (!isPlainObject(shape)) {
    throw new Error("Invalid input to safeExtend: expected a plain object");
  }
  return clone(schema, mergeDefs(schema._zod.def, { shape: extended(schema, shape) }));
}
function merge(a, b) {
  if (!b?._zod?.def) {
    throw new Error("Invalid input to merge: expected an object schema. To merge a plain shape, use `.extend()`.");
  }
  if (a._zod.def.checks?.length) {
    throw new Error(".merge() cannot be used on object schemas containing refinements. Use .safeExtend() instead.");
  }
  const newShape = {};
  mirrorShape(newShape, a, Reflect.ownKeys(sourceShape(a)));
  mirrorShape(newShape, b, Reflect.ownKeys(sourceShape(b)));
  const def = mergeDefs(a._zod.def, {
    shape: newShape,
    get catchall() {
      return b._zod.def.catchall;
    },
    checks: b._zod.def.checks ?? []
  });
  return clone(a, def);
}
function partial(Class, schema, mask, name = "partial") {
  const currDef = schema._zod.def;
  const checks = currDef.checks;
  const hasChecks = checks && checks.length > 0;
  if (hasChecks) {
    throw new Error(`.${name}() cannot be used on object schemas containing refinements`);
  }
  const selected = mask ? new Set(maskedKeys(schema, mask)) : undefined;
  const newShape = {};
  mirrorShape(newShape, schema, Reflect.ownKeys(sourceShape(schema)), Class && ((value, key) => selected && !selected.has(key) ? value : new Class({ type: "optional", innerType: value })));
  return clone(schema, mergeDefs(schema._zod.def, { shape: newShape, checks: [] }));
}
function required(Class, schema, mask) {
  const selected = mask ? new Set(maskedKeys(schema, mask)) : undefined;
  const newShape = {};
  mirrorShape(newShape, schema, Reflect.ownKeys(sourceShape(schema)), (value, key) => selected && !selected.has(key) ? value : new Class({ type: "nonoptional", innerType: value }));
  return clone(schema, mergeDefs(schema._zod.def, { shape: newShape }));
}
function aborted(x, startIndex = 0) {
  if (x.aborted === true)
    return true;
  for (let i = startIndex;i < x.issues.length; i++) {
    if (x.issues[i]?.continue !== true) {
      return true;
    }
  }
  return false;
}
function explicitlyAborted(x, startIndex = 0) {
  if (x.aborted === true)
    return true;
  for (let i = startIndex;i < x.issues.length; i++) {
    if (x.issues[i]?.continue === false) {
      return true;
    }
  }
  return false;
}
function prefixIssues(path, issues) {
  return issues.map((iss) => {
    var _a;
    (_a = iss).path ?? (_a.path = []);
    iss.path.unshift(path);
    return iss;
  });
}
function unwrapMessage(message) {
  return typeof message === "string" ? message : message?.message;
}
function sizeCaps(defChecks) {
  const caps = [];
  for (const ch of defChecks ?? []) {
    const d = ch._zod.def;
    if (!/_(length|size)$|_equals$/.test(d.check))
      break;
    const max = d.maximum ?? d.length ?? d.size;
    if (max >= 0)
      caps.push([max, ch]);
  }
  return caps;
}
function attachSchema(issues, start, inst) {
  var _a;
  for (let i = start;i < issues.length; i++) {
    (_a = issues[i]).schema ?? (_a.schema = inst);
  }
}
function finalizeIssue(iss, ctx, config) {
  var _a;
  const traits = iss.inst?._zod?.traits;
  if (traits?.has("$ZodType")) {
    if (traits.has("$ZodCheck"))
      (_a = iss).schema ?? (_a.schema = iss.inst);
    else
      iss.schema = iss.inst;
  }
  const schemaError = iss.schema !== iss.inst ? iss.schema?._zod.def?.error : undefined;
  const message = iss.message ? iss.message : unwrapMessage(iss.inst?._zod.def?.error?.(iss)) ?? unwrapMessage(schemaError?.(iss)) ?? unwrapMessage(ctx?.error?.(iss)) ?? unwrapMessage(config.customError?.(iss)) ?? unwrapMessage(config.localeError?.(iss)) ?? "Invalid input";
  const full = {};
  for (const k of Object.keys(iss)) {
    if (k === "inst" || k === "schema" || k === "continue" || k === "input" || k === "__proto__")
      continue;
    full[k] = iss[k];
  }
  full.path ?? (full.path = []);
  full.message = message;
  if (ctx?.reportInput) {
    full.input = iss.input;
  }
  return full;
}
var highSurrogate = /[\uD800-\uDBFF]/;
function codePointLength(str) {
  const units = str.length;
  if (!highSurrogate.test(str))
    return units;
  let count = units;
  for (let i = 0;i < units - 1; i++) {
    if ((str.charCodeAt(i) & 64512) === 55296 && (str.charCodeAt(i + 1) & 64512) === 56320) {
      count--;
      i++;
    }
  }
  return count;
}
function getLengthableOrigin(input) {
  if (Array.isArray(input))
    return "array";
  if (typeof input === "string")
    return "string";
  return "unknown";
}
function parsedType(data) {
  const t = typeof data;
  switch (t) {
    case "number": {
      return Number.isNaN(data) ? "nan" : "number";
    }
    case "object": {
      if (data === null) {
        return "null";
      }
      if (Array.isArray(data)) {
        return "array";
      }
      const obj = data;
      if (obj && Object.getPrototypeOf(obj) !== Object.prototype && "constructor" in obj && obj.constructor) {
        return obj.constructor.name;
      }
    }
  }
  return t;
}
function issue(...args) {
  const [iss, input, inst] = args;
  if (typeof iss === "string") {
    return {
      message: iss,
      code: "custom",
      input,
      inst
    };
  }
  return { ...iss };
}
function members(proto, table) {
  for (const key in table) {
    const desc = Object.getOwnPropertyDescriptor(table, key);
    if (desc.get)
      Object.defineProperty(proto, key, { ...desc, enumerable: false });
    else
      defineBound(proto, key, desc.value);
  }
}
function own(inst, key, value, enumerable = true) {
  Object.defineProperty(inst, key, { configurable: true, writable: true, enumerable, value });
  return value;
}
function hide(inst, key, value) {
  return own(inst, key, value, false);
}
function derived(computes, table) {
  for (const key in computes) {
    const compute = computes[key];
    Object.defineProperty(table, key, {
      configurable: true,
      enumerable: true,
      get() {
        return own(this, key, compute(this));
      },
      set(value) {
        own(this, key, value);
      }
    });
  }
  return table;
}
function defineBound(proto, key, fn) {
  Object.defineProperty(proto, key, {
    configurable: true,
    get() {
      return this == null ? fn : own(this, key, fn.bind(this));
    },
    set(value) {
      own(this, key, value);
    }
  });
}
function claim(inst, sentinel) {
  const proto = Object.getPrototypeOf(inst);
  return sentinel in proto ? undefined : proto;
}
var installing;
var broke = false;
var breaker = {
  configurable: true,
  get() {
    broke = true;
    return;
  }
};
function defineLazyInternal(inst, key, compute) {
  const proto = Object.getPrototypeOf(inst._zod);
  if (key in proto && installing !== inst._zod) {
    installing = undefined;
    return;
  }
  installing = inst._zod;
  Object.defineProperty(proto, key, {
    configurable: true,
    get() {
      Object.defineProperty(this, key, breaker);
      const outer = broke;
      broke = false;
      try {
        const value = compute(this);
        if (broke)
          delete this[key];
        else
          Object.defineProperty(this, key, { configurable: true, writable: true, value });
        broke = broke || outer;
        return value;
      } catch (err) {
        delete this[key];
        broke = broke || outer;
        throw err;
      }
    },
    set(value) {
      Object.defineProperty(this, key, { configurable: true, writable: true, value });
    }
  });
}
function installLazyProp(inst, key, make, enumerable) {
  const proto = claim(inst, key);
  if (!proto)
    return;
  Object.defineProperty(proto, key, {
    configurable: true,
    get() {
      const desc = { configurable: true, writable: true, enumerable, value: undefined };
      Object.defineProperty(this, key, desc);
      desc.value = make(this);
      Object.defineProperty(this, key, desc);
      return desc.value;
    },
    set(value) {
      Object.defineProperty(this, key, { configurable: true, writable: true, enumerable, value });
    }
  });
}
var CONSTANT_CATCH = "~constantCatch";
function constantCatch(value) {
  const fn = () => value;
  fn[CONSTANT_CATCH] = true;
  return fn;
}

// node_modules/.bun/zod@4.6.7/node_modules/zod/v4/core/core.js
var _a;
var _zodDesc = { value: undefined, enumerable: false };
var _E = "captureStackTrace" in Error ? Error : null;
function newError(Definition) {
  const E = _E;
  if (E) {
    const saved = E.stackTraceLimit;
    if (typeof saved === "number") {
      try {
        E.stackTraceLimit = 0;
      } catch {
        _E = null;
        return new Definition;
      }
      try {
        return new Definition;
      } finally {
        E.stackTraceLimit = saved;
      }
    }
  }
  return new Definition;
}
function $constructor(name, initializer, proto, params) {
  const zodProto = {};
  function Internals(def) {
    this.def = def;
    this.constr = _;
    this.traits = new Set;
  }
  Internals.prototype = zodProto;
  const protoMembers = proto;
  const initialized = protoMembers && new WeakSet;
  function init(inst, def) {
    if (!inst._zod) {
      _zodDesc.value = new Internals(def);
      try {
        Object.defineProperty(inst, "_zod", _zodDesc);
      } finally {
        _zodDesc.value = undefined;
      }
    } else if (inst._zod.traits.has(name)) {
      return;
    }
    inst._zod.traits.add(name);
    initializer(inst, def);
    if (initialized) {
      const own = Object.getPrototypeOf(inst);
      const ctorProto = inst._zod.constr.prototype;
      let up = own;
      while (up && up !== ctorProto)
        up = Object.getPrototypeOf(up);
      const target = up ?? own;
      if (!initialized.has(target)) {
        initialized.add(target);
        members(target, protoMembers);
      }
    }
    const proto = _.prototype;
    for (const k in proto) {
      if (!Object.prototype.hasOwnProperty.call(proto, k))
        continue;
      if (!(k in inst)) {
        inst[k] = proto[k].bind(inst);
      }
    }
  }
  const Parent = params?.Parent ?? Object;

  class Definition extends Parent {
  }
  Object.defineProperty(Definition, "name", { value: name });
  function _(def) {
    const inst = params?.Parent ? newError(Definition) : this;
    init(inst, def);
    const deferred = inst._zod.deferred;
    if (deferred) {
      for (const fn of deferred) {
        fn();
      }
      inst._zod.deferred = undefined;
    }
    const pp = globalThis.__zod_globalConfig?.postProcessor;
    if (pp)
      pp(inst);
    return inst;
  }
  Object.defineProperty(_, "init", { value: init });
  Object.defineProperty(_, Symbol.hasInstance, {
    value: (inst) => {
      if (params?.Parent && inst instanceof params.Parent)
        return true;
      return inst?._zod?.traits?.has(name);
    }
  });
  Object.defineProperty(_, "name", { value: name });
  return _;
}
class $ZodAsyncError extends Error {
  constructor() {
    super(`Encountered Promise during synchronous parse. Use .parseAsync() instead.`);
  }
}

class $ZodEncodeError extends Error {
  constructor(name) {
    super(`Encountered unidirectional transform during encode: ${name}`);
    this.name = "ZodEncodeError";
  }
}
(_a = globalThis).__zod_globalConfig ?? (_a.__zod_globalConfig = {});
var globalConfig = globalThis.__zod_globalConfig;
function config(newConfig) {
  if (newConfig)
    Object.assign(globalConfig, newConfig);
  return globalConfig;
}
// node_modules/.bun/zod@4.6.7/node_modules/zod/v4/core/errors.js
function _getMessage() {
  const internals = this._zod;
  internals.message ?? (internals.message = JSON.stringify(internals.def, jsonStringifyReplacer, 2));
  return internals.message;
}
function _setMessage(value) {
  this._zod.message = value;
}
var _messageDesc = {
  get: _getMessage,
  set: _setMessage,
  enumerable: true,
  configurable: true
};
var _issuesDesc = { value: undefined, enumerable: false };
var _installedToString = new WeakSet([Object.prototype, Error.prototype]);
var initializer = (inst, def) => {
  inst.name = "$ZodError";
  _issuesDesc.value = def;
  Object.defineProperty(inst, "issues", _issuesDesc);
  _issuesDesc.value = undefined;
  Object.defineProperty(inst, "message", _messageDesc);
  const proto = Object.getPrototypeOf(inst);
  if (!_installedToString.has(proto)) {
    _installedToString.add(proto);
    Object.defineProperty(proto, "toString", {
      configurable: true,
      enumerable: false,
      get() {
        const value = () => this.message;
        Object.defineProperty(this, "toString", { value, configurable: true, writable: true });
        return value;
      },
      set(value) {
        Object.defineProperty(this, "toString", { value, configurable: true, writable: true });
      }
    });
  }
};
var $ZodError = $constructor("$ZodError", initializer);
var $ZodRealError = $constructor("$ZodError", initializer, undefined, {
  Parent: Error
});
function node(obj, key, make) {
  if (!Object.prototype.hasOwnProperty.call(obj, key)) {
    if (key === "__proto__") {
      Object.defineProperty(obj, key, { value: make(), writable: true, enumerable: true, configurable: true });
    } else {
      obj[key] = make();
    }
  }
  return obj[key];
}
function flattenError(error, mapper = (issue) => issue.message) {
  const fieldErrors = {};
  const formErrors = [];
  for (const sub of error.issues) {
    if (sub.path.length > 0) {
      node(fieldErrors, sub.path[0], () => []).push(mapper(sub));
    } else {
      formErrors.push(mapper(sub));
    }
  }
  return { formErrors, fieldErrors };
}
function formatError(error, mapper = (issue) => issue.message) {
  const fieldErrors = { _errors: [] };
  const processError = (error, path = []) => {
    for (const issue of error.issues) {
      if (issue.code === "invalid_union" && issue.errors.length) {
        issue.errors.map((issues) => processError({ issues }, [...path, ...issue.path]));
      } else if (issue.code === "invalid_key") {
        processError({ issues: issue.issues }, [...path, ...issue.path]);
      } else if (issue.code === "invalid_element") {
        processError({ issues: issue.issues }, [...path, ...issue.path]);
      } else {
        const fullpath = [...path, ...issue.path];
        if (fullpath.length === 0) {
          fieldErrors._errors.push(mapper(issue));
        } else {
          let curr = fieldErrors;
          let i = 0;
          while (i < fullpath.length) {
            const el = fullpath[i];
            const terminal = i === fullpath.length - 1;
            if (el === "_errors") {
              if (terminal)
                curr._errors.push(mapper(issue));
              i++;
              continue;
            }
            if (!Object.prototype.hasOwnProperty.call(curr, el)) {
              Object.defineProperty(curr, el, {
                value: { _errors: [] },
                enumerable: true,
                writable: true,
                configurable: true
              });
            }
            const node = curr[el];
            if (terminal) {
              node._errors.push(mapper(issue));
            }
            curr = node;
            i++;
          }
        }
      }
    }
  };
  processError(error);
  return fieldErrors;
}

// node_modules/.bun/zod@4.6.7/node_modules/zod/v4/core/parse.js
function finalizeParams(callee, params) {
  return { callee: params?.callee ?? callee, Err: params?.Err };
}
var _parse = (_Err) => {
  const fn = (schema, value, _ctx, _params) => {
    const ctx = _ctx ? { ..._ctx, async: false } : { async: false };
    const result = schema._zod.run({ value, issues: [] }, ctx);
    if (result instanceof Promise) {
      throw new $ZodAsyncError;
    }
    if (result.issues.length) {
      const e = new (_params?.Err ?? _Err)(result.issues.map((iss) => finalizeIssue(iss, ctx, config())));
      captureStackTrace(e, _params?.callee ?? fn);
      throw e;
    }
    return result.value;
  };
  return fn;
};
var _parseAsync = (_Err) => {
  const fn = async (schema, value, _ctx, params) => {
    const ctx = _ctx ? { ..._ctx, async: true } : { async: true };
    let result = schema._zod.run({ value, issues: [] }, ctx);
    if (result instanceof Promise)
      result = await result;
    if (result.issues.length) {
      const e = new (params?.Err ?? _Err)(result.issues.map((iss) => finalizeIssue(iss, ctx, config())));
      captureStackTrace(e, params?.callee ?? fn);
      throw e;
    }
    return result.value;
  };
  return fn;
};
var _safeParse = (_Err) => (schema, value, _ctx) => {
  const ctx = _ctx ? { ..._ctx, async: false } : { async: false };
  const result = schema._zod.run({ value, issues: [] }, ctx);
  if (result instanceof Promise) {
    throw new $ZodAsyncError;
  }
  return result.issues.length ? failure(_Err, result.issues, ctx) : { success: true, data: result.value };
};
function failure(Err, issues, ctx) {
  let error;
  return {
    success: false,
    get error() {
      if (!error) {
        error = new Err(issues.map((iss) => finalizeIssue(iss, ctx, config())));
        issues = undefined;
        ctx = undefined;
      }
      return error;
    },
    set error(e) {
      error = e;
      issues = undefined;
      ctx = undefined;
    }
  };
}
var _safeParseAsync = (_Err) => async (schema, value, _ctx) => {
  const ctx = _ctx ? { ..._ctx, async: true } : { async: true };
  let result = schema._zod.run({ value, issues: [] }, ctx);
  if (result instanceof Promise)
    result = await result;
  return result.issues.length ? failure(_Err, result.issues, ctx) : { success: true, data: result.value };
};
var COMPILE_INVALID = Symbol.for("zod.compile.invalid");
var COMPILE_FALLBACK = Symbol.for("zod.compile.fallback");
var validate = (schema, value, _ctx) => {
  const validator = schema._zod.bag.validator;
  if (validator !== undefined) {
    if (validator(value) !== COMPILE_INVALID)
      return true;
    if (validator.definite === true && _ctx === undefined)
      return false;
  }
  return validateFallback(schema, value, _ctx);
};
function validateFallback(schema, value, _ctx) {
  const ctx = _ctx ? { ..._ctx, async: false, abortEarly: true } : { async: false, abortEarly: true };
  const fallbackRun = schema._zod.bag.fallbackRun;
  let result;
  if (fallbackRun) {
    ctx[COMPILE_FALLBACK] = true;
    result = fallbackRun({ value, issues: [] }, ctx);
  } else {
    result = schema._zod.run({ value, issues: [] }, ctx);
  }
  if (result instanceof Promise) {
    throw new $ZodAsyncError;
  }
  return result.issues.length === 0;
}
var validateAsync = async (schema, value, _ctx) => {
  const ctx = _ctx ? { ..._ctx, async: true, abortEarly: true } : { async: true, abortEarly: true };
  let result = schema._zod.run({ value, issues: [] }, ctx);
  if (result instanceof Promise)
    result = await result;
  return result.issues.length === 0;
};
var _encode = (_Err) => {
  const parse = _parse(_Err);
  const fn = (schema, value, _ctx, _params) => {
    const ctx = _ctx ? { ..._ctx, direction: "backward" } : { direction: "backward" };
    return parse(schema, value, ctx, finalizeParams(fn, _params));
  };
  return fn;
};
var _decode = (_Err) => {
  const parse = _parse(_Err);
  const fn = (schema, value, _ctx, _params) => {
    return parse(schema, value, _ctx, finalizeParams(fn, _params));
  };
  return fn;
};
var _encodeAsync = (_Err) => {
  const parseAsync = _parseAsync(_Err);
  const fn = async (schema, value, _ctx, _params) => {
    const ctx = _ctx ? { ..._ctx, direction: "backward" } : { direction: "backward" };
    return await parseAsync(schema, value, ctx, finalizeParams(fn, _params));
  };
  return fn;
};
var _decodeAsync = (_Err) => {
  const parseAsync = _parseAsync(_Err);
  const fn = async (schema, value, _ctx, _params) => {
    return await parseAsync(schema, value, _ctx, finalizeParams(fn, _params));
  };
  return fn;
};
var _safeEncode = (_Err) => (schema, value, _ctx) => {
  const ctx = _ctx ? { ..._ctx, direction: "backward" } : { direction: "backward" };
  return _safeParse(_Err)(schema, value, ctx);
};
var _safeDecode = (_Err) => (schema, value, _ctx) => {
  return _safeParse(_Err)(schema, value, _ctx);
};
var _safeEncodeAsync = (_Err) => async (schema, value, _ctx) => {
  const ctx = _ctx ? { ..._ctx, direction: "backward" } : { direction: "backward" };
  return _safeParseAsync(_Err)(schema, value, ctx);
};
var _safeDecodeAsync = (_Err) => async (schema, value, _ctx) => {
  return _safeParseAsync(_Err)(schema, value, _ctx);
};
// node_modules/.bun/zod@4.6.7/node_modules/zod/v4/core/regexes.js
var cuid = /^[cC][0-9a-z]{6,}$/;
var cuid2 = /^[0-9a-z]+$/;
var ulid = /^[0-7][0-9A-HJKMNP-TV-Za-hjkmnp-tv-z]{25}$/;
var xid = /^[0-9a-vA-V]{20}$/;
var ksuid = /^[A-Za-z0-9]{27}$/;
var nanoid = /^[a-zA-Z0-9_-]{21}$/;
function nanoidOfLength(length) {
  return new RegExp(`^[a-zA-Z0-9_-]{${length}}$`);
}
var duration = /^P(?:(\d+W)|(?!.*W)(?=\d|T\d)(\d+Y)?(\d+M)?(\d+D)?(T(?=\d)(\d+H)?(\d+M)?(\d+([.,]\d+)?S)?)?)$/;
var guid = /^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$/;
var uuid = (version) => {
  if (!version)
    return /^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/;
  return new RegExp(`^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-${version}[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12})$`);
};
var email = /^(?:[A-Za-z0-9_'+\-]+\.)*[A-Za-z0-9_'+\-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}$/;
var _emoji = `^(?=[\\s\\S]*[\\p{Extended_Pictographic}\\p{Regional_Indicator}\\u20E3])[\\p{Extended_Pictographic}\\p{Emoji_Component}]+$`;
function emoji() {
  return new RegExp(_emoji, "u");
}
var ipv4 = /^(?:(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\.){3}(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])$/;
var ipv6 = /^(([0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,7}:|([0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,5}(:[0-9a-fA-F]{1,4}){1,2}|([0-9a-fA-F]{1,4}:){1,4}(:[0-9a-fA-F]{1,4}){1,3}|([0-9a-fA-F]{1,4}:){1,3}(:[0-9a-fA-F]{1,4}){1,4}|([0-9a-fA-F]{1,4}:){1,2}(:[0-9a-fA-F]{1,4}){1,5}|[0-9a-fA-F]{1,4}:((:[0-9a-fA-F]{1,4}){1,6})|:((:[0-9a-fA-F]{1,4}){1,7}|:))$/;
var cidrv4 = /^((25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\.){3}(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\/([0-9]|[1-2][0-9]|3[0-2])$/;
var cidrv6 = /^(([0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,7}:|([0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,5}(:[0-9a-fA-F]{1,4}){1,2}|([0-9a-fA-F]{1,4}:){1,4}(:[0-9a-fA-F]{1,4}){1,3}|([0-9a-fA-F]{1,4}:){1,3}(:[0-9a-fA-F]{1,4}){1,4}|([0-9a-fA-F]{1,4}:){1,2}(:[0-9a-fA-F]{1,4}){1,5}|[0-9a-fA-F]{1,4}:((:[0-9a-fA-F]{1,4}){1,6})|:((:[0-9a-fA-F]{1,4}){1,7}|:))\/(12[0-8]|1[01][0-9]|[1-9]?[0-9])$/;
var base64 = /^$|^(?:[0-9a-zA-Z+/]{4})*(?:(?:[0-9a-zA-Z+/]{2}==)|(?:[0-9a-zA-Z+/]{3}=))?$/;
var base64url = /^(?:[A-Za-z0-9_-]{4})*(?:[A-Za-z0-9_-]{2,3})?$/;
var httpProtocol = /^https?$/;
var e164 = /^\+[1-9]\d{6,14}$/;
var dateSource = `(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))`;
function anchor(source) {
  return new RegExp(`^${source}$`);
}
var date = anchor(dateSource);
function timeSource(args) {
  const hhmm = `(?:[01]\\d|2[0-3]):[0-5]\\d`;
  const regex = typeof args.precision === "number" ? args.precision === -1 ? `${hhmm}` : args.precision === 0 ? `${hhmm}:[0-5]\\d` : `${hhmm}:[0-5]\\d\\.\\d{${args.precision}}` : args.seconds ? `${hhmm}:[0-5]\\d(?:\\.\\d+)?` : `${hhmm}(?::[0-5]\\d(?:\\.\\d+)?)?`;
  return regex;
}
function time(args) {
  return new RegExp(`^${timeSource(args)}$`);
}
function datetime(args) {
  const opts = ["Z"];
  if (args.offset)
    opts.push(`([+-](?:[01]\\d|2[0-3]):[0-5]\\d)`);
  const qualified = `${timeSource({ precision: args.precision, seconds: true })}(?:${opts.join("|")})`;
  const timeRegex = args.local ? `${qualified}|${timeSource({ precision: args.precision })}` : qualified;
  return new RegExp(`^${dateSource}T(?:${timeRegex})$`);
}
var anyString = /^[\s\S]{0,}$/;
var integer = /^-?\d+$/;
var number = /^-?\d+(?:\.\d+)?$/;
var boolean = /^(?:true|false)$/i;
var lowercase = /^[^A-Z]*$/;
var uppercase = /^[^a-z]*$/;

// node_modules/.bun/zod@4.6.7/node_modules/zod/v4/core/checks.js
var $ZodCheck = $constructor("$ZodCheck", (inst, def) => {
  var _a;
  inst._zod ?? (inst._zod = {});
  inst._zod.def = def;
  (_a = inst._zod).onattach ?? (_a.onattach = []);
});
var _whenHasLength = (payload) => {
  const val = payload.value;
  return !nullish(val) && val.length !== undefined;
};
var numericOriginMap = {
  number: "number",
  bigint: "bigint",
  object: "date"
};
var $ZodCheckLessThan = $constructor("$ZodCheckLessThan", (inst, def) => {
  $ZodCheck.init(inst, def);
  const origin = numericOriginMap[typeof def.value];
  inst._zod.check = (payload) => {
    if (def.inclusive ? payload.value <= def.value : payload.value < def.value) {
      return;
    }
    payload.issues.push({
      origin: numericOriginMap[typeof payload.value] ?? origin,
      code: "too_big",
      maximum: typeof def.value === "object" ? def.value.getTime() : def.value,
      input: payload.value,
      inclusive: def.inclusive,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckGreaterThan = $constructor("$ZodCheckGreaterThan", (inst, def) => {
  $ZodCheck.init(inst, def);
  const origin = numericOriginMap[typeof def.value];
  inst._zod.check = (payload) => {
    if (def.inclusive ? payload.value >= def.value : payload.value > def.value) {
      return;
    }
    payload.issues.push({
      origin: numericOriginMap[typeof payload.value] ?? origin,
      code: "too_small",
      minimum: typeof def.value === "object" ? def.value.getTime() : def.value,
      input: payload.value,
      inclusive: def.inclusive,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckMultipleOf = $constructor("$ZodCheckMultipleOf", (inst, def) => {
  $ZodCheck.init(inst, def);
  inst._zod.check = (payload) => {
    if (typeof payload.value !== typeof def.value)
      throw new Error("Cannot mix number and bigint in multiple_of check.");
    const isMultiple = typeof payload.value === "bigint" ? def.value !== BigInt(0) && payload.value % def.value === BigInt(0) : floatSafeRemainder(payload.value, def.value) === 0;
    if (isMultiple)
      return;
    payload.issues.push({
      origin: typeof payload.value,
      code: "not_multiple_of",
      divisor: def.value,
      input: payload.value,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckNumberFormat = $constructor("$ZodCheckNumberFormat", (inst, def) => {
  $ZodCheck.init(inst, def);
  def.format = def.format || "float64";
  const isInt = def.format?.includes("int");
  const origin = isInt ? "int" : "number";
  const [minimum, maximum] = NUMBER_FORMAT_RANGES[def.format];
  inst._zod.check = (payload) => {
    const input = payload.value;
    if (isInt) {
      if (!Number.isInteger(input)) {
        payload.issues.push({
          expected: origin,
          format: def.format,
          code: "invalid_type",
          continue: false,
          input,
          inst
        });
        return;
      }
      if (!Number.isSafeInteger(input)) {
        if (input > 0) {
          payload.issues.push({
            input,
            code: "too_big",
            maximum: Number.MAX_SAFE_INTEGER,
            note: "Integers must be within the safe integer range.",
            inst,
            origin,
            inclusive: true,
            continue: !def.abort
          });
        } else {
          payload.issues.push({
            input,
            code: "too_small",
            minimum: Number.MIN_SAFE_INTEGER,
            note: "Integers must be within the safe integer range.",
            inst,
            origin,
            inclusive: true,
            continue: !def.abort
          });
        }
        return;
      }
    }
    if (input < minimum) {
      payload.issues.push({
        origin: "number",
        input,
        code: "too_small",
        minimum,
        inclusive: true,
        inst,
        continue: !def.abort
      });
    }
    if (input > maximum) {
      payload.issues.push({
        origin: "number",
        input,
        code: "too_big",
        maximum,
        inclusive: true,
        inst,
        continue: !def.abort
      });
    }
  };
});
var $ZodCheckMaxLength = $constructor("$ZodCheckMaxLength", (inst, def) => {
  var _a;
  $ZodCheck.init(inst, def);
  (_a = inst._zod.def).when ?? (_a.when = _whenHasLength);
  inst._zod.check = (payload) => {
    const input = payload.value;
    const units = input.length;
    const length = typeof input === "string" && units > def.maximum ? codePointLength(input) : units;
    if (length <= def.maximum)
      return;
    const origin = getLengthableOrigin(input);
    payload.issues.push({
      origin,
      code: "too_big",
      maximum: def.maximum,
      inclusive: true,
      input,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckMinLength = $constructor("$ZodCheckMinLength", (inst, def) => {
  var _a;
  $ZodCheck.init(inst, def);
  (_a = inst._zod.def).when ?? (_a.when = _whenHasLength);
  inst._zod.check = (payload) => {
    const input = payload.value;
    const units = input.length;
    const length = typeof input === "string" && units >= def.minimum && units < def.minimum * 2 ? codePointLength(input) : units;
    if (length >= def.minimum)
      return;
    const origin = getLengthableOrigin(input);
    payload.issues.push({
      origin,
      code: "too_small",
      minimum: def.minimum,
      inclusive: true,
      input,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckLengthEquals = $constructor("$ZodCheckLengthEquals", (inst, def) => {
  var _a;
  $ZodCheck.init(inst, def);
  (_a = inst._zod.def).when ?? (_a.when = _whenHasLength);
  inst._zod.check = (payload) => {
    const input = payload.value;
    const units = input.length;
    const length = typeof input === "string" && units >= def.length && units <= def.length * 2 ? codePointLength(input) : units;
    if (length === def.length)
      return;
    const origin = getLengthableOrigin(input);
    const tooBig = length > def.length;
    payload.issues.push({
      origin,
      ...tooBig ? { code: "too_big", maximum: def.length } : { code: "too_small", minimum: def.length },
      inclusive: true,
      exact: true,
      input: payload.value,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckStringFormat = $constructor("$ZodCheckStringFormat", (inst, def) => {
  var _a, _b;
  $ZodCheck.init(inst, def);
  if (def.pattern)
    (_a = inst._zod).check ?? (_a.check = (payload) => {
      def.pattern.lastIndex = 0;
      if (def.pattern.test(payload.value))
        return;
      payload.issues.push({
        origin: "string",
        code: "invalid_format",
        format: def.format,
        input: payload.value,
        ...def.pattern ? { pattern: def.pattern.toString() } : {},
        inst,
        continue: !def.abort
      });
    });
  else
    (_b = inst._zod).check ?? (_b.check = () => {});
});
var $ZodCheckRegex = $constructor("$ZodCheckRegex", (inst, def) => {
  $ZodCheckStringFormat.init(inst, def);
  inst._zod.check = (payload) => {
    def.pattern.lastIndex = 0;
    if (def.pattern.test(payload.value))
      return;
    payload.issues.push({
      origin: "string",
      code: "invalid_format",
      format: "regex",
      input: payload.value,
      pattern: def.pattern.toString(),
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckLowerCase = $constructor("$ZodCheckLowerCase", (inst, def) => {
  def.pattern ?? (def.pattern = lowercase);
  $ZodCheckStringFormat.init(inst, def);
});
var $ZodCheckUpperCase = $constructor("$ZodCheckUpperCase", (inst, def) => {
  def.pattern ?? (def.pattern = uppercase);
  $ZodCheckStringFormat.init(inst, def);
});
var $ZodCheckIncludes = $constructor("$ZodCheckIncludes", (inst, def) => {
  $ZodCheck.init(inst, def);
  const escapedRegex = escapeRegex(def.includes);
  const pattern = new RegExp(typeof def.position === "number" ? `^.{${def.position},}${escapedRegex}` : escapedRegex);
  def.pattern = pattern;
  inst._zod.check = (payload) => {
    if (payload.value.includes(def.includes, def.position))
      return;
    payload.issues.push({
      origin: "string",
      code: "invalid_format",
      format: "includes",
      includes: def.includes,
      input: payload.value,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckStartsWith = $constructor("$ZodCheckStartsWith", (inst, def) => {
  $ZodCheck.init(inst, def);
  const pattern = new RegExp(`^${escapeRegex(def.prefix)}.*`);
  def.pattern ?? (def.pattern = pattern);
  inst._zod.check = (payload) => {
    if (payload.value.startsWith(def.prefix))
      return;
    payload.issues.push({
      origin: "string",
      code: "invalid_format",
      format: "starts_with",
      prefix: def.prefix,
      input: payload.value,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckEndsWith = $constructor("$ZodCheckEndsWith", (inst, def) => {
  $ZodCheck.init(inst, def);
  const pattern = new RegExp(`.*${escapeRegex(def.suffix)}$`);
  def.pattern ?? (def.pattern = pattern);
  inst._zod.check = (payload) => {
    if (payload.value.endsWith(def.suffix))
      return;
    payload.issues.push({
      origin: "string",
      code: "invalid_format",
      format: "ends_with",
      suffix: def.suffix,
      input: payload.value,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckOverwrite = $constructor("$ZodCheckOverwrite", (inst, def) => {
  $ZodCheck.init(inst, def);
  inst._zod.check = (payload) => {
    payload.value = def.tx(payload.value);
  };
});

// node_modules/.bun/zod@4.6.7/node_modules/zod/v4/core/doc.js
class Doc {
  constructor(args = [], closed = {}) {
    this.content = [];
    this.indent = 0;
    this.args = args;
    this.closed = closed;
  }
  indented(fn) {
    this.indent += 1;
    try {
      fn(this);
    } finally {
      this.indent -= 1;
    }
  }
  write(arg) {
    if (typeof arg === "function") {
      arg(this, { execution: "sync" });
      arg(this, { execution: "async" });
      return;
    }
    const content = arg;
    const lines = content.split(`
`).filter((x) => x);
    const minIndent = Math.min(...lines.map((x) => x.length - x.trimStart().length));
    const dedented = lines.map((x) => x.slice(minIndent)).map((x) => " ".repeat(this.indent * 2) + x);
    for (const line of dedented) {
      this.content.push(line);
    }
  }
  compile() {
    const F = Function;
    const content = this?.content ?? [``];
    const factory = new F(...Object.keys(this.closed), `return function (${this.args.join(", ")}) {
${content.join(`
`)}
};`);
    return factory(...Object.values(this.closed));
  }
}

// node_modules/.bun/zod@4.6.7/node_modules/zod/v4/core/versions.js
var version = {
  major: 4,
  minor: 6,
  patch: 7
};

// node_modules/.bun/zod@4.6.7/node_modules/zod/v4/core/schemas.js
var $ZodType = $constructor("$ZodType", (inst, def) => {
  var _a;
  inst ?? (inst = {});
  inst._zod.def = def;
  inst._zod.bag = inst._zod.bag || {};
  inst._zod.version = version;
  const defChecks = inst._zod.def.checks;
  const checks = inst._zod.traits.has("$ZodCheck") ? [inst, ...defChecks ?? []] : defChecks?.length ? [...defChecks] : [];
  for (const ch of checks) {
    for (const fn of ch._zod.onattach) {
      fn(inst);
    }
  }
  if (checks.length === 0) {
    (_a = inst._zod).deferred ?? (_a.deferred = []);
    inst._zod.deferred?.push(() => {
      inst._zod.run = inst._zod.parse;
    });
  } else {
    const runChecks = (payload, checks, ctx) => {
      if (payload.memo)
        return payload;
      let isAborted = aborted(payload);
      let asyncResult;
      for (const ch of checks) {
        if (ch._zod.def.when) {
          if (explicitlyAborted(payload))
            continue;
          const shouldRun = ch._zod.def.when(payload);
          if (!shouldRun)
            continue;
        } else if (isAborted) {
          continue;
        }
        const currLen = payload.issues.length;
        const _ = ch._zod.check(payload);
        if (_ instanceof Promise && ctx?.async === false) {
          throw new $ZodAsyncError;
        }
        if (asyncResult || _ instanceof Promise) {
          asyncResult = (asyncResult ?? Promise.resolve()).then(async () => {
            await _;
            const nextLen = payload.issues.length;
            if (nextLen === currLen)
              return;
            attachSchema(payload.issues, currLen, inst);
            if (!isAborted)
              isAborted = aborted(payload, currLen);
          });
        } else {
          const nextLen = payload.issues.length;
          if (nextLen === currLen)
            continue;
          attachSchema(payload.issues, currLen, inst);
          if (!isAborted)
            isAborted = aborted(payload, currLen);
        }
      }
      if (asyncResult) {
        return asyncResult.then(() => {
          return payload;
        });
      }
      return payload;
    };
    const handleCanaryResult = (canary, payload, ctx) => {
      if (aborted(canary)) {
        canary.aborted = true;
        return canary;
      }
      const checkResult = runChecks(payload, checks, ctx);
      if (checkResult instanceof Promise) {
        if (ctx.async === false)
          throw new $ZodAsyncError;
        return checkResult.then((checkResult) => inst._zod.parse(checkResult, ctx));
      }
      return inst._zod.parse(checkResult, ctx);
    };
    inst._zod.run = (payload, ctx) => {
      if (ctx.skipChecks) {
        return inst._zod.parse(payload, ctx);
      }
      if (ctx.direction === "backward") {
        const canary = inst._zod.parse({ value: payload.value, issues: [] }, { ...ctx, skipChecks: true });
        if (canary instanceof Promise) {
          return canary.then((canary) => {
            return handleCanaryResult(canary, payload, ctx);
          });
        }
        return handleCanaryResult(canary, payload, ctx);
      }
      const result = inst._zod.parse(payload, ctx);
      if (result instanceof Promise) {
        if (ctx.async === false)
          throw new $ZodAsyncError;
        return result.then((result) => runChecks(result, checks, ctx));
      }
      return runChecks(result, checks, ctx);
    };
  }
}, {
  get "~standard"() {
    return hide(this, "~standard", standardProps(this));
  },
  set "~standard"(value) {
    own(this, "~standard", value);
  }
});
var toStandardResult = (r, ctx) => r.issues.length ? { issues: r.issues.map((iss) => finalizeIssue(iss, ctx, config())) } : { value: r.value };
async function validateAsync2(inst, value) {
  const ctx = { async: true };
  return toStandardResult(await inst._zod.run({ value, issues: [] }, ctx), ctx);
}
function standardProps(inst) {
  return {
    validate: (value) => {
      const ctx = { async: false };
      try {
        const r = inst._zod.run({ value, issues: [] }, ctx);
        if (!(r instanceof Promise))
          return toStandardResult(r, ctx);
      } catch (_) {}
      return validateAsync2(inst, value);
    },
    vendor: "zod",
    version: 1
  };
}
var $ZodString = $constructor("$ZodString", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.pattern = def.pattern ?? anyString;
  inst._zod.parse = (payload, _) => {
    if (def.coerce)
      try {
        payload.value = String(payload.value);
      } catch (_) {}
    if (typeof payload.value === "string")
      return payload;
    payload.issues.push({
      expected: "string",
      code: "invalid_type",
      input: payload.value,
      inst
    });
    return payload;
  };
});
var $ZodStringFormat = $constructor("$ZodStringFormat", (inst, def) => {
  $ZodCheckStringFormat.init(inst, def);
  $ZodString.init(inst, def);
});
var $ZodGUID = $constructor("$ZodGUID", (inst, def) => {
  def.pattern ?? (def.pattern = guid);
  $ZodStringFormat.init(inst, def);
});
var $ZodUUID = $constructor("$ZodUUID", (inst, def) => {
  if (def.version) {
    const versionMap = {
      v1: 1,
      v2: 2,
      v3: 3,
      v4: 4,
      v5: 5,
      v6: 6,
      v7: 7,
      v8: 8
    };
    const v = versionMap[def.version];
    if (v === undefined)
      throw new Error(`Invalid UUID version: "${def.version}"`);
    def.pattern ?? (def.pattern = uuid(v));
  } else
    def.pattern ?? (def.pattern = uuid());
  $ZodStringFormat.init(inst, def);
});
var $ZodEmail = $constructor("$ZodEmail", (inst, def) => {
  def.pattern ?? (def.pattern = email);
  $ZodStringFormat.init(inst, def);
});
var URL_BAD_FORMAT = 1;
var URL_UNPARSEABLE = 2;
function canParseURL(input) {
  try {
    if (typeof URL !== "undefined" && typeof URL.canParse === "function")
      return URL.canParse(input);
    new URL(input);
    return true;
  } catch {
    return false;
  }
}
function validateURL(trimmed, def) {
  if (!"normalize" in def && !"hostname" in def && !"protocol" in def) {
    return canParseURL(trimmed) || URL_UNPARSEABLE;
  }
  return parseURLObject(trimmed, def);
}
function parseURLObject(trimmed, def) {
  if (!def.normalize && def.protocol?.source === httpProtocol.source && !/^https?:\/\//i.test(trimmed)) {
    return URL_BAD_FORMAT;
  }
  try {
    if (typeof URL !== "undefined") {
      const URLStatic = URL;
      if (typeof URLStatic.parse === "function")
        return URLStatic.parse(trimmed) ?? URL_UNPARSEABLE;
    }
    return new URL(trimmed);
  } catch {
    return URL_UNPARSEABLE;
  }
}
var asciiTabOrNewline = /[\t\n\r]/g;
function stripTabAndNewline(value) {
  return value.replace(asciiTabOrNewline, "");
}
function urlHostnameOk(url, hostname) {
  hostname.lastIndex = 0;
  return hostname.test(url.hostname);
}
function urlProtocolOk(url, protocol) {
  protocol.lastIndex = 0;
  return protocol.test(url.protocol.endsWith(":") ? url.protocol.slice(0, -1) : url.protocol);
}
var $ZodURL = $constructor("$ZodURL", (inst, def) => {
  $ZodStringFormat.init(inst, def);
  inst._zod.check = (payload) => {
    try {
      const trimmed = payload.value.trim();
      const url = validateURL(trimmed, def);
      if (url === URL_BAD_FORMAT) {
        payload.issues.push({
          code: "invalid_format",
          format: "url",
          note: "Invalid URL format",
          input: payload.value,
          inst,
          continue: !def.abort
        });
        return;
      }
      if (url === URL_UNPARSEABLE) {
        payload.issues.push({
          code: "invalid_format",
          format: "url",
          input: payload.value,
          inst,
          continue: !def.abort
        });
        return;
      }
      if (url === true) {
        payload.value = stripTabAndNewline(trimmed);
        return;
      }
      if (def.hostname && !urlHostnameOk(url, def.hostname)) {
        payload.issues.push({
          code: "invalid_format",
          format: "url",
          note: "Invalid hostname",
          pattern: def.hostname.source,
          input: payload.value,
          inst,
          continue: !def.abort
        });
      }
      if (def.protocol && !urlProtocolOk(url, def.protocol)) {
        payload.issues.push({
          code: "invalid_format",
          format: "url",
          note: "Invalid protocol",
          pattern: def.protocol.source,
          input: payload.value,
          inst,
          continue: !def.abort
        });
      }
      payload.value = def.normalize ? url.href : stripTabAndNewline(trimmed);
      return;
    } catch (_) {
      payload.issues.push({
        code: "invalid_format",
        format: "url",
        input: payload.value,
        inst,
        continue: !def.abort
      });
    }
  };
});
var $ZodEmoji = $constructor("$ZodEmoji", (inst, def) => {
  def.pattern ?? (def.pattern = emoji());
  $ZodStringFormat.init(inst, def);
});
var $ZodNanoID = $constructor("$ZodNanoID", (inst, def) => {
  if (def.length !== undefined && (!Number.isInteger(def.length) || def.length < 1))
    throw new Error(`Invalid nanoid length: ${def.length}`);
  def.pattern ?? (def.pattern = def.length === undefined ? nanoid : nanoidOfLength(def.length));
  $ZodStringFormat.init(inst, def);
});
var $ZodCUID = $constructor("$ZodCUID", (inst, def) => {
  def.pattern ?? (def.pattern = cuid);
  $ZodStringFormat.init(inst, def);
});
var $ZodCUID2 = $constructor("$ZodCUID2", (inst, def) => {
  def.pattern ?? (def.pattern = cuid2);
  $ZodStringFormat.init(inst, def);
});
var $ZodULID = $constructor("$ZodULID", (inst, def) => {
  def.pattern ?? (def.pattern = ulid);
  $ZodStringFormat.init(inst, def);
});
var $ZodXID = $constructor("$ZodXID", (inst, def) => {
  def.pattern ?? (def.pattern = xid);
  $ZodStringFormat.init(inst, def);
});
var $ZodKSUID = $constructor("$ZodKSUID", (inst, def) => {
  def.pattern ?? (def.pattern = ksuid);
  $ZodStringFormat.init(inst, def);
});
var $ZodISODateTime = $constructor("$ZodISODateTime", (inst, def) => {
  def.pattern ?? (def.pattern = datetime(def));
  $ZodStringFormat.init(inst, def);
});
var $ZodISODate = $constructor("$ZodISODate", (inst, def) => {
  def.pattern ?? (def.pattern = date);
  $ZodStringFormat.init(inst, def);
});
var $ZodISOTime = $constructor("$ZodISOTime", (inst, def) => {
  def.pattern ?? (def.pattern = time(def));
  $ZodStringFormat.init(inst, def);
});
var $ZodISODuration = $constructor("$ZodISODuration", (inst, def) => {
  def.pattern ?? (def.pattern = duration);
  $ZodStringFormat.init(inst, def);
});
var $ZodIPv4 = $constructor("$ZodIPv4", (inst, def) => {
  def.pattern ?? (def.pattern = ipv4);
  $ZodStringFormat.init(inst, def);
});
var ipv6Alphabet = /^[0-9a-fA-F:.]+$/;
function isValidIPv6(value) {
  if (!ipv6Alphabet.test(value))
    return false;
  return canParseURL(`http://[${value}]`);
}
var $ZodIPv6 = $constructor("$ZodIPv6", (inst, def) => {
  def.pattern ?? (def.pattern = ipv6);
  $ZodStringFormat.init(inst, def);
  inst._zod.check = (payload) => {
    if (!isValidIPv6(payload.value)) {
      payload.issues.push({
        code: "invalid_format",
        format: "ipv6",
        input: payload.value,
        inst,
        continue: !def.abort
      });
    }
  };
});
var $ZodCIDRv4 = $constructor("$ZodCIDRv4", (inst, def) => {
  def.pattern ?? (def.pattern = cidrv4);
  $ZodStringFormat.init(inst, def);
});
function isValidCIDRv6(value) {
  const parts = value.split("/");
  if (parts.length !== 2)
    return false;
  const [address, prefix] = parts;
  if (!prefix)
    return false;
  const prefixNum = Number(prefix);
  if (`${prefixNum}` !== prefix)
    return false;
  if (prefixNum < 0 || prefixNum > 128)
    return false;
  return isValidIPv6(address);
}
var $ZodCIDRv6 = $constructor("$ZodCIDRv6", (inst, def) => {
  def.pattern ?? (def.pattern = cidrv6);
  $ZodStringFormat.init(inst, def);
  inst._zod.check = (payload) => {
    if (!isValidCIDRv6(payload.value)) {
      payload.issues.push({
        code: "invalid_format",
        format: "cidrv6",
        input: payload.value,
        inst,
        continue: !def.abort
      });
    }
  };
});
function isValidBase64(data) {
  if (data === "")
    return true;
  if (/\s/.test(data))
    return false;
  if (data.length % 4 !== 0)
    return false;
  try {
    atob(data);
    return true;
  } catch {
    return false;
  }
}
var base64Charset = /^[0-9a-zA-Z+/]*={0,2}$/;
var $ZodBase64 = $constructor("$ZodBase64", (inst, def) => {
  def.pattern ?? (def.pattern = base64Charset);
  $ZodStringFormat.init(inst, def);
  inst._zod.check = (payload) => {
    if (isValidBase64(payload.value))
      return;
    payload.issues.push({
      code: "invalid_format",
      format: "base64",
      input: payload.value,
      inst,
      continue: !def.abort
    });
  };
});
var base64urlCharset = /^[A-Za-z0-9_-]*$/;
function isValidBase64URL(data) {
  if (!base64urlCharset.test(data))
    return false;
  const base64 = data.replace(/[-_]/g, (c) => c === "-" ? "+" : "/");
  const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
  return isValidBase64(padded);
}
var $ZodBase64URL = $constructor("$ZodBase64URL", (inst, def) => {
  def.pattern ?? (def.pattern = base64urlCharset);
  $ZodStringFormat.init(inst, def);
  inst._zod.check = (payload) => {
    if (isValidBase64URL(payload.value))
      return;
    payload.issues.push({
      code: "invalid_format",
      format: "base64url",
      input: payload.value,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodE164 = $constructor("$ZodE164", (inst, def) => {
  def.pattern ?? (def.pattern = e164);
  $ZodStringFormat.init(inst, def);
});
function isValidJWT(token, algorithm = null) {
  try {
    const tokensParts = token.split(".");
    if (tokensParts.length !== 3)
      return false;
    const [header] = tokensParts;
    if (!header)
      return false;
    const parsedHeader = JSON.parse(atob(header));
    if ("typ" in parsedHeader && parsedHeader?.typ !== "JWT")
      return false;
    if (!parsedHeader.alg)
      return false;
    if (algorithm && (!"alg" in parsedHeader || parsedHeader.alg !== algorithm))
      return false;
    return true;
  } catch {
    return false;
  }
}
var $ZodJWT = $constructor("$ZodJWT", (inst, def) => {
  $ZodStringFormat.init(inst, def);
  inst._zod.check = (payload) => {
    if (isValidJWT(payload.value, def.alg))
      return;
    payload.issues.push({
      code: "invalid_format",
      format: "jwt",
      input: payload.value,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodNumber = $constructor("$ZodNumber", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.pattern = number;
  inst._zod.parse = (payload, _ctx) => {
    if (def.coerce)
      try {
        payload.value = Number(payload.value);
      } catch (_) {}
    const input = payload.value;
    if (typeof input === "number" && !Number.isNaN(input) && Number.isFinite(input)) {
      return payload;
    }
    const received = typeof input === "number" ? Number.isNaN(input) ? "NaN" : !Number.isFinite(input) ? String(input) : undefined : undefined;
    payload.issues.push({
      expected: "number",
      code: "invalid_type",
      input,
      inst,
      ...received ? { received } : {}
    });
    return payload;
  };
});
var $ZodNumberFormat = $constructor("$ZodNumberFormat", (inst, def) => {
  $ZodCheckNumberFormat.init(inst, def);
  $ZodNumber.init(inst, def);
});
var $ZodBoolean = $constructor("$ZodBoolean", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.pattern = boolean;
  inst._zod.parse = (payload, _ctx) => {
    if (def.coerce)
      try {
        payload.value = Boolean(payload.value);
      } catch (_) {}
    const input = payload.value;
    if (typeof input === "boolean")
      return payload;
    payload.issues.push({
      expected: "boolean",
      code: "invalid_type",
      input,
      inst
    });
    return payload;
  };
});
var $ZodUnknown = $constructor("$ZodUnknown", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.parse = (payload) => payload;
});
var $ZodNever = $constructor("$ZodNever", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.parse = (payload, _ctx) => {
    payload.issues.push({
      expected: "never",
      code: "invalid_type",
      input: payload.value,
      inst
    });
    return payload;
  };
});
function capSize(inst, size) {
  const caps = sizeCaps(inst._zod.def.checks);
  if (!caps.length)
    return;
  const cap = Math.min(...caps.map((c) => c[0]));
  const parse = inst._zod.parse;
  inst._zod.parse = (payload, ctx) => {
    const n = size(payload.value);
    if (n > cap && !ctx?.skipChecks && ctx?.direction !== "backward") {
      for (const [max, ch] of sizeCaps(inst._zod.def.checks)) {
        if (n > max && ch._zod.def.when(payload)) {
          const start = payload.issues.length;
          ch._zod.check(payload);
          payload.issues[start].continue = false;
          attachSchema(payload.issues, start, inst);
          return payload;
        }
      }
    }
    return parse(payload, ctx);
  };
}
var arraySize = (input) => Array.isArray(input) ? input.length : -1;
function handleArrayResult(result, final, index) {
  if (result.issues.length) {
    final.issues.push(...prefixIssues(index, result.issues));
  }
  final.value[index] = result.value;
}
var $ZodArray = $constructor("$ZodArray", (inst, def) => {
  $ZodType.init(inst, def);
  const memo = globalConfig.memoizer;
  memo?.attach(inst);
  inst._zod.parse = (payload, ctx) => {
    const input = payload.value;
    if (!Array.isArray(input)) {
      payload.issues.push({
        expected: "array",
        code: "invalid_type",
        input,
        inst
      });
      return payload;
    }
    payload.value = memo ? memo.alloc(inst, payload, Array(input.length), ctx) : Array(input.length);
    const proms = [];
    const abortEarly = ctx?.abortEarly;
    for (let i = 0;i < input.length; i++) {
      const item = input[i];
      const result = def.element._zod.run({
        value: item,
        issues: []
      }, ctx);
      if (result instanceof Promise) {
        proms.push(result.then((result) => handleArrayResult(result, payload, i)));
      } else {
        handleArrayResult(result, payload, i);
        if (abortEarly && result.issues.length !== 0 && aborted(result))
          break;
      }
    }
    if (proms.length) {
      return Promise.all(proms).then(() => payload);
    }
    return payload;
  };
  capSize(inst, arraySize);
});
function handlePropertyResult(result, final, key, input, optin, optout) {
  const isPresent = key in input;
  const isOptionalOut = optout === "optional";
  if (!isPresent && isOptionalOut && optin === "optional") {
    return;
  }
  if (result.issues.length) {
    if (optin !== undefined && isOptionalOut && !isPresent) {
      return;
    }
    final.issues.push(...prefixIssues(key, result.issues));
  }
  if (!isPresent && optin === undefined) {
    if (!result.issues.length) {
      final.issues.push({
        code: "invalid_type",
        expected: "nonoptional",
        input: undefined,
        path: [key]
      });
    }
    return;
  }
  if (result.value === undefined) {
    if (isPresent || optin === "defaulted" && !isOptionalOut) {
      final.value[key] = undefined;
    }
  } else {
    final.value[key] = result.value;
  }
}
var NO_SYMBOL_KEYS = [];
function normalizeDef(def) {
  const keys = Object.keys(def.shape);
  const ownSymbols = Object.getOwnPropertySymbols(def.shape);
  const symbolKeys = ownSymbols.length ? ownSymbols : NO_SYMBOL_KEYS;
  const allKeys = symbolKeys.length ? [...keys, ...symbolKeys] : keys;
  for (const k of allKeys) {
    if (!def.shape?.[k]?._zod?.traits?.has("$ZodType")) {
      throw new Error(`Invalid element at key "${String(k)}": expected a Zod schema`);
    }
  }
  const okeys = optionalKeys(def.shape);
  return {
    ...def,
    allKeys,
    symbolKeys,
    keySet: new Set(keys),
    numKeys: keys.length,
    optionalKeys: new Set(okeys)
  };
}
function handleCatchall(proms, input, payload, ctx, def, inst, abortEarly) {
  const unrecognized = [];
  const keySet = def.keySet;
  const _catchall = def.catchall._zod;
  const t = _catchall.def.type;
  const optin = _catchall.optin;
  const optout = _catchall.optout;
  let seen = 0;
  for (const key in input) {
    if (abortEarly && payload.issues.length !== seen) {
      if (aborted(payload, seen))
        break;
      seen = payload.issues.length;
    }
    if (keySet.has(key))
      continue;
    if (key === "__proto__") {
      if (t === "never")
        unrecognized.push(key);
      continue;
    }
    if (t === "never") {
      unrecognized.push(key);
      continue;
    }
    const r = _catchall.run({ value: input[key], issues: [] }, ctx);
    if (r instanceof Promise) {
      proms.push(r.then((r) => handlePropertyResult(r, payload, key, input, optin, optout)));
    } else {
      handlePropertyResult(r, payload, key, input, optin, optout);
    }
  }
  if (unrecognized.length) {
    payload.issues.push({
      code: "unrecognized_keys",
      keys: unrecognized,
      input,
      inst,
      continue: true
    });
  }
  if (!proms.length)
    return payload;
  return Promise.all(proms).then(() => {
    return payload;
  });
}
var $ZodObject = $constructor("$ZodObject", (inst, def) => {
  $ZodType.init(inst, def);
  const desc = Object.getOwnPropertyDescriptor(def, "shape");
  const sh = desc?.get ? desc.get.raw : def.shape ?? {};
  if (sh) {
    const get = () => {
      const newSh = { ...sh };
      Object.defineProperty(def, "shape", { value: newSh });
      get.raw = newSh;
      return newSh;
    };
    get.raw = sh;
    Object.defineProperty(def, "shape", { get });
  }
  const _normalized = cached(() => normalizeDef(def));
  defineLazyInternal(inst, "propValues", (zod) => {
    const shape = zod.def.shape;
    const propValues = {};
    for (const key in shape) {
      const field = shape[key]._zod;
      if (field.values) {
        if (!Object.prototype.hasOwnProperty.call(propValues, key)) {
          assignProp(propValues, key, new Set);
        }
        for (const v of field.values)
          propValues[key].add(v);
        if (field.optin !== undefined)
          propValues[key].add(undefined);
      }
    }
    return propValues;
  });
  const isObject2 = isObject;
  const catchall = def.catchall;
  let value;
  const memo = globalConfig.memoizer;
  memo?.attach(inst);
  inst._zod.parse = (payload, ctx) => {
    value ?? (value = _normalized.value);
    const input = payload.value;
    if (!isObject2(input)) {
      payload.issues.push({
        expected: "object",
        code: "invalid_type",
        input,
        inst
      });
      return payload;
    }
    payload.value = memo ? memo.alloc(inst, payload, {}, ctx) : {};
    const proms = [];
    const shape = value.shape;
    const abortEarly = ctx?.abortEarly;
    let seen = payload.issues.length;
    for (const key of value.allKeys) {
      if (abortEarly && payload.issues.length !== seen) {
        if (aborted(payload, seen))
          break;
        seen = payload.issues.length;
      }
      if (key === "__proto__")
        continue;
      const el = shape[key];
      const optin = el._zod.optin;
      const optout = el._zod.optout;
      const r = el._zod.run({ value: input[key], issues: [] }, ctx);
      if (r instanceof Promise) {
        proms.push(r.then((r) => handlePropertyResult(r, payload, key, input, optin, optout)));
      } else {
        handlePropertyResult(r, payload, key, input, optin, optout);
      }
    }
    if (!catchall) {
      return proms.length ? Promise.all(proms).then(() => payload) : payload;
    }
    return handleCatchall(proms, input, payload, ctx, _normalized.value, inst, abortEarly === true);
  };
});
var $ZodObjectJIT = $constructor("$ZodObjectJIT", (inst, def) => {
  $ZodObject.init(inst, def);
  const superParse = inst._zod.parse;
  const _normalized = cached(() => normalizeDef(def));
  const memo = globalConfig.memoizer;
  const generateFastpass = (shape) => {
    const normalized = _normalized.value;
    const syms = normalized.symbolKeys;
    const doc = new Doc(["payload", "ctx"], { shape, inst, memo, syms });
    const parseStr = (k) => `shape[${k}]._zod.run({ value: input[${k}], issues: [] }, ctx)`;
    const prefixStr = (id, k) => `
          let ${id}_ab = false;
          for (let i = 0; i < ${id}.issues.length; i++) {
            const iss = ${id}.issues[i];
            iss.path = iss.path ? [${k}, ...iss.path] : [${k}];
            payload.issues.push(iss);
            if (iss.continue !== true) ${id}_ab = true;
          }
          if (${id}_ab && ctx && ctx.abortEarly) {
            payload.value = newResult;
            return payload;
          }`;
    doc.write(`const input = payload.value;`);
    const ids = Object.create(null);
    let counter = 0;
    for (const key of normalized.allKeys) {
      ids[key] = `key_${counter++}`;
    }
    doc.write(memo ? `const newResult = memo.alloc(inst, payload, {}, ctx);` : `const newResult = {};`);
    for (const key of normalized.allKeys) {
      if (key === "__proto__")
        continue;
      const id = ids[key];
      const k = typeof key === "symbol" ? `syms[${syms.indexOf(key)}]` : esc(key);
      const isPresent = `${k} in input`;
      const schema = shape[key];
      const optin = schema?._zod?.optin;
      const isOptionalIn = optin !== undefined;
      const isOptionalOut = schema?._zod?.optout === "optional";
      doc.write(`const ${id} = ${parseStr(k)};`);
      if (isOptionalIn && isOptionalOut) {
        const assign = optin === "optional" ? `${id}_present` : `${id}.value !== undefined || ${id}_present`;
        doc.write(`
        const ${id}_present = ${isPresent};
        if (!${id}.issues.length || ${id}_present) {
          if (${id}.issues.length) {${prefixStr(id, k)}
          }

          if (${assign}) {
            newResult[${k}] = ${id}.value;
          }
        }

      `);
      } else if (!isOptionalIn) {
        doc.write(`
        const ${id}_present = ${isPresent};
        if (${id}.issues.length) {${prefixStr(id, k)}
        }
        if (!${id}_present && !${id}.issues.length) {
          payload.issues.push({
            code: "invalid_type",
            expected: "nonoptional",
            input: undefined,
            path: [${k}]
          });
          if (ctx && ctx.abortEarly) {
            payload.value = newResult;
            return payload;
          }
        }

        if (${id}_present) {
          newResult[${k}] = ${id}.value;
        }

      `);
      } else {
        doc.write(`
        if (${id}.issues.length) {${prefixStr(id, k)}
        }
      `);
        if (optin === "defaulted") {
          doc.write(`newResult[${k}] = ${id}.value;`);
        } else {
          doc.write(`
        if (${id}.value !== undefined || ${isPresent}) {
          newResult[${k}] = ${id}.value;
        }
      `);
        }
      }
    }
    doc.write(`payload.value = newResult;`);
    doc.write(`return payload;`);
    return doc.compile();
  };
  let fastpass;
  const isObject2 = isObject;
  const jit = !globalConfig.jitless;
  const allowsEval2 = allowsEval;
  const fastEnabled = jit && allowsEval2.value;
  const catchall = def.catchall;
  let value;
  inst._zod.parse = (payload, ctx) => {
    value ?? (value = _normalized.value);
    const input = payload.value;
    if (!isObject2(input)) {
      payload.issues.push({
        expected: "object",
        code: "invalid_type",
        input,
        inst
      });
      return payload;
    }
    if (jit && fastEnabled && ctx?.async === false && ctx.jitless !== true) {
      if (!fastpass)
        fastpass = generateFastpass(def.shape);
      payload = fastpass(payload, ctx);
      if (!catchall)
        return payload;
      return handleCatchall([], input, payload, ctx, value, inst, ctx?.abortEarly === true);
    }
    return superParse(payload, ctx);
  };
});
function handleUnionResults(results, final, inst, ctx) {
  for (const result of results) {
    if (result.issues.length === 0) {
      final.value = result.value;
      return final;
    }
  }
  const nonaborted = results.filter((r) => !aborted(r));
  if (nonaborted.length === 1) {
    final.value = nonaborted[0].value;
    return nonaborted[0];
  }
  final.issues.push({
    code: "invalid_union",
    input: final.value,
    inst,
    errors: results.map((result) => result.issues.map((iss) => finalizeIssue(iss, ctx, config())))
  });
  return final;
}
var $ZodUnion = $constructor("$ZodUnion", (inst, def) => {
  $ZodType.init(inst, def);
  defineLazyInternal(inst, "optin", (zod) => zod.def.options.some((o) => o._zod.optin === "defaulted") ? "defaulted" : zod.def.options.some((o) => o._zod.optin !== undefined) ? "optional" : undefined);
  defineLazyInternal(inst, "optout", (zod) => zod.def.options.some((o) => o._zod.optout === "optional") ? "optional" : undefined);
  defineLazyInternal(inst, "values", (zod) => {
    if (zod.def.options.every((o) => o._zod.values)) {
      return new Set(zod.def.options.flatMap((option) => Array.from(option._zod.values)));
    }
    return;
  });
  defineLazyInternal(inst, "pattern", (zod) => {
    if (zod.def.options.every((o) => o._zod.pattern)) {
      const patterns = zod.def.options.map((o) => o._zod.pattern);
      return new RegExp(`^(${patterns.map((p) => cleanRegex(p.source)).join("|")})$`);
    }
    return;
  });
  const first = def.options.length === 1 ? def.options[0]._zod.run : null;
  inst._zod.parse = (payload, ctx) => {
    if (first) {
      return first(payload, ctx);
    }
    let async = false;
    const results = [];
    for (const option of def.options) {
      const result = option._zod.run({
        value: payload.value,
        issues: []
      }, ctx);
      if (result instanceof Promise) {
        results.push(result);
        async = true;
      } else {
        if (result.issues.length === 0)
          return result;
        results.push(result);
      }
    }
    if (!async)
      return handleUnionResults(results, payload, inst, ctx);
    return Promise.all(results).then((results) => {
      return handleUnionResults(results, payload, inst, ctx);
    });
  };
});
var $ZodIntersection = $constructor("$ZodIntersection", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.parse = (payload, ctx) => {
    const input = payload.value;
    const left = def.left._zod.run({ value: input, issues: [] }, ctx);
    const right = def.right._zod.run({ value: input, issues: [] }, ctx);
    const async = left instanceof Promise || right instanceof Promise;
    if (async) {
      return Promise.all([left, right]).then(([left, right]) => {
        return handleIntersectionResults(payload, left, right);
      });
    }
    return handleIntersectionResults(payload, left, right);
  };
});
function mergeValues(a, b) {
  if (a === b) {
    return { valid: true, data: a };
  }
  if (a instanceof Date && b instanceof Date && +a === +b) {
    return { valid: true, data: a };
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const bKeys = Object.keys(b);
    const sharedKeys = Object.keys(a).filter((key) => bKeys.indexOf(key) !== -1);
    const newObj = { ...a, ...b };
    if (Object.prototype.hasOwnProperty.call(newObj, "__proto__"))
      delete newObj.__proto__;
    for (const key of sharedKeys) {
      if (key === "__proto__")
        continue;
      const sharedValue = mergeValues(a[key], b[key]);
      if (!sharedValue.valid) {
        return {
          valid: false,
          mergeErrorPath: [key, ...sharedValue.mergeErrorPath]
        };
      }
      newObj[key] = sharedValue.data;
    }
    return { valid: true, data: newObj };
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) {
      return { valid: false, mergeErrorPath: [] };
    }
    const newArray = [];
    for (let index = 0;index < a.length; index++) {
      const itemA = a[index];
      const itemB = b[index];
      const sharedValue = mergeValues(itemA, itemB);
      if (!sharedValue.valid) {
        return {
          valid: false,
          mergeErrorPath: [index, ...sharedValue.mergeErrorPath]
        };
      }
      newArray.push(sharedValue.data);
    }
    return { valid: true, data: newArray };
  }
  return { valid: false, mergeErrorPath: [] };
}
function handleIntersectionResults(result, left, right) {
  const unrecKeys = new Map;
  let unrecIssue;
  const keyIssues = new Map;
  const collect = (iss, side) => {
    let keys;
    if (iss.code === "unrecognized_keys" && !iss.path?.length) {
      unrecIssue ?? (unrecIssue = iss);
      keys = iss.keys;
    } else if (iss.code === "invalid_key" && iss.origin === "record" && iss.path?.length === 1) {
      const k = String(iss.path[0]);
      if (!keyIssues.has(k))
        keyIssues.set(k, iss);
      keys = [k];
    } else {
      return false;
    }
    for (const k of keys) {
      if (!unrecKeys.has(k))
        unrecKeys.set(k, {});
      unrecKeys.get(k)[side] = true;
    }
    return true;
  };
  for (const iss of left.issues) {
    if (!collect(iss, "l"))
      result.issues.push(iss);
  }
  for (const iss of right.issues) {
    if (!collect(iss, "r"))
      result.issues.push(iss);
  }
  const bothKeys = [...unrecKeys].filter(([, f]) => f.l && f.r).map(([k]) => k);
  if (bothKeys.length) {
    const aggregated = unrecIssue ? bothKeys.filter((k) => unrecIssue.keys.includes(k)) : [];
    if (aggregated.length)
      result.issues.push({ ...unrecIssue, keys: aggregated });
    for (const k of bothKeys) {
      if (!aggregated.includes(k) && keyIssues.has(k))
        result.issues.push(keyIssues.get(k));
    }
  }
  const merged = mergeValues(left.value, right.value);
  if (!merged.valid) {
    if (aborted(result))
      return result;
    throw new Error(`Unmergable intersection. Error path: ` + `${JSON.stringify(merged.mergeErrorPath)}`);
  }
  result.value = merged.data;
  return result;
}
var $ZodRecord = $constructor("$ZodRecord", (inst, def) => {
  $ZodType.init(inst, def);
  const memo = globalConfig.memoizer;
  memo?.attach(inst);
  inst._zod.parse = (payload, ctx) => {
    const input = payload.value;
    if (!isPlainObject(input)) {
      payload.issues.push({
        expected: "record",
        code: "invalid_type",
        input,
        inst
      });
      return payload;
    }
    const proms = [];
    const values = def.keyType._zod.values;
    if (values && !def.partial) {
      payload.value = memo ? memo.alloc(inst, payload, {}, ctx) : {};
      const recordKeys = new Set;
      for (const key of values) {
        if (typeof key === "string" || typeof key === "number" || typeof key === "symbol") {
          recordKeys.add(typeof key === "number" ? key.toString() : key);
          if (key === "__proto__")
            continue;
          const keyResult = def.keyType._zod.run({ value: key, issues: [] }, ctx);
          if (keyResult instanceof Promise) {
            throw new Error("Async schemas not supported in object keys currently");
          }
          if (keyResult.issues.length) {
            payload.issues.push({
              code: "invalid_key",
              origin: "record",
              issues: keyResult.issues.map((iss) => finalizeIssue(iss, ctx, config())),
              input: key,
              path: [key],
              inst
            });
            continue;
          }
          const outKey = keyResult.value;
          if (outKey === "__proto__")
            continue;
          const result = def.valueType._zod.run({ value: input[key], issues: [] }, ctx);
          if (result instanceof Promise) {
            proms.push(result.then((result) => {
              if (result.issues.length) {
                payload.issues.push(...prefixIssues(key, result.issues));
              }
              payload.value[outKey] = result.value;
            }));
          } else {
            if (result.issues.length) {
              payload.issues.push(...prefixIssues(key, result.issues));
            }
            payload.value[outKey] = result.value;
          }
        }
      }
      let unrecognized;
      for (const key in input) {
        if (!recordKeys.has(key)) {
          if (def.mode === "loose") {
            if (key === "__proto__")
              continue;
            payload.value[key] = input[key];
          } else {
            unrecognized = unrecognized ?? [];
            unrecognized.push(key);
          }
        }
      }
      if (unrecognized && unrecognized.length > 0) {
        payload.issues.push({
          code: "unrecognized_keys",
          input,
          inst,
          keys: unrecognized,
          continue: true
        });
      }
    } else {
      payload.value = memo ? memo.alloc(inst, payload, {}, ctx) : {};
      let unrecognized;
      for (const key of Reflect.ownKeys(input)) {
        if (key === "__proto__")
          continue;
        if (!Object.prototype.propertyIsEnumerable.call(input, key))
          continue;
        let keyResult = def.keyType._zod.run({ value: key, issues: [] }, ctx);
        if (keyResult instanceof Promise) {
          throw new Error("Async schemas not supported in object keys currently");
        }
        const checkNumericKey = typeof key === "string" && number.test(key) && keyResult.issues.length;
        if (checkNumericKey) {
          const retryResult = def.keyType._zod.run({ value: Number(key), issues: [] }, ctx);
          if (retryResult instanceof Promise) {
            throw new Error("Async schemas not supported in object keys currently");
          }
          if (retryResult.issues.length === 0) {
            keyResult = retryResult;
          }
        }
        if (keyResult.issues.length) {
          if (def.mode === "loose") {
            payload.value[key] = input[key];
          } else if (values) {
            unrecognized = unrecognized ?? [];
            unrecognized.push(key);
          } else {
            payload.issues.push({
              code: "invalid_key",
              origin: "record",
              issues: keyResult.issues.map((iss) => finalizeIssue(iss, ctx, config())),
              input: key,
              path: [key],
              inst
            });
          }
          continue;
        }
        const outKey = keyResult.value;
        if (outKey === "__proto__")
          continue;
        const result = def.valueType._zod.run({ value: input[key], issues: [] }, ctx);
        if (result instanceof Promise) {
          proms.push(result.then((result) => {
            if (result.issues.length) {
              payload.issues.push(...prefixIssues(key, result.issues));
            }
            payload.value[outKey] = result.value;
          }));
        } else {
          if (result.issues.length) {
            payload.issues.push(...prefixIssues(key, result.issues));
          }
          payload.value[outKey] = result.value;
        }
      }
      if (unrecognized && unrecognized.length > 0) {
        payload.issues.push({
          code: "unrecognized_keys",
          input,
          inst,
          keys: unrecognized,
          continue: true
        });
      }
    }
    if (proms.length) {
      return Promise.all(proms).then(() => payload);
    }
    return payload;
  };
});
var $ZodEnum = $constructor("$ZodEnum", (inst, def) => {
  $ZodType.init(inst, def);
  const values = getEnumValues(def.entries);
  const valuesSet = new Set(values);
  inst._zod.values = valuesSet;
  defineLazyInternal(inst, "pattern", (zod) => {
    const patternValues = getEnumValues(zod.def.entries).filter((k) => propertyKeyTypes.has(typeof k));
    return new RegExp(patternValues.length ? `^(${patternValues.map((o) => escapeRegex(o.toString())).join("|")})$` : "^[^\\s\\S]$");
  });
  inst._zod.parse = (payload, _ctx) => {
    const input = payload.value;
    if (valuesSet.has(input)) {
      return payload;
    }
    payload.issues.push({
      code: "invalid_value",
      values,
      input,
      inst
    });
    return payload;
  };
});
var $ZodLiteral = $constructor("$ZodLiteral", (inst, def) => {
  $ZodType.init(inst, def);
  const values = new Set(def.values);
  inst._zod.values = values;
  defineLazyInternal(inst, "pattern", (zod) => {
    const vals = zod.def.values;
    return new RegExp(vals.length ? `^(${vals.map((o) => typeof o === "string" ? escapeRegex(o) : o ? escapeRegex(o.toString()) : String(o)).join("|")})$` : "^[^\\s\\S]$");
  });
  inst._zod.parse = (payload, _ctx) => {
    const input = payload.value;
    if (values.has(input)) {
      return payload;
    }
    payload.issues.push({
      code: "invalid_value",
      values: def.values,
      input,
      inst
    });
    return payload;
  };
});
var $ZodTransform = $constructor("$ZodTransform", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.optin = "optional";
  globalConfig.memoizer?.guard(inst);
  inst._zod.parse = (payload, ctx) => {
    if (ctx.direction === "backward") {
      throw new $ZodEncodeError(inst.constructor.name);
    }
    const _out = def.transform(payload.value, payload);
    if (ctx.async) {
      const output = _out instanceof Promise ? _out : Promise.resolve(_out);
      return output.then((output) => {
        payload.value = output;
        return payload;
      });
    }
    if (_out instanceof Promise) {
      throw new $ZodAsyncError;
    }
    payload.value = _out;
    return payload;
  };
});
function handleOptionalResult(payload, result) {
  payload.value = result.issues.length ? undefined : result.value;
  return payload;
}
var $ZodOptional = $constructor("$ZodOptional", (inst, def) => {
  $ZodType.init(inst, def);
  defineLazyInternal(inst, "optin", (zod) => zod.def.innerType._zod.optin === "defaulted" ? "defaulted" : "optional");
  inst._zod.optout = "optional";
  defineLazyInternal(inst, "values", (zod) => {
    const values = zod.def.innerType._zod.values;
    return values ? new Set([...values, undefined]) : undefined;
  });
  defineLazyInternal(inst, "pattern", (zod) => {
    const pattern = zod.def.innerType._zod.pattern;
    return pattern ? new RegExp(`^(${cleanRegex(pattern.source)})?$`) : undefined;
  });
  inst._zod.parse = (payload, ctx) => {
    if (payload.value === undefined) {
      if (def.innerType._zod.optin !== "defaulted")
        return payload;
      const result = def.innerType._zod.run({ value: payload.value, issues: [] }, ctx);
      if (result instanceof Promise)
        return result.then((result) => handleOptionalResult(payload, result));
      return handleOptionalResult(payload, result);
    }
    return def.innerType._zod.run(payload, ctx);
  };
});
var $ZodExactOptional = $constructor("$ZodExactOptional", (inst, def) => {
  $ZodOptional.init(inst, def);
  defineLazyInternal(inst, "values", (zod) => zod.def.innerType._zod.values);
  defineLazyInternal(inst, "pattern", (zod) => zod.def.innerType._zod.pattern);
  inst._zod.parse = (payload, ctx) => {
    return def.innerType._zod.run(payload, ctx);
  };
});
var $ZodNullable = $constructor("$ZodNullable", (inst, def) => {
  $ZodType.init(inst, def);
  defineLazyInternal(inst, "optin", (zod) => zod.def.innerType._zod.optin);
  defineLazyInternal(inst, "optout", (zod) => zod.def.innerType._zod.optout);
  defineLazyInternal(inst, "pattern", (zod) => {
    const pattern = zod.def.innerType._zod.pattern;
    return pattern ? new RegExp(`^(${cleanRegex(pattern.source)}|null)$`) : undefined;
  });
  defineLazyInternal(inst, "values", (zod) => {
    return zod.def.innerType._zod.values ? new Set([...zod.def.innerType._zod.values, null]) : undefined;
  });
  inst._zod.parse = (payload, ctx) => {
    if (payload.value === null)
      return payload;
    return def.innerType._zod.run(payload, ctx);
  };
});
var $ZodDefault = $constructor("$ZodDefault", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.optin = "defaulted";
  defineLazyInternal(inst, "values", (zod) => zod.def.innerType._zod.values);
  inst._zod.parse = (payload, ctx) => {
    if (ctx.direction === "backward") {
      return def.innerType._zod.run(payload, ctx);
    }
    if (payload.value === undefined) {
      payload.value = def.defaultValue;
      return payload;
    }
    const result = def.innerType._zod.run(payload, ctx);
    if (result instanceof Promise) {
      return result.then((result) => handleDefaultResult(result, def));
    }
    return handleDefaultResult(result, def);
  };
});
function handleDefaultResult(payload, def) {
  if (payload.value === undefined) {
    payload.value = def.defaultValue;
  }
  return payload;
}
var $ZodPrefault = $constructor("$ZodPrefault", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.optin = "defaulted";
  defineLazyInternal(inst, "values", (zod) => zod.def.innerType._zod.values);
  inst._zod.parse = (payload, ctx) => {
    if (ctx.direction === "backward") {
      return def.innerType._zod.run(payload, ctx);
    }
    if (payload.value === undefined) {
      payload.value = def.defaultValue;
    }
    return def.innerType._zod.run(payload, ctx);
  };
});
var $ZodNonOptional = $constructor("$ZodNonOptional", (inst, def) => {
  $ZodType.init(inst, def);
  defineLazyInternal(inst, "values", (zod) => {
    const v = zod.def.innerType._zod.values;
    return v ? new Set([...v].filter((x) => x !== undefined)) : undefined;
  });
  inst._zod.parse = (payload, ctx) => {
    const result = def.innerType._zod.run(payload, ctx);
    if (result instanceof Promise) {
      return result.then((result) => handleNonOptionalResult(result, inst));
    }
    return handleNonOptionalResult(result, inst);
  };
});
function handleNonOptionalResult(payload, inst) {
  if (!payload.issues.length && payload.value === undefined) {
    payload.issues.push({
      code: "invalid_type",
      expected: "nonoptional",
      input: payload.value,
      inst
    });
  }
  return payload;
}
function handleCatchResult(payload, result, def, ctx) {
  if (!result.issues.length) {
    payload.value = result.value;
    if (result.memo)
      payload.memo = true;
    return payload;
  }
  payload.value = def.catchValue({
    ...result,
    value: payload.value,
    error: {
      issues: result.issues.map((iss) => finalizeIssue(iss, ctx, config()))
    },
    input: payload.value
  });
  return payload;
}
var $ZodCatch = $constructor("$ZodCatch", (inst, def) => {
  $ZodType.init(inst, def);
  defineLazyInternal(inst, "optin", (zod) => zod.def.innerType._zod.optin === "defaulted" ? "defaulted" : "optional");
  defineLazyInternal(inst, "optout", (zod) => zod.def.innerType._zod.optout);
  defineLazyInternal(inst, "values", (zod) => zod.def.innerType._zod.values);
  inst._zod.parse = (payload, ctx) => {
    if (ctx.direction === "backward") {
      return def.innerType._zod.run(payload, ctx);
    }
    const result = def.innerType._zod.run({ value: payload.value, issues: [] }, ctx);
    if (result instanceof Promise) {
      return result.then((result) => handleCatchResult(payload, result, def, ctx));
    }
    return handleCatchResult(payload, result, def, ctx);
  };
});
var $ZodPipe = $constructor("$ZodPipe", (inst, def) => {
  $ZodType.init(inst, def);
  defineLazyInternal(inst, "values", (zod) => zod.def.in._zod.values);
  defineLazyInternal(inst, "optin", (zod) => zod.def.in._zod.optin);
  defineLazyInternal(inst, "optout", (zod) => zod.def.out._zod.optout);
  defineLazyInternal(inst, "propValues", (zod) => zod.def.in._zod.propValues);
  inst._zod.parse = (payload, ctx) => {
    if (ctx.direction === "backward") {
      const right = def.out._zod.run(payload, ctx);
      if (right instanceof Promise) {
        return right.then((right) => handlePipeResult(right, def.in, ctx));
      }
      return handlePipeResult(right, def.in, ctx);
    }
    const left = def.in._zod.run(payload, ctx);
    if (left instanceof Promise) {
      return left.then((left) => handlePipeResult(left, def.out, ctx));
    }
    return handlePipeResult(left, def.out, ctx);
  };
});
function handlePipeResult(left, next, ctx) {
  if (left.issues.some((iss) => iss.code !== "unrecognized_keys")) {
    left.aborted = true;
    return left;
  }
  return next._zod.run({ value: left.value, issues: left.issues }, ctx);
}
var $ZodReadonly = $constructor("$ZodReadonly", (inst, def) => {
  $ZodType.init(inst, def);
  defineLazyInternal(inst, "propValues", (zod) => zod.def.innerType._zod.propValues);
  defineLazyInternal(inst, "values", (zod) => zod.def.innerType._zod.values);
  defineLazyInternal(inst, "optin", (zod) => zod.def.innerType?._zod?.optin);
  defineLazyInternal(inst, "optout", (zod) => zod.def.innerType?._zod?.optout);
  inst._zod.parse = (payload, ctx) => {
    if (ctx.direction === "backward") {
      return def.innerType._zod.run(payload, ctx);
    }
    const result = def.innerType._zod.run(payload, ctx);
    if (result instanceof Promise) {
      return result.then(handleReadonlyResult);
    }
    return handleReadonlyResult(result);
  };
});
function handleReadonlyResult(payload) {
  if (!payload.memo)
    payload.value = Object.freeze(payload.value);
  return payload;
}
var $ZodCustom = $constructor("$ZodCustom", (inst, def) => {
  $ZodCheck.init(inst, def);
  $ZodType.init(inst, def);
  inst._zod.parse = (payload, _) => {
    return payload;
  };
  inst._zod.check = (payload) => {
    const input = payload.value;
    const r = def.fn(input);
    if (r instanceof Promise) {
      return r.then((r) => handleRefineResult(r, payload, input, inst));
    }
    handleRefineResult(r, payload, input, inst);
    return;
  };
});
function handleRefineResult(result, payload, input, inst) {
  if (!result) {
    const _iss = {
      code: "custom",
      input,
      inst,
      path: [...inst._zod.def.path ?? []],
      continue: !inst._zod.def.abort
    };
    if (inst._zod.def.params)
      _iss.params = inst._zod.def.params;
    payload.issues.push(issue(_iss));
  }
}
// node_modules/.bun/zod@4.6.7/node_modules/zod/v4/core/memoizer.js
class $ZodCyclicError extends Error {
  constructor() {
    super(`Cannot parse a reference cycle that closes through a transform`);
    this.name = "ZodCyclicError";
  }
}
var STATE = "~memo";
var NO_ISSUES = [];
function isRef(value) {
  return value !== null && typeof value === "object";
}
function cloneIssues(issues) {
  return issues.map((iss) => iss.path ? { ...iss, path: iss.path.slice() } : { ...iss });
}
var recursive = new WeakMap;
var NONE = 0;
var ASSUMED = 1;
var PROVEN = 2;
function isRecursive(inst, stack, resolve) {
  const cached = recursive.get(inst);
  if (cached !== undefined)
    return cached ? PROVEN : NONE;
  if (stack.has(inst))
    return PROVEN;
  stack.add(inst);
  let result = NONE;
  const check = (child) => {
    if (result !== PROVEN && child?._zod) {
      const answer = isRecursive(child, stack, resolve);
      if (answer > result)
        result = answer;
    }
  };
  const shape = (sh, spread) => {
    let answer = NONE;
    for (const key of Reflect.ownKeys(sh)) {
      const desc = Object.getOwnPropertyDescriptor(sh, key);
      if (spread && !desc.enumerable)
        continue;
      const child = desc.get ? ASSUMED : desc.value?._zod ? isRecursive(desc.value, stack, resolve) : NONE;
      if (child > answer)
        answer = child;
    }
    return answer;
  };
  const merge = (answer) => {
    if (answer > result)
      result = answer;
  };
  const def = inst._zod.def;
  const kind = def.type;
  switch (kind) {
    case "object": {
      const raw = rawShape(def);
      merge(raw ? shape(raw, true) : ASSUMED);
      check(def.catchall);
      break;
    }
    case "array":
      check(def.element);
      break;
    case "tuple":
      for (const el of def.items)
        check(el);
      check(def.rest);
      break;
    case "record":
    case "map":
      check(def.keyType);
      check(def.valueType);
      break;
    case "set":
      check(def.valueType);
      break;
    case "union":
      for (const el of def.options)
        check(el);
      break;
    case "intersection":
      check(def.left);
      check(def.right);
      break;
    case "optional":
    case "nullable":
    case "default":
    case "prefault":
    case "catch":
    case "readonly":
    case "nonoptional":
    case "promise":
    case "success":
      check(def.innerType);
      break;
    case "pipe":
      check(def.in);
      check(def.out);
      break;
    case "function":
      check(def.input);
      check(def.output);
      break;
    case "lazy": {
      const inner = def._cachedInner ?? (resolve ? inst._zod.innerType : undefined);
      merge(inner ? isRecursive(inner, stack, false) : ASSUMED);
      break;
    }
    case "template_literal":
    case "string":
    case "number":
    case "int":
    case "boolean":
    case "bigint":
    case "symbol":
    case "undefined":
    case "null":
    case "void":
    case "never":
    case "any":
    case "unknown":
    case "date":
    case "nan":
    case "enum":
    case "literal":
    case "file":
    case "transform":
    case "custom":
      break;
    default: {
      for (const key in def) {
        const desc = Object.getOwnPropertyDescriptor(def, key);
        if (!desc || desc.get)
          continue;
        const value = desc.value;
        if (!value || typeof value !== "object")
          continue;
        if (value._zod)
          check(value);
        else if (Array.isArray(value))
          for (const el of value)
            check(el);
      }
    }
  }
  stack.delete(inst);
  return settle(inst, result);
}
function settle(inst, answer) {
  if (answer !== ASSUMED)
    recursive.set(inst, answer === PROVEN);
  return answer;
}
function bucketFor(state, inst) {
  let bucket = state.buckets.get(inst);
  if (!bucket) {
    bucket = new WeakMap;
    state.buckets.set(inst, bucket);
  }
  return bucket;
}
var handoff;
var open = [];
var memo = {
  alloc(_inst, payload, empty) {
    const bucket = handoff;
    if (!bucket)
      return empty;
    handoff = undefined;
    const entry = { value: empty, issues: null };
    bucket.set(payload.value, entry);
    open.push(entry);
    return empty;
  },
  guard(inst) {
    var _a;
    (_a = inst._zod).deferred ?? (_a.deferred = []);
    inst._zod.deferred.push(() => {
      const base = inst._zod.parse;
      const wrapped = (payload, ctx) => {
        if (ctx.direction !== "backward" && isBackEdge(ctx, payload.value))
          throw new $ZodCyclicError;
        return base(payload, ctx);
      };
      inst._zod.parse = wrapped;
      if (inst._zod.run === base)
        inst._zod.run = wrapped;
    });
  },
  attach(inst) {
    var _a;
    let isRecursiveInst;
    let rechecked = false;
    let lastCtx;
    let lastBucket;
    (_a = inst._zod).deferred ?? (_a.deferred = []);
    inst._zod.deferred.push(() => {
      const base = inst._zod.parse;
      const wrapped = (payload, ctx) => {
        if (isRecursiveInst === undefined) {
          const walked = isRecursive(inst, new Set, false);
          if (walked === NONE) {
            inst._zod.parse = base;
            if (inst._zod.run === wrapped)
              inst._zod.run = base;
            return base(payload, ctx);
          }
          if (walked === PROVEN || rechecked)
            isRecursiveInst = true;
          else
            rechecked = true;
        }
        const input = payload.value;
        if (!isRef(input))
          return base(payload, ctx);
        let state = ctx[STATE];
        if (!state) {
          state = { buckets: new WeakMap, backEdges: undefined };
          ctx[STATE] = state;
        }
        let bucket;
        if (lastCtx === ctx) {
          bucket = lastBucket;
        } else {
          bucket = bucketFor(state, inst);
          lastCtx = ctx;
          lastBucket = bucket;
        }
        const hit = bucket.get(input);
        if (hit) {
          payload.value = hit.value;
          if (hit.issues) {
            if (hit.issues.length)
              payload.issues.push(...cloneIssues(hit.issues));
          } else {
            payload.memo = true;
            state.backEdges ?? (state.backEdges = new WeakSet);
            state.backEdges.add(hit.value);
          }
          return payload;
        }
        handoff = bucket;
        const depth = open.length;
        const result = base(payload, ctx);
        handoff = undefined;
        const entry = open.length > depth ? open.pop() : undefined;
        if (result instanceof Promise) {
          return result.then((r) => {
            if (entry)
              entry.issues = r.issues.length ? cloneIssues(r.issues) : NO_ISSUES;
            return r;
          });
        }
        if (entry)
          entry.issues = result.issues.length ? cloneIssues(result.issues) : NO_ISSUES;
        return result;
      };
      inst._zod.parse = wrapped;
      if (inst._zod.run === base)
        inst._zod.run = wrapped;
    });
  }
};
function memoizer() {
  return memo;
}
function isBackEdge(ctx, value) {
  const backEdges = ctx[STATE]?.backEdges;
  return backEdges !== undefined && isRef(value) && backEdges.has(value);
}
// node_modules/.bun/zod@4.6.7/node_modules/zod/v4/locales/en.js
var error = () => {
  const Sizable = {
    string: { unit: "characters", verb: "to have" },
    file: { unit: "bytes", verb: "to have" },
    array: { unit: "items", verb: "to have" },
    set: { unit: "items", verb: "to have" },
    map: { unit: "entries", verb: "to have" }
  };
  function getSizing(origin) {
    return Sizable[origin] ?? null;
  }
  const FormatDictionary = {
    regex: "input",
    email: "email address",
    url: "URL",
    emoji: "emoji",
    uuid: "UUID",
    uuidv4: "UUIDv4",
    uuidv6: "UUIDv6",
    nanoid: "nanoid",
    guid: "GUID",
    cuid: "cuid",
    cuid2: "cuid2",
    ulid: "ULID",
    xid: "XID",
    ksuid: "KSUID",
    datetime: "ISO datetime",
    date: "ISO date",
    time: "ISO time",
    duration: "ISO duration",
    ipv4: "IPv4 address",
    ipv6: "IPv6 address",
    mac: "MAC address",
    cidrv4: "IPv4 range",
    cidrv6: "IPv6 range",
    base64: "base64-encoded string",
    base64url: "base64url-encoded string",
    json_string: "JSON string",
    e164: "E.164 number",
    currency_code: "currency code",
    credit_card: "credit card number",
    iban: "IBAN",
    jwt: "JWT",
    template_literal: "input"
  };
  const TypeDictionary = {
    nan: "NaN"
  };
  function getTypeName(type, input) {
    if (type === "number" && typeof input === "number" && !Number.isFinite(input)) {
      return String(input);
    }
    return TypeDictionary[type] ?? type;
  }
  return (issue) => {
    switch (issue.code) {
      case "invalid_type": {
        const expected = getTypeName(issue.expected);
        const receivedType = parsedType(issue.input);
        const received = getTypeName(receivedType, issue.input);
        return `Invalid input: expected ${expected}, received ${received}`;
      }
      case "invalid_value":
        if (issue.values.length === 1)
          return `Invalid input: expected ${stringifyPrimitive(issue.values[0])}`;
        return `Invalid option: expected one of ${joinValues(issue.values, "|")}`;
      case "too_big": {
        const adj = issue.exact ? "exactly " : issue.inclusive ? "<=" : "<";
        const sizing = getSizing(issue.origin);
        if (sizing)
          return `Too big: expected ${issue.origin ?? "value"} to have ${adj}${issue.maximum.toString()} ${sizing.unit ?? "elements"}`;
        return `Too big: expected ${issue.origin ?? "value"} to be ${adj}${issue.maximum.toString()}`;
      }
      case "too_small": {
        const adj = issue.exact ? "exactly " : issue.inclusive ? ">=" : ">";
        const sizing = getSizing(issue.origin);
        if (sizing) {
          return `Too small: expected ${issue.origin} to have ${adj}${issue.minimum.toString()} ${sizing.unit}`;
        }
        return `Too small: expected ${issue.origin} to be ${adj}${issue.minimum.toString()}`;
      }
      case "invalid_format": {
        const _issue = issue;
        if (_issue.format === "starts_with") {
          return `Invalid string: must start with "${_issue.prefix}"`;
        }
        if (_issue.format === "ends_with")
          return `Invalid string: must end with "${_issue.suffix}"`;
        if (_issue.format === "includes")
          return `Invalid string: must include "${_issue.includes}"`;
        if (_issue.format === "regex")
          return `Invalid string: must match pattern ${_issue.pattern}`;
        return `Invalid ${FormatDictionary[_issue.format] ?? issue.format}`;
      }
      case "not_multiple_of":
        return `Invalid number: must be a multiple of ${issue.divisor}`;
      case "unrecognized_keys":
        return `Unrecognized key${issue.keys.length > 1 ? "s" : ""}: ${joinValues(issue.keys, ", ")}`;
      case "invalid_key":
        return `Invalid key in ${issue.origin}`;
      case "invalid_union":
        if (issue.options && Array.isArray(issue.options) && issue.options.length > 0) {
          const opts = issue.options.map((o) => `'${o}'`).join(" | ");
          return `Invalid discriminator value. Expected ${opts}`;
        }
        if (issue.inclusive === false) {
          return "Invalid input: more than one option matched";
        }
        return "Invalid input";
      case "invalid_element":
        return `Invalid value in ${issue.origin}`;
      default:
        return `Invalid input`;
    }
  };
};
function en_default() {
  return {
    localeError: error()
  };
}
// node_modules/.bun/zod@4.6.7/node_modules/zod/v4/core/registries.js
var _a2;
class $ZodRegistry {
  constructor() {
    this._map = new WeakMap;
    this._idmap = new Map;
  }
  add(schema, ..._meta) {
    const meta = _meta[0];
    this._map.set(schema, meta);
    if (meta && typeof meta === "object" && "id" in meta) {
      this._idmap.set(meta.id, schema);
    }
    return this;
  }
  clear() {
    this._map = new WeakMap;
    this._idmap = new Map;
    return this;
  }
  remove(schema) {
    const meta = this._map.get(schema);
    if (meta && typeof meta === "object" && "id" in meta) {
      this._idmap.delete(meta.id);
    }
    this._map.delete(schema);
    return this;
  }
  get(schema) {
    const p = schema._zod.parent;
    if (p) {
      const pm = { ...this.get(p) ?? {} };
      delete pm.id;
      const f = { ...pm, ...this._map.get(schema) };
      return Object.keys(f).length ? f : undefined;
    }
    return this._map.get(schema);
  }
  has(schema) {
    return this._map.has(schema);
  }
}
function registry() {
  return new $ZodRegistry;
}
(_a2 = globalThis).__zod_globalRegistry ?? (_a2.__zod_globalRegistry = registry());
var globalRegistry = globalThis.__zod_globalRegistry;
// node_modules/.bun/zod@4.6.7/node_modules/zod/v4/core/api.js
function snapshotChecks(def) {
  if (def.checks)
    def.checks = [...def.checks];
  return def;
}
function _string(Class, params) {
  return new Class(snapshotChecks({ type: "string", ...normalizeParams(params) }));
}
function _email(Class, params) {
  return new Class({
    type: "string",
    format: "email",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _guid(Class, params) {
  return new Class({
    type: "string",
    format: "guid",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _uuid(Class, params) {
  return new Class({
    type: "string",
    format: "uuid",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _uuidv4(Class, params) {
  return new Class({
    type: "string",
    format: "uuid",
    check: "string_format",
    abort: false,
    version: "v4",
    ...normalizeParams(params)
  });
}
function _uuidv6(Class, params) {
  return new Class({
    type: "string",
    format: "uuid",
    check: "string_format",
    abort: false,
    version: "v6",
    ...normalizeParams(params)
  });
}
function _uuidv7(Class, params) {
  return new Class({
    type: "string",
    format: "uuid",
    check: "string_format",
    abort: false,
    version: "v7",
    ...normalizeParams(params)
  });
}
function _url(Class, params) {
  return new Class({
    type: "string",
    format: "url",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _emoji2(Class, params) {
  return new Class({
    type: "string",
    format: "emoji",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _nanoid(Class, params) {
  return new Class({
    type: "string",
    format: "nanoid",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _cuid(Class, params) {
  return new Class({
    type: "string",
    format: "cuid",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _cuid2(Class, params) {
  return new Class({
    type: "string",
    format: "cuid2",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _ulid(Class, params) {
  return new Class({
    type: "string",
    format: "ulid",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _xid(Class, params) {
  return new Class({
    type: "string",
    format: "xid",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _ksuid(Class, params) {
  return new Class({
    type: "string",
    format: "ksuid",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _ipv4(Class, params) {
  return new Class({
    type: "string",
    format: "ipv4",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _ipv6(Class, params) {
  return new Class({
    type: "string",
    format: "ipv6",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _cidrv4(Class, params) {
  return new Class({
    type: "string",
    format: "cidrv4",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _cidrv6(Class, params) {
  return new Class({
    type: "string",
    format: "cidrv6",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _base64(Class, params) {
  return new Class({
    type: "string",
    format: "base64",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _base64url(Class, params) {
  return new Class({
    type: "string",
    format: "base64url",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _e164(Class, params) {
  return new Class({
    type: "string",
    format: "e164",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _jwt(Class, params) {
  return new Class({
    type: "string",
    format: "jwt",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _isoDateTime(Class, params) {
  return new Class({
    type: "string",
    format: "datetime",
    check: "string_format",
    offset: false,
    local: false,
    precision: null,
    ...normalizeParams(params)
  });
}
function _isoDate(Class, params) {
  return new Class({
    type: "string",
    format: "date",
    check: "string_format",
    ...normalizeParams(params)
  });
}
function _isoTime(Class, params) {
  return new Class({
    type: "string",
    format: "time",
    check: "string_format",
    precision: null,
    ...normalizeParams(params)
  });
}
function _isoDuration(Class, params) {
  return new Class({
    type: "string",
    format: "duration",
    check: "string_format",
    ...normalizeParams(params)
  });
}
function _number(Class, params) {
  return new Class(snapshotChecks({ type: "number", checks: [], ...normalizeParams(params) }));
}
function _int(Class, params) {
  return new Class({
    type: "number",
    check: "number_format",
    abort: false,
    format: "safeint",
    ...normalizeParams(params)
  });
}
function _boolean(Class, params) {
  return new Class({
    type: "boolean",
    ...normalizeParams(params)
  });
}
function _unknown(Class) {
  return new Class({
    type: "unknown"
  });
}
function _never(Class, params) {
  return new Class({
    type: "never",
    ...normalizeParams(params)
  });
}
function _lt(value, params) {
  return new $ZodCheckLessThan({
    check: "less_than",
    ...normalizeParams(params),
    value,
    inclusive: false
  });
}
function _lte(value, params) {
  return new $ZodCheckLessThan({
    check: "less_than",
    ...normalizeParams(params),
    value,
    inclusive: true
  });
}
function _gt(value, params) {
  return new $ZodCheckGreaterThan({
    check: "greater_than",
    ...normalizeParams(params),
    value,
    inclusive: false
  });
}
function _gte(value, params) {
  return new $ZodCheckGreaterThan({
    check: "greater_than",
    ...normalizeParams(params),
    value,
    inclusive: true
  });
}
function _multipleOf(value, params) {
  return new $ZodCheckMultipleOf({
    check: "multiple_of",
    ...normalizeParams(params),
    value
  });
}
function _maxLength(maximum, params) {
  const ch = new $ZodCheckMaxLength({
    check: "max_length",
    ...normalizeParams(params),
    maximum
  });
  return ch;
}
function _minLength(minimum, params) {
  return new $ZodCheckMinLength({
    check: "min_length",
    ...normalizeParams(params),
    minimum
  });
}
function _length(length, params) {
  return new $ZodCheckLengthEquals({
    check: "length_equals",
    ...normalizeParams(params),
    length
  });
}
function _regex(pattern, params) {
  return new $ZodCheckRegex({
    check: "string_format",
    format: "regex",
    ...normalizeParams(params),
    pattern
  });
}
function _lowercase(params) {
  return new $ZodCheckLowerCase({
    check: "string_format",
    format: "lowercase",
    ...normalizeParams(params)
  });
}
function _uppercase(params) {
  return new $ZodCheckUpperCase({
    check: "string_format",
    format: "uppercase",
    ...normalizeParams(params)
  });
}
function _includes(includes, params) {
  return new $ZodCheckIncludes({
    check: "string_format",
    format: "includes",
    ...normalizeParams(params),
    includes
  });
}
function _startsWith(prefix, params) {
  return new $ZodCheckStartsWith({
    check: "string_format",
    format: "starts_with",
    ...normalizeParams(params),
    prefix
  });
}
function _endsWith(suffix, params) {
  return new $ZodCheckEndsWith({
    check: "string_format",
    format: "ends_with",
    ...normalizeParams(params),
    suffix
  });
}
function _overwrite(tx) {
  return new $ZodCheckOverwrite({
    check: "overwrite",
    tx
  });
}
function _normalize(form) {
  return _overwrite((input) => input.normalize(form));
}
function _trim() {
  return _overwrite((input) => input.trim());
}
function _toLowerCase() {
  return _overwrite((input) => input.toLowerCase());
}
function _toUpperCase() {
  return _overwrite((input) => input.toUpperCase());
}
function _slugify() {
  return _overwrite((input) => slugify(input));
}
function _array(Class, element, params) {
  return new Class({
    type: "array",
    element,
    ...normalizeParams(params)
  });
}
function _refine(Class, fn, _params) {
  const schema = new Class({
    type: "custom",
    check: "custom",
    fn,
    ...normalizeParams(_params)
  });
  return schema;
}
function _superRefine(fn, params) {
  const ch = _check((payload) => {
    payload.addIssue = (issue2) => {
      if (typeof issue2 === "string") {
        payload.issues.push(issue(issue2, payload.value, ch._zod.def));
      } else {
        const _issue = issue2;
        if (_issue.fatal)
          _issue.continue = false;
        _issue.code ?? (_issue.code = "custom");
        if (!"input" in _issue)
          _issue.input = payload.value;
        _issue.inst ?? (_issue.inst = ch);
        _issue.continue ?? (_issue.continue = !ch._zod.def.abort);
        payload.issues.push(issue(_issue));
      }
    };
    return fn(payload.value, payload);
  }, params);
  return ch;
}
function _check(fn, params) {
  const ch = new $ZodCheck({
    check: "custom",
    ...normalizeParams(params)
  });
  ch._zod.check = fn;
  return ch;
}
// node_modules/.bun/zod@4.6.7/node_modules/zod/v4/core/to-json-schema.js
function assignProps(target, ...sources) {
  for (const source of sources) {
    for (const key of Reflect.ownKeys(source)) {
      if (Object.prototype.propertyIsEnumerable.call(source, key)) {
        assignProp(target, key, source[key]);
      }
    }
  }
  return target;
}
function initializeContext(params) {
  let target = params?.target ?? "draft-2020-12";
  if (target === "draft-4")
    target = "draft-04";
  if (target === "draft-7")
    target = "draft-07";
  return {
    processors: params.processors ?? {},
    metadataRegistry: params?.metadata ?? globalRegistry,
    target,
    unrepresentable: params?.unrepresentable ?? "throw",
    override: params?.override ?? (() => {}),
    io: params?.io ?? "output",
    counter: 0,
    seen: new Map,
    sharedDefsExtractedFor: undefined,
    sharedEmitDoneFor: undefined,
    cycles: params?.cycles ?? "ref",
    reused: params?.reused ?? "inline",
    intersections: [],
    deferred: [],
    external: params?.external ?? undefined
  };
}
function handleUnrepresentable(schema, ctx, json, params, message) {
  const result = typeof ctx.unrepresentable === "function" ? ctx.unrepresentable({ zodSchema: schema, path: params.path, message }) : ctx.unrepresentable;
  if (result === "any")
    return false;
  if (result === undefined || result === "throw")
    throw new Error(message);
  Object.assign(json, result);
  return true;
}
function processSchema(schema, ctx, _params = { path: [], schemaPath: [] }) {
  var _a;
  const def = schema._zod.def;
  const seen = ctx.seen.get(schema);
  if (seen) {
    seen.count++;
    const isCycle = _params.schemaPath.includes(schema);
    if (isCycle) {
      seen.cycle = _params.path;
    }
    return seen.schema;
  }
  const result = { schema: {}, count: 1, cycle: undefined, path: _params.path };
  ctx.seen.set(schema, result);
  ctx.sharedDefsExtractedFor = undefined;
  ctx.sharedEmitDoneFor = undefined;
  const overrideSchema = schema._zod.toJSONSchema?.();
  if (overrideSchema) {
    result.schema = overrideSchema;
  } else {
    const params = {
      ..._params,
      schemaPath: [..._params.schemaPath, schema],
      path: _params.path
    };
    if (schema._zod.processJSONSchema) {
      schema._zod.processJSONSchema(ctx, result.schema, params);
    } else {
      const _json = result.schema;
      const processor = ctx.processors[def.type];
      if (!processor) {
        throw new Error(`[toJSONSchema]: Non-representable type encountered: ${def.type}`);
      }
      processor(schema, ctx, _json, params);
    }
    const parent = schema._zod.parent;
    if (parent) {
      if (!result.ref)
        result.ref = parent;
      processSchema(parent, ctx, params);
      ctx.seen.get(parent).isParent = true;
    }
  }
  const meta = ctx.metadataRegistry.get(schema);
  if (meta)
    assignProps(result.schema, meta);
  if (ctx.io === "input" && isTransforming(schema)) {
    delete result.schema.examples;
    delete result.schema.default;
  }
  if (ctx.io === "input" && "_prefault" in result.schema)
    (_a = result.schema).default ?? (_a.default = result.schema._prefault);
  delete result.schema._prefault;
  const _result = ctx.seen.get(schema);
  return _result.schema;
}
function encodeJSONPointerSegment(segment) {
  return segment.replace(/~/g, "~0").replace(/\//g, "~1");
}
function extractDefs(ctx, schema) {
  const root = ctx.seen.get(schema);
  if (!root)
    throw new Error("Unprocessed schema. This is a bug in Zod.");
  if (ctx.external && ctx.sharedDefsExtractedFor === ctx.external)
    return;
  const idToSchema = new Map;
  for (const entry of ctx.seen.entries()) {
    const id = ctx.metadataRegistry.get(entry[0])?.id;
    if (id) {
      const existing = idToSchema.get(id);
      if (existing && existing !== entry[0]) {
        throw new Error(`Duplicate schema id "${id}" detected during JSON Schema conversion. Two different schemas cannot share the same id when converted together.`);
      }
      idToSchema.set(id, entry[0]);
    }
  }
  const makeURI = (entry) => {
    const defsSegment = ctx.target === "draft-2020-12" ? "$defs" : "definitions";
    if (ctx.external) {
      const externalId = ctx.external.registry.get(entry[0])?.id;
      const uriGenerator = ctx.external.uri ?? ((id) => id);
      if (externalId) {
        return { ref: uriGenerator(externalId) };
      }
      const id = entry[1].defId ?? entry[1].schema.id ?? `schema${ctx.counter++}`;
      entry[1].defId = id;
      return { defId: id, ref: `${uriGenerator("__shared")}#/${defsSegment}/${encodeJSONPointerSegment(id)}` };
    }
    const uriPrefix = `#`;
    const defUriPrefix = `${uriPrefix}/${defsSegment}/`;
    if (entry[1] === root && !entry[1].schema.id) {
      return { ref: uriPrefix };
    }
    const defId = entry[1].schema.id ?? `__schema${ctx.counter++}`;
    return { defId, ref: defUriPrefix + encodeJSONPointerSegment(defId) };
  };
  const extractToDef = (entry) => {
    if (entry[1].schema.$ref) {
      return;
    }
    const seen = entry[1];
    const { ref, defId } = makeURI(entry);
    seen.def = { ...seen.schema };
    if (defId)
      seen.defId = defId;
    const schema = seen.schema;
    for (const key in schema) {
      delete schema[key];
    }
    schema.$ref = ref;
  };
  if (ctx.cycles === "throw") {
    for (const entry of ctx.seen.entries()) {
      const seen = entry[1];
      if (seen.cycle) {
        throw new Error("Cycle detected: " + `#/${seen.cycle?.join("/")}/<root>` + '\n\nSet the `cycles` parameter to `"ref"` to resolve cyclical schemas with defs.');
      }
    }
  }
  for (const entry of ctx.seen.entries()) {
    const seen = entry[1];
    if (schema === entry[0]) {
      extractToDef(entry);
      continue;
    }
    if (ctx.external) {
      const ext = ctx.external.registry.get(entry[0])?.id;
      if (schema !== entry[0] && ext) {
        extractToDef(entry);
        continue;
      }
    }
    const id = ctx.metadataRegistry.get(entry[0])?.id;
    if (id) {
      extractToDef(entry);
      continue;
    }
    if (seen.cycle) {
      extractToDef(entry);
      continue;
    }
    if (seen.count > 1) {
      if (ctx.reused === "ref") {
        extractToDef(entry);
      }
    }
  }
  if (ctx.external)
    ctx.sharedDefsExtractedFor = ctx.external;
}
function compactTypeUnion(schema) {
  const options = schema.anyOf;
  if (!Array.isArray(options) || options.length === 0 || schema.type !== undefined)
    return;
  const types = [];
  for (const option of options) {
    if (!option || typeof option !== "object")
      return;
    compactTypeUnion(option);
    const keys = Object.keys(option);
    if (keys.length !== 1 || keys[0] !== "type")
      return;
    const type = option.type;
    for (const member of Array.isArray(type) ? type : [type]) {
      if (typeof member !== "string")
        return;
      if (!types.includes(member))
        types.push(member);
    }
  }
  delete schema.anyOf;
  schema.type = types.length === 1 ? types[0] : types;
}
var FOLDABLE_KEYS = new Set(["type", "properties", "required", "additionalProperties"]);
var UNION_KEYS = ["oneOf", "anyOf"];
function undeclaredConstraint(member) {
  const extra = member.additionalProperties;
  if (extra === undefined || extra === false || typeof extra !== "object" || extra === null)
    return null;
  return Object.keys(extra).length ? extra : null;
}
function foldObjects(members) {
  const objects = [];
  for (const member of members) {
    if (typeof member !== "object" || member.type !== "object")
      return null;
    for (const key in member) {
      if (!FOLDABLE_KEYS.has(key))
        return null;
    }
    objects.push(member);
  }
  const properties = {};
  const required = new Set;
  for (const object of objects) {
    for (const key in object.properties) {
      if (Object.prototype.hasOwnProperty.call(properties, key))
        continue;
      const parts = [];
      for (const other of objects) {
        const part = other.properties?.[key] ?? undeclaredConstraint(other);
        if (part === null || part === undefined)
          continue;
        if (!parts.some((seen) => JSON.stringify(seen) === JSON.stringify(part)))
          parts.push(part);
      }
      const merged = parts.length === 1 ? parts[0] : foldObjects(parts) ?? { allOf: parts };
      assignProp(properties, key, merged);
    }
    for (const key of object.required ?? [])
      required.add(key);
  }
  const folded = { type: "object", properties };
  if (required.size)
    folded.required = [...required];
  if (objects.every((object) => object.additionalProperties === false)) {
    folded.additionalProperties = false;
  } else {
    const constraints = [];
    for (const object of objects) {
      const constraint = undeclaredConstraint(object);
      if (constraint && !constraints.some((seen) => JSON.stringify(seen) === JSON.stringify(constraint)))
        constraints.push(constraint);
    }
    if (constraints.length === 1)
      folded.additionalProperties = constraints[0];
    else if (constraints.length > 1)
      folded.additionalProperties = { allOf: constraints };
  }
  return folded;
}
function foldIntersection(json) {
  const allOf = json.allOf;
  if (!Array.isArray(allOf) || allOf.length < 2)
    return;
  for (const key of FOLDABLE_KEYS)
    if (key in json)
      return;
  const unions = allOf.filter((m) => UNION_KEYS.some((k) => Array.isArray(m[k])));
  let folded = null;
  if (!unions.length) {
    folded = foldObjects(allOf);
  } else {
    const union = unions[0];
    const keyword = UNION_KEYS.find((k) => Array.isArray(union[k]));
    if (Object.keys(union).length !== 1)
      return;
    const rest = allOf.filter((m) => m !== union);
    const branches = union[keyword].map((branch) => foldObjects([...rest, branch]));
    if (branches.some((b) => !b))
      return;
    folded = { [keyword]: branches };
  }
  if (!folded)
    return;
  delete json.allOf;
  assignProps(json, folded);
}
function finalize(ctx, schema) {
  const root = ctx.seen.get(schema);
  if (!root)
    throw new Error("Unprocessed schema. This is a bug in Zod.");
  const flattenRef = (zodSchema) => {
    const seen = ctx.seen.get(zodSchema);
    if (seen.ref === null)
      return;
    const schema = seen.def ?? seen.schema;
    const _cached = { ...schema };
    const ref = seen.ref;
    seen.ref = null;
    if (ref) {
      flattenRef(ref);
      const refSeen = ctx.seen.get(ref);
      const refSchema = refSeen.schema;
      if (refSchema.$ref && (ctx.target === "draft-07" || ctx.target === "draft-04" || ctx.target === "openapi-3.0")) {
        schema.allOf = schema.allOf ?? [];
        schema.allOf.push(refSchema);
      } else {
        assignProps(schema, refSchema);
      }
      assignProps(schema, _cached);
      const isParentRef = zodSchema._zod.parent === ref;
      if (isParentRef) {
        for (const key in schema) {
          if (key === "$ref" || key === "allOf")
            continue;
          if (!(key in _cached)) {
            delete schema[key];
          }
        }
      }
      if (refSchema.$ref && refSeen.def) {
        for (const key in schema) {
          if (key === "$ref" || key === "allOf")
            continue;
          if (key in refSeen.def && JSON.stringify(schema[key]) === JSON.stringify(refSeen.def[key])) {
            delete schema[key];
          }
        }
      }
    }
    const parent = zodSchema._zod.parent;
    if (parent && parent !== ref) {
      flattenRef(parent);
      const parentSeen = ctx.seen.get(parent);
      if (parentSeen?.schema.$ref) {
        schema.$ref = parentSeen.schema.$ref;
        if (parentSeen.def) {
          for (const key in schema) {
            if (key === "$ref" || key === "allOf")
              continue;
            if (key in parentSeen.def && JSON.stringify(schema[key]) === JSON.stringify(parentSeen.def[key])) {
              delete schema[key];
            }
          }
        }
      }
    }
    ctx.override({
      zodSchema,
      jsonSchema: schema,
      path: seen.path ?? []
    });
  };
  if (!ctx.external || ctx.sharedEmitDoneFor !== ctx.external) {
    for (const entry of [...ctx.seen.entries()].reverse()) {
      flattenRef(entry[0]);
    }
    if (ctx.target !== "openapi-3.0") {
      for (const entry of ctx.seen.entries()) {
        compactTypeUnion(entry[1].def ?? entry[1].schema);
      }
    }
    for (const rewrite of ctx.deferred)
      rewrite();
    if (ctx.intersections.length) {
      const carriers = new Map;
      for (const seen of ctx.seen.values()) {
        for (const json of [seen.schema, seen.def]) {
          const allOf = json?.allOf;
          if (!Array.isArray(allOf))
            continue;
          const existing = carriers.get(allOf);
          if (existing)
            existing.push(json);
          else
            carriers.set(allOf, [json]);
        }
      }
      for (const allOf of ctx.intersections) {
        for (const json of carriers.get(allOf) ?? [])
          foldIntersection(json);
      }
    }
  }
  const result = {};
  if (ctx.target === "draft-2020-12") {
    result.$schema = "https://json-schema.org/draft/2020-12/schema";
  } else if (ctx.target === "draft-07") {
    result.$schema = "http://json-schema.org/draft-07/schema#";
  } else if (ctx.target === "draft-04") {
    result.$schema = "http://json-schema.org/draft-04/schema#";
  } else if (ctx.target === "openapi-3.0") {}
  if (ctx.external?.uri) {
    const id = ctx.external.registry.get(schema)?.id;
    if (!id)
      throw new Error("Schema is missing an `id` property");
    result.$id = ctx.external.uri(id);
  }
  assignProps(result, root.defId ? root.schema : root.def ?? root.schema);
  const rootMetaId = ctx.metadataRegistry.get(schema)?.id;
  if (rootMetaId !== undefined && result.id === rootMetaId)
    delete result.id;
  const defs = ctx.external?.defs ?? {};
  if (!ctx.external || ctx.sharedEmitDoneFor !== ctx.external) {
    for (const entry of ctx.seen.entries()) {
      const seen = entry[1];
      if (seen.def && seen.defId) {
        if (seen.def.id === seen.defId)
          delete seen.def.id;
        assignProp(defs, seen.defId, seen.def);
      }
    }
  }
  if (ctx.external)
    ctx.sharedEmitDoneFor = ctx.external;
  if (ctx.external) {} else {
    if (Object.keys(defs).length > 0) {
      if (ctx.target === "draft-2020-12") {
        result.$defs = defs;
      } else {
        result.definitions = defs;
      }
    }
  }
  try {
    const finalized = JSON.parse(JSON.stringify(result));
    Object.defineProperty(finalized, "~standard", {
      value: {
        ...schema["~standard"],
        jsonSchema: {
          input: createStandardJSONSchemaMethod(schema, "input", ctx.processors),
          output: createStandardJSONSchemaMethod(schema, "output", ctx.processors)
        }
      },
      enumerable: false,
      writable: false
    });
    return finalized;
  } catch (_err) {
    throw new Error("Error converting schema to JSON.");
  }
}
function isTransforming(_schema, _ctx) {
  const ctx = _ctx ?? { seen: new Set };
  if (ctx.seen.has(_schema))
    return false;
  ctx.seen.add(_schema);
  const def = _schema._zod.def;
  if (def.type === "transform")
    return true;
  if (def.type === "array")
    return isTransforming(def.element, ctx);
  if (def.type === "set")
    return isTransforming(def.valueType, ctx);
  if (def.type === "lazy")
    return isTransforming(def.getter(), ctx);
  if (def.type === "promise" || def.type === "optional" || def.type === "nonoptional" || def.type === "nullable" || def.type === "readonly" || def.type === "default" || def.type === "prefault" || def.type === "catch") {
    return isTransforming(def.innerType, ctx);
  }
  if (def.type === "intersection") {
    return isTransforming(def.left, ctx) || isTransforming(def.right, ctx);
  }
  if (def.type === "record" || def.type === "map") {
    return isTransforming(def.keyType, ctx) || isTransforming(def.valueType, ctx);
  }
  if (def.type === "pipe") {
    if (_schema._zod.traits.has("$ZodCodec"))
      return true;
    return isTransforming(def.in, ctx) || isTransforming(def.out, ctx);
  }
  if (def.type === "object") {
    for (const key in def.shape) {
      if (isTransforming(def.shape[key], ctx))
        return true;
    }
    return false;
  }
  if (def.type === "union") {
    for (const option of def.options) {
      if (isTransforming(option, ctx))
        return true;
    }
    return false;
  }
  if (def.type === "tuple") {
    for (const item of def.items) {
      if (isTransforming(item, ctx))
        return true;
    }
    if (def.rest && isTransforming(def.rest, ctx))
      return true;
    return false;
  }
  return false;
}
var createToJSONSchemaMethod = (schema, processors = {}) => (params) => {
  const ctx = initializeContext({ ...params, processors });
  processSchema(schema, ctx);
  extractDefs(ctx, schema);
  return finalize(ctx, schema);
};
var createStandardJSONSchemaMethod = (schema, io, processors = {}) => (params) => {
  const { libraryOptions, target } = params ?? {};
  const ctx = initializeContext({ ...libraryOptions ?? {}, target, io, processors });
  processSchema(schema, ctx);
  extractDefs(ctx, schema);
  return finalize(ctx, schema);
};
// node_modules/.bun/zod@4.6.7/node_modules/zod/v4/core/json-schema-processors.js
var narrowMin = (agg, key, value) => {
  if (agg[key] === undefined || value > agg[key])
    agg[key] = value;
};
var narrowMax = (agg, key, value) => {
  if (agg[key] === undefined || value < agg[key])
    agg[key] = value;
};
var narrowBoth = (agg, value) => {
  narrowMin(agg, "minimum", value);
  narrowMax(agg, "maximum", value);
};
var addDivisor = (agg, value) => {
  agg.multipleOf ?? (agg.multipleOf = []);
  if (!agg.multipleOf.includes(value))
    agg.multipleOf.push(value);
};
var addPattern = (agg, pattern) => {
  agg.patterns ?? (agg.patterns = new Set);
  agg.patterns.add(pattern);
};
var intersectMime = (agg, mime) => {
  agg.mime = agg.mime ? agg.mime.filter((m) => mime.includes(m)) : [...mime];
};
var setFormat = (agg, format) => {
  agg.format = format;
  if (format.includes("int"))
    agg.isInt = true;
};
var minContributor = (agg, def) => narrowMin(agg, "minimum", def.minimum);
var maxContributor = (agg, def) => narrowMax(agg, "maximum", def.maximum);
var formatContributor = (ranges) => (agg, def) => {
  setFormat(agg, def.format);
  const [minimum, maximum] = ranges[def.format];
  narrowMin(agg, "minimum", minimum);
  narrowMax(agg, "maximum", maximum);
};
var contributors = {
  greater_than: (agg, def) => narrowMin(agg, def.inclusive ? "minimum" : "exclusiveMinimum", def.value),
  less_than: (agg, def) => narrowMax(agg, def.inclusive ? "maximum" : "exclusiveMaximum", def.value),
  multiple_of: (agg, def) => addDivisor(agg, def.value),
  number_format: formatContributor(NUMBER_FORMAT_RANGES),
  bigint_format: formatContributor(BIGINT_FORMAT_RANGES),
  min_length: minContributor,
  max_length: maxContributor,
  length_equals: (agg, def) => narrowBoth(agg, def.length),
  min_size: minContributor,
  max_size: maxContributor,
  size_equals: (agg, def) => narrowBoth(agg, def.size),
  string_format: (agg, def) => {
    setFormat(agg, def.format);
    if (def.pattern)
      addPattern(agg, def.pattern);
    if (def.format === "base64" || def.format === "base64url")
      agg.contentEncoding = def.format;
    if (def.local || def.precision === -1)
      agg.laxFormat = true;
  },
  mime_type: (agg, def) => intersectMime(agg, def.mime)
};
function aggregateChecks(schema) {
  const agg = {};
  const def = schema._zod.def;
  const list = schema._zod.traits.has("$ZodCheck") ? [schema, ...def.checks ?? []] : def.checks ?? [];
  for (const ch of list)
    contributors[ch._zod.def.check]?.(agg, ch._zod.def);
  const bag = schema._zod.bag;
  if (bag.minimum !== undefined)
    narrowMin(agg, "minimum", bag.minimum);
  if (bag.exclusiveMinimum !== undefined)
    narrowMin(agg, "exclusiveMinimum", bag.exclusiveMinimum);
  if (bag.maximum !== undefined)
    narrowMax(agg, "maximum", bag.maximum);
  if (bag.exclusiveMaximum !== undefined)
    narrowMax(agg, "exclusiveMaximum", bag.exclusiveMaximum);
  if (bag.multipleOf !== undefined)
    addDivisor(agg, bag.multipleOf);
  if (bag.format !== undefined) {
    agg.format ?? (agg.format = bag.format);
    if (bag.format.includes("int"))
      agg.isInt = true;
  }
  if (bag.mime)
    intersectMime(agg, bag.mime);
  for (const pattern of bag.patterns ?? [])
    addPattern(agg, pattern);
  return agg;
}
var formatMap = {
  guid: "uuid",
  url: "uri",
  datetime: "date-time",
  json_string: "json-string",
  regex: ""
};
var exactPatterns = new Map([
  [base64Charset, base64],
  [base64urlCharset, base64url]
]);
var exactPattern = (p) => exactPatterns.get(p) ?? p;
var stringProcessor = (schema, ctx, _json, _params) => {
  const json = _json;
  json.type = "string";
  const { minimum, maximum, format, patterns, contentEncoding, laxFormat } = aggregateChecks(schema);
  if (typeof minimum === "number")
    json.minLength = minimum;
  if (typeof maximum === "number")
    json.maxLength = maximum;
  if (format) {
    json.format = formatMap[format] ?? format;
    if (json.format === "")
      delete json.format;
    if (format === "time" || laxFormat) {
      delete json.format;
    }
  }
  if (contentEncoding)
    json.contentEncoding = contentEncoding;
  if (patterns && patterns.size > 0) {
    const patternList = [...patterns].map(exactPattern);
    if (patternList.length === 1)
      json.pattern = patternList[0].source;
    else if (patternList.length > 1) {
      json.allOf = [
        ...patternList.map((regex) => ({
          ...ctx.target === "draft-07" || ctx.target === "draft-04" || ctx.target === "openapi-3.0" ? { type: "string" } : {},
          pattern: regex.source
        }))
      ];
    }
  }
};
var numberProcessor = (schema, ctx, _json, params) => {
  const json = _json;
  const { minimum, maximum, multipleOf, exclusiveMaximum, exclusiveMinimum, isInt } = aggregateChecks(schema);
  json.type = isInt ? "integer" : "number";
  const exMin = typeof exclusiveMinimum === "number" && exclusiveMinimum >= (minimum ?? Number.NEGATIVE_INFINITY);
  const exMax = typeof exclusiveMaximum === "number" && exclusiveMaximum <= (maximum ?? Number.POSITIVE_INFINITY);
  const legacy = ctx.target === "draft-04" || ctx.target === "openapi-3.0";
  if (exMin) {
    if (legacy) {
      json.minimum = exclusiveMinimum;
      json.exclusiveMinimum = true;
    } else {
      json.exclusiveMinimum = exclusiveMinimum;
    }
  } else if (typeof minimum === "number") {
    json.minimum = minimum;
  }
  if (exMax) {
    if (legacy) {
      json.maximum = exclusiveMaximum;
      json.exclusiveMaximum = true;
    } else {
      json.exclusiveMaximum = exclusiveMaximum;
    }
  } else if (typeof maximum === "number") {
    json.maximum = maximum;
  }
  if (multipleOf) {
    const divisors = new Set;
    for (const divisor of multipleOf) {
      if (Number.isFinite(divisor) && divisor !== 0)
        divisors.add(Math.abs(divisor));
      else
        handleUnrepresentable(schema, ctx, json, params, `A multipleOf divisor of ${divisor} cannot be represented in JSON Schema`);
    }
    const [first, ...rest] = divisors;
    if (first !== undefined)
      json.multipleOf = first;
    if (rest.length)
      json.allOf = [...json.allOf ?? [], ...rest.map((m) => ({ multipleOf: m }))];
  }
};
var booleanProcessor = (_schema, _ctx, json, _params) => {
  json.type = "boolean";
};
var neverProcessor = (_schema, _ctx, json, _params) => {
  json.not = {};
};
var unknownProcessor = (_schema, _ctx, _json, _params) => {};
var enumProcessor = (schema, _ctx, json, _params) => {
  const def = schema._zod.def;
  const values = getEnumValues(def.entries);
  if (values.length === 0) {
    json.not = {};
    return;
  }
  if (values.every((v) => typeof v === "number"))
    json.type = "number";
  if (values.every((v) => typeof v === "string"))
    json.type = "string";
  json.enum = values;
};
var literalProcessor = (schema, ctx, json, params) => {
  const def = schema._zod.def;
  if (def.values.length === 0) {
    json.not = {};
    return;
  }
  const vals = [];
  for (const val of def.values) {
    if (val === undefined) {
      if (handleUnrepresentable(schema, ctx, json, params, "Literal `undefined` cannot be represented in JSON Schema"))
        return;
    } else if (typeof val === "bigint") {
      if (handleUnrepresentable(schema, ctx, json, params, "BigInt literals cannot be represented in JSON Schema"))
        return;
      vals.push(Number(val));
    } else {
      vals.push(val);
    }
  }
  if (vals.length === 0) {} else if (vals.length === 1) {
    const val = vals[0];
    json.type = val === null ? "null" : typeof val;
    if (ctx.target === "draft-04" || ctx.target === "openapi-3.0") {
      json.enum = [val];
    } else {
      json.const = val;
    }
  } else {
    if (vals.every((v) => typeof v === "number"))
      json.type = "number";
    if (vals.every((v) => typeof v === "string"))
      json.type = "string";
    if (vals.every((v) => typeof v === "boolean"))
      json.type = "boolean";
    if (vals.every((v) => v === null))
      json.type = "null";
    json.enum = vals;
  }
};
var customProcessor = (schema, ctx, json, params) => {
  handleUnrepresentable(schema, ctx, json, params, "Custom types cannot be represented in JSON Schema");
};
var transformProcessor = (schema, ctx, json, params) => {
  handleUnrepresentable(schema, ctx, json, params, "Transforms cannot be represented in JSON Schema");
};
var arrayProcessor = (schema, ctx, _json, params) => {
  const json = _json;
  const def = schema._zod.def;
  const { minimum, maximum } = aggregateChecks(schema);
  if (typeof minimum === "number")
    json.minItems = minimum;
  if (typeof maximum === "number")
    json.maxItems = maximum;
  json.type = "array";
  json.items = processSchema(def.element, ctx, {
    ...params,
    path: [...params.path, "items"]
  });
};
function inputOptin(schema) {
  const def = schema._zod.def;
  if (def.type === "pipe" && def.in._zod.traits.has("$ZodTransform")) {
    return inputOptin(def.out);
  }
  if (def.type === "catch") {
    return inputOptin(def.innerType);
  }
  return schema._zod.optin;
}
var objectProcessor = (schema, ctx, _json, params) => {
  const json = _json;
  const def = schema._zod.def;
  const shape = def.shape;
  const symbolKeys = Object.getOwnPropertySymbols(shape);
  if (symbolKeys.length && handleUnrepresentable(schema, ctx, json, params, "Symbol keys cannot be represented in JSON Schema")) {
    return;
  }
  json.type = "object";
  json.properties = {};
  for (const key in shape) {
    assignProp(json.properties, key, processSchema(shape[key], ctx, {
      ...params,
      path: [...params.path, "properties", key]
    }));
  }
  const requiredKeys = [];
  for (const key of Object.keys(shape)) {
    const field = def.shape[key];
    if (ctx.io === "input" ? inputOptin(field) === undefined : field._zod.optout === undefined) {
      requiredKeys.push(key);
    }
  }
  if (requiredKeys.length > 0) {
    json.required = requiredKeys;
  }
  if (def.catchall?._zod.def.type === "never") {
    json.additionalProperties = false;
  } else if (!def.catchall) {
    if (ctx.io === "output")
      json.additionalProperties = false;
  } else if (def.catchall) {
    json.additionalProperties = processSchema(def.catchall, ctx, {
      ...params,
      path: [...params.path, "additionalProperties"]
    });
  }
};
var unionProcessor = (schema, ctx, json, params) => {
  const def = schema._zod.def;
  const isExclusive = def.inclusive === false;
  const options = def.options.map((x, i) => processSchema(x, ctx, {
    ...params,
    path: [...params.path, isExclusive ? "oneOf" : "anyOf", i]
  }));
  if (isExclusive) {
    json.oneOf = options;
  } else {
    json.anyOf = options;
  }
};
var intersectionProcessor = (schema, ctx, json, params) => {
  const def = schema._zod.def;
  const a = processSchema(def.left, ctx, {
    ...params,
    path: [...params.path, "allOf", 0]
  });
  const b = processSchema(def.right, ctx, {
    ...params,
    path: [...params.path, "allOf", 1]
  });
  const isSimpleIntersection = (val) => "allOf" in val && Object.keys(val).length === 1;
  const allOf = [
    ...isSimpleIntersection(a) ? a.allOf : [a],
    ...isSimpleIntersection(b) ? b.allOf : [b]
  ];
  json.allOf = allOf;
  ctx.intersections.push(allOf);
};
function stringifyKeyNames(bySchema, json, visited) {
  if (json.$ref) {
    if (visited.has(json))
      return json;
    visited.add(json);
    const def = bySchema.get(json)?.def;
    if (!def)
      return json;
    const inlined = stringifyKeyNames(bySchema, def, visited);
    return inlined === def ? json : inlined;
  }
  for (const keyword of ["anyOf", "oneOf"]) {
    const branches = json[keyword];
    if (!Array.isArray(branches))
      continue;
    const mapped = branches.map((branch) => stringifyKeyNames(bySchema, branch, visited));
    if (mapped.some((branch, i) => branch !== branches[i]))
      json = { ...json, [keyword]: mapped };
  }
  const types = Array.isArray(json.type) ? json.type : [json.type];
  const numericType = !types.includes("string") && types.some((t) => t === "number" || t === "integer");
  const values = json.enum ?? (json.const !== undefined ? [json.const] : undefined);
  if (!numericType && !values?.some((v) => typeof v === "number"))
    return json;
  const { minimum, maximum, exclusiveMinimum, exclusiveMaximum, multipleOf, format, id, ...rest } = json;
  if (rest.enum)
    rest.enum = rest.enum.map((v) => typeof v === "number" ? String(v) : v);
  else if (typeof rest.const === "number")
    rest.const = String(rest.const);
  if (!numericType)
    return rest;
  rest.type = "string";
  if (!values)
    rest.pattern = (types.includes("number") ? number : integer).source;
  return rest;
}
var pendingRecords = new WeakMap;
function rewriteKeyNames(ctx) {
  const bySchema = new Map;
  for (const entry of ctx.seen.values()) {
    if (entry.def && !bySchema.has(entry.schema))
      bySchema.set(entry.schema, entry);
  }
  const rewrites = new Map;
  for (const record of pendingRecords.get(ctx) ?? []) {
    const seen = ctx.seen.get(record);
    const names = (seen?.def ?? seen?.schema)?.propertyNames;
    if (!names || names === true || rewrites.has(names))
      continue;
    const rewritten = stringifyKeyNames(bySchema, names, new Set);
    if (rewritten !== names)
      rewrites.set(names, rewritten);
  }
  if (!rewrites.size)
    return;
  for (const entry of ctx.seen.values()) {
    for (const carrier of [entry.schema, entry.def]) {
      const rewritten = carrier && rewrites.get(carrier.propertyNames);
      if (rewritten)
        carrier.propertyNames = rewritten;
    }
  }
}
var recordProcessor = (schema, ctx, _json, params) => {
  const json = _json;
  const def = schema._zod.def;
  json.type = "object";
  const keyType = def.keyType;
  const patterns = aggregateChecks(keyType).patterns;
  if (def.mode === "loose" && patterns && patterns.size > 0) {
    const valueSchema = processSchema(def.valueType, ctx, {
      ...params,
      path: [...params.path, "patternProperties", "*"]
    });
    json.patternProperties = {};
    for (const pattern of patterns) {
      assignProp(json.patternProperties, exactPattern(pattern).source, valueSchema);
    }
  } else {
    if (ctx.target === "draft-07" || ctx.target === "draft-2020-12") {
      json.propertyNames = processSchema(def.keyType, ctx, {
        ...params,
        path: [...params.path, "propertyNames"]
      });
      let pending = pendingRecords.get(ctx);
      if (!pending) {
        pending = [];
        pendingRecords.set(ctx, pending);
        ctx.deferred.push(() => rewriteKeyNames(ctx));
      }
      pending.push(schema);
    }
    json.additionalProperties = processSchema(def.valueType, ctx, {
      ...params,
      path: [...params.path, "additionalProperties"]
    });
  }
  const keyValues = keyType._zod.values;
  const omittableOnInput = ctx.io === "input" && inputOptin(def.valueType) !== undefined;
  if (keyValues && !def.partial && !omittableOnInput) {
    const validKeyValues = [...keyValues].filter((v) => typeof v === "string" || typeof v === "number");
    if (validKeyValues.length > 0) {
      json.required = validKeyValues.map(String);
    }
  }
};
var nullableProcessor = (schema, ctx, json, params) => {
  const def = schema._zod.def;
  const inner = processSchema(def.innerType, ctx, params);
  const seen = ctx.seen.get(schema);
  if (ctx.target === "openapi-3.0") {
    seen.ref = def.innerType;
    json.nullable = true;
  } else {
    json.anyOf = [inner, { type: "null" }];
  }
};
var nonoptionalProcessor = (schema, ctx, _json, params) => {
  const def = schema._zod.def;
  processSchema(def.innerType, ctx, params);
  const seen = ctx.seen.get(schema);
  seen.ref = def.innerType;
};
var UNREPRESENTABLE_DEFAULT = Symbol();
function serializeDefaultValue(value, schema, ctx, json, params) {
  let unrepresentable = false;
  const serialized = JSON.stringify(value, (_, val) => {
    if (typeof val !== "bigint")
      return val;
    unrepresentable = true;
    return null;
  });
  if (!unrepresentable)
    return JSON.parse(serialized);
  handleUnrepresentable(schema, ctx, json, params, "BigInt defaults cannot be represented in JSON Schema");
  return UNREPRESENTABLE_DEFAULT;
}
var defaultProcessor = (schema, ctx, json, params) => {
  const def = schema._zod.def;
  processSchema(def.innerType, ctx, params);
  const seen = ctx.seen.get(schema);
  seen.ref = def.innerType;
  const value = serializeDefaultValue(def.defaultValue, schema, ctx, json, params);
  if (value !== UNREPRESENTABLE_DEFAULT)
    json.default = value;
};
var prefaultProcessor = (schema, ctx, json, params) => {
  const def = schema._zod.def;
  processSchema(def.innerType, ctx, params);
  const seen = ctx.seen.get(schema);
  seen.ref = def.innerType;
  if (ctx.io !== "input")
    return;
  const value = serializeDefaultValue(def.defaultValue, schema, ctx, json, params);
  if (value !== UNREPRESENTABLE_DEFAULT)
    json._prefault = value;
};
var catchProcessor = (schema, ctx, json, params) => {
  const def = schema._zod.def;
  processSchema(def.innerType, ctx, params);
  const seen = ctx.seen.get(schema);
  seen.ref = def.innerType;
  let catchValue;
  try {
    catchValue = def.catchValue(undefined);
  } catch {
    handleUnrepresentable(schema, ctx, json, params, "Dynamic catch values are not supported in JSON Schema");
    return;
  }
  json.default = catchValue;
};
var pipeProcessor = (schema, ctx, _json, params) => {
  const def = schema._zod.def;
  const inIsTransform = def.in._zod.traits.has("$ZodTransform");
  const innerType = ctx.io === "input" ? inIsTransform ? def.out : def.in : def.out;
  processSchema(innerType, ctx, params);
  const seen = ctx.seen.get(schema);
  seen.ref = innerType;
};
var readonlyProcessor = (schema, ctx, json, params) => {
  const def = schema._zod.def;
  processSchema(def.innerType, ctx, params);
  const seen = ctx.seen.get(schema);
  seen.ref = def.innerType;
  json.readOnly = true;
};
var optionalProcessor = (schema, ctx, _json, params) => {
  const def = schema._zod.def;
  processSchema(def.innerType, ctx, params);
  const seen = ctx.seen.get(schema);
  seen.ref = def.innerType;
};
// node_modules/.bun/zod@4.6.7/node_modules/zod/v4/classic/errors.js
var _installedErrorProtos = new WeakSet([Object.prototype, Error.prototype]);
function _lazyMethod(proto, key, make) {
  Object.defineProperty(proto, key, {
    configurable: true,
    enumerable: false,
    get() {
      const value = make(this);
      Object.defineProperty(this, key, { value, configurable: true, writable: true });
      return value;
    },
    set(value) {
      Object.defineProperty(this, key, { value, configurable: true, writable: true });
    }
  });
}
var initializer2 = (inst, issues) => {
  $ZodError.init(inst, issues);
  inst.name = "ZodError";
  const proto = Object.getPrototypeOf(inst);
  if (_installedErrorProtos.has(proto))
    return;
  _installedErrorProtos.add(proto);
  _lazyMethod(proto, "format", (self) => (mapper) => formatError(self, mapper));
  _lazyMethod(proto, "flatten", (self) => (mapper) => flattenError(self, mapper));
  _lazyMethod(proto, "addIssue", (self) => (issue) => {
    self.issues.push(issue);
    self.message = JSON.stringify(self.issues, jsonStringifyReplacer, 2);
  });
  _lazyMethod(proto, "addIssues", (self) => (issues) => {
    self.issues.push(...issues);
    self.message = JSON.stringify(self.issues, jsonStringifyReplacer, 2);
  });
  Object.defineProperty(proto, "isEmpty", {
    configurable: true,
    enumerable: false,
    get() {
      return this.issues.length === 0;
    }
  });
};
var ZodRealError = $constructor("ZodError", initializer2, undefined, {
  Parent: Error
});

// node_modules/.bun/zod@4.6.7/node_modules/zod/v4/classic/parse.js
var parse2 = _parse(ZodRealError);
var parseAsync = _parseAsync(ZodRealError);
var safeParse = _safeParse(ZodRealError);
var safeParseAsync = _safeParseAsync(ZodRealError);
var encode = _encode(ZodRealError);
var decode = _decode(ZodRealError);
var encodeAsync = _encodeAsync(ZodRealError);
var decodeAsync = _decodeAsync(ZodRealError);
var safeEncode = _safeEncode(ZodRealError);
var safeDecode = _safeDecode(ZodRealError);
var safeEncodeAsync = _safeEncodeAsync(ZodRealError);
var safeDecodeAsync = _safeDecodeAsync(ZodRealError);

// node_modules/.bun/zod@4.6.7/node_modules/zod/v4/classic/schemas.js
function _ensureDefaultLocale() {
  if (!globalConfig.localeError)
    config(en_default());
}
function _ensureDefaultMemoizer() {
  if (!globalConfig.memoizer)
    config({ memoizer: memoizer() });
}
var ZodType = $constructor("ZodType", (inst, def) => {
  _ensureDefaultLocale();
  $ZodType.init(inst, def);
  inst.def = def;
  inst.type = def.type;
  return inst;
}, {
  check(...chks) {
    const def = this.def;
    return this.clone(mergeDefs(def, {
      checks: [
        ...def.checks ?? [],
        ...chks.map((ch) => typeof ch === "function" ? { _zod: { check: ch, def: { check: "custom" }, onattach: [] } } : ch)
      ]
    }), { parent: true });
  },
  with(...chks) {
    return this.check(...chks);
  },
  clone(def, params) {
    return clone(this, def, params);
  },
  brand() {
    return this;
  },
  register(reg, meta) {
    reg.add(this, meta);
    return this;
  },
  refine(check, params) {
    return this.check(refine(check, params));
  },
  superRefine(refinement, params) {
    return this.check(superRefine(refinement, params));
  },
  overwrite(fn) {
    return this.check(_overwrite(fn));
  },
  optional() {
    return optional(this);
  },
  exactOptional() {
    return exactOptional(this);
  },
  nullable() {
    return nullable(this);
  },
  nullish() {
    return optional(nullable(this));
  },
  nonoptional(params) {
    return nonoptional(this, params);
  },
  array() {
    return array(this);
  },
  or(arg) {
    return union([this, arg]);
  },
  and(arg) {
    return intersection(this, arg);
  },
  transform(tx) {
    return pipe(this, transform(tx));
  },
  default(d) {
    return _default(this, d);
  },
  prefault(d) {
    return prefault(this, d);
  },
  catch(params) {
    return _catch(this, params);
  },
  pipe(target) {
    return pipe(this, target);
  },
  readonly() {
    return readonly(this);
  },
  describe(description) {
    const cl = this.clone();
    globalRegistry.add(cl, { description });
    return cl;
  },
  meta(...args) {
    if (args.length === 0)
      return globalRegistry.get(this);
    const cl = this.clone();
    globalRegistry.add(cl, args[0]);
    return cl;
  },
  isOptional() {
    return this.safeParse(undefined).success;
  },
  isNullable() {
    return this.safeParse(null).success;
  },
  apply(fn, ...args) {
    return args.length === 0 ? fn(this) : fn(this, ...args);
  },
  get "~standard"() {
    return hide(this, "~standard", {
      ...standardProps(this),
      jsonSchema: {
        input: createStandardJSONSchemaMethod(this, "input"),
        output: createStandardJSONSchemaMethod(this, "output")
      }
    });
  },
  set "~standard"(value) {
    own(this, "~standard", value);
  },
  parse: function _parse(data, params) {
    return parse2(this, data, params, { callee: _parse });
  },
  parseAsync: async function _parseAsync(data, params) {
    return await parseAsync(this, data, params, { callee: _parseAsync });
  },
  safeParse(data, params) {
    return safeParse(this, data, params);
  },
  async safeParseAsync(data, params) {
    return safeParseAsync(this, data, params);
  },
  get spa() {
    return this?.safeParseAsync;
  },
  set spa(value) {
    own(this, "spa", value);
  },
  validate(data, params) {
    return validate(this, data, params);
  },
  validateAsync(data, params) {
    return validateAsync(this, data, params);
  },
  encode: function _encode(data, params) {
    return encode(this, data, params, { callee: _encode });
  },
  decode: function _decode(data, params) {
    return decode(this, data, params, { callee: _decode });
  },
  encodeAsync: async function _encodeAsync(data, params) {
    return await encodeAsync(this, data, params, { callee: _encodeAsync });
  },
  decodeAsync: async function _decodeAsync(data, params) {
    return await decodeAsync(this, data, params, { callee: _decodeAsync });
  },
  safeEncode(data, params) {
    return safeEncode(this, data, params);
  },
  safeDecode(data, params) {
    return safeDecode(this, data, params);
  },
  async safeEncodeAsync(data, params) {
    return safeEncodeAsync(this, data, params);
  },
  async safeDecodeAsync(data, params) {
    return safeDecodeAsync(this, data, params);
  },
  toJSONSchema(params) {
    return createToJSONSchemaMethod(this, {})(params);
  },
  get description() {
    return globalRegistry.get(this)?.description;
  },
  get _def() {
    return this._zod.def;
  }
});
var _ZodString = $constructor("_ZodString", (inst, def) => {
  $ZodString.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => stringProcessor(inst, ctx, json, params);
}, derived({
  format: (inst) => aggregateChecks(inst).format ?? null,
  minLength: (inst) => aggregateChecks(inst).minimum ?? null,
  maxLength: (inst) => aggregateChecks(inst).maximum ?? null
}, {
  regex(...args) {
    return this.check(_regex(...args));
  },
  includes(...args) {
    return this.check(_includes(...args));
  },
  startsWith(...args) {
    return this.check(_startsWith(...args));
  },
  endsWith(...args) {
    return this.check(_endsWith(...args));
  },
  min(...args) {
    return this.check(_minLength(...args));
  },
  max(...args) {
    return this.check(_maxLength(...args));
  },
  length(...args) {
    return this.check(_length(...args));
  },
  nonempty(...args) {
    return this.check(_minLength(1, ...args));
  },
  lowercase(params) {
    return this.check(_lowercase(params));
  },
  uppercase(params) {
    return this.check(_uppercase(params));
  },
  trim() {
    return this.check(_trim());
  },
  normalize(...args) {
    return this.check(_normalize(...args));
  },
  toLowerCase() {
    return this.check(_toLowerCase());
  },
  toUpperCase() {
    return this.check(_toUpperCase());
  },
  slugify() {
    return this.check(_slugify());
  }
}));
var ZodString = $constructor("ZodString", (inst, def) => {
  $ZodString.init(inst, def);
  _ZodString.init(inst, def);
}, {
  email(params) {
    return this.check(_email(ZodEmail, params));
  },
  url(params) {
    return this.check(_url(ZodURL, params));
  },
  jwt(params) {
    return this.check(_jwt(ZodJWT, params));
  },
  emoji(params) {
    return this.check(_emoji2(ZodEmoji, params));
  },
  guid(params) {
    return this.check(_guid(ZodGUID, params));
  },
  uuid(params) {
    return this.check(_uuid(ZodUUID, params));
  },
  uuidv4(params) {
    return this.check(_uuidv4(ZodUUID, params));
  },
  uuidv6(params) {
    return this.check(_uuidv6(ZodUUID, params));
  },
  uuidv7(params) {
    return this.check(_uuidv7(ZodUUID, params));
  },
  nanoid(params) {
    return this.check(_nanoid(ZodNanoID, params));
  },
  cuid(params) {
    return this.check(_cuid(ZodCUID, params));
  },
  cuid2(params) {
    return this.check(_cuid2(ZodCUID2, params));
  },
  ulid(params) {
    return this.check(_ulid(ZodULID, params));
  },
  base64(params) {
    return this.check(_base64(ZodBase64, params));
  },
  base64url(params) {
    return this.check(_base64url(ZodBase64URL, params));
  },
  xid(params) {
    return this.check(_xid(ZodXID, params));
  },
  ksuid(params) {
    return this.check(_ksuid(ZodKSUID, params));
  },
  ipv4(params) {
    return this.check(_ipv4(ZodIPv4, params));
  },
  ipv6(params) {
    return this.check(_ipv6(ZodIPv6, params));
  },
  cidrv4(params) {
    return this.check(_cidrv4(ZodCIDRv4, params));
  },
  cidrv6(params) {
    return this.check(_cidrv6(ZodCIDRv6, params));
  },
  e164(params) {
    return this.check(_e164(ZodE164, params));
  },
  datetime(params) {
    return this.check(_isoDateTime(ZodISODateTime, params));
  },
  date(params) {
    return this.check(_isoDate(ZodISODate, params));
  },
  time(params) {
    return this.check(_isoTime(ZodISOTime, params));
  },
  duration(params) {
    return this.check(_isoDuration(ZodISODuration, params));
  }
});
function string2(params) {
  return _string(ZodString, params);
}
var ZodStringFormat = $constructor("ZodStringFormat", (inst, def) => {
  $ZodStringFormat.init(inst, def);
  _ZodString.init(inst, def);
});
var ZodISODateTime = $constructor("ZodISODateTime", (inst, def) => {
  $ZodISODateTime.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodISODate = $constructor("ZodISODate", (inst, def) => {
  $ZodISODate.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodISOTime = $constructor("ZodISOTime", (inst, def) => {
  $ZodISOTime.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodISODuration = $constructor("ZodISODuration", (inst, def) => {
  $ZodISODuration.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodEmail = $constructor("ZodEmail", (inst, def) => {
  $ZodEmail.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodGUID = $constructor("ZodGUID", (inst, def) => {
  $ZodGUID.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodUUID = $constructor("ZodUUID", (inst, def) => {
  $ZodUUID.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodURL = $constructor("ZodURL", (inst, def) => {
  $ZodURL.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodEmoji = $constructor("ZodEmoji", (inst, def) => {
  $ZodEmoji.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodNanoID = $constructor("ZodNanoID", (inst, def) => {
  $ZodNanoID.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodCUID = $constructor("ZodCUID", (inst, def) => {
  $ZodCUID.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodCUID2 = $constructor("ZodCUID2", (inst, def) => {
  $ZodCUID2.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodULID = $constructor("ZodULID", (inst, def) => {
  $ZodULID.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodXID = $constructor("ZodXID", (inst, def) => {
  $ZodXID.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodKSUID = $constructor("ZodKSUID", (inst, def) => {
  $ZodKSUID.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodIPv4 = $constructor("ZodIPv4", (inst, def) => {
  $ZodIPv4.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodIPv6 = $constructor("ZodIPv6", (inst, def) => {
  $ZodIPv6.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodCIDRv4 = $constructor("ZodCIDRv4", (inst, def) => {
  $ZodCIDRv4.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodCIDRv6 = $constructor("ZodCIDRv6", (inst, def) => {
  $ZodCIDRv6.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodBase64 = $constructor("ZodBase64", (inst, def) => {
  $ZodBase64.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodBase64URL = $constructor("ZodBase64URL", (inst, def) => {
  $ZodBase64URL.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodE164 = $constructor("ZodE164", (inst, def) => {
  $ZodE164.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodJWT = $constructor("ZodJWT", (inst, def) => {
  $ZodJWT.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodNumber = $constructor("ZodNumber", (inst, def) => {
  $ZodNumber.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => numberProcessor(inst, ctx, json, params);
  inst.isFinite = true;
}, derived({
  minValue: (inst) => {
    const { minimum, exclusiveMinimum } = aggregateChecks(inst);
    return Math.max(minimum ?? Number.NEGATIVE_INFINITY, exclusiveMinimum ?? Number.NEGATIVE_INFINITY);
  },
  maxValue: (inst) => {
    const { maximum, exclusiveMaximum } = aggregateChecks(inst);
    return Math.min(maximum ?? Number.POSITIVE_INFINITY, exclusiveMaximum ?? Number.POSITIVE_INFINITY);
  },
  isInt: (inst) => {
    const { isInt, multipleOf } = aggregateChecks(inst);
    return !!isInt || !!multipleOf?.some(Number.isSafeInteger);
  },
  format: (inst) => aggregateChecks(inst).format ?? null
}, {
  gt(value, params) {
    return this.check(_gt(value, params));
  },
  gte(value, params) {
    return this.check(_gte(value, params));
  },
  min(value, params) {
    return this.check(_gte(value, params));
  },
  lt(value, params) {
    return this.check(_lt(value, params));
  },
  lte(value, params) {
    return this.check(_lte(value, params));
  },
  max(value, params) {
    return this.check(_lte(value, params));
  },
  int(params) {
    return this.check(int(params));
  },
  safe(params) {
    return this.check(int(params));
  },
  positive(params) {
    return this.check(_gt(0, params));
  },
  nonnegative(params) {
    return this.check(_gte(0, params));
  },
  negative(params) {
    return this.check(_lt(0, params));
  },
  nonpositive(params) {
    return this.check(_lte(0, params));
  },
  multipleOf(value, params) {
    return this.check(_multipleOf(value, params));
  },
  step(value, params) {
    return this.check(_multipleOf(value, params));
  },
  finite() {
    return this;
  }
}));
function number2(params) {
  return _number(ZodNumber, params);
}
var ZodNumberFormat = $constructor("ZodNumberFormat", (inst, def) => {
  $ZodNumberFormat.init(inst, def);
  ZodNumber.init(inst, def);
});
function int(params) {
  return _int(ZodNumberFormat, params);
}
var ZodBoolean = $constructor("ZodBoolean", (inst, def) => {
  $ZodBoolean.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => booleanProcessor(inst, ctx, json, params);
});
function boolean2(params) {
  return _boolean(ZodBoolean, params);
}
var ZodUnknown = $constructor("ZodUnknown", (inst, def) => {
  $ZodUnknown.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => unknownProcessor(inst, ctx, json, params);
});
function unknown() {
  return _unknown(ZodUnknown);
}
var ZodNever = $constructor("ZodNever", (inst, def) => {
  $ZodNever.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => neverProcessor(inst, ctx, json, params);
});
function never(params) {
  return _never(ZodNever, params);
}
var ZodArray = $constructor("ZodArray", (inst, def) => {
  _ensureDefaultMemoizer();
  $ZodArray.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => arrayProcessor(inst, ctx, json, params);
  inst.element = def.element;
}, {
  min(n, params) {
    return this.check(_minLength(n, params));
  },
  nonempty(params) {
    return this.check(_minLength(1, params));
  },
  max(n, params) {
    return this.check(_maxLength(n, params));
  },
  length(n, params) {
    return this.check(_length(n, params));
  },
  unwrap() {
    return this.element;
  }
});
function array(element, params) {
  return _array(ZodArray, element, params);
}
var ZodObject = $constructor("ZodObject", (inst, def) => {
  _ensureDefaultMemoizer();
  $ZodObjectJIT.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => objectProcessor(inst, ctx, json, params);
  installLazyProp(inst, "shape", (self) => self._zod.def.shape, false);
}, {
  keyof() {
    return _enum(Object.keys(this._zod.def.shape));
  },
  catchall(catchall) {
    return this.clone(mergeDefs(this._zod.def, { catchall }));
  },
  passthrough() {
    return this.clone(mergeDefs(this._zod.def, { catchall: unknown() }));
  },
  loose() {
    return this.clone(mergeDefs(this._zod.def, { catchall: unknown() }));
  },
  strict() {
    return this.clone(mergeDefs(this._zod.def, { catchall: never() }));
  },
  strip() {
    return this.clone(mergeDefs(this._zod.def, { catchall: undefined }));
  },
  extend(incoming) {
    return extend(this, incoming);
  },
  safeExtend(incoming) {
    return safeExtend(this, incoming);
  },
  merge(other) {
    return merge(this, other);
  },
  pick(mask) {
    return pick(this, mask);
  },
  omit(mask) {
    return omit(this, mask);
  },
  partial(...args) {
    return partial(ZodOptional, this, args[0]);
  },
  exactPartial(...args) {
    return partial(ZodExactOptional, this, args[0], "exactPartial");
  },
  required(...args) {
    return required(ZodNonOptional, this, args[0]);
  }
});
function strictObject(shape, params) {
  return new ZodObject({
    type: "object",
    shape,
    catchall: never(),
    ...normalizeParams(params)
  });
}
var ZodUnion = $constructor("ZodUnion", (inst, def) => {
  $ZodUnion.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => unionProcessor(inst, ctx, json, params);
  inst.options = def.options;
});
function union(options, params) {
  return new ZodUnion({
    type: "union",
    options,
    ...normalizeParams(params)
  });
}
var ZodIntersection = $constructor("ZodIntersection", (inst, def) => {
  $ZodIntersection.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => intersectionProcessor(inst, ctx, json, params);
});
function intersection(left, right) {
  return new ZodIntersection({
    type: "intersection",
    left,
    right
  });
}
var ZodRecord = $constructor("ZodRecord", (inst, def) => {
  _ensureDefaultMemoizer();
  $ZodRecord.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => recordProcessor(inst, ctx, json, params);
  inst.keyType = def.keyType;
  inst.valueType = def.valueType;
});
function record(keyType, valueType, params) {
  if (!valueType || !valueType._zod) {
    return new ZodRecord({
      type: "record",
      keyType: string2(),
      valueType: keyType,
      ...normalizeParams(valueType)
    });
  }
  return new ZodRecord({
    type: "record",
    keyType,
    valueType,
    ...normalizeParams(params)
  });
}
function partialRecord(keyType, valueType, params) {
  return new ZodRecord({
    type: "record",
    keyType,
    valueType,
    ...normalizeParams(params),
    partial: true
  });
}
var ZodEnum = $constructor("ZodEnum", (inst, def) => {
  $ZodEnum.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => enumProcessor(inst, ctx, json, params);
  inst.enum = def.entries;
  inst.options = [...inst._zod.values];
  const keys = new Set(Object.keys(def.entries));
  inst.extract = (values, params) => {
    const newEntries = {};
    for (const value of values) {
      if (keys.has(value)) {
        newEntries[value] = def.entries[value];
      } else
        throw new Error(`Key ${value} not found in enum`);
    }
    return new ZodEnum({
      ...def,
      checks: [],
      ...normalizeParams(params),
      entries: newEntries
    });
  };
  inst.exclude = (values, params) => {
    const newEntries = { ...def.entries };
    for (const value of values) {
      if (keys.has(value)) {
        delete newEntries[value];
      } else
        throw new Error(`Key ${value} not found in enum`);
    }
    return new ZodEnum({
      ...def,
      checks: [],
      ...normalizeParams(params),
      entries: newEntries
    });
  };
});
function _enum(values, params) {
  const entries = Array.isArray(values) ? Object.fromEntries(values.map((v) => [v, v])) : values;
  return new ZodEnum({
    type: "enum",
    entries,
    ...normalizeParams(params)
  });
}
var ZodLiteral = $constructor("ZodLiteral", (inst, def) => {
  $ZodLiteral.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => literalProcessor(inst, ctx, json, params);
  inst.values = new Set(def.values);
  Object.defineProperty(inst, "value", {
    get() {
      if (def.values.length > 1) {
        throw new Error("This schema contains multiple valid literal values. Use `.values` instead.");
      }
      return def.values[0];
    }
  });
});
function literal(value, params) {
  return new ZodLiteral({
    type: "literal",
    values: Array.isArray(value) ? value : [value],
    ...normalizeParams(params)
  });
}
var ZodTransform = $constructor("ZodTransform", (inst, def) => {
  _ensureDefaultMemoizer();
  $ZodTransform.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => transformProcessor(inst, ctx, json, params);
  inst._zod.parse = (payload, _ctx) => {
    if (_ctx.direction === "backward") {
      throw new $ZodEncodeError(inst.constructor.name);
    }
    payload.addIssue = (issue2) => {
      if (typeof issue2 === "string") {
        payload.issues.push(issue(issue2, payload.value, def));
      } else {
        const _issue = issue2;
        if (_issue.fatal)
          _issue.continue = false;
        _issue.code ?? (_issue.code = "custom");
        if (!"input" in _issue)
          _issue.input = payload.value;
        _issue.inst ?? (_issue.inst = inst);
        payload.issues.push(issue(_issue));
      }
    };
    const output = def.transform(payload.value, payload);
    if (output instanceof Promise) {
      return output.then((output) => {
        payload.value = output;
        return payload;
      });
    }
    payload.value = output;
    return payload;
  };
});
function transform(fn) {
  return new ZodTransform({
    type: "transform",
    transform: fn
  });
}
var ZodOptional = $constructor("ZodOptional", (inst, def) => {
  $ZodOptional.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => optionalProcessor(inst, ctx, json, params);
  inst.unwrap = () => inst._zod.def.innerType;
});
function optional(innerType) {
  return new ZodOptional({
    type: "optional",
    innerType
  });
}
var ZodExactOptional = $constructor("ZodExactOptional", (inst, def) => {
  $ZodExactOptional.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => optionalProcessor(inst, ctx, json, params);
  inst.unwrap = () => inst._zod.def.innerType;
});
function exactOptional(innerType) {
  return new ZodExactOptional({
    type: "optional",
    innerType
  });
}
var ZodNullable = $constructor("ZodNullable", (inst, def) => {
  $ZodNullable.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => nullableProcessor(inst, ctx, json, params);
  inst.unwrap = () => inst._zod.def.innerType;
});
function nullable(innerType) {
  return new ZodNullable({
    type: "nullable",
    innerType
  });
}
var ZodDefault = $constructor("ZodDefault", (inst, def) => {
  $ZodDefault.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => defaultProcessor(inst, ctx, json, params);
  inst.unwrap = () => inst._zod.def.innerType;
  inst.removeDefault = inst.unwrap;
});
function _default(innerType, defaultValue) {
  return new ZodDefault({
    type: "default",
    innerType,
    get defaultValue() {
      return typeof defaultValue === "function" ? defaultValue() : shallowClone(defaultValue);
    }
  });
}
var ZodPrefault = $constructor("ZodPrefault", (inst, def) => {
  $ZodPrefault.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => prefaultProcessor(inst, ctx, json, params);
  inst.unwrap = () => inst._zod.def.innerType;
});
function prefault(innerType, defaultValue) {
  return new ZodPrefault({
    type: "prefault",
    innerType,
    get defaultValue() {
      return typeof defaultValue === "function" ? defaultValue() : shallowClone(defaultValue);
    }
  });
}
var ZodNonOptional = $constructor("ZodNonOptional", (inst, def) => {
  $ZodNonOptional.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => nonoptionalProcessor(inst, ctx, json, params);
  inst.unwrap = () => inst._zod.def.innerType;
});
function nonoptional(innerType, params) {
  return new ZodNonOptional({
    type: "nonoptional",
    innerType,
    ...normalizeParams(params)
  });
}
var ZodCatch = $constructor("ZodCatch", (inst, def) => {
  $ZodCatch.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => catchProcessor(inst, ctx, json, params);
  inst.unwrap = () => inst._zod.def.innerType;
  inst.removeCatch = inst.unwrap;
});
function _catch(innerType, catchValue) {
  return new ZodCatch({
    type: "catch",
    innerType,
    catchValue: typeof catchValue === "function" ? catchValue : constantCatch(catchValue)
  });
}
var ZodPipe = $constructor("ZodPipe", (inst, def) => {
  $ZodPipe.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => pipeProcessor(inst, ctx, json, params);
  inst.in = def.in;
  inst.out = def.out;
});
function pipe(in_, out) {
  return new ZodPipe({
    type: "pipe",
    in: in_,
    out
  });
}
var ZodReadonly = $constructor("ZodReadonly", (inst, def) => {
  $ZodReadonly.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => readonlyProcessor(inst, ctx, json, params);
  inst.unwrap = () => inst._zod.def.innerType;
});
function readonly(innerType) {
  return new ZodReadonly({
    type: "readonly",
    innerType
  });
}
var ZodCustom = $constructor("ZodCustom", (inst, def) => {
  $ZodCustom.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => customProcessor(inst, ctx, json, params);
});
function refine(fn, _params = {}) {
  return _refine(ZodCustom, fn, _params);
}
function superRefine(fn, params) {
  return _superRefine(fn, params);
}
// packages/core/src/usage/pricing.ts
var Price = strictObject({
  input: number2().min(0),
  output: number2().min(0),
  cacheRead: number2().min(0).optional(),
  cacheWrite: number2().min(0).optional()
});

// packages/core/src/versions.ts
var PONYTAIL = {
  repo: "https://github.com/DietrichGebert/ponytail",
  npm: "@dietrichgebert/ponytail",
  tag: "v5.3.2",
  commit: "16352ac229eb08a9598dcae48fe9f2b342567d86",
  contentSha256: "e7a219f6eea3af5bc5338b05838ca63b9cf4797beeb589abc120b98fdd57efb9",
  files: [
    ".opencode/command/ponytail-review.md",
    "AGENTS.md",
    "LICENSE",
    "skills/ponytail-review/SKILL.md",
    "skills/ponytail/SKILL.md"
  ]
};

// packages/core/src/config/schema.ts
var CONFIG_SCHEMA_VERSION = 5;
var LANGUAGES = [
  "typescript",
  "react",
  "python",
  "go",
  "rust",
  "helm",
  "tauri",
  "swift"
];
var Language = _enum(LANGUAGES);
var ROLES = [
  "orchestrator",
  "architect",
  "reviewer",
  "contractReviewer",
  "implementer",
  "tester",
  "explorer"
];
var AGENT_PHASES = [
  "orchestrator",
  "architect",
  "explorer",
  "reviewer",
  "contract-reviewer",
  "tester",
  "implementer"
];
var GATE_TYPES = ["format", "lint", "types", "test", "testAffected"];
var GateType = _enum(GATE_TYPES);
var CONTRACT_KINDS = [
  "openapi",
  "proto",
  "json-schema",
  "helm-values",
  "generated",
  "crd",
  "ipc",
  "custom"
];
var ContractKind = _enum(CONTRACT_KINDS);
var RepoName = string2().regex(/^[a-z0-9][a-z0-9-]*$/, "lowercase letters, digits and dashes, starting alphanumeric");
var RelPath = string2().min(1).refine((p) => p === "." || !p.startsWith("/") && !p.includes("\\") && !p.split("/").includes(".."), "must be '.' or a relative POSIX path inside the workspace");
var ModelId = string2().regex(/^[^/\s]+\/\S+$/, 'expected "provider/model"');
var SubPath = strictObject({
  path: RelPath,
  languages: array(Language)
});
var RepoConfig = strictObject({
  name: RepoName,
  path: RelPath,
  role: _enum(["orchestration", "code"]).default("code"),
  languages: array(Language),
  defaultBranch: string2().min(1).optional(),
  subPaths: array(SubPath).optional()
});
var ModelByRole = partialRecord(_enum(ROLES), ModelId);
var ModelsConfig = strictObject({
  orchestrator: ModelId,
  architect: ModelId,
  reviewer: ModelId,
  contractReviewer: ModelId.optional(),
  implementer: ModelId,
  tester: ModelId,
  explorer: ModelId,
  roles: ModelByRole.default({}),
  repos: record(string2(), ModelByRole).default({}),
  agents: record(string2(), ModelId).default({}),
  fallback: array(ModelId).default([])
});
var InstructionsConfig = strictObject({
  workspace: array(RelPath).default([]),
  repos: record(string2(), array(RelPath)).default({})
});
var SkillsConfig = strictObject({
  sources: array(RelPath).default([".opencode/skills"]),
  roles: partialRecord(_enum(ROLES), array(string2().min(1))).default({}),
  repos: record(string2(), array(string2().min(1))).default({})
});
var McpConfig = strictObject({
  roles: partialRecord(_enum(ROLES), array(string2().min(1))).default({})
});
var CustomAgent = strictObject({
  id: string2().regex(/^[a-z0-9][a-z0-9-]*$/, "lowercase letters, digits and dashes, starting alphanumeric"),
  phase: _enum(AGENT_PHASES),
  description: string2().min(1).default("custom Loomwright agent"),
  model: ModelId.optional(),
  mode: _enum(["primary", "subagent", "all"]).default("subagent"),
  prompt: string2().min(1).optional(),
  promptFile: RelPath.optional(),
  skills: array(string2().min(1)).default([]),
  edits: array(string2().min(1)).default([]),
  shell: array(string2().min(1)).default([]),
  web: boolean2().default(false),
  mcp: array(string2().min(1)).default([])
});
var RoutingRule = strictObject({
  paths: array(string2().min(1)).min(1),
  agent: string2().min(1)
});
var ExtraGate = strictObject({
  name: string2().regex(/^[a-z0-9][a-z0-9-]*$/, "lowercase letters, digits and dashes, starting alphanumeric"),
  type: _enum(GATE_TYPES).default("test"),
  phases: array(_enum(["task", "full"])).default(["task", "full"]),
  when: strictObject({ changed: array(string2().min(1)).default([]) }).default({ changed: [] }),
  cwd: RelPath.default("."),
  command: string2().min(1),
  repos: array(RepoName).optional(),
  env: record(string2(), string2()).default({}),
  setup: string2().min(1).optional(),
  outputs: array(RelPath).default([]),
  checkOnly: boolean2().default(true),
  timeoutMs: int().min(1).optional()
});
var GateCommands = partialRecord(GateType, string2().min(1));
var GatesConfig = strictObject({
  maxRetries: int().min(0).max(10).default(3),
  scripts: GateCommands.default({
    format: "format:check",
    lint: "lint",
    types: "typecheck",
    test: "test",
    testAffected: "test:affected"
  }),
  overrides: record(string2(), GateCommands).default({}),
  extra: array(ExtraGate).default([])
});
var ContractConfig = strictObject({
  kind: ContractKind,
  provider: RepoName,
  path: RelPath,
  consumers: array(RepoName),
  command: string2().min(1).optional(),
  outputs: array(RelPath).optional(),
  allowBreaking: boolean2().optional(),
  validate: record(RepoName, string2().min(1)).optional(),
  pin: record(RepoName, strictObject({ to: RelPath, reads: array(string2().min(1)).optional() })).optional(),
  direction: _enum(["input", "output"]).optional()
});
var ParallelConfig = strictObject({
  maxAgents: int().min(1).max(64).default(4),
  maxGateProcesses: int().min(1).max(64).default(2),
  withinRepo: _enum(["worktrees", "serial"]).default("worktrees")
});
var RuntimeConfig = strictObject({
  kind: _enum(["opencode"]).default("opencode"),
  turnTimeoutMinutes: int().min(1).max(24 * 60).default(60)
});
var BudgetScope = strictObject({
  maxTokens: int().min(1).optional(),
  maxCost: number2().positive().optional()
});
var TokenBudgets = strictObject({
  change: BudgetScope.optional(),
  task: BudgetScope.optional(),
  quick: BudgetScope.optional(),
  warnAt: number2().min(0).max(1).default(0.8)
});
var TokensConfig = strictObject({
  mode: _enum(["report", "warn", "enforce"]).default("report"),
  contextPackMaxTokens: int().min(500).default(8000),
  gateOutputMaxLines: int().min(10).default(80),
  budgets: TokenBudgets.prefault({}),
  prices: record(string2(), Price).default({})
});
var PONYTAIL_ROLES = ["implementer", "reviewer"];
var PonytailConfig = strictObject({
  enabled: boolean2().default(true),
  ref: string2().regex(/^v\d+\.\d+\.\d+@[0-9a-f]{40}$/, 'expected "<tag>@<40-char commit sha>"').default(`${PONYTAIL.tag}@${PONYTAIL.commit}`),
  roles: array(_enum(PONYTAIL_ROLES)).default([...PONYTAIL_ROLES]),
  level: _enum(["lite", "full", "ultra"]).default("full"),
  shortcutComments: _enum(["report", "forbid"]).default("report")
});
var LogsConfig = strictObject({
  retentionDays: int().min(1).default(14),
  redact: boolean2().default(true)
});
var ArtifactsConfig = strictObject({
  mode: _enum(["local", "git"]).default("local"),
  reports: boolean2().default(true),
  approvals: boolean2().default(true),
  usage: boolean2().default(true)
});
var DEFAULT_GRAPH_EXCLUDE = [
  "**/node_modules/**",
  "**/vendor/**",
  "**/target/**",
  "**/dist/**",
  "**/build/**",
  "**/coverage/**",
  "**/.next/**",
  "**/__pycache__/**",
  "**/.venv/**",
  ".factory/**",
  "factory-records/**",
  "graphify-out/**"
];
var SANDBOX_SETTINGS = ["auto", "bubblewrap", "docker", "podman", "macos", "off"];
var SecuritySandbox = _enum(SANDBOX_SETTINGS).default("auto");
var ContainerImage = string2().min(1).refine((image) => !/\s/.test(image) && !image.startsWith("-"), 'must be an image reference without whitespace or a leading "-"');
var SecurityConfig = strictObject({
  sandbox: SecuritySandbox,
  network: _enum(["allow", "install-only", "deny"]).default("allow"),
  container: strictObject({
    image: ContainerImage.default("loomwright/toolchains:latest")
  }).prefault({})
});
var CodeModeConfig = strictObject({
  enabled: boolean2().default(false)
});
var WebSearchConfig = union([
  literal(false),
  strictObject({
    provider: string2().min(1).default("random")
  })
]);
var GraphConfig = strictObject({
  exclude: array(string2().min(1)).default([...DEFAULT_GRAPH_EXCLUDE])
});
var CommitsConfig = strictObject({
  style: _enum(["conventional", "gitmoji"]).default("conventional"),
  subjectMaxLength: int().min(20).max(200).default(72),
  scopes: boolean2().default(false),
  sign: union([literal("inherit"), literal(false)]).default("inherit")
});
var QuickConfig = strictObject({
  enabled: boolean2().default(true),
  branchPrefix: string2().min(1).default("task/")
});
var WorkflowConfig = strictObject({
  refine: boolean2().default(true),
  clarifyRounds: int().min(1).max(10).default(2),
  reviewRounds: int().min(1).max(10).default(1),
  rewords: boolean2().default(false),
  clarifyTimeoutMinutes: int().min(0).max(1440).default(0),
  quick: QuickConfig.prefault({})
});
var ReleaseConfig = strictObject({
  detect: boolean2().default(true)
});
var ArtifactConsumer = strictObject({
  repo: RepoName,
  to: RelPath,
  after: string2().min(1).optional()
});
var CrossRepoArtifact = strictObject({
  name: string2().regex(/^[a-z0-9][a-z0-9-]*$/, "lowercase letters, digits and dashes, starting alphanumeric"),
  provider: RepoName,
  build: string2().min(1),
  output: string2().min(1),
  consumers: array(ArtifactConsumer).min(1),
  when: strictObject({ changed: array(string2().min(1)).default(["**"]) }).default({ changed: ["**"] })
});
var OpenspecConfig = strictObject({
  nonBlockingWarnings: array(string2().min(1)).default([])
});
var FactoryConfigBase = strictObject({
  $schema: string2().optional(),
  schemaVersion: int().min(2).max(CONFIG_SCHEMA_VERSION),
  layout: _enum(["single", "submodules"]),
  repos: array(RepoConfig).min(1),
  models: ModelsConfig,
  instructions: InstructionsConfig.prefault({}),
  skills: SkillsConfig.prefault({}),
  mcp: McpConfig.prefault({}),
  agents: array(CustomAgent).default([]),
  routing: array(RoutingRule).default([]),
  gates: GatesConfig.prefault({}),
  contracts: array(ContractConfig).default([]),
  crossRepoArtifacts: array(CrossRepoArtifact).default([]),
  openspec: OpenspecConfig.prefault({}),
  parallel: ParallelConfig.prefault({}),
  runtime: RuntimeConfig.prefault({}),
  tokens: TokensConfig.prefault({}),
  addons: strictObject({ ponytail: PonytailConfig.prefault({}) }).prefault({}),
  logs: LogsConfig.prefault({}),
  artifacts: ArtifactsConfig.prefault({}),
  graph: GraphConfig.prefault({}),
  security: SecurityConfig.prefault({}),
  codeMode: CodeModeConfig.prefault({}),
  websearch: WebSearchConfig.default({ provider: "random" }),
  commits: CommitsConfig.prefault({}),
  workflow: WorkflowConfig.prefault({}),
  release: ReleaseConfig.prefault({}),
  unmanaged: array(RelPath).default([])
});
var FactoryConfig = FactoryConfigBase.superRefine((cfg, ctx) => {
  const issue = (path, message) => {
    ctx.addIssue({ code: "custom", path, message });
  };
  const names = new Set;
  const paths = new Set;
  cfg.repos.forEach((repo, i) => {
    if (names.has(repo.name))
      issue(["repos", i, "name"], `duplicate repo name "${repo.name}"`);
    if (paths.has(repo.path))
      issue(["repos", i, "path"], `duplicate repo path "${repo.path}"`);
    names.add(repo.name);
    paths.add(repo.path);
  });
  const orchestration = cfg.repos.filter((r) => r.role === "orchestration");
  if (cfg.layout === "single") {
    if (cfg.repos.length !== 1 || cfg.repos[0]?.path !== ".") {
      issue(["repos"], 'single layout needs exactly one repo with path "."');
    }
    if (orchestration.length > 0) {
      issue(["repos"], 'single layout has no "orchestration" repo');
    }
  } else {
    if (orchestration.length !== 1 || orchestration[0]?.path !== ".") {
      issue(["repos"], 'submodules layout needs exactly one "orchestration" repo with path "."');
    }
    cfg.repos.forEach((repo, i) => {
      if (repo.role === "code" && repo.path === ".") {
        issue(["repos", i, "path"], 'code repos in submodules layout cannot use path "."');
      }
    });
  }
  const codeRepos = new Set(cfg.repos.filter((r) => r.role === "code").map((r) => r.name));
  cfg.contracts.forEach((contract, i) => {
    for (const repo of Object.keys(contract.validate ?? {})) {
      if (!contract.consumers.includes(repo)) {
        issue(["contracts", i, "validate", repo], `"${repo}" is not a consumer of this contract`);
      }
    }
    for (const repo of Object.keys(contract.pin ?? {})) {
      if (!contract.consumers.includes(repo)) {
        issue(["contracts", i, "pin", repo], `"${repo}" is not a consumer of this contract`);
      }
    }
    if (contract.direction !== undefined && contract.kind !== "json-schema") {
      issue(["contracts", i, "direction"], "direction is only allowed for json-schema contracts");
    }
    if (!codeRepos.has(contract.provider)) {
      issue(["contracts", i, "provider"], `unknown code repo "${contract.provider}"`);
    }
    contract.consumers.forEach((consumer, j) => {
      if (!codeRepos.has(consumer)) {
        issue(["contracts", i, "consumers", j], `unknown code repo "${consumer}"`);
      } else if (consumer === contract.provider) {
        issue(["contracts", i, "consumers", j], "a provider cannot consume its own contract");
      }
    });
    if (["generated", "crd", "ipc", "custom"].includes(contract.kind) && contract.command === undefined) {
      issue(["contracts", i, "command"], `${contract.kind} contracts need a command`);
    }
  });
  const artifactNames = new Set;
  cfg.crossRepoArtifacts.forEach((artifact, i) => {
    if (artifactNames.has(artifact.name)) {
      issue(["crossRepoArtifacts", i, "name"], `duplicate artifact name "${artifact.name}"`);
    }
    artifactNames.add(artifact.name);
    if (!codeRepos.has(artifact.provider)) {
      issue(["crossRepoArtifacts", i, "provider"], `unknown code repo "${artifact.provider}"`);
    }
    artifact.consumers.forEach((consumer, j) => {
      const path = ["crossRepoArtifacts", i, "consumers", j, "repo"];
      if (!codeRepos.has(consumer.repo)) {
        issue(path, `unknown code repo "${consumer.repo}"`);
      } else if (consumer.repo === artifact.provider) {
        issue(path, `crossRepoArtifacts[${i}].consumers[${j}].repo: a consumer cannot be its own provider`);
      }
    });
  });
  cfg.gates.extra.forEach((gate, i) => {
    gate.repos?.forEach((repo, j) => {
      if (!codeRepos.has(repo)) {
        issue(["gates", "extra", i, "repos", j], `unknown code repo "${repo}"`);
      }
    });
  });
  for (const repoName of Object.keys(cfg.gates.overrides)) {
    if (!codeRepos.has(repoName)) {
      issue(["gates", "overrides", repoName], `unknown code repo "${repoName}"`);
    }
  }
  for (const key of ["instructions", "skills"]) {
    for (const repoName of Object.keys(cfg[key].repos)) {
      if (!codeRepos.has(repoName)) {
        issue([key, "repos", repoName], `unknown code repo "${repoName}"`);
      }
    }
  }
  for (const repoName of Object.keys(cfg.models.repos)) {
    if (!codeRepos.has(repoName)) {
      issue(["models", "repos", repoName], `unknown code repo "${repoName}"`);
    }
  }
  const agentIds = new Set;
  for (const [i, agent] of cfg.agents.entries()) {
    if (agentIds.has(agent.id))
      issue(["agents", i, "id"], `duplicate agent id "${agent.id}"`);
    if (agent.prompt === undefined && agent.promptFile === undefined) {
      issue(["agents", i], "a custom agent needs `prompt` or `promptFile`");
    }
    if (agent.prompt !== undefined && agent.promptFile !== undefined) {
      issue(["agents", i], "use either `prompt` or `promptFile`, not both");
    }
    agentIds.add(agent.id);
  }
  const builtin = new Set([
    "orchestrator",
    "architect",
    "explorer",
    "reviewer",
    "contract-reviewer",
    "tester",
    ...cfg.repos.filter((r) => r.role === "code").map((r) => `implementer-${r.name}`)
  ]);
  for (const [i, agent] of cfg.agents.entries()) {
    if (builtin.has(agent.id)) {
      issue(["agents", i, "id"], `"${agent.id}" is a built-in agent id; choose another id`);
    }
  }
  for (const [i, rule] of cfg.routing.entries()) {
    if (!agentIds.has(rule.agent) && !builtin.has(rule.agent)) {
      issue(["routing", i, "agent"], `unknown agent "${rule.agent}"`);
    }
  }
  for (const agentId of Object.keys(cfg.models.agents)) {
    if (!agentIds.has(agentId)) {
      issue(["models", "agents", agentId], `unknown custom agent "${agentId}"`);
    }
  }
});

// packages/core/src/git/hooks.ts
var HOOK_MARKER = "# loomwright-hook v1";
var CHAINED_HOOK = "pre-push.loomwright-chained";
var AGENT_MARKER_ENV = "LOOMWRIGHT_AGENT";
var LEGACY_AGENT_MARKER_ENV = "AI_FACTORY_AGENT";
var PRE_PUSH_HOOK = `#!/bin/sh
${HOOK_MARKER} (installed by Loomwright; reinstalled by \`loomwright init\`, checked by \`doctor\`)
# Agents run with ${AGENT_MARKER_ENV} (or the deprecated ${LEGACY_AGENT_MARKER_ENV}) set while a change is active; they must never push.
if [ -n "$${AGENT_MARKER_ENV}" ] || [ -n "$${LEGACY_AGENT_MARKER_ENV}" ]; then
  echo "loomwright: pushes are blocked for agents while a change is active" >&2
  exit 1
fi
# A pre-push hook that existed before Loomwright was installed still runs.
chained="$(dirname "$0")/${CHAINED_HOOK}"
if [ -x "$chained" ]; then
  exec "$chained" "$@"
fi
exit 0
`;

// packages/core/src/runtime/credentials.ts
var PROVIDER_ENV = {
  anthropic: ["ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL"],
  openai: ["OPENAI_API_KEY", "OPENAI_BASE_URL", "OPENAI_ORG_ID"],
  google: ["GOOGLE_GENERATIVE_AI_API_KEY", "GEMINI_API_KEY"],
  "google-vertex": [
    "GOOGLE_APPLICATION_CREDENTIALS",
    "GOOGLE_CLOUD_PROJECT",
    "GOOGLE_CLOUD_LOCATION",
    "VERTEX_LOCATION"
  ],
  "amazon-bedrock": [
    "AWS_ACCESS_KEY_ID",
    "AWS_SECRET_ACCESS_KEY",
    "AWS_SESSION_TOKEN",
    "AWS_REGION",
    "AWS_PROFILE",
    "AWS_BEARER_TOKEN_BEDROCK"
  ],
  azure: ["AZURE_API_KEY", "AZURE_RESOURCE_NAME", "AZURE_OPENAI_API_KEY", "AZURE_OPENAI_ENDPOINT"],
  openrouter: ["OPENROUTER_API_KEY"],
  mistral: ["MISTRAL_API_KEY"],
  groq: ["GROQ_API_KEY"],
  xai: ["XAI_API_KEY"],
  deepseek: ["DEEPSEEK_API_KEY"],
  gitlab: ["GITLAB_TOKEN", "GITLAB_INSTANCE_URL"]
};
var FORGE_TOKENS = ["GH_TOKEN", "GITHUB_TOKEN", "GITLAB_TOKEN", "GL_TOKEN", "BITBUCKET_TOKEN"];
function scrubList() {
  return [
    ...new Set([
      "OPENCODE_PASSWORD",
      "OPENCODE_SERVER_PASSWORD",
      "OPENCODE_DB",
      ...Object.values(PROVIDER_ENV).flat(),
      ...FORGE_TOKENS
    ])
  ];
}

// packages/core/src/policy/sandbox-lookup.ts
import { delimiter, join as join5 } from "path";
function findOnPath(binary, env, exists, platform = process.platform) {
  const pathValue = env.PATH ?? env.Path ?? "";
  const names = platform === "win32" ? [binary, `${binary}.exe`] : [binary];
  for (const dir of pathValue.split(delimiter)) {
    if (dir.length === 0)
      continue;
    for (const name of names) {
      const candidate = join5(dir, name);
      if (exists(candidate))
        return candidate;
    }
  }
  return;
}

// packages/core/src/policy/sandbox-mounts.ts
import { dirname as dirname3, isAbsolute as isAbsolute3, relative as relative3, resolve as resolve3 } from "path";
var isStrictAncestor2 = (parent, child) => {
  const rel = relative3(parent, child);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute3(rel);
};
function resolveMountOverrides(policy, host) {
  const readOnly = (policy.readOnly ?? []).map((path) => resolve3(path));
  const readOnlySet = new Set(readOnly);
  const writable = policy.writable.map((path) => resolve3(path));
  const writableInside = (policy.writableInside ?? []).map((path) => resolve3(path));
  const promoted = [];
  for (const path of writableInside) {
    if (host.exists(path))
      continue;
    const parent = dirname3(path);
    if (!readOnlySet.has(parent) || !host.exists(parent) || promoted.includes(parent))
      continue;
    promoted.push(parent);
  }
  if (promoted.length === 0)
    return { promoted: [], readOnly };
  const protectedPaths = [];
  for (const parent of promoted) {
    const entries = [...host.readdir(parent)].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    for (const entry of entries) {
      const child = resolve3(parent, entry.name);
      const covered = [...writableInside, ...writable].some((candidate) => candidate === child || isStrictAncestor2(child, candidate));
      if (!covered)
        protectedPaths.push(child);
    }
  }
  const promotedSet = new Set(promoted);
  const adjusted = [];
  const seen = new Set;
  const add = (path) => {
    if (seen.has(path) || promotedSet.has(path))
      return;
    seen.add(path);
    adjusted.push(path);
  };
  for (const path of readOnly)
    add(path);
  for (const path of protectedPaths)
    add(path);
  return { promoted, readOnly: adjusted };
}

// packages/core/src/policy/sandbox-bubblewrap.ts
var BWRAP_FALLBACK = "/usr/bin/bwrap";
var SYSTEM_RO_BINDS = ["/usr", "/bin", "/sbin", "/lib", "/lib64", "/etc", "/opt"];
var TOOLCHAIN_RO_SUBPATHS = [
  ".bun",
  ".rustup",
  ".cargo/bin",
  ".cargo/registry",
  ".cargo/git",
  ".nvm",
  ".local/share/mise",
  ".local/bin",
  ".pyenv",
  "go/bin",
  "go/pkg/mod"
];
var UNSET_ENV = [...new Set([...scrubList(), "SSH_AUTH_SOCK"])].sort();
var normPath = (path) => resolve4(path);
var isStrictAncestor3 = (parent, child) => {
  const rel = relative4(parent, child);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute4(rel);
};
function privateTmpParents(mountPoints) {
  const mounts = new Set(mountPoints.map(normPath));
  const parents = new Set;
  for (const mount of mounts) {
    if (!isStrictAncestor3("/tmp", mount))
      continue;
    const parts = relative4("/tmp", mount).split("/");
    let current = "/tmp";
    for (let index = 0;index < parts.length - 1; index++) {
      current = join6(current, parts[index] ?? "");
      if (mounts.has(current))
        break;
      parents.add(current);
    }
  }
  return [...parents].sort();
}
function resolveBwrapPath(env = process.env, exists = existsSync5) {
  return findOnPath("bwrap", env, exists, "linux") ?? (exists(BWRAP_FALLBACK) ? BWRAP_FALLBACK : undefined);
}
function detectBwrap(platform = process.platform, env = process.env, exists = existsSync5) {
  return platform === "linux" && resolveBwrapPath(env, exists) !== undefined;
}
function gitConfigCount(env) {
  const raw = env.GIT_CONFIG_COUNT;
  if (raw === undefined || !/^\d+$/.test(raw))
    return 0;
  const count = Number(raw);
  return Number.isSafeInteger(count) ? count : 0;
}
function bubblewrapArgv(command, policy, options = {}) {
  const host = maskHostFrom(options);
  const env = options.env ?? process.env;
  const bwrapPath = options.bwrapPath ?? resolveBwrapPath(env, host.exists) ?? BWRAP_FALLBACK;
  const home = policy.home === undefined ? undefined : normPath(policy.home);
  const realpath = options.realpath ?? realPathOf;
  const realMounts = new Map;
  const realMountOf = (path) => {
    const cached = realMounts.get(path);
    if (cached !== undefined)
      return cached;
    const real = normPath(realpath(path));
    realMounts.set(path, real);
    return real;
  };
  const resolveNested = (path, current) => {
    if (!current.some((mount) => isStrictAncestor3(mount.path, path)))
      return path;
    const real = normPath(realpath(path));
    if (real === path)
      return path;
    for (const mount of current) {
      const realMount = realMountOf(mount.path);
      if (!isStrictAncestor3(realMount, real))
        continue;
      return resolve4(mount.path, relative4(realMount, real));
    }
    return;
  };
  const mounts = [];
  const seenMounts = new Set;
  const addMount = (mode, raw) => {
    const candidate = normPath(raw);
    if (!host.exists(candidate))
      return;
    const path = resolveNested(candidate, mounts);
    if (path === undefined)
      return;
    const key = `${mode}:${path}`;
    if (seenMounts.has(key))
      return;
    seenMounts.add(key);
    mounts.push({ mode, path });
  };
  for (const path of SYSTEM_RO_BINDS)
    addMount("ro", path);
  if (home !== undefined) {
    for (const sub of TOOLCHAIN_RO_SUBPATHS)
      addMount("ro", join6(home, sub));
  }
  const overrides = resolveMountOverrides(policy, host);
  const readOnly = overrides.readOnly;
  const writablePaths = policy.writable.map(normPath);
  for (const path of readOnly) {
    if (writablePaths.some((writable) => isStrictAncestor3(normPath(path), writable)))
      addMount("ro", path);
  }
  for (const path of policy.writable)
    addMount("rw", path);
  for (const path of overrides.promoted)
    addMount("rw", path);
  for (const path of readOnly)
    addMount("ro", path);
  for (const path of policy.writableInside ?? [])
    addMount("rw", path);
  const masked = [];
  const maskedPaths = new Set;
  for (const raw of collectMaskPaths(policy, mounts, host)) {
    const path = resolveNested(normPath(raw), mounts);
    if (path === undefined || maskedPaths.has(path))
      continue;
    maskedPaths.add(path);
    masked.push({ path, directory: host.isDirectory(path) });
  }
  const argv = [
    bwrapPath,
    "--die-with-parent",
    "--unshare-pid",
    "--unshare-ipc",
    "--unshare-uts",
    "--proc",
    "/proc",
    "--dev",
    "/dev",
    "--tmpfs",
    "/tmp"
  ];
  for (const mount of mounts) {
    if (mount.mode === "ro")
      argv.push("--ro-bind", mount.path, mount.path);
    else
      argv.push("--bind", mount.path, mount.path);
  }
  for (const mask of masked) {
    if (mask.directory)
      argv.push("--tmpfs", mask.path);
    else
      argv.push("--ro-bind", "/dev/null", mask.path);
  }
  const mountPoints = [...mounts.map((mount) => mount.path), ...masked.map((mask) => mask.path)];
  for (const parent of privateTmpParents(mountPoints)) {
    argv.push("--chmod", "0555", parent);
  }
  argv.push("--remount-ro", "/", "--cap-drop", "ALL");
  if (policy.network === "deny")
    argv.push("--unshare-net");
  for (const name of UNSET_ENV)
    argv.push("--unsetenv", name);
  const count = gitConfigCount(env);
  argv.push("--setenv", "GIT_ASKPASS", "/bin/false", "--setenv", "SSH_ASKPASS", "/bin/false", "--setenv", "GIT_TERMINAL_PROMPT", "0", "--setenv", "GIT_CONFIG_COUNT", String(count + 1), "--setenv", `GIT_CONFIG_KEY_${count}`, "credential.helper", "--setenv", `GIT_CONFIG_VALUE_${count}`, "", "--", ...command);
  return argv;
}
var bubblewrapBackend = {
  id: "bubblewrap",
  detect: () => detectBwrap(),
  wrap: (command, policy, env) => {
    const bwrapPath = resolveBwrapPath(process.env, existsSync5) ?? BWRAP_FALLBACK;
    return bubblewrapArgv(command, policy, { bwrapPath, ...env === undefined ? {} : { env } });
  },
  describe: (policy) => {
    const network = policy.network === "deny" ? "network namespace unshared (--unshare-net)" : "network allowed";
    return "Linux bubblewrap (bwrap): mount namespace confinement with PID, IPC and UTS namespaces; " + `private /tmp; read-only system and toolchain binds; writable mounts only from the policy; ` + `${network}; read-denied masks; git credential helpers and SSH disabled`;
  }
};

// packages/core/src/policy/sandbox-container.ts
import { existsSync as existsSync6 } from "fs";
import { isAbsolute as isAbsolute5, join as join7, relative as relative5, resolve as resolve5 } from "path";
var DEFAULT_CONTAINER_IMAGE = "loomwright/toolchains:latest";

class ContainerImageError extends Error {
  constructor(image) {
    super(`security.container.image must be a non-empty image reference without whitespace or a ` + `leading "-" (got ${JSON.stringify(image)})`);
    this.name = "ContainerImageError";
  }
}

class ContainerPolicyError extends Error {
  constructor(message) {
    super(message);
    this.name = "ContainerPolicyError";
  }
}
function validateContainerImage(image) {
  if (image.length === 0 || /\s/.test(image) || image.startsWith("-")) {
    throw new ContainerImageError(image);
  }
  return image;
}
var RUNTIME_SOCKETS = ["/var/run/docker.sock", "/run/podman/podman.sock"];
var DENIAL_ENV = [
  "GIT_ASKPASS=/bin/false",
  "SSH_ASKPASS=/bin/false",
  "GIT_TERMINAL_PROMPT=0",
  "SSH_AUTH_SOCK=",
  "GIT_CONFIG_COUNT=2",
  "GIT_CONFIG_KEY_0=url.loomwright-push-blocked://.pushInsteadOf",
  "GIT_CONFIG_VALUE_0=",
  "GIT_CONFIG_KEY_1=credential.helper",
  "GIT_CONFIG_VALUE_1="
];
var AGENT_ENV = ["LOOMWRIGHT_AGENT=1", "AI_FACTORY_AGENT=1"];
var NESTING_ENV = "AI_FACTORY_SANDBOX=wrapped";
var RESERVED_ENV_NAMES = new Set([
  ...DENIAL_ENV.map((entry) => entry.slice(0, entry.indexOf("="))),
  ...AGENT_ENV.map((entry) => entry.slice(0, entry.indexOf("="))),
  "AI_FACTORY_SANDBOX"
]);
var ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
var HOST_ENV_SKIP = new Set(["PATH", "TMPDIR"]);
var CONTAINER_TMPDIR = "TMPDIR=/tmp";
function containsPath(parent, child) {
  const rel = relative5(resolve5(parent), resolve5(child));
  return rel === "" || !rel.startsWith("..") && !isAbsolute5(rel);
}
function forbiddenMount(path, policy) {
  const target = resolve5(path);
  if (policy.home !== undefined) {
    const home = resolve5(policy.home);
    if (target === home)
      return "the home directory";
    for (const rel of SANDBOX_HOME_READ_DENY) {
      const credential = join7(home, rel);
      if (containsPath(credential, target))
        return `credential path ${credential}`;
    }
  }
  for (const denied of policy.readDenied ?? []) {
    if (containsPath(denied, target))
      return `read-denied path ${denied}`;
  }
  for (const socket of RUNTIME_SOCKETS) {
    if (resolve5(socket) === target)
      return `runtime socket ${socket}`;
  }
  const segments = target.split(/[\\/]/);
  if (segments.some((segment, index) => segment === ".factory" && segments[index + 1] === "opencode")) {
    return "opencode state";
  }
  return;
}
function containerMounts(policy, host) {
  const mounts = new Map;
  const add = (path, mode) => {
    const key = resolve5(path);
    mounts.delete(key);
    mounts.set(key, { path, mode });
  };
  const writable = [];
  const addWritable = (paths) => {
    for (const path of paths) {
      const denied = forbiddenMount(path, policy);
      if (denied !== undefined) {
        throw new ContainerPolicyError(`refusing to mount ${denied} writable (${path})`);
      }
      if (!host.exists(path))
        continue;
      add(path, "rw");
      writable.push(path);
    }
  };
  const addReadOnly = (paths) => {
    for (const path of paths) {
      if (!host.exists(path))
        continue;
      const denied = forbiddenMount(path, policy);
      if (denied !== undefined) {
        const parent = writable.find((candidate) => containsPath(candidate, path));
        if (parent !== undefined) {
          throw new ContainerPolicyError(`refusing to omit read-only mount for ${path} (${denied}) inside ${parent}`);
        }
        continue;
      }
      add(path, "ro");
    }
  };
  const overrides = resolveMountOverrides(policy, host);
  const readOnly = overrides.readOnly;
  const writableResolved = policy.writable.map((path) => resolve5(path));
  const parentReadOnly = readOnly.filter((path) => {
    const target = resolve5(path);
    return writableResolved.some((writablePath) => target !== writablePath && containsPath(target, writablePath));
  });
  const otherReadOnly = readOnly.filter((path) => !parentReadOnly.includes(path));
  addReadOnly(parentReadOnly);
  addWritable(policy.writable);
  addWritable(overrides.promoted);
  addReadOnly(otherReadOnly);
  addWritable(policy.writableInside ?? []);
  const mountList = [...mounts.values()];
  const mountArgs = mountList.flatMap(({ path, mode }) => ["-v", `${path}:${path}:${mode}`]);
  const masked = collectMaskPaths(policy, mountList, host).map((path) => ({
    path,
    directory: host.isDirectory(path)
  }));
  const maskArgs = masked.flatMap((mask) => mask.directory ? ["--tmpfs", mask.path] : ["-v", `/dev/null:${mask.path}:ro`]);
  return [...mountArgs, ...maskArgs];
}
function containerEnv(policy) {
  const args = [];
  const seen = new Set;
  for (const name of policy.envPassthrough ?? []) {
    if (!ENV_NAME.test(name) || RESERVED_ENV_NAMES.has(name) || HOST_ENV_SKIP.has(name) || seen.has(name)) {
      continue;
    }
    seen.add(name);
    args.push("-e", name);
  }
  args.push("-e", CONTAINER_TMPDIR);
  args.push("-e", NESTING_ENV);
  for (const entry of AGENT_ENV)
    args.push("-e", entry);
  for (const entry of DENIAL_ENV)
    args.push("-e", entry);
  return args;
}
function containerNetwork(policy) {
  return policy.network === "deny" ? ["--network", "none"] : [];
}
function pathPrependCommand(command, dirs) {
  if (dirs.length === 0)
    return [...command];
  return [
    "/bin/sh",
    "-c",
    'export PATH="$1:$PATH"; shift; exec "$@"',
    "sh",
    dirs.join(":"),
    ...command
  ];
}
function containerWorkdir(policy) {
  return policy.cwd ?? policy.writable[0] ?? policy.workspace;
}
function containerUser(uid, gid) {
  const effectiveUid = uid ?? (typeof process.getuid === "function" ? process.getuid() : 1000);
  const effectiveGid = gid ?? (typeof process.getgid === "function" ? process.getgid() : 1000);
  return `${effectiveUid}:${effectiveGid}`;
}
function containerBackend(kind, options = {}) {
  const image = options.image ?? DEFAULT_CONTAINER_IMAGE;
  const host = maskHostFrom(options);
  const platform = options.platform ?? process.platform;
  const lookup = options.which ?? ((binary) => findOnPath(binary, process.env, existsSync6, platform));
  return {
    id: kind,
    detect: () => lookup(kind) !== undefined,
    wrap: (command, policy) => {
      const validImage = validateContainerImage(image);
      return [
        kind,
        "run",
        "--rm",
        "--init",
        "--pull=never",
        "--read-only",
        "--user",
        containerUser(options.uid, options.gid),
        "--workdir",
        containerWorkdir(policy),
        "--tmpfs",
        "/tmp",
        ...containerMounts(policy, host),
        ...containerEnv(policy),
        ...containerNetwork(policy),
        validImage,
        ...pathPrependCommand(command, policy.pathPrepend ?? [])
      ];
    },
    describe: (policy) => {
      const validImage = validateContainerImage(image);
      const network = policy.network === "deny" ? "network denied (--network none)" : "default network";
      return `${kind} container: image ${validImage} must contain the repository toolchains ` + "(build or pull it yourself); this backend does not build images and never pulls them " + "(--pull=never); read-only root filesystem, private /tmp, rw mounts only for policy " + "writable paths, ro mounts for protected paths, read-denied paths and workspace " + "secrets masked, no HOME/credential/socket mounts, only envPassthrough names forwarded " + "(image PATH kept with gate tool bin dirs prepended, TMPDIR=/tmp), agent markers set, " + "git pushes blocked, " + `credential helpers and SSH disabled, ${network}`;
    }
  };
}
var dockerBackend = containerBackend("docker");
var podmanBackend = containerBackend("podman");

// packages/core/src/policy/sandbox-select.ts
function effectiveNetwork(setting, phase) {
  switch (setting) {
    case "allow":
      return "allow";
    case "install-only":
      return phase === "install" ? "allow" : "deny";
    case "deny":
      return "deny";
    default: {
      const unhandled = setting;
      throw new Error(`unhandled network setting: ${String(unhandled)}`);
    }
  }
}
// packages/core/src/policy/sandbox.ts
var shQuote = (s) => `'${s.replace(/'/g, "'\\''")}'`;
function wrapShell(argv) {
  return `exec ${argv.map(shQuote).join(" ")}`;
}
function sandboxCommand(profile, shell, command) {
  return `exec ${shQuote(SANDBOX_EXEC)} -p ${shQuote(profile)} ${shQuote(shell)} -c ${shQuote(command)}`;
}
function linkedGitDirs(worktree) {
  const dotGit = join8(worktree, ".git");
  let admin = dotGit;
  try {
    const text = readFileSync2(dotGit, "utf8");
    const m = text.match(/^gitdir:\s*(.+)$/m);
    if (m?.[1])
      admin = isAbsolute6(m[1].trim()) ? m[1].trim() : resolve6(worktree, m[1].trim());
  } catch {
    return;
  }
  let common = admin;
  try {
    const rel = readFileSync2(join8(admin, "commondir"), "utf8").trim();
    common = isAbsolute6(rel) ? rel : resolve6(admin, rel);
  } catch {}
  return { admin, common };
}
function gitWritableDirs(worktree) {
  const dotGit = join8(worktree, ".git");
  const dirs = linkedGitDirs(worktree);
  if (dirs === undefined) {
    return [join8(dotGit, "index"), join8(dotGit, "index.lock"), join8(dotGit, "objects")];
  }
  return [dirs.admin, join8(dirs.common, "objects")];
}
function gitCommonDir(worktree) {
  const dirs = linkedGitDirs(worktree);
  return dirs !== undefined && dirs.common !== dirs.admin ? dirs.common : undefined;
}
function protectedInWorktree(worktree) {
  return [
    ".git",
    ".opencode",
    ".agents/skills",
    ".factory",
    "factory-records",
    "AGENTS.md",
    "factory.config.jsonc",
    "factory.lock.json",
    "openspec/specs",
    ".gitmodules"
  ].map((p) => join8(worktree, p));
}
var WORKSPACE_SECRET_ROOTS = [
  ".env",
  ".netrc",
  ".git-credentials",
  ".pypirc",
  "id_rsa",
  "id_dsa",
  "id_ecdsa",
  "id_ed25519",
  ".kube/config",
  ".factory/opencode"
];
var scanHost = {
  exists: existsSync7,
  isDirectory: (path) => {
    try {
      return statSync4(path).isDirectory();
    } catch {
      return false;
    }
  },
  readdir: (path) => {
    try {
      return readdirSync4(path, { withFileTypes: true }).map((entry) => ({
        name: entry.name,
        directory: entry.isDirectory(),
        symlink: entry.isSymbolicLink()
      }));
    } catch {
      return [];
    }
  }
};
var secretScanCache = createSecretScanCache({
  exists: scanHost.exists,
  isDirectory: scanHost.isDirectory,
  readdir: scanHost.readdir,
  mtimeMs: (path) => {
    try {
      return statSync4(path).mtimeMs;
    } catch {
      return null;
    }
  }
});
function sandboxReadDenied(workspace, home = process.env.HOME, includeWorkspaceSecrets = true, extraSecretRoots = []) {
  const denied = [];
  const add = (path) => {
    if (!denied.includes(path))
      denied.push(path);
  };
  if (home !== undefined) {
    for (const rel of SANDBOX_HOME_READ_DENY)
      add(join8(home, rel));
  }
  if (includeWorkspaceSecrets) {
    for (const rel of WORKSPACE_SECRET_ROOTS)
      add(join8(workspace, rel));
    for (const path of secretScanCache.scan(workspace))
      add(path);
    for (const root of extraSecretRoots) {
      if (!workspaceScanCovers(workspace, root)) {
        for (const path of secretScanCache.scan(root))
          add(path);
      }
    }
  }
  return denied;
}
var SANDBOX_ENV_PASSTHROUGH = [
  "npm_config_cache",
  "npm_config_store_dir",
  "BUN_INSTALL_CACHE_DIR",
  "YARN_CACHE_FOLDER",
  "UV_CACHE_DIR",
  "GOMODCACHE",
  "GOCACHE",
  "GOLANGCI_LINT_CACHE",
  "CARGO_TARGET_DIR",
  "PATH",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "LC_MESSAGES",
  "LC_NUMERIC",
  "LC_TIME",
  "LC_COLLATE",
  "LC_MONETARY",
  "TMPDIR",
  "CI",
  "NO_COLOR",
  "TERM"
];
function envPassthroughNames() {
  return [...SANDBOX_ENV_PASSTHROUGH];
}
function cacheEnvFor(root, repoName) {
  const cache = join8(root, ".factory", "cache");
  const env = {
    npm_config_cache: join8(cache, "npm"),
    npm_config_store_dir: join8(cache, "pnpm-store"),
    BUN_INSTALL_CACHE_DIR: join8(cache, "bun"),
    YARN_CACHE_FOLDER: join8(cache, "yarn"),
    UV_CACHE_DIR: join8(cache, "uv"),
    GOMODCACHE: join8(cache, "go", "mod"),
    GOCACHE: join8(cache, "go", "build"),
    GOLANGCI_LINT_CACHE: join8(cache, "golangci-lint"),
    CARGO_TARGET_DIR: join8(cache, "cargo-target", repoName)
  };
  for (const dir of Object.values(env))
    mkdirSync3(dir, { recursive: true });
  return env;
}
function shellEnvExports(env) {
  return Object.entries(env).map(([name, value]) => `export ${name}=${shQuote(value)}; `).join("");
}
function checkoutPolicy(workspace, dir, extra = [], home = process.env.HOME, options = {}) {
  const denySecretReads = options.denySecretReads === true;
  const scan = denySecretReads && options.scanWorkspaceSecrets !== false;
  const commonGitDir = gitCommonDir(dir);
  return {
    workspace,
    writable: [dir],
    readOnly: [...protectedInWorktree(dir), ...commonGitDir === undefined ? [] : [commonGitDir]],
    writableInside: [...gitWritableDirs(dir), ...extra],
    readDenied: sandboxReadDenied(workspace, home, scan, scan ? [dir] : []),
    ...scan ? { readDeniedScanned: true } : {},
    ...home === undefined ? {} : { home },
    network: options.network ?? "allow",
    envPassthrough: envPassthroughNames(),
    denySecretReads
  };
}

// packages/core/src/policy/scope.ts
import { isAbsolute as isAbsolute7, normalize, relative as relative6, resolve as resolve7 } from "path";

// packages/core/src/tasks/glob.ts
var cache = new Map;
function globRegExp(glob) {
  const cached = cache.get(glob);
  if (cached)
    return cached;
  let re = "";
  for (let i = 0;i < glob.length; i++) {
    const ch = glob.charAt(i);
    if (ch === "*" && glob.charAt(i + 1) === "*") {
      if (glob.charAt(i + 2) === "/") {
        re += "(?:.*/)?";
        i += 2;
      } else {
        re += ".*";
        i += 1;
      }
    } else if (ch === "*") {
      re += "[^/]*";
    } else if (ch === "?") {
      re += "[^/]";
    } else {
      re += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  const compiled = new RegExp(`^${re}$`);
  cache.set(glob, compiled);
  return compiled;
}
function matchGlob(glob, path) {
  return globRegExp(glob).test(path);
}
function matchesAny(globs, path) {
  return globs.some((g) => matchGlob(g, path));
}
function opencodeGlobRegExp(glob) {
  const body = glob.split("").map((ch) => ch === "*" ? ".*" : ch === "?" ? "." : ch.replace(/[.+^${}()|[\]\\]/g, "\\$&")).join("");
  return new RegExp(`^${body}$`);
}

// packages/core/src/policy/scope.ts
var ROLES2 = [
  "orchestrator",
  "architect",
  "explorer",
  "reviewer",
  "contract-reviewer",
  "tester",
  "implementer"
];
var isStringArray = (v) => Array.isArray(v) && v.every((x) => typeof x === "string");
function parseSessionContext(value) {
  if (typeof value !== "object" || value === null)
    return;
  const v = value;
  const str = (k) => typeof v[k] === "string";
  if (!str("sessionId") || !str("changeId") || !str("directory") || !str("workspace"))
    return;
  if (!ROLES2.includes(v.role))
    return;
  for (const k of ["repo", "task"])
    if (v[k] !== undefined && !str(k))
      return;
  for (const k of ["touches", "testGlobs"])
    if (v[k] !== undefined && !isStringArray(v[k]))
      return;
  return value;
}
var architectDirs = (changeId) => [
  `openspec/changes/${changeId}/`,
  `.factory/context/${changeId}/`
];
var IMPLEMENTING_ROLES = new Set(["implementer", "tester"]);
function checkEdit(ctx, path, approval) {
  const abs = normalize(isAbsolute7(path) ? path : resolve7(ctx.directory, path));
  const rel = relative6(ctx.directory, abs);
  if (rel === "" || rel.startsWith("..") || isAbsolute7(rel)) {
    return {
      allowed: false,
      reason: `\`${path}\` is outside your ${ctx.role === "architect" ? "workspace" : "worktree"}`
    };
  }
  if (isSecretPath(rel))
    return { allowed: false, reason: `\`${rel}\` is a secret file` };
  if (ctx.role === "architect") {
    if (architectDirs(ctx.changeId).some((d) => rel.startsWith(d)))
      return { allowed: true, rel };
    return {
      allowed: false,
      reason: `the architect may only write ${architectDirs(ctx.changeId).join(" and ")} (not \`${rel}\`)`
    };
  }
  if (isProtectedPath(rel))
    return { allowed: false, reason: `\`${rel}\` is managed by the factory` };
  if (!IMPLEMENTING_ROLES.has(ctx.role))
    return { allowed: false, reason: `the ${ctx.role} is read-only` };
  if (/^openspec(\/|$)/i.test(rel))
    return {
      allowed: false,
      reason: `\`${rel}\` is the change's spec: only the architect writes it, and the factory ticks tasks`
    };
  const approved = approval();
  if (approved !== true)
    return { allowed: false, reason: `${approved}; implementation edits are blocked` };
  if (isGeneratedLockfile(rel))
    return { allowed: true, rel };
  if (ctx.role === "tester") {
    const globs = ctx.testGlobs ?? [];
    if (globs.some((g) => opencodeGlobRegExp(g).test(rel)))
      return { allowed: true, rel };
    return {
      allowed: false,
      reason: `the tester may only edit test files (${globs.join(", ")}), not \`${rel}\``
    };
  }
  const inTests = (ctx.testGlobs ?? []).some((g) => opencodeGlobRegExp(g).test(rel));
  if (ctx.touches !== undefined && !matchesAny(ctx.touches, rel) && !inTests) {
    return {
      allowed: false,
      reason: `\`${rel}\` is outside this task's touches (${ctx.touches.join(", ")}); if you need it, stop with status "blocked"`
    };
  }
  return { allowed: true, rel };
}
function patchPaths(patchText) {
  const out = new Set;
  for (const raw of patchText.split(/\r?\n/)) {
    const line = raw.replace(/\r$/, "");
    const m = line.match(/^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+?)\s*$/) ?? line.match(/^(?:---|\+\+\+) (?:[ab]\/)?(.+?)(?:\t.*)?\s*$/) ?? line.match(/^(?:rename|copy) (?:from|to) (.+?)\s*$/) ?? line.match(/^diff --git a\/(.+?) b\/.+$/);
    if (m?.[1] && m[1] !== "/dev/null")
      out.add(m[1]);
  }
  if (out.size === 0 && patchText.trim() !== "")
    return;
  return [...out];
}

// packages/core/src/policy/secrets.ts
import { join as join9 } from "path";
var GLOB = /[*?[]/;
function segmentRegExp(segment) {
  let body = "";
  for (let i = 0;i < segment.length; i++) {
    const c = segment[i] ?? "";
    if (c === "*")
      body += "[^/]*";
    else if (c === "?")
      body += "[^/]";
    else if (c === "[") {
      const end = segment.indexOf("]", i + 2);
      if (end === -1)
        body += "\\[";
      else {
        const set = segment.slice(i + 1, end).replace(/^!/, "^");
        body += `[${set.replace(/\\/g, "\\\\")}]`;
        i = end;
      }
    } else
      body += c.replace(/[.+^${}()|\\]/g, "\\$&");
  }
  const dotless = !segment.startsWith(".");
  return new RegExp(`^${dotless ? "(?!\\.)" : ""}${body}$`, "i");
}
var SECRET_SAMPLES = [
  ".env",
  ".env.local",
  ".env.production",
  ".netrc",
  ".npmrc",
  ".pypirc",
  ".git-credentials",
  ".aws/credentials",
  ".aws/config",
  ".kube/config",
  ".docker/config.json",
  ".ssh/id_rsa",
  ".ssh/id_ed25519"
];
function globMatchesSecret(pattern, readdir) {
  if (!GLOB.test(pattern))
    return;
  const segments = pattern.split("/");
  const first = segments.findIndex((s) => GLOB.test(s));
  if (readdir !== undefined) {
    let paths = [segments.slice(0, first).join("/") || "/"];
    let seen = 0;
    for (const segment of segments.slice(first)) {
      const re = GLOB.test(segment) ? segmentRegExp(segment) : undefined;
      const next = [];
      for (const dir of paths) {
        if (re === undefined) {
          next.push(join9(dir, segment));
          continue;
        }
        for (const name of readdir(dir) ?? []) {
          if (++seen > 5000)
            return;
          if (re.test(name))
            next.push(join9(dir, name));
        }
      }
      paths = next;
    }
    return paths.find((p) => isSecretPath(p));
  }
  const tail = segments.slice(first).filter((s) => s !== "");
  for (const sample of SECRET_SAMPLES) {
    const parts = sample.split("/");
    if (parts.length < tail.length)
      continue;
    const end = parts.slice(parts.length - tail.length);
    if (tail.every((seg, k) => segmentRegExp(seg).test(end[k] ?? "")))
      return sample;
  }
  return;
}
var SKIP = new Set([
  ".git",
  "node_modules",
  "vendor",
  "target",
  "dist",
  "build",
  ".venv",
  "venv"
]);
function findSecretUnder(dir, readdir, maxEntries = 20000) {
  let seen = 0;
  const walk = (abs, rel, depth) => {
    if (depth > 10)
      return;
    for (const name of readdir(abs) ?? []) {
      if (++seen > maxEntries)
        return;
      const childRel = rel === "" ? name : `${rel}/${name}`;
      if (isSecretPath(childRel))
        return childRel;
      if (SKIP.has(name))
        continue;
      const found = walk(join9(abs, name), childRel, depth + 1);
      if (found !== undefined)
        return found;
    }
    return;
  };
  return walk(dir, "", 0);
}
var MENTION = /(?:^|[\s'"`/(=,])((?:\.env(?!\.(?:example|sample|template|dist|defaults)\b)(?:\.[\w-]+)*|id_(?:rsa|dsa|ecdsa|ed25519)|\.netrc|\.git-credentials|\.aws\/credentials|\.kube\/config|kubeconfig|\.ssh\/[\w.-]+))(?=$|[\s'"`),;])/;
function mentionedSecret(code) {
  return code.match(MENTION)?.[1];
}

// packages/core/src/policy/session-files.ts
import { join as join10 } from "path";
var sessionContextFile = (workspace, sessionId) => join10(workspace, ".factory", "sessions", `${sessionId}.json`);

// packages/core/src/policy/shell.ts
import { basename as basename2, dirname as dirname4, isAbsolute as isAbsolute8, join as join11, normalize as normalize2, relative as relative7, resolve as resolve8 } from "path";

// packages/core/src/policy/script-text.ts
function execSinkLiterals(source) {
  const results = [];
  const sinks = [];
  const templates = [];
  let mode = "code";
  let i = 0;
  let prevWord;
  let stringQuote = "";
  let stringSink;
  let stringText = "";
  let regexAllowed = true;
  let regexInClass = false;
  const currentSink = () => sinks.at(-1);
  const addPart = (sink, text) => {
    if (sink === undefined)
      return;
    if (sink.glue)
      sink.text += text;
    else if (text.trim() !== "")
      sink.text = sink.text === "" ? text : `${sink.text} ${text}`;
    sink.glue = false;
    sink.afterPart = true;
  };
  const breakChain = (sink) => {
    if (sink === undefined)
      return;
    sink.glue = false;
    sink.afterPart = false;
  };
  const openSink = () => {
    const sink = { text: "", glue: false, afterPart: false };
    results.push(sink);
    return sink;
  };
  while (i < source.length) {
    const ch = source[i] ?? "";
    if (mode === "line") {
      if (ch === `
`)
        mode = "code";
      i += 1;
      continue;
    }
    if (mode === "block") {
      if (ch === "*" && source[i + 1] === "/") {
        mode = "code";
        i += 2;
      } else {
        i += 1;
      }
      continue;
    }
    if (mode === "string") {
      if (ch === "\\") {
        const next = source[i + 1];
        if (next !== undefined)
          stringText += next;
        i += next === undefined ? 1 : 2;
      } else if (ch === stringQuote) {
        addPart(stringSink, stringText);
        stringSink = undefined;
        stringText = "";
        mode = "code";
        i += 1;
      } else {
        stringText += ch;
        i += 1;
      }
      continue;
    }
    if (mode === "template") {
      const frame = templates.at(-1);
      if (frame === undefined) {
        mode = "code";
        continue;
      }
      if (ch === "\\") {
        const next = source[i + 1];
        if (next !== undefined)
          frame.text += next;
        i += next === undefined ? 1 : 2;
      } else if (ch === "`") {
        addPart(frame.sink, frame.text);
        templates.pop();
        sinks.pop();
        prevWord = undefined;
        mode = "code";
        i += 1;
      } else if (ch === "$" && source[i + 1] === "{") {
        addPart(frame.sink, frame.text);
        frame.text = "";
        frame.depth = 1;
        prevWord = undefined;
        regexAllowed = true;
        mode = "code";
        i += 2;
      } else {
        frame.text += ch;
        i += 1;
      }
      continue;
    }
    if (mode === "regex") {
      if (ch === "\\") {
        i += source[i + 1] === undefined ? 1 : 2;
      } else if (ch === `
`) {
        mode = "code";
        regexAllowed = true;
        i += 1;
      } else if (ch === "[") {
        regexInClass = true;
        i += 1;
      } else if (ch === "]") {
        regexInClass = false;
        i += 1;
      } else if (ch === "/" && !regexInClass) {
        mode = "code";
        regexAllowed = false;
        i += 1;
        while (i < source.length && isIdentChar(source[i] ?? ""))
          i += 1;
      } else {
        i += 1;
      }
      continue;
    }
    if (ch === " " || ch === "\t" || ch === `
` || ch === "\r") {
      i += 1;
      continue;
    }
    if (ch === "/" && source[i + 1] === "/") {
      mode = "line";
      i += 2;
      continue;
    }
    if (ch === "/" && source[i + 1] === "*") {
      mode = "block";
      i += 2;
      continue;
    }
    if (ch === "/" && regexAllowed) {
      breakChain(currentSink());
      prevWord = undefined;
      regexInClass = false;
      mode = "regex";
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"') {
      stringQuote = ch;
      stringSink = currentSink();
      stringText = "";
      prevWord = undefined;
      regexAllowed = false;
      mode = "string";
      i += 1;
      continue;
    }
    if (ch === "`") {
      const tag = prevWord;
      const sink = tag !== undefined && EXEC_PRIMITIVES.has(tag) ? openSink() : currentSink();
      sinks.push(sink);
      templates.push({ sink, depth: 0, text: "" });
      prevWord = undefined;
      regexAllowed = false;
      mode = "template";
      i += 1;
      continue;
    }
    if (ch === "(") {
      const callee = prevWord;
      const sink = callee !== undefined && EXEC_PRIMITIVES.has(callee) ? openSink() : currentSink();
      sinks.push(sink);
      breakChain(sink);
      prevWord = undefined;
      regexAllowed = true;
      i += 1;
      continue;
    }
    if (ch === ")") {
      sinks.pop();
      breakChain(currentSink());
      prevWord = undefined;
      regexAllowed = false;
      i += 1;
      continue;
    }
    if (ch === "]") {
      breakChain(currentSink());
      prevWord = undefined;
      regexAllowed = false;
      i += 1;
      continue;
    }
    if (ch === "{") {
      const frame = templates.at(-1);
      if (frame !== undefined && frame.depth > 0)
        frame.depth += 1;
      breakChain(currentSink());
      prevWord = undefined;
      regexAllowed = true;
      i += 1;
      continue;
    }
    if (ch === "}") {
      const frame = templates.at(-1);
      if (frame !== undefined && frame.depth > 0) {
        frame.depth -= 1;
        if (frame.depth === 0)
          mode = "template";
      }
      breakChain(currentSink());
      prevWord = undefined;
      regexAllowed = false;
      i += 1;
      continue;
    }
    if ((ch === "+" || ch === "-") && source[i + 1] === ch) {
      breakChain(currentSink());
      prevWord = undefined;
      regexAllowed = false;
      i += 2;
      continue;
    }
    if (ch === "+") {
      const sink = currentSink();
      if (sink !== undefined) {
        sink.glue = sink.afterPart;
        sink.afterPart = false;
      }
      prevWord = undefined;
      regexAllowed = true;
      i += 1;
      continue;
    }
    if (isIdentChar(ch)) {
      const start = i;
      while (i < source.length && isIdentChar(source[i] ?? ""))
        i += 1;
      breakChain(currentSink());
      prevWord = source.slice(start, i);
      regexAllowed = REGEX_PREFIX_WORDS.has(prevWord);
      continue;
    }
    breakChain(currentSink());
    prevWord = undefined;
    regexAllowed = true;
    i += 1;
  }
  if (mode === "string")
    addPart(stringSink, stringText);
  const tail = templates.at(-1);
  if (tail !== undefined)
    addPart(tail.sink, tail.text);
  return results.map((sink) => sink.text.trim());
}
var EXEC_PRIMITIVES = new Set([
  "exec",
  "execFile",
  "execSync",
  "execFileSync",
  "spawn",
  "spawnSync",
  "system",
  "eval",
  "Function",
  "sh",
  "$"
]);
var REGEX_PREFIX_WORDS = new Set([
  "await",
  "case",
  "delete",
  "do",
  "else",
  "in",
  "instanceof",
  "new",
  "of",
  "return",
  "throw",
  "typeof",
  "void",
  "yield"
]);
function isIdentChar(ch) {
  return ch === "$" || ch === "_" || /[A-Za-z0-9]/.test(ch);
}

// packages/core/src/policy/shell-parse.ts
class ShellParseError extends Error {
}
var OPS = ["&&", "||", ";;", ";", "|&", "|", "&", "(", ")", `
`];

class Lexer {
  src;
  pos = 0;
  tokens = [];
  pendingHeredocs = [];
  constructor(src) {
    this.src = src;
  }
  peek(n = 0) {
    return this.src.charAt(this.pos + n);
  }
  readParenBody() {
    let depth = 1;
    const start = this.pos;
    let quote;
    while (this.pos < this.src.length) {
      const ch = this.src.charAt(this.pos);
      if (quote) {
        if (ch === "\\" && quote === '"')
          this.pos++;
        else if (ch === quote)
          quote = undefined;
      } else if (ch === "'" || ch === '"')
        quote = ch;
      else if (ch === "\\")
        this.pos++;
      else if (ch === "(")
        depth++;
      else if (ch === ")") {
        depth--;
        if (depth === 0) {
          const body = this.src.slice(start, this.pos);
          this.pos++;
          return body;
        }
      }
      this.pos++;
    }
    throw new ShellParseError("unterminated $( \u2026 )");
  }
  readBacktick() {
    let out = "";
    while (this.pos < this.src.length) {
      const ch = this.src.charAt(this.pos++);
      if (ch === "\\" && this.pos < this.src.length)
        out += this.src.charAt(this.pos++);
      else if (ch === "`")
        return out;
      else
        out += ch;
    }
    throw new ShellParseError("unterminated backtick");
  }
  readWord() {
    let value = "";
    const subs = [];
    const sub = (body) => subs.push(parseScript(body));
    while (this.pos < this.src.length) {
      const ch = this.peek();
      if (/\s/.test(ch) || OPS.some((op) => this.src.startsWith(op, this.pos)) || this.isRedirStart())
        break;
      this.pos++;
      if (ch === "\\") {
        const next = this.src.charAt(this.pos++);
        if (next !== `
`)
          value += next;
      } else if (ch === "'") {
        const end = this.src.indexOf("'", this.pos);
        if (end === -1)
          throw new ShellParseError("unterminated single quote");
        value += this.src.slice(this.pos, end);
        this.pos = end + 1;
      } else if (ch === "$" && this.peek() === "'") {
        this.pos++;
        value += this.readAnsiC();
      } else if (ch === '"') {
        value += this.readDouble(sub);
      } else if (ch === "$" && this.peek() === "(" && this.peek(1) !== "(") {
        this.pos++;
        const body = this.readParenBody();
        sub(body);
        value += `$(${body})`;
      } else if ((ch === "<" || ch === ">") && this.peek() === "(") {
        this.pos++;
        const body = this.readParenBody();
        sub(body);
        value += `${ch}(${body})`;
      } else if (ch === "`") {
        const body = this.readBacktick();
        sub(body);
        value += `$(${body})`;
      } else {
        value += ch;
      }
    }
    return { t: "word", value, subs };
  }
  readAnsiC() {
    let out = "";
    const map = {
      n: `
`,
      t: "\t",
      r: "\r",
      "\\": "\\",
      "'": "'",
      '"': '"',
      a: "\x07",
      e: "\x1B"
    };
    while (this.pos < this.src.length) {
      const ch = this.src.charAt(this.pos++);
      if (ch === "'")
        return out;
      if (ch !== "\\") {
        out += ch;
        continue;
      }
      const esc = this.src.charAt(this.pos++);
      if (esc === "x") {
        const hex = this.src.slice(this.pos).match(/^[0-9a-fA-F]{1,2}/)?.[0] ?? "";
        this.pos += hex.length;
        out += String.fromCharCode(Number.parseInt(hex || "0", 16));
      } else if (/[0-7]/.test(esc)) {
        const oct = esc + (this.src.slice(this.pos).match(/^[0-7]{0,2}/)?.[0] ?? "");
        this.pos += oct.length - 1;
        out += String.fromCharCode(Number.parseInt(oct, 8));
      } else {
        out += map[esc] ?? esc;
      }
    }
    throw new ShellParseError("unterminated $'\u2026'");
  }
  readDouble(sub) {
    let out = "";
    while (this.pos < this.src.length) {
      const ch = this.src.charAt(this.pos++);
      if (ch === '"')
        return out;
      if (ch === "\\") {
        const next = this.src.charAt(this.pos++);
        out += '$`"\\\n'.includes(next) ? next === `
` ? "" : next : `\\${next}`;
      } else if (ch === "$" && this.peek() === "(" && this.peek(1) !== "(") {
        this.pos++;
        const body = this.readParenBody();
        sub(body);
        out += `$(${body})`;
      } else if (ch === "`") {
        const body = this.readBacktick();
        sub(body);
        out += `$(${body})`;
      } else {
        out += ch;
      }
    }
    throw new ShellParseError("unterminated double quote");
  }
  isRedirStart() {
    const rest = this.src.slice(this.pos);
    if (/^\d*(<<<|<<-|<<|>>|>&|<&|<>|>\||>|<)/.test(rest) && !/^\d*[<>]\(/.test(rest)) {
      return /^\d+[<>]/.test(rest) ? true : /^[<>]/.test(rest);
    }
    return /^&>/.test(rest);
  }
  readHeredocs() {
    for (const doc of this.pendingHeredocs.splice(0)) {
      const lines = [];
      for (;; ) {
        if (this.pos >= this.src.length)
          throw new ShellParseError(`here-document ${doc.delim} not terminated`);
        const nl = this.src.indexOf(`
`, this.pos);
        const line = this.src.slice(this.pos, nl === -1 ? undefined : nl);
        this.pos = nl === -1 ? this.src.length : nl + 1;
        const check = doc.strip ? line.replace(/^\t+/, "") : line;
        if (check === doc.delim)
          break;
        lines.push(check);
      }
      doc.set(lines.join(`
`));
    }
  }
  lex() {
    while (this.pos < this.src.length) {
      const ch = this.peek();
      if (ch === `
`) {
        this.pos++;
        this.tokens.push({ t: "op", value: `
` });
        this.readHeredocs();
        continue;
      }
      if (/\s/.test(ch)) {
        this.pos++;
        continue;
      }
      if (ch === "#" && (this.tokens.length === 0 || this.src.charAt(this.pos - 1).match(/\s|;/))) {
        const nl = this.src.indexOf(`
`, this.pos);
        this.pos = nl === -1 ? this.src.length : nl;
        continue;
      }
      if (this.isRedirStart()) {
        const m = this.src.slice(this.pos).match(/^(\d*)(<<<|<<-|<<|&>>|&>|>>|>&|<&|<>|>\||>|<)/);
        if (!m)
          throw new ShellParseError("bad redirection");
        this.pos += m[0].length;
        this.tokens.push({ t: "redir", op: m[2] ?? "", ...m[1] ? { fd: m[1] } : {} });
        continue;
      }
      const op = OPS.find((o) => this.src.startsWith(o, this.pos));
      if (op) {
        this.pos += op.length;
        this.tokens.push({ t: "op", value: op });
        continue;
      }
      const word = this.readWord();
      const prev = this.tokens.at(-1);
      if (prev?.t === "redir" && (prev.op === "<<" || prev.op === "<<-")) {
        this.pendingHeredocs.push({
          delim: word.value,
          strip: prev.op === "<<-",
          set: (body) => {
            prev.body = body;
          }
        });
      }
      this.tokens.push(word);
    }
    if (this.pendingHeredocs.length > 0)
      this.readHeredocs();
    return this.tokens;
  }
}
var SKIP_WORDS = new Set([
  "if",
  "while",
  "until",
  "then",
  "else",
  "elif",
  "do",
  "done",
  "fi",
  "esac",
  "{",
  "}",
  "!",
  "in"
]);
var HEADER_WORDS = new Set(["for", "select", "case"]);

class Parser {
  tokens;
  i = 0;
  constructor(tokens) {
    this.tokens = tokens;
  }
  peek() {
    return this.tokens[this.i];
  }
  script(stopAtParen) {
    const pipelines = [];
    for (;; ) {
      const tok = this.peek();
      if (tok === undefined)
        break;
      if (tok.t === "op" && tok.value === ")") {
        if (stopAtParen)
          break;
        throw new ShellParseError("unexpected )");
      }
      if (tok.t === "op" && [";", `
`, "&", "&&", "||", ";;"].includes(tok.value)) {
        this.i++;
        continue;
      }
      pipelines.push(this.pipeline());
    }
    return { pipelines };
  }
  pipeline() {
    const commands = [this.command()];
    for (;; ) {
      const tok = this.peek();
      if (tok?.t === "op" && (tok.value === "|" || tok.value === "|&")) {
        this.i++;
        commands.push(this.command());
      } else {
        return { commands };
      }
    }
  }
  redirect(tok, redirects) {
    const target = this.tokens[this.i++];
    if (target?.t !== "word")
      throw new ShellParseError(`missing target for ${tok.op}`);
    const body = tok.op === "<<<" ? target.value : tok.body;
    redirects.push({ op: tok.op, target: target.value, ...body === undefined ? {} : { body } });
  }
  command() {
    const first = this.peek();
    if (first?.t === "op" && first.value === "(") {
      this.i++;
      const script = this.script(true);
      const close = this.tokens[this.i++];
      if (close?.t !== "op" || close.value !== ")")
        throw new ShellParseError("unterminated (");
      const redirects = [];
      while (this.peek()?.t === "redir") {
        const r = this.tokens[this.i++];
        this.redirect(r, redirects);
      }
      return { kind: "subshell", script, redirects };
    }
    const assigns = [];
    const words = [];
    const redirects = [];
    const substitutions = [];
    for (;; ) {
      const tok = this.peek();
      if (tok === undefined || tok.t === "op") {
        if (tok?.t === "op" && tok.value === "(" && words.length === 1 && this.tokens[this.i + 1]?.t === "op") {
          this.i += 2;
          words.length = 0;
          continue;
        }
        break;
      }
      this.i++;
      if (tok.t === "redir") {
        this.redirect(tok, redirects);
        continue;
      }
      substitutions.push(...tok.subs);
      if (words.length === 0 && tok.value === "function") {
        if (this.peek()?.t === "word")
          this.i++;
        continue;
      }
      if (words.length === 0 && tok.value === "coproc") {
        const next = this.tokens[this.i];
        const after = this.tokens[this.i + 1];
        if (next?.t === "word" && after?.t === "word" && after.value === "{")
          this.i++;
        continue;
      }
      if (words.length === 0 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tok.value))
        assigns.push(tok.value);
      else if (words.length === 0 && SKIP_WORDS.has(tok.value))
        continue;
      else
        words.push(tok.value);
    }
    if (words.length > 0 && HEADER_WORDS.has(words[0] ?? "")) {
      return { kind: "simple", assigns, words: [], redirects, substitutions };
    }
    return { kind: "simple", assigns, words, redirects, substitutions };
  }
}
function parseScript(src) {
  return new Parser(new Lexer(src).lex()).script(false);
}

// packages/core/src/policy/shell.ts
class Blocked extends Error {
}
function block(reason) {
  throw new Blocked(reason);
}
var SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish", "ash"]);
var XARGS_SAFE = new Set([
  "grep",
  "egrep",
  "fgrep",
  "rg",
  "cat",
  "head",
  "tail",
  "wc",
  "ls",
  "stat",
  "file",
  "echo",
  "printf",
  "basename",
  "dirname",
  "realpath",
  "readlink",
  "sort",
  "uniq",
  "md5sum",
  "sha1sum",
  "sha256sum",
  "shasum",
  "du",
  "test",
  "[",
  "true"
]);
var COMMAND_RUNNERS = new Set([
  "parallel",
  "xjobs",
  "osascript",
  "at",
  "batch",
  "crontab",
  "launchctl",
  "systemd-run",
  "expect",
  "tmux",
  "screen",
  "ed",
  "ex"
]);
var EDITORS = new Set(["vim", "vi", "nvim", "view", "gvim", "emacs"]);
var AWKS = new Set(["awk", "gawk", "mawk", "nawk"]);
var INTERPRETERS = {
  python: ["-c"],
  python3: ["-c"],
  node: ["-e", "--eval", "-p", "--print"],
  bun: ["-e", "--eval", "-p", "--print"],
  deno: ["eval"],
  perl: ["-e", "-E"],
  ruby: ["-e"],
  php: ["-r"]
};
var DOWNLOADERS = new Set(["curl", "wget", "fetch", "http", "https", "aria2c"]);
var PRIVILEGE = new Set(["sudo", "doas", "su", "pkexec", "runas"]);
var ENV_DUMPS = new Set(["printenv"]);
var PROTECTED_ENV = /^(AI_FACTORY_|LOOMWRIGHT_|GIT_CONFIG_|GIT_DIR$|GIT_WORK_TREE$|GIT_INDEX_FILE$)/;
var DANGEROUS_ENV = /^(GIT_|AI_FACTORY_|LOOMWRIGHT_|OPENCODE_|SSH_|LD_|DYLD_)|^(PAGER|MANPAGER|EDITOR|VISUAL|BASH_ENV|ENV|HOME|ZDOTDIR|XDG_CONFIG_HOME|XDG_DATA_HOME|PATH|PROMPT_COMMAND|SHELLOPTS|BASHOPTS|IFS|CDPATH|PS4)$/;
function checkSetEnv(name) {
  if (PROTECTED_ENV.test(name))
    block(`overrides the factory's environment (${name})`);
  if (DANGEROUS_ENV.test(name))
    block(`setting ${name} is not allowed (it changes what tools run)`);
}
var SAFE_WRITE_TARGETS = /^\/dev\/(null|stdout|stderr|tty|fd\/\d+)$/;
var SYSTEM_READ_ROOTS = ["/Applications", "/Library", "/System", "/usr", "/opt"];
var isSystemReadRoot = (abs) => SYSTEM_READ_ROOTS.some((root) => abs === root || abs.startsWith(`${root}/`));
var BREW_READ_ONLY_FLAGS = new Set([
  "--prefix",
  "--cellar",
  "--repository",
  "--cache",
  "--env",
  "--version",
  "--help"
]);
var BUN_BUILTINS = new Set([
  "test",
  "build",
  "install",
  "i",
  "add",
  "a",
  "remove",
  "rm",
  "update",
  "link",
  "unlink",
  "pm",
  "x",
  "create",
  "c",
  "init",
  "run",
  "repl",
  "upgrade",
  "publish",
  "outdated",
  "audit",
  "why",
  "whoami",
  "patch",
  "patch-commit",
  "help"
]);
var BREW_READ_ONLY_SUBCOMMANDS = new Set([
  "info",
  "list",
  "ls",
  "search",
  "deps",
  "uses",
  "leaves",
  "outdated",
  "config",
  "commands",
  "desc",
  "cat",
  "log",
  "tap-info"
]);
var BREW_GLOBAL_FLAGS = new Set(["-v", "--verbose", "-d", "--debug", "-q", "--quiet"]);
function isJsLike(path) {
  return /\.[cm]?[jt]sx?$/.test(path);
}
function scanText(text) {
  for (const t of [text, text.replace(/(['"`])\s*\+\s*\1/g, "")]) {
    if (/\bgit\b[\s"',[\]()]+push\b/.test(t))
      return "embedded code runs `git push`";
    if (/\b(curl|wget)\b[^\n|]*\|\s*(ba|z|da)?sh\b/.test(t))
      return "embedded code pipes a download into a shell";
  }
  return;
}
function scanInline(code) {
  const found = scanText(code);
  if (found !== undefined)
    return found;
  const secret = mentionedSecret(code);
  return secret === undefined ? undefined : `embedded code reads secret file \`${secret}\``;
}
function home(state) {
  return state.ctx.env?.HOME;
}
function resolvePath(state, word) {
  let w = word;
  if (w === "~" || w.startsWith("~/")) {
    const h = home(state);
    if (h === undefined)
      return;
    w = h + w.slice(1);
  }
  w = w.replace(/\$\{?(HOME|TMPDIR|PWD)\}?/g, (m, name) => {
    if (name === "PWD")
      return state.cwd ?? m;
    return state.ctx.env?.[name] ?? m;
  });
  if (w.includes("$"))
    return;
  if (isAbsolute8(w))
    return normalize2(w);
  return state.cwd === undefined ? undefined : normalize2(resolve8(state.cwd, w));
}
var real = (state, abs) => state.ctx.realpath?.(abs) ?? abs;
var within = (abs, dir) => {
  const rel = relative7(dir, abs);
  return rel === "" || !rel.startsWith("..") && !isAbsolute8(rel);
};
function tempDirs(state) {
  return ["/tmp", "/private/tmp", state.ctx.env?.TMPDIR].filter((d) => !!d).flatMap((d) => [normalize2(d), real(state, normalize2(d))]);
}
function locate(state, abs) {
  const target = real(state, abs);
  const root = real(state, state.ctx.root);
  if (within(target, root))
    return { real: target, rel: relative7(root, target), temp: false };
  const ws = state.ctx.workspace;
  if (ws !== undefined && within(target, real(state, ws)))
    return { real: target, temp: false };
  return { real: target, temp: tempDirs(state).some((t) => within(target, t)) };
}
function checkWrite(state, word, what) {
  if (SAFE_WRITE_TARGETS.test(word))
    return;
  const abs = resolvePath(state, word);
  if (abs === undefined)
    block(`${what} \`${word}\` depends on an unknown variable or directory`);
  const where = locate(state, abs);
  if (where.rel === undefined) {
    if (!where.temp)
      block(`${what} \`${word}\` is outside the session directory`);
  } else {
    if (where.rel === "")
      block(`${what} the session directory itself`);
    if (isProtectedPath(where.rel))
      block(`${what} protected path \`${where.rel}\``);
    if (isSecretPath(where.rel))
      block(`${what} secret file \`${where.rel}\``);
  }
  state.written.add(abs);
  state.written.add(where.real);
}
function changeDir2(state, word) {
  if (word === "-") {
    state.cwd = undefined;
    return;
  }
  const abs = resolvePath(state, word ?? "~");
  if (abs === undefined) {
    state.cwd = undefined;
    return;
  }
  const where = locate(state, abs);
  if (where.rel === undefined && !where.temp)
    block(`cd \`${word ?? "~"}\` leaves the session directory`);
  state.cwd = abs;
}
function optionValues(args, short, long) {
  const out = [];
  for (let i = 0;i < args.length; i++) {
    const a = args[i] ?? "";
    if (a === "--")
      break;
    const eq = long.find((l) => a.startsWith(`${l}=`));
    if (eq !== undefined)
      out.push(a.slice(eq.length + 1));
    else if (long.includes(a))
      out.push(args[++i] ?? "");
    else if (/^-[A-Za-z]/.test(a) && !a.startsWith("--")) {
      const j = a.indexOf(short, 1);
      if (short !== "" && j !== -1) {
        const attached = a.slice(j + 1);
        out.push(attached !== "" ? attached : args[++i] ?? "");
      }
    }
  }
  return out;
}
function checkSecretArgs(state, words) {
  for (const w of words) {
    const value = w.startsWith("-") ? w.includes("=") ? w.slice(w.indexOf("=") + 1) : "" : w;
    if (value === "")
      continue;
    if (isSecretPath(value))
      block(`touches secret file \`${value}\``);
    const object = value.match(/^[^\s:/]*:([^/].*)$/)?.[1];
    if (object !== undefined && isSecretPath(object))
      block(`reads secret file \`${object}\` from git`);
    if (/[*?[]/.test(value)) {
      const abs = resolvePath(state, value);
      const hit = abs === undefined ? undefined : globMatchesSecret(abs, state.ctx.readdir);
      if (hit !== undefined)
        block(`the pattern \`${value}\` matches secret file \`${hit}\``);
    }
  }
}
function checkRecursiveSearch(state, base, args) {
  const f = flags(args);
  const pos = positionals(args);
  let roots;
  if (base === "grep" || base === "egrep" || base === "fgrep") {
    const recursive = f.has("-r") || f.has("-R") || f.has("--recursive") || f.has("--dereference-recursive") || optionValues(args, "d", ["--directories"]).includes("recurse");
    if (!recursive)
      return;
    const explicit = f.has("-e") || f.has("-f") || f.has("--regexp") || f.has("--file");
    roots = explicit ? pos : pos.slice(1);
  } else {
    const unrestricted = args.filter((a) => /^-[A-Za-z]+$/.test(a)).reduce((n, a) => n + (a.match(/u/g)?.length ?? 0), 0);
    const hidden = f.has("--hidden") || f.has("-.") || f.has("--unrestricted") || unrestricted >= 2;
    if (!hidden)
      return;
    roots = pos.slice(1);
  }
  const readdir = state.ctx.readdir;
  if (readdir === undefined)
    return;
  for (const root of roots.length > 0 ? roots : ["."]) {
    const abs = resolvePath(state, root);
    if (abs === undefined)
      continue;
    if (isSystemReadRoot(abs))
      continue;
    const found = findSecretUnder(abs, readdir);
    if (found !== undefined)
      block(`searches \`${root}\`, which contains secret file \`${found}\`; search specific directories instead`);
  }
}
var PACKAGE_MANAGERS = new Set(["npm", "pnpm", "yarn", "bun", "bunx", "npx", "pnpx"]);
var NPM_VALUE_FLAGS = new Set([
  "--_auth",
  "--access",
  "--allow-directory",
  "--allow-file",
  "--allow-git",
  "--allow-remote",
  "--allow-scripts",
  "--also",
  "--audit-level",
  "--auth-type",
  "--before",
  "--ca",
  "--cache",
  "--cache-max",
  "--cache-min",
  "--cafile",
  "--call",
  "--cert",
  "--cidr",
  "--cpu",
  "--depth",
  "--diff",
  "--diff-dst-prefix",
  "--diff-src-prefix",
  "--diff-unified",
  "--editor",
  "--enjoy-by",
  "--expect-result-count",
  "--expires",
  "--fetch-retries",
  "--fetch-retry-factor",
  "--fetch-retry-maxtimeout",
  "--fetch-retry-mintimeout",
  "--fetch-timeout",
  "--git",
  "--globalconfig",
  "--heading",
  "--https-proxy",
  "--include",
  "--init-author-email",
  "--init-author-name",
  "--init-author-url",
  "--init-license",
  "--init-module",
  "--init-type",
  "--init-version",
  "--init.author.email",
  "--init.author.name",
  "--init.author.url",
  "--init.license",
  "--init.module",
  "--init.version",
  "--install-strategy",
  "--key",
  "--libc",
  "--local-address",
  "--location",
  "--lockfile-version",
  "--loglevel",
  "--logs-dir",
  "--logs-max",
  "--maxsockets",
  "--message",
  "--min-release-age",
  "--name",
  "--node-gyp",
  "--node-options",
  "--noproxy",
  "--omit",
  "--only",
  "--orgs",
  "--orgs-permission",
  "--os",
  "--otp",
  "--pack-destination",
  "--package",
  "--packages",
  "--packages-and-scopes-permission",
  "--password",
  "--prefix",
  "--preid",
  "--provenance-file",
  "--proxy",
  "--reg",
  "--registry",
  "--replace-registry-host",
  "--save-prefix",
  "--sbom-format",
  "--sbom-type",
  "--scope",
  "--scopes",
  "--script-shell",
  "--searchexclude",
  "--searchlimit",
  "--searchopts",
  "--searchstaleness",
  "--shell",
  "--tag",
  "--tag-version-prefix",
  "--token-description",
  "--umask",
  "--user-agent",
  "--userconfig",
  "--viewer",
  "--which",
  "--workspace"
]);
var NPM_COLOR_VALUES = new Set(["always", "true", "false"]);
var NPM_SHORT_VALUE_FLAGS = new Set(["c", "C", "L", "m", "w"]);
var NPX_SHORT_VALUE_FLAGS = new Set([...NPM_SHORT_VALUE_FLAGS, "n", "p"]);
var BUN_GLOBAL_SUBCOMMANDS = new Set([
  "install",
  "i",
  "add",
  "a",
  "remove",
  "rm",
  "update",
  "link",
  "unlink"
]);
var BUN_GLOBAL_VALUE_FLAGS = new Set([
  "-c",
  "--config",
  "--cwd",
  "--env-file",
  "--filter",
  "--preload"
]);
function bunSubcommand(args) {
  for (let i = 0;i < args.length; i++) {
    const a = args[i] ?? "";
    if (a === "--") {
      const next = args[i + 1];
      return next === undefined ? undefined : { index: i + 1, word: next };
    }
    if (!a.startsWith("-") || a === "-")
      return { index: i, word: a };
    if (!a.includes("=") && BUN_GLOBAL_VALUE_FLAGS.has(a))
      i++;
  }
  return;
}
function bunRunScript(args, start) {
  for (let i = start;i < args.length; i++) {
    const a = args[i] ?? "";
    if (a === "--")
      return args[i + 1];
    if (!a.startsWith("-") || a === "-")
      return a;
    if (!a.includes("=") && BUN_GLOBAL_VALUE_FLAGS.has(a))
      i++;
  }
  return;
}
function npmSubcommands(args) {
  const found = new Map;
  const seen = new Set;
  const pending = [0];
  while (pending.length > 0) {
    const i = pending.pop();
    if (i === undefined || seen.has(i))
      continue;
    seen.add(i);
    if (i >= args.length)
      continue;
    const a = args[i] ?? "";
    if (a === "--") {
      const next = args[i + 1];
      if (next !== undefined)
        found.set(i + 1, { index: i + 1, word: next });
      continue;
    }
    if (!a.startsWith("-") || a === "-") {
      found.set(i, { index: i, word: a });
      continue;
    }
    if (a.startsWith("--")) {
      const next = args[i + 1] ?? "";
      if (a === "--color" && NPM_COLOR_VALUES.has(next))
        pending.push(i + 2);
      else if (a.includes("="))
        pending.push(i + 1);
      else if (NPM_VALUE_FLAGS.has(a) || a.startsWith("--fetch-"))
        pending.push(i + 2);
      else
        pending.push(i + 1, i + 2);
      continue;
    }
    let next;
    const letters = a.slice(1);
    for (let j = 0;j < letters.length; j++) {
      const ch = letters[j] ?? "";
      if (NPM_SHORT_VALUE_FLAGS.has(ch)) {
        next = letters.slice(j + 1) === "" ? i + 2 : i + 1;
        break;
      }
    }
    pending.push(next ?? i + 1);
  }
  return [...found.values()].sort((a, b) => a.index - b.index);
}
var NPX_RUNNER_FLAGS = {
  long: NPM_VALUE_FLAGS,
  short: NPX_SHORT_VALUE_FLAGS
};
var NPM_EXEC_RUNNER_FLAGS = {
  long: NPM_VALUE_FLAGS,
  short: NPM_SHORT_VALUE_FLAGS
};
function scanRunnerArgs(args, flags) {
  const starts = new Set;
  const calls = [];
  const seen = new Set;
  const pending = [0];
  while (pending.length > 0) {
    const i = pending.pop();
    if (i === undefined || seen.has(i))
      continue;
    seen.add(i);
    if (i >= args.length) {
      starts.add(i);
      continue;
    }
    const a = args[i] ?? "";
    if (a === "--") {
      starts.add(i + 1);
      continue;
    }
    if (!a.startsWith("-") || a === "-") {
      starts.add(i);
      continue;
    }
    if (a.startsWith("--")) {
      if (a === "--call") {
        calls.push(args[i + 1] ?? "");
        continue;
      }
      if (a.startsWith("--call=")) {
        calls.push(a.slice("--call=".length));
        continue;
      }
      const next = args[i + 1] ?? "";
      if (a === "--color" && NPM_COLOR_VALUES.has(next))
        pending.push(i + 2);
      else if (a.includes("="))
        pending.push(i + 1);
      else if (flags.long.has(a) || a.startsWith("--fetch-"))
        pending.push(i + 2);
      else
        pending.push(i + 1, i + 2);
      continue;
    }
    const letters = a.slice(1);
    let next;
    let called = false;
    for (let j = 0;j < letters.length; j++) {
      const ch = letters[j] ?? "";
      if (ch === "c") {
        const attached = letters.slice(j + 1).replace(/^=/, "");
        calls.push(attached !== "" ? attached : args[i + 1] ?? "");
        called = true;
        break;
      }
      if (flags.short.has(ch)) {
        next = letters.slice(j + 1) === "" ? i + 2 : i + 1;
        break;
      }
    }
    if (!called)
      pending.push(next ?? i + 1);
  }
  return { starts: [...starts].sort((a, b) => a - b), calls };
}
function checkPackageRunner(state, args, outer, flags) {
  const { starts, calls } = scanRunnerArgs(args, flags);
  for (const text of calls)
    checkScriptText(state, text, outer);
  for (const start of starts) {
    const wrapped = args.slice(start);
    if (wrapped.length === 0)
      continue;
    if (++state.depth > 25)
      block("command nests too deeply to inspect");
    try {
      scoped(state, () => checkSimple(state, {
        kind: "simple",
        assigns: [],
        words: wrapped,
        redirects: [...outer.redirects],
        substitutions: []
      }, outer.stdin));
    } finally {
      state.depth--;
    }
  }
}
function checkPackageManager(state, tool, args, outer) {
  if (tool === "bunx") {
    checkPackageManager(state, "bun", ["x", ...args], outer);
    return;
  }
  if (tool === "npx" || tool === "pnpx") {
    checkPackageRunner(state, args, outer, NPX_RUNNER_FLAGS);
    return;
  }
  if (tool === "npm") {
    const runners = npmSubcommands(args).filter((c) => c.word === "exec" || c.word === "x");
    for (const cmd of runners) {
      for (const text of scanRunnerArgs(args.slice(0, cmd.index), NPM_EXEC_RUNNER_FLAGS).calls)
        checkScriptText(state, text, outer);
      checkPackageRunner(state, args.slice(cmd.index + 1), outer, NPM_EXEC_RUNNER_FLAGS);
    }
    if (runners.length > 0)
      return;
  }
  const cmd = tool === "bun" ? bunSubcommand(args) : undefined;
  const sub = cmd?.word;
  const known = tool !== "bun" || sub !== undefined && BUN_BUILTINS.has(sub);
  const installSide = tool !== "bun" || sub !== undefined && BUN_GLOBAL_SUBCOMMANDS.has(sub);
  const globalWord = tool === "bun" ? sub === "global" || sub === "link" : args[0] === "global" || args[0] === "link";
  if ((installSide || !known) && args.some((a) => a === "-g" || a === "--global" || a === "--location=global") || globalWord)
    block(`${tool} global installs change the machine, not the worktree`);
  if (cmd?.word === "x") {
    let i = cmd.index + 1;
    while (i < args.length && (args[i] ?? "").startsWith("-")) {
      i += args[i] === "-p" || args[i] === "--package" ? 2 : 1;
    }
    const wrapped = args.slice(i);
    if (wrapped.length === 0)
      return;
    if (++state.depth > 25)
      block("command nests too deeply to inspect");
    try {
      scoped(state, () => checkSimple(state, {
        kind: "simple",
        assigns: [],
        words: wrapped,
        redirects: [...outer.redirects],
        substitutions: []
      }, outer.stdin));
    } finally {
      state.depth--;
    }
    return;
  }
  const publishArgs = tool === "bun" && known && sub !== undefined ? [sub] : args;
  if (publishArgs.some((a) => a === "publish" || a === "login" || a === "adduser" || a === "unpublish" || a === "deprecate"))
    block(`${tool} publishing is not allowed`);
}
var BUN_INSTALL_SUBCOMMANDS = new Set(["install", "i", "add", "a", "remove", "rm", "update"]);
function expandScripts(state, dir, scripts, keys) {
  for (const key of keys) {
    const body = scripts[key];
    if (typeof body !== "string")
      continue;
    const expansion = `${dir}\x00${key}`;
    if (state.expanding.has(expansion))
      block(`script \`${key}\` expands into itself`);
    state.expanding.add(expansion);
    try {
      scoped(state, () => checkScript(state, body));
    } finally {
      state.expanding.delete(expansion);
    }
  }
}
function checkPackageScript(state, tool, args) {
  const pos = positionals(args);
  const cmd = tool === "bun" ? bunSubcommand(args) : undefined;
  const sub = cmd === undefined ? pos[0] : cmd.word;
  if (sub === undefined || state.cwd === undefined)
    return;
  const dir = state.cwd;
  const text = state.ctx.readFile?.(join11(dir, "package.json"));
  let scripts = {};
  try {
    scripts = (text === undefined ? {} : JSON.parse(text).scripts) ?? {};
  } catch {
    return;
  }
  if (tool === "bun" && sub !== "run" && BUN_BUILTINS.has(sub)) {
    if (BUN_INSTALL_SUBCOMMANDS.has(sub))
      expandScripts(state, dir, scripts, ["preinstall", "postinstall"]);
    return;
  }
  const NPM_RUN = new Set(["run", "run-script", "rum", "urn"]);
  const NPM_LIFECYCLE = {
    test: "test",
    t: "test",
    tst: "test",
    start: "start",
    stop: "stop",
    restart: "restart"
  };
  let name;
  if (tool === "npm")
    name = NPM_RUN.has(sub) ? pos[1] : NPM_LIFECYCLE[sub];
  else if (sub === "run")
    name = cmd === undefined ? pos[1] : bunRunScript(args, cmd.index + 1);
  else if (sub in scripts)
    name = sub;
  else if (tool === "bun" && isJsLike(sub)) {
    checkScriptFile(state, sub, "other");
    return;
  }
  if (name === undefined)
    return;
  if (tool === "bun" && !(name in scripts) && isJsLike(name)) {
    checkScriptFile(state, name, "other");
    return;
  }
  expandScripts(state, dir, scripts, [`pre${name}`, name, `post${name}`]);
}
function parseMakefile(text) {
  const vars = new Map;
  const rules = new Map;
  let first;
  let current = [];
  for (const line of text.replace(/\\\n/g, " ").split(`
`)) {
    if (line.startsWith("\t")) {
      for (const r of current)
        r.recipe.push(line.slice(1));
      continue;
    }
    if (/^\s*(#|$)/.test(line))
      continue;
    const assign = line.match(/^(?:export\s+|override\s+)?([A-Za-z_][\w.-]*)\s*(?:\?|:|::|\+|!)?=\s*(.*)$/);
    if (assign?.[1] !== undefined) {
      vars.set(assign[1], (assign[2] ?? "").trim());
      current = [];
      continue;
    }
    const rule = line.match(/^([^:#=\t][^:#=]*?)\s*::?(?!=)\s*([^;#]*)(?:;(.*))?$/);
    if (rule?.[1] === undefined) {
      current = [];
      continue;
    }
    const prereqs = (rule[2] ?? "").replace("|", " ").split(/\s+/).filter(Boolean);
    current = rule[1].split(/\s+/).filter(Boolean).map((t) => {
      const r = rules.get(t) ?? { prereqs: [], recipe: [] };
      r.prereqs.push(...prereqs);
      if (rule[3] !== undefined)
        r.recipe.push(rule[3]);
      rules.set(t, r);
      if (first === undefined && !t.startsWith(".") && !t.includes("%"))
        first = t;
      return r;
    });
  }
  return first === undefined ? { vars, rules } : { vars, rules, first };
}
var DOLLAR = "\uE000";
function checkMake(state, args) {
  const dir = optionValues(args, "C", ["--directory"]).at(-1);
  const file = optionValues(args, "f", ["--file", "--makefile"]).at(-1);
  const targets = [];
  for (let i = 0;i < args.length; i++) {
    const a = args[i] ?? "";
    if (["-C", "-f", "-I", "-o", "-W", "--directory", "--file", "--makefile"].includes(a))
      i++;
    else if (!a.startsWith("-") && !a.includes("="))
      targets.push(a);
  }
  const base = dir === undefined ? state.cwd : resolvePath(state, dir);
  if (base === undefined)
    return;
  const names = file !== undefined ? [file] : ["GNUmakefile", "makefile", "Makefile"];
  const text = names.map((n) => state.ctx.readFile?.(resolve8(base, n))).find((t) => t !== undefined);
  if (text === undefined)
    return;
  const { vars, rules, first } = parseMakefile(text);
  const expand = (line) => {
    let out = line.replaceAll("$$", DOLLAR);
    for (let k = 0;k < 5; k++)
      out = out.replace(/\$[({]([A-Za-z_][\w.-]*)[)}]/g, (m, v) => vars.get(v) ?? m);
    return out;
  };
  const seen = new Set;
  const visit = (target) => {
    if (seen.has(target) || seen.size > 200)
      return;
    seen.add(target);
    const rule = rules.get(target);
    if (rule === undefined)
      return;
    for (const p of rule.prereqs)
      visit(p);
    for (const raw of rule.recipe) {
      const line = expand(raw.replace(/^[\s@+-]+/, ""));
      if (/\$[({]/.test(line)) {
        const found = scanText(line);
        if (found)
          block(`make ${target}: ${found}`);
      } else
        scoped(state, () => checkScript(state, line.replaceAll(DOLLAR, "$")));
    }
  };
  for (const t of targets.length > 0 ? targets : first === undefined ? [] : [first])
    visit(t);
}
function checkRedirects(state, redirects) {
  for (const r of redirects) {
    if (r.op === "<<" || r.op === "<<-" || r.op === "<<<")
      continue;
    if (r.op === ">&" || r.op === "<&") {
      if (/^\d+-?$|^-$/.test(r.target))
        continue;
    }
    if (isSecretPath(r.target))
      block(`redirects to or from secret file \`${r.target}\``);
    if (r.op !== "<")
      checkWrite(state, r.target, "writes");
  }
}
var flags = (words) => {
  const out = new Set;
  for (const w of words) {
    if (w === "--")
      break;
    if (w.startsWith("--"))
      out.add(w.split("=")[0] ?? w);
    else if (w.startsWith("-") && w.length > 1)
      for (const ch of w.slice(1))
        out.add(`-${ch}`);
  }
  return out;
};
var isInPlaceFlag = (a) => /^-[a-zA-Z]*i/.test(a) && !a.startsWith("--") && !/^-[IMx]/.test(a);
var positionals = (words) => {
  const out = [];
  let dashdash = false;
  for (const w of words) {
    if (!dashdash && w === "--")
      dashdash = true;
    else if (dashdash || !w.startsWith("-") || w === "-")
      out.push(w);
  }
  return out;
};
var GIT_READ_ONLY = new Set([
  "status",
  "diff",
  "log",
  "show",
  "blame",
  "grep",
  "ls-files",
  "ls-tree",
  "ls-remote",
  "rev-parse",
  "rev-list",
  "merge-base",
  "cat-file",
  "describe",
  "shortlog",
  "show-ref",
  "for-each-ref",
  "name-rev",
  "check-ignore",
  "check-attr",
  "var",
  "help",
  "version",
  "whatchanged",
  "range-diff",
  "count-objects",
  "verify-commit",
  "verify-tag",
  "cherry",
  "show-branch",
  "hash-object",
  "archive",
  "format-patch",
  "annotate",
  "patch-id",
  "fsck"
]);
var GIT_LOCAL_WRITES = new Set([
  "add",
  "rm",
  "mv",
  "restore",
  "stash",
  "apply",
  "fetch",
  "commit",
  "clean",
  "reset",
  "checkout"
]);
var SAFE_GIT_CONFIG_KEYS = /^(color\.[a-z.]+|core\.quotepath|advice\.[a-z]+|log\.(date|decorate|abbrevcommit|follow|showroot|mailmap)|format\.pretty|grep\.(linenumber|patterntype|extendedregexp|fullname)|status\.(short|branch|showuntrackedfiles|relativepaths)|diff\.(noprefix|mnemonicprefix|renames|algorithm|context|interhunkcontext|relative|statgraphwidth|colormoved|indentheuristic|suppressblankempty|ignoresubmodules))$/i;
function checkGitOptions(state, sub, rest, f) {
  const has = (...names) => names.some((n) => f.has(n) || rest.some((a) => a.startsWith(`${n}=`)));
  if (has("--upload-pack", "--receive-pack", "--exec") || sub === "ls-remote" && f.has("-u"))
    block(`git ${sub} with a program option (--upload-pack, --receive-pack, --exec) is not allowed`);
  if (sub === "archive" && has("--remote"))
    block("git archive --remote is not allowed");
  if (sub === "grep" && (has("--open-files-in-pager") || rest.some((a) => /^-[^-]*O/.test(a))))
    block("git grep -O runs a pager program");
  if (sub === "apply" && f.has("--unsafe-paths"))
    block("git apply --unsafe-paths writes outside the repo");
  rest.forEach((a, i) => {
    let target;
    if (a === "--output" || a === "--output-directory" || sub === "format-patch" && a === "-o" || sub === "archive" && a === "-o")
      target = rest[i + 1];
    else if (a.startsWith("--output=") || a.startsWith("--output-directory="))
      target = a.slice(a.indexOf("=") + 1);
    if (target !== undefined)
      checkWrite(state, target, `git ${sub} writes`);
  });
}
function checkGit(state, args) {
  let i = 0;
  while (i < args.length) {
    const a = args[i] ?? "";
    if (a === "-C") {
      const dir = args[i + 1] ?? "";
      const abs = resolvePath(state, dir);
      if (abs === undefined || !within(abs, state.ctx.root))
        block(`git -C \`${dir}\` points outside the session directory`);
      i += 2;
    } else if (a === "-c") {
      const kv = args[i + 1] ?? "";
      const key = kv.split("=")[0] ?? "";
      if (!SAFE_GIT_CONFIG_KEYS.test(key))
        block(`git -c ${key} is not allowed`);
      i += 2;
    } else if (/^--(git-dir|work-tree|namespace|exec-path|config-env|super-prefix)/.test(a)) {
      block(`git ${a.split("=")[0]} is not allowed`);
    } else if (a.startsWith("-")) {
      i += 1;
    } else {
      break;
    }
  }
  const sub = args[i];
  const rest = args.slice(i + 1);
  if (sub === undefined || sub === "--version" || sub === "--help")
    return;
  const f = flags(rest);
  const pos = positionals(rest);
  checkGitOptions(state, sub, rest, f);
  switch (sub) {
    case "push":
      return block("git push is not allowed: the factory never pushes");
    case "remote": {
      const action = pos[0];
      if (action === undefined || ["show", "get-url"].includes(action) || f.has("-v") && pos.length === 0)
        return;
      return block(`git remote ${action} changes remotes`);
    }
    case "config": {
      const writes = [
        "--unset",
        "--unset-all",
        "--remove-section",
        "--rename-section",
        "--add",
        "--replace-all",
        "--edit",
        "-e"
      ];
      if (writes.some((w) => f.has(w)) || ["set", "unset", "rename-section", "remove-section", "edit"].includes(pos[0] ?? ""))
        return block("git config writes are not allowed");
      const reads = [
        "--get",
        "--get-all",
        "--get-regexp",
        "--list",
        "-l",
        "--get-urlmatch",
        "--show-origin",
        "--show-scope"
      ];
      if (reads.some((r) => f.has(r)) || pos[0] === "get" || pos[0] === "list" || pos.length === 1)
        return;
      return block("git config writes are not allowed");
    }
    case "fetch": {
      const forcing = ["-f", "--force", "-u", "--update-head-ok", "--refmap"];
      if (forcing.some((x) => f.has(x)) || rest.some((a) => a.startsWith("--refmap")))
        return block("git fetch with refspec or force options rewrites branches");
      if (pos.length > 1)
        return block("git fetch with a refspec writes branches (fetch a remote by name)");
      const remote = pos[0];
      if (remote !== undefined && (remote === "." || /[:/+*]/.test(remote) || remote.startsWith(".")))
        return block("git fetch from a path or with a refspec is not allowed (fetch a remote by name)");
      return;
    }
    case "difftool":
      return block("git difftool runs external tools");
    case "reset":
      if (f.has("--hard") || f.has("--merge") || f.has("--keep") || f.has("--soft"))
        return block(`git reset ${[...f].join(" ")} rewrites the branch`);
      if (rest.includes("--") || pos.length === 0 || pos[0] === "HEAD" && pos.length > 1)
        return;
      return block("git reset to another commit rewrites the branch");
    case "clean":
      if (f.has("-f") || f.has("--force"))
        return block("git clean -f deletes untracked files");
      return;
    case "checkout": {
      if (f.has("-f") || f.has("--force") || f.has("-b") || f.has("-B") || f.has("--orphan") || f.has("--detach")) {
        return block("git checkout may only restore files");
      }
      if (rest.includes("--"))
        return;
      const exists = state.ctx.exists;
      if (pos.length > 0 && exists && pos.every((p) => exists(resolvePath(state, p) ?? "")))
        return;
      return block("git checkout may only restore files (use `git checkout -- <path>`)");
    }
    case "switch":
      return block("switching branches is the factory's job");
    case "branch": {
      const mutating = [
        "-d",
        "-D",
        "--delete",
        "-m",
        "-M",
        "--move",
        "-c",
        "-C",
        "--copy",
        "-f",
        "--force",
        "-u",
        "--set-upstream-to",
        "--unset-upstream",
        "--edit-description"
      ];
      if (mutating.some((m) => f.has(m)))
        return block("git branch may only list branches");
      if (pos.length > 0 && !f.has("--list") && !f.has("-l") && !f.has("--contains") && !f.has("--merged") && !f.has("--no-merged") && !f.has("--points-at")) {
        return block("creating branches is the factory's job");
      }
      return;
    }
    case "tag":
      if (f.has("-d") || f.has("--delete") || f.has("-f") || f.has("--force"))
        return block("git tag deletion/force is not allowed");
      if (pos.length > 0 && !f.has("-l") && !f.has("--list"))
        return block("creating tags is not allowed");
      return;
    case "rm":
      for (const p of pos) {
        const abs = resolvePath(state, p);
        if (abs === undefined)
          return block(`git rm \`${p}\` depends on an unknown variable`);
        const where = locate(state, abs);
        if (where.rel === undefined)
          return block(`git rm \`${p}\` is outside the session directory`);
        if (isProtectedPath(where.rel))
          return block(`git rm of protected path \`${where.rel}\``);
      }
      return;
    case "mv":
      for (const p of pos)
        checkWrite(state, p, "git mv");
      return;
    case "commit":
      return block("the factory commits your work after the gates pass; do not commit yourself");
    case "reflog":
      if (pos[0] === "expire" || pos[0] === "delete")
        return block("expiring the reflog destroys history");
      return;
    case "stash":
      if (pos[0] === "clear" || pos[0] === "drop")
        return block(`git stash ${pos[0]} discards work`);
      return;
    case "worktree":
      if (pos[0] === "list")
        return;
      return block("worktrees are managed by the factory");
    case "submodule":
      if (pos[0] === undefined || pos[0] === "status" || pos[0] === "summary")
        return;
      return block(`git submodule ${pos[0]} is managed by the factory`);
    case "lfs":
      if (["ls-files", "status", "env", "version"].includes(pos[0] ?? ""))
        return;
      return block(`git lfs ${pos[0] ?? ""} is not allowed`);
    case "gc":
    case "prune":
    case "repack":
      if ([...f].some((x) => x.startsWith("--prune")))
        return block("pruning objects destroys history");
      return sub === "prune" ? block("git prune destroys history") : undefined;
    case "rebase":
    case "filter-branch":
    case "filter-repo":
    case "replace":
    case "update-ref":
    case "symbolic-ref":
    case "merge":
    case "pull":
    case "cherry-pick":
    case "revert":
    case "am":
    case "bisect":
    case "init":
    case "clone":
    case "sparse-checkout":
    case "notes":
    case "mergetool":
    case "send-email":
    case "request-pull":
    case "daemon":
    case "http-push":
    case "send-pack":
      return block(`git ${sub} is not allowed for agents (history and branches belong to the factory)`);
    default:
      if (GIT_READ_ONLY.has(sub) || GIT_LOCAL_WRITES.has(sub))
        return;
      return block(`unknown git subcommand \`${sub}\` (git aliases are not allowed for agents)`);
  }
}
function checkRm(state, args) {
  for (const t of positionals(args)) {
    const abs = resolvePath(state, t);
    if (abs === undefined)
      return block(`rm \`${t}\` depends on an unknown variable or directory`);
    const where = locate(state, join11(real(state, dirname4(abs)), basename2(abs)));
    if (where.rel === undefined) {
      if (!where.temp)
        block(`rm \`${t}\` is outside the session directory`);
    } else {
      if (where.rel === "" || where.rel === ".")
        block("rm of the whole session directory");
      if (isProtectedPath(where.rel))
        block(`rm of protected path \`${where.rel}\``);
    }
  }
}
function checkLn(state, args) {
  const symbolic = flags(args).has("-s") || flags(args).has("--symbolic");
  const dir = optionValues(args, "t", ["--target-directory"])[0];
  const p = positionals(args).filter((x) => x !== dir);
  const pairs = dir !== undefined ? p.map((t) => ({ target: t, link: join11(dir, basename2(t)) })) : p.length === 1 ? [{ target: p[0] ?? "", link: basename2(p[0] ?? "") }] : p.slice(0, -1).map((t) => ({
    target: t,
    link: p.length > 2 ? join11(p.at(-1) ?? "", basename2(t)) : p.at(-1) ?? ""
  }));
  for (const { target, link } of pairs) {
    checkWrite(state, link, "ln creates");
    const linkAbs = resolvePath(state, link);
    const targetAbs = symbolic && !isAbsolute8(target) && !target.startsWith("~") && !target.startsWith("$") ? linkAbs === undefined ? undefined : resolve8(dirname4(linkAbs), target) : resolvePath(state, target);
    if (targetAbs === undefined)
      block(`ln target \`${target}\` depends on an unknown variable`);
    const where = locate(state, targetAbs);
    if (where.rel === undefined && !where.temp)
      block(`ln \`${target}\` would point outside the session directory`);
    if (where.rel !== undefined && (isProtectedPath(where.rel) || isSecretPath(where.rel)))
      block(`ln \`${target}\` would point at protected path \`${where.rel}\``);
  }
}
function checkScriptFile(state, word, interpreter) {
  const abs = resolvePath(state, word);
  if (abs === undefined)
    return block(`executes \`${word}\`, which depends on an unknown variable`);
  if (state.written.has(abs) || state.written.has(real(state, abs)))
    return block(`executes \`${word}\`, which this same command writes`);
  const text = state.ctx.readFile?.(abs);
  if (text === undefined)
    return;
  const shebang = text.startsWith("#!") ? text.split(`
`)[0] ?? "" : "";
  const isShell = interpreter === "shell" ? shebang === "" || /\b(sh|bash|zsh|dash|ksh)\b/.test(shebang) : false;
  if (isShell) {
    checkScript(state, text);
  } else if (isJsLike(word)) {
    for (const literal of execSinkLiterals(text)) {
      const found = scanText(literal);
      if (found)
        block(`${word}: ${found}`);
    }
  } else {
    const found = scanText(text);
    if (found)
      block(`${word}: ${found}`);
  }
}
function xargs(state, rest, stdin) {
  let i = 0;
  let replace;
  let argFile = false;
  while (i < rest.length && (rest[i] ?? "").startsWith("-")) {
    const a = rest[i] ?? "";
    if (a === "--") {
      i += 1;
      break;
    }
    if (a === "-I" || a === "--replace") {
      replace = rest[i + 1] ?? "{}";
      i += 2;
    } else if (a.startsWith("-I")) {
      replace = a.slice(2);
      i += 1;
    } else if (a.startsWith("--replace=")) {
      replace = a.slice("--replace=".length);
      i += 1;
    } else if (/^-i/.test(a)) {
      replace = a.length > 2 ? a.slice(2) : "{}";
      i += 1;
    } else if (a === "-a" || a === "--arg-file" || a.startsWith("--arg-file=")) {
      argFile = true;
      i += a.includes("=") ? 1 : 2;
    } else {
      i += /^-[dEnLPs]$/.test(a) || /^--(delimiter|eof|max-args|max-lines|max-procs|max-chars)$/.test(a) ? 2 : 1;
    }
  }
  const cmd = rest.slice(i).length > 0 ? rest.slice(i) : ["echo"];
  const base = (cmd[0] ?? "").slice((cmd[0] ?? "").lastIndexOf("/") + 1);
  if (typeof stdin !== "string" || argFile) {
    if (!XARGS_SAFE.has(base))
      block(`xargs feeds input it cannot see to \`${base}\` (use find -exec or list the files)`);
    return cmd;
  }
  if (replace !== undefined) {
    const marker = replace;
    for (const line of stdin.split(`
`).filter((l) => l.trim() !== "")) {
      checkSimple(state, {
        kind: "simple",
        assigns: [],
        words: cmd.map((word) => word.split(marker).join(line)),
        redirects: [],
        substitutions: []
      }, undefined);
    }
    return [];
  }
  return [...cmd, ...stdin.split(/\s+/).filter(Boolean)];
}
function unwrap(state, words, stdin) {
  let w = words;
  for (let guard = 0;guard < 20 && w.length > 0; guard++) {
    const [head = "", ...rest] = w;
    const alias = state.aliases.get(head);
    if (alias) {
      state.aliases.delete(head);
      w = [...alias, ...rest];
      continue;
    }
    const base = head.slice(head.lastIndexOf("/") + 1);
    if (PRIVILEGE.has(base))
      return block(`${base} is not allowed`);
    if (base === "env") {
      let i = 0;
      while (i < rest.length) {
        const a = rest[i] ?? "";
        if (a === "-u" || a === "--unset") {
          if (PROTECTED_ENV.test(rest[i + 1] ?? ""))
            block(`unsets the factory's environment (${rest[i + 1]})`);
          i += 2;
        } else if (a.startsWith("--unset=")) {
          if (PROTECTED_ENV.test(a.slice(8)))
            block("unsets the factory's environment");
          i += 1;
        } else if (a === "-C" || a === "--chdir") {
          changeDir2(state, rest[i + 1]);
          i += 2;
        } else if (a.startsWith("--chdir=")) {
          changeDir2(state, a.slice("--chdir=".length));
          i += 1;
        } else if (a === "-S" || a === "--split-string") {
          w = [...(rest[i + 1] ?? "").split(/\s+/).filter(Boolean), ...rest.slice(i + 2)];
          i = -1;
          break;
        } else if (a.startsWith("-"))
          i += 1;
        else if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(a)) {
          checkSetEnv(a.split("=")[0] ?? "");
          i += 1;
        } else
          break;
      }
      if (i === -1)
        continue;
      if (i >= rest.length)
        return block("printing the environment may expose secrets");
      w = rest.slice(i);
      continue;
    }
    if (base === "busybox") {
      w = rest;
      continue;
    }
    if ([
      "nohup",
      "time",
      "command",
      "builtin",
      "exec",
      "chronic",
      "caffeinate",
      "unbuffer",
      "setsid"
    ].includes(base)) {
      if (base === "command" && (rest[0] === "-v" || rest[0] === "-V"))
        return [];
      let i = 0;
      while (i < rest.length && (rest[i] ?? "").startsWith("-")) {
        if (rest[i] === "--") {
          i += 1;
          break;
        }
        i += base === "exec" && rest[i] === "-a" ? 2 : 1;
      }
      w = rest.slice(i);
      continue;
    }
    if (base === "nice" || base === "ionice" || base === "stdbuf" || base === "timeout" || base === "flock") {
      let i = 0;
      while (i < rest.length && (rest[i] ?? "").startsWith("-")) {
        const a = rest[i] ?? "";
        i += /^-(n|c|p|k|s|i|o|e|w)$/.test(a) || ["--signal", "--kill-after", "--adjustment"].includes(a) ? 2 : 1;
      }
      if (base === "timeout")
        i += 1;
      if (base === "flock") {
        const c = rest.indexOf("-c");
        if (c !== -1) {
          scoped(state, () => checkScript(state, rest[c + 1] ?? ""));
          return [];
        }
        i += 1;
      }
      w = rest.slice(i);
      continue;
    }
    if (base === "xargs")
      return xargs(state, rest, stdin);
    if (base === "watch") {
      let i = 0;
      while (i < rest.length && (rest[i] ?? "").startsWith("-"))
        i += /^-(n|d)$/.test(rest[i] ?? "") ? 2 : 1;
      scoped(state, () => checkScript(state, rest.slice(i).join(" ")));
      return [];
    }
    return w;
  }
  return w;
}
function checkAwk(state, args) {
  let program;
  let inplace = false;
  const files = [];
  for (let i = 0;i < args.length; i++) {
    const a = args[i] ?? "";
    if (a === "-F" || a === "-v")
      i += 1;
    else if (a === "-f" || a === "--file") {
      program = state.ctx.readFile?.(resolvePath(state, args[i + 1] ?? "") ?? "") ?? "";
      i += 1;
    } else if (a === "-i" || a === "--include") {
      if (args[i + 1] === "inplace")
        inplace = true;
      i += 1;
    } else if (a.startsWith("-"))
      continue;
    else if (program === undefined)
      program = a;
    else
      files.push(a);
  }
  const text = program ?? "";
  if (/\bsystem\s*\(|\|\s*&?\s*["$a-zA-Z_]|"\s*\|&?\s*getline|\bgetline\b[^;]*</.test(text))
    block("awk program runs commands (system, pipes or getline)");
  if (/>{1,2}\s*(?!"\/dev\/(stderr|stdout|null)")["$a-zA-Z_]/.test(text.replace(/"[^"]*"/g, '""')))
    block("awk program writes files (use shell redirection instead)");
  const found = scanText(text);
  if (found)
    block(found);
  if (inplace)
    for (const f of files)
      checkWrite(state, f, "edits");
}
function checkSed(state, args) {
  const scripts = [];
  let explicit = false;
  for (let i = 0;i < args.length; i++) {
    const a = args[i] ?? "";
    if (a === "-e" || a === "--expression") {
      scripts.push(args[i + 1] ?? "");
      explicit = true;
      i += 1;
    } else if (a.startsWith("--expression=")) {
      scripts.push(a.slice("--expression=".length));
      explicit = true;
    } else if (a === "-f" || a === "--file") {
      scripts.push(state.ctx.readFile?.(resolvePath(state, args[i + 1] ?? "") ?? "") ?? "");
      explicit = true;
      i += 1;
    }
  }
  if (!explicit) {
    const first = positionals(args)[0];
    if (first !== undefined)
      scripts.push(first);
  }
  for (const script of scripts) {
    for (const m of script.matchAll(/s(.)(?:\\.|(?!\1).)*\1(?:\\.|(?!\1).)*\1([a-zA-Z0-9]*)\s*([^;\n}]*)/g)) {
      const flagText = m[2] ?? "";
      if (flagText.includes("e"))
        block("sed s///e executes commands");
      if (flagText.includes("w"))
        checkWrite(state, (m[3] ?? "").trim(), "sed writes");
    }
    const withoutS = script.replace(/s(.)(?:\\.|(?!\1).)*\1(?:\\.|(?!\1).)*\1[a-zA-Z0-9]*/g, "");
    for (const m of withoutS.matchAll(/(?:^|[;\n{}])\s*(?:[0-9$]+|\/[^/]*\/)?(?:\s*,\s*(?:[0-9$]+|\/[^/]*\/))?\s*!?\s*([ewWrR])(?:\s+([^;\n}]*))?/g)) {
      const op = m[1];
      const target = (m[2] ?? "").trim();
      if (op === "e")
        block("sed e executes commands");
      if ((op === "w" || op === "W") && target !== "")
        checkWrite(state, target, "sed writes");
      if ((op === "r" || op === "R") && isSecretPath(target))
        block(`sed reads secret file \`${target}\``);
    }
  }
}
function checkSimple(state, cmd, stdin) {
  for (const sub of cmd.substitutions)
    scoped(state, () => checkScriptAst(state, sub));
  checkRedirects(state, cmd.redirects);
  for (const a of cmd.assigns)
    checkSetEnv(a.split("=")[0] ?? "");
  const words = unwrap(state, cmd.words, stdin);
  if (words.length === 0)
    return;
  checkSecretArgs(state, words);
  const [head = "", ...args] = words;
  if (head.includes("$"))
    block(`runs a command whose name is generated at run time (\`${head}\`)`);
  const base = head.slice(head.lastIndexOf("/") + 1);
  const heredoc = cmd.redirects.find((r) => r.body !== undefined)?.body;
  if (base === "alias") {
    for (const def of args) {
      const m = def.match(/^([^=]+)=(.*)$/s);
      if (m?.[1] && m[2] !== undefined) {
        const value = m[2];
        checkScript(state, value);
        state.aliases.set(m[1], value.split(/\s+/).filter(Boolean));
      }
    }
    return;
  }
  if (base === "unset" || base === "export" || base === "declare" || base === "typeset" || base === "readonly") {
    if (args.length === 0 || args.every((a) => a.startsWith("-")))
      block(`${base} without names dumps the environment`);
    for (const a of args.filter((x) => !x.startsWith("-"))) {
      const name = a.split("=")[0] ?? "";
      if (base === "unset" ? PROTECTED_ENV.test(name) : DANGEROUS_ENV.test(name))
        block(`changes the factory's environment (${name})`);
    }
    return;
  }
  if (base === "set" && args.length === 0)
    block("set without arguments dumps the environment");
  if (ENV_DUMPS.has(base))
    block("printing the environment may expose secrets");
  const inputFile = cmd.redirects.find((r) => r.op === "<" || r.op === "<>")?.target;
  if (SHELLS.has(base)) {
    let c = false;
    let fromStdin = false;
    let i = 0;
    for (;i < args.length; i++) {
      const a = args[i] ?? "";
      if (a === "--" || a === "-") {
        i += 1;
        break;
      }
      if (a === "-o" || a === "+o" || a === "--rcfile" || a === "--init-file") {
        i += 1;
        continue;
      }
      if (/^[-+][A-Za-z]+$/.test(a)) {
        if (a.startsWith("-") && a.includes("c"))
          c = true;
        if (a.startsWith("-") && a.includes("s"))
          fromStdin = true;
        continue;
      }
      if (a.startsWith("--"))
        continue;
      break;
    }
    const operand = args[i];
    if (c) {
      scoped(state, () => checkScript(state, operand ?? ""));
      return;
    }
    if (!fromStdin && operand !== undefined) {
      scoped(state, () => checkScriptFile(state, operand, "shell"));
      return;
    }
    if (heredoc !== undefined) {
      scoped(state, () => checkScript(state, heredoc));
      return;
    }
    if (inputFile !== undefined) {
      scoped(state, () => checkScriptFile(state, inputFile, "shell"));
      return;
    }
    if (stdin === null)
      block(`pipes generated input into ${base}`);
    if (stdin !== undefined)
      scoped(state, () => checkScript(state, stdin));
    return;
  }
  if (base === "source" || base === ".") {
    if (args[0] !== undefined)
      checkScriptFile(state, args[0], "shell");
    return;
  }
  if (base === "eval")
    return checkScript(state, args.join(" "));
  if (base === "cd" || base === "pushd" || base === "chdir") {
    changeDir2(state, positionals(args)[0]);
    return;
  }
  if (base === "popd") {
    state.cwd = undefined;
    return;
  }
  const at = base.lastIndexOf("@");
  const tool = at > 0 && PACKAGE_MANAGERS.has(base.slice(0, at)) ? base.slice(0, at) : base;
  if (PACKAGE_MANAGERS.has(tool))
    checkPackageManager(state, tool, args, { redirects: cmd.redirects, stdin });
  const interpreter = tool.replace(/\d+(\.\d+)*$/, "");
  if ((interpreter === "perl" || interpreter === "ruby") && args.some(isInPlaceFlag)) {
    const operands = [];
    let code = false;
    for (let k = 0;k < args.length; k++) {
      const a = args[k] ?? "";
      if (a === "-e" || a === "-E") {
        code = true;
        k++;
      } else if (/^-[IMx]$/.test(a))
        k++;
      else if (!a.startsWith("-"))
        operands.push(a);
    }
    for (const f of code ? operands : operands.slice(1))
      checkWrite(state, f, `${interpreter} -i edits`);
  }
  const inline = INTERPRETERS[interpreter] ?? INTERPRETERS[tool];
  if (inline) {
    const i = args.findIndex((a) => inline.includes(a));
    const joined = args.find((a) => inline.some((f) => f.startsWith("--") && a.startsWith(`${f}=`)));
    if (i !== -1 || joined !== undefined) {
      const code = joined !== undefined ? joined.slice(joined.indexOf("=") + 1) : args[i + 1] ?? "";
      const found = scanInline(code);
      if (found)
        block(found);
      return;
    }
    const file = args.find((a) => !a.startsWith("-"));
    if (tool === "bun" && file !== undefined) {
      checkPackageScript(state, "bun", args);
      return;
    }
    if (file !== undefined)
      return checkScriptFile(state, file, "other");
    if (heredoc !== undefined) {
      const found = scanInline(heredoc);
      if (found)
        block(found);
      return;
    }
    if (inputFile !== undefined)
      return checkScriptFile(state, inputFile, "other");
    if (stdin === null)
      block(`pipes generated input into ${base}`);
    if (stdin !== undefined) {
      const found = scanInline(stdin);
      if (found)
        block(found);
    }
    return;
  }
  if (COMMAND_RUNNERS.has(base))
    block(`${base} runs commands the factory cannot inspect`);
  if (EDITORS.has(base) && args.some((a) => /^(-c|--cmd|-S|-s|\+.*|--eval|-l|--load|-x)$/.test(a)))
    block(`${base} with commands is not allowed (edit files directly)`);
  if (AWKS.has(base))
    checkAwk(state, args);
  if (base === "sed" || base === "gsed")
    checkSed(state, args);
  if (base === "script") {
    const c = args.findIndex((a) => a === "-c" || a === "--command");
    if (c !== -1) {
      scoped(state, () => checkScript(state, args[c + 1] ?? ""));
      return;
    }
  }
  if (base === "fd" || base === "fdfind") {
    const x = args.findIndex((a) => ["-x", "--exec", "-X", "--exec-batch"].includes(a));
    if (x !== -1) {
      checkSimple(state, { kind: "simple", assigns: [], words: args.slice(x + 1), redirects: [], substitutions: [] }, undefined);
      return;
    }
  }
  if (head.includes("/"))
    scoped(state, () => checkScriptFile(state, head, "shell"));
  switch (tool) {
    case "git":
      return checkGit(state, args);
    case "rm":
    case "rmdir":
    case "unlink":
    case "shred":
      return checkRm(state, args);
    case "find": {
      const exec = args.findIndex((a) => ["-exec", "-execdir", "-ok", "-okdir"].includes(a));
      if (exec !== -1) {
        const end = args.findIndex((a, i) => i > exec && (a === ";" || a === "+"));
        checkSimple(state, {
          kind: "simple",
          assigns: [],
          words: args.slice(exec + 1, end === -1 ? undefined : end),
          redirects: [],
          substitutions: []
        }, undefined);
      }
      if (args.includes("-delete"))
        for (const p of args.filter((a) => !a.startsWith("-")).slice(0, 1))
          checkRm(state, [p]);
      return;
    }
    case "tee":
      for (const p of positionals(args))
        checkWrite(state, p, "writes");
      return;
    case "ln":
      checkLn(state, args);
      return;
    case "cp":
    case "install":
    case "rsync": {
      const dir = optionValues(args, "t", ["--target-directory"]);
      for (const d of dir)
        checkWrite(state, d, "writes into");
      const p = positionals(args).filter((x) => !dir.includes(x));
      const dest = p.at(-1);
      if (dir.length === 0 && dest !== undefined && p.length > 1)
        checkWrite(state, dest, "writes");
      return;
    }
    case "mv":
      for (const p of positionals(args))
        checkWrite(state, p, "moves");
      for (const d of optionValues(args, "t", ["--target-directory"]))
        checkWrite(state, d, "moves into");
      return;
    case "curl":
      for (const t of [
        ...optionValues(args, "o", ["--output"]),
        ...optionValues(args, "D", ["--dump-header"]),
        ...optionValues(args, "c", ["--cookie-jar"]),
        ...optionValues(args, "", ["--output-dir", "--trace", "--trace-ascii", "--stderr"])
      ])
        if (t !== "-")
          checkWrite(state, t, "curl writes");
      return;
    case "wget":
      for (const t of [
        ...optionValues(args, "O", ["--output-document"]),
        ...optionValues(args, "P", ["--directory-prefix"]),
        ...optionValues(args, "o", ["--output-file"]),
        ...optionValues(args, "a", ["--append-output"])
      ])
        if (t !== "-")
          checkWrite(state, t, "wget writes");
      return;
    case "tar":
    case "bsdtar":
    case "gtar": {
      const old = /^[A-Za-z]+$/.test(args[0] ?? "") ? args[0] ?? "" : "";
      const letters = old + args.filter((a) => /^-[A-Za-z]+$/.test(a)).map((a) => a.slice(1)).join("");
      const extract = letters.includes("x") || args.includes("--extract") || args.includes("--get");
      const create = /[cru]/.test(letters) || args.some((a) => ["--create", "--append", "--update"].includes(a));
      if (extract)
        for (const d of optionValues(args, "C", ["--directory"]))
          checkWrite(state, d, "tar extracts into");
      const file = old.includes("f") ? args[1] : optionValues(args, "f", ["--file"])[0];
      if (create && file !== undefined && file !== "-")
        checkWrite(state, file, "tar writes");
      return;
    }
    case "unzip":
      for (const d of optionValues(args, "d", []))
        checkWrite(state, d, "unzip extracts into");
      return;
    case "zip": {
      const archive = positionals(args)[0];
      if (archive !== undefined)
        checkWrite(state, archive, "zip writes");
      return;
    }
    case "sort":
      for (const t of optionValues(args, "o", ["--output"]))
        checkWrite(state, t, "sort writes");
      return;
    case "touch":
    case "mkdir":
    case "truncate":
    case "chmod":
    case "chown":
    case "chgrp": {
      const p = positionals(args);
      for (const t of base === "chmod" || base === "chown" || base === "chgrp" ? p.slice(1) : p)
        checkWrite(state, t, "writes");
      return;
    }
    case "sed":
    case "perl":
      if (flags(args).has("-i") || args.some((a) => a.startsWith("-i"))) {
        for (const p of positionals(args).slice(1))
          checkWrite(state, p, "edits");
      }
      return;
    case "dd":
      for (const a of args.filter((x) => x.startsWith("of=")))
        checkWrite(state, a.slice(3), "writes");
      return;
    case "graphify": {
      const sub = args.find((a) => !a.startsWith("-"));
      if (sub && ["query", "explain", "path", "affected", "god-nodes"].includes(sub))
        return;
      return block(`graphify ${sub ?? ""} is not allowed: the factory updates the graph`);
    }
    case "npm":
    case "pnpm":
    case "yarn":
    case "bun":
      checkPackageScript(state, tool, args);
      return;
    case "make":
    case "gmake":
      checkMake(state, args);
      return;
    case "grep":
    case "egrep":
    case "fgrep":
    case "rg":
    case "ag":
      checkRecursiveSearch(state, base, args);
      return;
    case "cargo":
    case "twine":
    case "gem":
    case "poetry":
    case "uv":
      if (args.some((a) => a === "publish" || a === "upload" || a === "push" || a === "yank"))
        return block(`${base} publishing is not allowed`);
      if ((base === "cargo" || base === "gem") && args[0] === "install")
        return block(`${base} install changes the machine, not the worktree`);
      if (base === "uv" && args[0] === "tool")
        return block("uv tool changes the machine");
      return;
    case "go":
      if (args[0] === "install")
        return block("go install changes the machine, not the worktree");
      return;
    case "pip":
    case "pip3":
      if (args.includes("--user") || args.includes("--break-system-packages"))
        return block(`${base} install outside the project environment is not allowed`);
      return;
    case "brew": {
      let i = 0;
      while (i < args.length && BREW_GLOBAL_FLAGS.has(args[i] ?? ""))
        i++;
      const first = args[i] ?? "";
      const readOnly = first.startsWith("-") ? BREW_READ_ONLY_FLAGS.has(first.split("=")[0] ?? "") : BREW_READ_ONLY_SUBCOMMANDS.has(first);
      if (readOnly)
        return;
      return block(`${base} changes the machine, not the worktree`);
    }
    case "port":
    case "apt":
    case "apt-get":
    case "dnf":
    case "yum":
      return block(`${base} changes the machine, not the worktree`);
    case "gh":
    case "glab":
      return block(`${base} is not available to agents (no MRs, no remote changes)`);
    case "ssh":
    case "scp":
    case "sftp":
      return block(`${base} is not allowed`);
    default:
      return;
  }
}
function literalOutput(cmd) {
  if (cmd.kind !== "simple" || cmd.substitutions.length > 0)
    return;
  const [head, ...args] = cmd.words;
  if (head === "echo")
    return args.filter((a) => !/^-[neE]+$/.test(a)).join(" ");
  if (head === "printf")
    return args[0]?.replace(/\\n/g, `
`);
  if (head === "cat" && args.length === 0)
    return cmd.redirects.find((r) => r.body !== undefined)?.body;
  return;
}
function checkPipeline(state, pipeline, inherited) {
  const { commands } = pipeline;
  commands.forEach((cmd, i) => {
    const prev = commands[i - 1];
    const input = prev === undefined ? inherited : undefined;
    let stdin;
    if (prev !== undefined) {
      const prevWords = prev.kind === "simple" ? prev.words : [];
      const prevBase = (prevWords[0] ?? "").slice((prevWords[0] ?? "").lastIndexOf("/") + 1);
      if (DOWNLOADERS.has(prevBase) && cmd.kind === "simple") {
        const base = (cmd.words[0] ?? "").slice((cmd.words[0] ?? "").lastIndexOf("/") + 1);
        if (SHELLS.has(base) || base in INTERPRETERS || base === "eval" || base === "source") {
          block(`pipes a download (${prevBase}) into ${base}`);
        }
      }
      stdin = literalOutput(prev) ?? null;
    } else if (input !== undefined) {
      stdin = input.stdin;
    }
    const redirects = input === undefined ? cmd.redirects : [...cmd.redirects, ...input.redirects];
    if (cmd.kind === "subshell") {
      checkRedirects(state, redirects);
      scoped(state, () => checkScriptAst(state, cmd.script, { redirects, stdin }));
    } else {
      checkSimple(state, { ...cmd, redirects }, stdin);
    }
  });
}
function scoped(state, fn) {
  const cwd = state.cwd;
  const aliases = new Map(state.aliases);
  try {
    fn();
  } finally {
    state.cwd = cwd;
    state.aliases.clear();
    for (const [name, value] of aliases)
      state.aliases.set(name, value);
  }
}
function checkScriptAst(state, script, inherited) {
  if (++state.depth > 25)
    block("command nests too deeply to inspect");
  try {
    for (const p of script.pipelines)
      checkPipeline(state, p, inherited);
  } finally {
    state.depth--;
  }
}
function checkScriptText(state, text, inherited) {
  scoped(state, () => checkScriptAst(state, parseScript(text), inherited));
  return;
}
function checkScript(state, text) {
  checkScriptAst(state, parseScript(text));
  return;
}
function checkShell(command, ctx) {
  const state = {
    ctx,
    aliases: new Map,
    depth: 0,
    cwd: ctx.cwd,
    written: new Set,
    expanding: new Set
  };
  try {
    checkScript(state, command);
    return { allowed: true };
  } catch (err) {
    if (err instanceof Blocked)
      return { allowed: false, reason: err.message };
    if (err instanceof ShellParseError)
      return { allowed: false, reason: `cannot parse the command (${err.message}); simplify it` };
    throw err;
  }
}

// packages/core/src/plugin/entry.ts
var FACTORY_AGENTS = new Set([
  "orchestrator",
  "architect",
  "explorer",
  "reviewer",
  "contract-reviewer",
  "tester"
]);
var isFactoryAgent = (agent) => FACTORY_AGENTS.has(agent) || agent.startsWith("implementer-");
var MAX_SCRIPT_BYTES = 256 * 1024;
function readText(abs) {
  try {
    if (statSync5(abs).size > MAX_SCRIPT_BYTES)
      return;
    const text = readFileSync3(abs, "utf8");
    return text.includes("\x00") ? undefined : text;
  } catch {
    return;
  }
}
var pinned = new Map;
function loadContext(workspace, sessionID) {
  let raw;
  try {
    raw = readFileSync3(sessionContextFile(workspace, sessionID), "utf8");
  } catch {
    return;
  }
  const first = pinned.get(sessionID);
  if (first === undefined)
    pinned.set(sessionID, raw);
  else if (first !== raw)
    return;
  try {
    return parseSessionContext(JSON.parse(raw));
  } catch {
    return;
  }
}
var str = (v) => typeof v === "string" ? v : undefined;
var field = (input, ...keys) => {
  if (typeof input !== "object" || input === null)
    return;
  const rec = input;
  for (const k of keys) {
    const v = str(rec[k]);
    if (v !== undefined)
      return v;
  }
  return;
};
function checkEditReal(ctx, path, approved) {
  const verdict = checkEdit(ctx, path, approved);
  if (!verdict.allowed)
    throw new Refused(verdict.reason);
  const abs = isAbsolute9(path) ? path : resolve9(ctx.directory, path);
  const realDir = realPathOf(ctx.directory);
  const realAbs = realPathOf(abs);
  const rel = relative8(realDir, realAbs);
  if (rel === "" || rel.startsWith("..") || isAbsolute9(rel))
    throw new Refused(`\`${path}\` resolves outside your directory through a symlink`);
  const real = checkEdit(ctx, join12(ctx.directory, rel), approved);
  if (!real.allowed)
    throw new Refused(`${real.reason} (through a symlink at \`${path}\`)`);
}
var isSecretReal = (directory, path) => isSecretPath(path) || isSecretPath(realPathOf(isAbsolute9(path) ? path : resolve9(directory, path)));

class Refused extends Error {
  constructor(reason) {
    super(`Loomwright blocked this call: ${reason}`);
  }
}
var reads = new Map;
function guard(workspace, event) {
  const ctx = loadContext(workspace, event.sessionID);
  if (ctx === undefined)
    throw new Refused(`no session context for ${event.sessionID}`);
  const approved = () => {
    const check = checkApprovalHash(workspace, ctx.changeId);
    return check.valid ? true : check.reason;
  };
  const input = event.input;
  switch (event.tool) {
    case "shell": {
      const command = field(input, "command") ?? "";
      const workdir = field(input, "workdir");
      const cwd = workdir === undefined ? ctx.directory : resolve9(ctx.directory, workdir);
      const root = ctx.role === "architect" ? ctx.workspace : ctx.directory;
      if (!`${cwd}/`.startsWith(`${root}/`) && cwd !== root)
        throw new Refused(`workdir ${workdir} is outside your directory`);
      const verdict = checkShell(command, {
        cwd,
        root,
        env: process.env,
        readFile: readText,
        exists: (abs) => existsSync8(abs),
        readdir: listDir,
        realpath: realPathOf,
        workspace: ctx.workspace
      });
      if (!verdict.allowed)
        throw new Refused(verdict.reason);
      approveShell(command, ctx);
      return { ctx };
    }
    case "edit":
    case "write": {
      checkEditReal(ctx, field(input, "path", "filePath") ?? "", approved);
      return { ctx };
    }
    case "patch":
    case "apply_patch": {
      const paths = patchPaths(field(input, "patchText", "patch") ?? "");
      if (paths === undefined)
        throw new Refused("cannot tell which files this patch changes; use the edit tool");
      for (const path of paths)
        checkEditReal(ctx, path, approved);
      return { ctx };
    }
    case "read": {
      const path = field(input, "path", "filePath") ?? "";
      if (isSecretReal(ctx.directory, path))
        throw new Refused(`\`${path}\` is a secret file`);
      const abs = isAbsolute9(path) ? path : join12(ctx.directory, path);
      try {
        const st = statSync5(abs);
        const stamp = `${st.mtimeMs}:${st.size}`;
        const seen = reads.get(event.sessionID) ?? new Map;
        reads.set(event.sessionID, seen);
        const note = seen.get(abs) === stamp ? "repeated read of an unchanged file" : undefined;
        seen.set(abs, stamp);
        return note === undefined ? { ctx } : { ctx, note };
      } catch {
        return { ctx };
      }
    }
    case "glob":
    case "grep": {
      const path = field(input, "path");
      if (path !== undefined && isSecretReal(ctx.directory, path))
        throw new Refused(`\`${path}\` is a secret file`);
      const root = path === undefined ? ctx.directory : resolve9(ctx.directory, path);
      if (event.tool === "glob") {
        const pattern = field(input, "pattern") ?? "";
        const hit = globMatchesSecret(isAbsolute9(pattern) ? pattern : join12(root, pattern), listDir);
        if (hit !== undefined)
          throw new Refused(`\`${pattern}\` matches secret file \`${hit}\``);
        return { ctx };
      }
      const secret = findSecretUnder(root, listDir);
      if (secret !== undefined)
        throw new Refused(`the search covers secret file \`${secret}\`; search specific directories instead`);
      return { ctx };
    }
    case "execute":
      return { ctx };
    default:
      return { ctx };
  }
}
var CONTENT_FIELDS = new Set([
  "content",
  "oldString",
  "newString",
  "patchText",
  "patch",
  "edits"
]);
var summarize = (input, tool) => {
  if (typeof input !== "object" || input === null)
    return input;
  const out = {};
  for (const [k, v] of Object.entries(input)) {
    const text = typeof v === "string" ? v : JSON.stringify(v ?? null);
    out[k] = CONTENT_FIELDS.has(k) ? `(${text.length} chars)` : typeof v === "string" && v.length > 2000 ? `${v.slice(0, 2000)}\u2026 (${v.length} chars)` : v;
  }
  if (tool === "apply_patch" || tool === "patch") {
    const paths = patchPaths(String(input.patchText ?? ""));
    if (paths !== undefined)
      out.files = paths;
  }
  return out;
};
var listDir = (abs) => {
  try {
    return readdirSync5(abs);
  } catch {
    return;
  }
};
var approvedShells = new Map;
function approveShell(command, ctx) {
  approvedShells.set(command, [...approvedShells.get(command) ?? [], ctx]);
}
function sandboxNetworkSetting() {
  const value = process.env.AI_FACTORY_SANDBOX_NETWORK;
  return value === "allow" || value === "install-only" || value === "deny" ? value : "allow";
}
function sandboxPolicy(workspace, ctx, scanWorkspaceSecrets, cacheWritable) {
  const home = process.env.HOME;
  const network = effectiveNetwork(sandboxNetworkSetting(), "shell");
  const cacheDir = join12(workspace, ".factory", "cache");
  if (ctx.role === "implementer" || ctx.role === "tester")
    return {
      ...checkoutPolicy(workspace, ctx.directory, [cacheDir], home, {
        denySecretReads: true,
        scanWorkspaceSecrets,
        network
      }),
      cwd: ctx.directory
    };
  const writable = ctx.role === "architect" ? [
    join12(ctx.directory, "openspec", "changes", ctx.changeId),
    join12(workspace, ".factory", "context", ctx.changeId)
  ] : [];
  return {
    workspace,
    cwd: ctx.directory,
    writable,
    readOnly: [workspace],
    ...cacheWritable ? { writableInside: [cacheDir] } : {},
    denySecretReads: true,
    readDenied: sandboxReadDenied(workspace, home, scanWorkspaceSecrets, scanWorkspaceSecrets ? writable : []),
    ...scanWorkspaceSecrets ? { readDeniedScanned: true } : {},
    network,
    envPassthrough: envPassthroughNames(),
    ...home === undefined ? {} : { home }
  };
}
function backendForToken(token) {
  switch (token) {
    case "seatbelt":
      return macosBackend;
    case "bubblewrap":
      return bubblewrapBackend;
    case "docker":
    case "podman": {
      const image = process.env.AI_FACTORY_SANDBOX_IMAGE;
      return containerBackend(token, image === undefined || image === "" ? {} : { image });
    }
    default:
      return;
  }
}
function onShellCreate(workspace, event) {
  const queue = approvedShells.get(event.command);
  const ctx = queue?.shift();
  if (queue !== undefined && queue.length === 0)
    approvedShells.delete(event.command);
  if (ctx === undefined)
    throw new Refused("shell commands run only through a factory agent's shell tool");
  const scrub = (process.env.AI_FACTORY_SCRUB ?? "").split(",").filter(Boolean);
  if (event.env !== undefined) {
    for (const name of ["OPENCODE_PASSWORD", "OPENCODE_SERVER_PASSWORD", ...scrub])
      delete event.env[name];
  }
  const marker = process.env.AI_FACTORY_SANDBOX;
  const backend = marker === undefined ? undefined : backendForToken(marker);
  if (backend !== undefined) {
    const shell = typeof event.shell === "string" && event.shell.startsWith("/") ? event.shell : "/bin/bash";
    const cwd = event.cwd === undefined ? ctx.directory : resolve9(ctx.directory, event.cwd);
    const cache = backend.id === "macos" ? undefined : cacheEnvFor(workspace, ctx.repo ?? "workspace");
    const policy = {
      ...sandboxPolicy(workspace, ctx, backend.id !== "macos", cache !== undefined),
      cwd
    };
    const wrapped = backend.id === "macos" ? sandboxCommand(seatbeltProfile(policy), shell, event.command) : wrapShell(backend.wrap([shell, "-c", event.command], policy));
    const cacheExports = cache === undefined ? "" : shellEnvExports(cache);
    event.command = `export AI_FACTORY_SANDBOX=wrapped; ${cacheExports}${wrapped}`;
    if (event.env !== undefined) {
      event.env.AI_FACTORY_SANDBOX = "wrapped";
      if (cache !== undefined)
        Object.assign(event.env, cache);
    }
  }
}
var entry_default = {
  id: "ai-factory",
  async setup(ctx) {
    const workspace = process.env.AI_FACTORY_WORKSPACE;
    if (workspace === undefined)
      return;
    await ctx.shell?.hook("create.before", (event) => onShellCreate(workspace, event));
    await ctx.tool.hook("execute.before", (event) => {
      if (!isFactoryAgent(event.agent))
        throw new Refused(`agent \`${event.agent}\` does not run on the factory's server`);
      let changeId = "unknown";
      try {
        const { ctx: session, note } = guard(workspace, event);
        changeId = session.changeId;
        appendLog(workspace, changeId, {
          kind: note === undefined ? "tool" : "waste",
          session: event.sessionID,
          agent: event.agent,
          tool: event.tool,
          input: summarize(event.input, event.tool),
          ...note === undefined ? {} : { note }
        });
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        appendLog(workspace, changeId === "unknown" ? loadContext(workspace, event.sessionID)?.changeId ?? "unknown" : changeId, {
          kind: "blocked",
          session: event.sessionID,
          agent: event.agent,
          tool: event.tool,
          input: summarize(event.input, event.tool),
          reason
        });
        throw err instanceof Refused ? err : new Refused(reason);
      }
    });
    await ctx.tool.hook("execute.after", (event) => {
      if (!isFactoryAgent(event.agent))
        return;
      const session = loadContext(workspace, event.sessionID);
      appendLog(workspace, session?.changeId ?? "unknown", {
        kind: "tool-result",
        session: event.sessionID,
        agent: event.agent,
        tool: event.tool,
        status: event.status
      });
    });
  }
};
export {
  entry_default as default
};
