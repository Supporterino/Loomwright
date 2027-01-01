import { z } from "zod";
import { PreconditionError } from "../errors.ts";
import { type ExecOptions, type ExecResult, exec } from "../exec.ts";
import { redact as redactSecrets, secretEnvValues } from "../logs/redact.ts";
import { type ForgeAuthMode, resolveToken } from "./auth.ts";
import type {
  ForgeChangeInput,
  ForgeChangeRef,
  ForgeChangeState,
  ForgeChangeStateInput,
  ForgeDescriptionInput,
  ForgeMergedSinceInput,
  ForgeProvider,
  ForgePushInput,
} from "./provider.ts";
import { parseGitHubRemote, remoteUrl } from "./remote.ts";

/** Default REST base URL; a client option, not a config key. */
export const DEFAULT_GITHUB_API_URL = "https://api.github.com";

/** Per-request timeout for the GitHub REST transport. */
const REQUEST_TIMEOUT_MS = 30_000;

/** Page size for the closed pull request listing (`listMergedSince`). */
const PR_PAGE_SIZE = 100;

export type GitHubTransport = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export interface GitHubProviderOptions {
  /** REST base URL (tests point it at 127.0.0.1). */
  readonly baseUrl?: string;
  /** Fetch implementation; defaults to `globalThis.fetch`. */
  readonly transport?: GitHubTransport;
  /** Auth mode; defaults to `"gh-cli"`. Ignored when `token` is set. */
  readonly auth?: ForgeAuthMode;
  /** Pre-resolved token or resolver; skips auth resolution. */
  readonly token?: string | (() => string | Promise<string>);
  /** Environment for auth resolution; defaults to `process.env`. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** `gh` binary override for `auth: "gh-cli"`. */
  readonly ghBin?: string;
  /** Command runner for `pushBranch`; tests capture the argv here. */
  readonly exec?: (command: readonly string[], options: ExecOptions) => Promise<ExecResult>;
}

// GitHub's pull payload has many more fields; these are the ones the client maps.
const PullStateSchema = z.object({
  state: z.string(),
  merged: z.boolean().optional(),
  merged_at: z.string().nullable().optional(),
  updated_at: z.string().optional(),
});
type PullStateFields = z.infer<typeof PullStateSchema>;

const PullSchema = PullStateSchema.extend({
  number: z.number().int().min(1),
  html_url: z.string(),
  draft: z.boolean().optional(),
  title: z.string().optional(),
  body: z.string().nullable().optional(),
});
type Pull = z.infer<typeof PullSchema>;

const PullListSchema = z.array(PullSchema);

interface GitHubChangeRef extends ForgeChangeRef {
  readonly descriptionChanged?: boolean;
}

function stateOf(pull: PullStateFields): ForgeChangeState {
  if (pull.merged === true || (pull.merged_at !== null && pull.merged_at !== undefined)) {
    return "merged";
  }
  return pull.state === "open" ? "open" : "closed";
}

function toRef(repoName: string, pull: Pull, draftFallback?: boolean): ForgeChangeRef {
  const draft = pull.draft ?? draftFallback;
  return {
    repo: repoName,
    number: pull.number,
    url: pull.html_url,
    state: stateOf(pull),
    ...(draft === undefined ? {} : { draft }),
  };
}

function redact(text: string, token: string): string {
  const values = secretEnvValues(process.env);
  return redactSecrets(text, token === "" ? values : [...values, token]);
}

function apiPath(owner: string, repo: string, rest: string): string {
  return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}${rest}`;
}

/** Builds the GitHub REST provider. Only this module knows the GitHub API shape. */
export function createGitHubProvider(options: GitHubProviderOptions = {}): ForgeProvider {
  const baseUrl = (options.baseUrl ?? DEFAULT_GITHUB_API_URL).replace(/\/+$/, "");
  const transport: GitHubTransport = options.transport ?? ((input, init) => fetch(input, init));
  const authMode: ForgeAuthMode = options.auth ?? "gh-cli";
  const env = options.env ?? process.env;
  const run = options.exec ?? exec;

  let tokenPromise: Promise<string> | undefined;

  function token(): Promise<string> {
    const direct = options.token;
    if (typeof direct === "string") return Promise.resolve(direct);
    if (typeof direct === "function") return Promise.resolve().then(() => direct());
    if (tokenPromise === undefined) {
      const authEnv =
        options.ghBin === undefined ? env : { ...env, LOOMWRIGHT_GH_BIN: options.ghBin };
      tokenPromise = resolveToken(authMode, authEnv).catch((err: unknown) => {
        tokenPromise = undefined;
        throw err;
      });
    }
    return tokenPromise;
  }

  async function send(
    tokenValue: string,
    method: string,
    path: string,
    body?: unknown,
  ): Promise<Response> {
    const headers: Record<string, string> = {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${tokenValue}`,
      "X-GitHub-Api-Version": "2022-11-28",
    };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    let response: Response;
    try {
      response = await transport(`${baseUrl}${path}`, {
        method,
        headers,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch (err: unknown) {
      const detail = redact(err instanceof Error ? err.message : String(err), tokenValue);
      throw new PreconditionError(`GitHub API ${method} ${path} failed: ${detail}`, [
        "check your network connection and the forge remote",
      ]);
    }
    if (!response.ok) {
      let detail = "";
      try {
        const raw = await response.text();
        detail = redact(raw, tokenValue).replace(/\s+/g, " ").trim().slice(0, 300);
      } catch {
        // An unreadable error body adds nothing; the status is the failure signal.
      }
      const hint =
        response.status === 401 || response.status === 403
          ? 'check the GitHub token (`gh auth login` for "gh-cli", GITHUB_TOKEN for "env")'
          : "check the forge remote and the GitHub API response";
      throw new PreconditionError(
        `GitHub API ${method} ${path} failed with ${response.status}${detail === "" ? "" : `: ${detail}`}`,
        [hint],
      );
    }
    return response;
  }

  async function parse<T>(response: Response, schema: z.ZodType<T>, what: string): Promise<T> {
    const text = await response.text();
    let raw: unknown;
    try {
      raw = text === "" ? undefined : JSON.parse(text);
    } catch (err: unknown) {
      throw new PreconditionError(
        `GitHub API returned invalid JSON for ${what}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      throw new PreconditionError(`GitHub API returned an unexpected response for ${what}`);
    }
    return parsed.data;
  }

  async function target(input: {
    readonly dir: string;
    readonly remote: string;
  }): Promise<{ readonly owner: string; readonly repo: string }> {
    return parseGitHubRemote(await remoteUrl(input.dir, input.remote));
  }

  async function pushBranch(input: ForgePushInput): Promise<void> {
    const tokenValue = await token();
    const ref = `refs/heads/${input.branch}`;
    // Publish runs in the human's terminal, so the push inherits their environment and a
    // credential helper may prompt for input.
    const result = await run(["git", "push", input.remote, `${ref}:${ref}`], {
      cwd: input.dir,
      timeoutMs: 120_000,
    });
    if (result.code !== 0) {
      const stderr = redact(result.stderr.trim(), tokenValue);
      throw new PreconditionError(`git push to ${input.remote} failed for ${input.branch}`, [
        ...(stderr === "" ? [] : [stderr]),
        "check the remote and your git credentials; the pre-push hook blocks agent pushes",
      ]);
    }
  }

  async function openChange(input: ForgeChangeInput): Promise<ForgeChangeRef> {
    const tokenValue = await token();
    const { owner, repo } = await target(input);
    const head = `${owner}:${input.branch}`;
    const lookup = await send(
      tokenValue,
      "GET",
      apiPath(owner, repo, `/pulls?head=${head}&state=all`),
    );
    const existing = await parse(lookup, PullListSchema, "pull request lookup");
    const current = existing.find((pull) => stateOf(pull) !== "merged");
    if (current === undefined) {
      const merged = existing.find((pull) => stateOf(pull) === "merged");
      if (merged !== undefined) {
        throw new PreconditionError(
          `pull request ${input.repo} #${merged.number} (${merged.html_url}) is already merged`,
          [
            "run `loomwright forge sync` to refresh state, or `loomwright repoint` for the pointer bump",
          ],
        );
      }
    } else {
      const ref: GitHubChangeRef = {
        ...toRef(input.repo, current, input.draft),
        descriptionChanged: current.title !== input.title || (current.body ?? "") !== input.body,
      };
      return ref;
    }
    const createdResponse = await send(tokenValue, "POST", apiPath(owner, repo, "/pulls"), {
      title: input.title,
      body: input.body,
      head: input.branch,
      base: input.base,
      draft: input.draft,
    });
    const created = await parse(createdResponse, PullSchema, "pull request creation");
    if (input.labels.length > 0) {
      await send(tokenValue, "POST", apiPath(owner, repo, `/issues/${created.number}/labels`), {
        labels: [...input.labels],
      });
    }
    if (input.reviewers.length > 0) {
      await send(
        tokenValue,
        "POST",
        apiPath(owner, repo, `/pulls/${created.number}/requested_reviewers`),
        { reviewers: [...input.reviewers] },
      );
    }
    return toRef(input.repo, created, input.draft);
  }

  async function getChangeState(input: ForgeChangeStateInput): Promise<ForgeChangeState> {
    const tokenValue = await token();
    const { owner, repo } = await target(input);
    const response = await send(tokenValue, "GET", apiPath(owner, repo, `/pulls/${input.number}`));
    const pull = await parse(response, PullStateSchema, "pull request");
    return stateOf(pull);
  }

  async function updateDescription(input: ForgeDescriptionInput): Promise<void> {
    const tokenValue = await token();
    const { owner, repo } = await target(input);
    await send(tokenValue, "PATCH", apiPath(owner, repo, `/pulls/${input.number}`), {
      title: input.title,
      body: input.body,
    });
  }

  async function listMergedSince(input: ForgeMergedSinceInput): Promise<ForgeChangeRef[]> {
    const tokenValue = await token();
    const { owner, repo } = await target(input);
    const sinceMs = Date.parse(input.since);
    if (Number.isNaN(sinceMs)) {
      throw new PreconditionError(`invalid ISO timestamp for since: ${input.since}`);
    }
    const merged: ForgeChangeRef[] = [];
    for (let page = 1; ; page += 1) {
      const response = await send(
        tokenValue,
        "GET",
        apiPath(
          owner,
          repo,
          `/pulls?state=closed&sort=updated&direction=desc&per_page=${PR_PAGE_SIZE}&page=${page}`,
        ),
      );
      const pulls = await parse(response, PullListSchema, "merged pull request list");
      for (const pull of pulls) {
        if (stateOf(pull) !== "merged") continue;
        const mergedAt = pull.merged_at;
        if (mergedAt === null || mergedAt === undefined) continue;
        const mergedMs = Date.parse(mergedAt);
        if (!Number.isNaN(mergedMs) && mergedMs >= sinceMs) merged.push(toRef(input.repo, pull));
      }
      if (pulls.length < PR_PAGE_SIZE) break;
      // Sorted by updated desc and updated_at >= merged_at, so once the oldest updated PR on
      // this page predates `since`, no later page can hold a merge at or after it.
      const oldest = pulls[pulls.length - 1];
      const updatedMs =
        oldest?.updated_at === undefined ? Number.NaN : Date.parse(oldest.updated_at);
      if (!Number.isNaN(updatedMs) && updatedMs < sinceMs) break;
    }
    return merged;
  }

  const provider: ForgeProvider = {
    pushBranch,
    openChange,
    getChangeState,
    updateDescription,
    listMergedSince,
  };
  return provider;
}
