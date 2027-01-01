import { ExecError, PreconditionError } from "../errors.ts";
import { gitOk } from "../exec.ts";

/** Owner and repository parsed from a GitHub remote URL. */
export interface GitHubRemote {
  readonly owner: string;
  readonly repo: string;
}

const REMOTE_FIX =
  "use a GitHub remote like https://github.com/<owner>/<repo>.git or git@github.com:<owner>/<repo>.git";

const SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;

/** Strips embedded userinfo so credentials never appear in error output. */
function redactRemote(raw: string): string {
  const url = raw.trim();
  const scheme = SCHEME.exec(url);
  if (scheme !== null) {
    const authorityStart = scheme[0].length;
    const end = url.slice(authorityStart).search(/[/?#]/);
    const authorityEnd = end === -1 ? url.length : authorityStart + end;
    const at = url.lastIndexOf("@", authorityEnd - 1);
    return at >= authorityStart ? `${url.slice(0, authorityStart)}${url.slice(at + 1)}` : url;
  }
  const slash = url.indexOf("/");
  const head = slash === -1 ? url : url.slice(0, slash);
  const at = head.lastIndexOf("@");
  return at === -1 ? url : url.slice(at + 1);
}

function invalid(url: string): PreconditionError {
  return new PreconditionError(`cannot parse git remote URL ${JSON.stringify(redactRemote(url))}`, [
    REMOTE_FIX,
  ]);
}

/** Splits a remote URL into host and path, accepting HTTPS, ssh:// and scp-like syntax. */
function splitRemote(url: string): { host: string; path: string } | undefined {
  const trimmed = url.trim();
  if (trimmed === "") return undefined;
  if (SCHEME.test(trimmed)) {
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      // Unparsable URL: reported as an invalid remote below.
      return undefined;
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:" && parsed.protocol !== "ssh:") {
      return undefined;
    }
    return { host: parsed.hostname.toLowerCase(), path: parsed.pathname };
  }
  const match = /^(?:[^@/\s]+@)?([^:/\s]+):(.+)$/.exec(trimmed);
  if (match === null) return undefined;
  const host = match[1];
  const path = match[2];
  if (host === undefined || path === undefined) return undefined;
  return { host: host.toLowerCase(), path };
}

/**
 * Parses `owner/repo` from a standard github.com remote URL. Non-GitHub hosts (GitHub
 * Enterprise) and unparsable URLs are precondition errors (Enterprise is out of scope).
 */
export function parseGitHubRemote(url: string): GitHubRemote {
  const parts = splitRemote(url);
  if (parts === undefined) throw invalid(url);
  if (parts.host !== "github.com") {
    throw new PreconditionError(
      `remote ${JSON.stringify(redactRemote(url))} is on ${parts.host}, not github.com (GitHub Enterprise is not supported)`,
      [REMOTE_FIX],
    );
  }
  const cleaned = parts.path.replace(/^\/+/, "").replace(/\/+$/, "");
  const withoutGit = cleaned.endsWith(".git") ? cleaned.slice(0, -".git".length) : cleaned;
  const slash = withoutGit.indexOf("/");
  if (slash <= 0 || slash === withoutGit.length - 1 || withoutGit.indexOf("/", slash + 1) !== -1) {
    throw invalid(url);
  }
  return { owner: withoutGit.slice(0, slash), repo: withoutGit.slice(slash + 1) };
}

/** The configured URL for `remote`, read with `git remote get-url`. */
export async function remoteUrl(dir: string, remote: string): Promise<string> {
  try {
    return await gitOk(["remote", "get-url", remote], { cwd: dir });
  } catch (err: unknown) {
    // A killed or timed-out git has no exit code: keep that as ExecError.
    if (!(err instanceof ExecError) || err.result.code === null) throw err;
    throw new PreconditionError(
      `git remote ${JSON.stringify(remote)} is not configured in ${dir}`,
      [
        `add it with \`git remote add ${remote} <url>\` or set "forge.remote" to an existing remote`,
      ],
    );
  }
}
