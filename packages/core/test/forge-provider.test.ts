import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PreconditionError } from "../src/errors.ts";
import { execOk } from "../src/exec.ts";
import { ExitCode } from "../src/exit-codes.ts";
import { resetForgeAuthCache, resolveToken } from "../src/forge/auth.ts";
import {
  createGitHubProvider,
  DEFAULT_GITHUB_API_URL,
  type GitHubTransport,
} from "../src/forge/github.ts";
import type { ForgeProvider } from "../src/forge/provider.ts";
import { parseGitHubRemote, remoteUrl } from "../src/forge/remote.ts";

const GH_STUB = join(import.meta.dir, "../../../test/fixtures/bin/gh");
const tempDirs: string[] = [];
let repoDir = "";

async function makeGitRepo(remote: string): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "forge-remote-"));
  tempDirs.push(dir);
  await execOk(["git", "init", "-q", "-b", "main"], { cwd: dir });
  await execOk(["git", "remote", "add", "origin", remote], { cwd: dir });
  return dir;
}

beforeAll(async () => {
  repoDir = await makeGitRepo("https://github.com/acme/app.git");
});

afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

afterEach(() => {
  resetForgeAuthCache();
});

interface RecordedRequest {
  readonly method: string;
  readonly url: URL;
  readonly authorization: string | null;
  readonly body: unknown;
}

function fakeTransport(handler: (request: RecordedRequest) => Response | Promise<Response>): {
  transport: GitHubTransport;
  requests: RecordedRequest[];
} {
  const requests: RecordedRequest[] = [];
  const transport: GitHubTransport = async (input, init) => {
    const rawUrl =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const bodyText = typeof init?.body === "string" ? init.body : undefined;
    let body: unknown;
    if (bodyText !== undefined) body = JSON.parse(bodyText);
    const request: RecordedRequest = {
      method: init?.method ?? "GET",
      url: new URL(rawUrl),
      authorization: new Headers(init?.headers).get("authorization"),
      body,
    };
    requests.push(request);
    return handler(request);
  };
  return { transport, requests };
}

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function pullPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const number = typeof overrides.number === "number" ? overrides.number : 12;
  return {
    number,
    html_url: `https://github.com/acme/app/pull/${number}`,
    state: "open",
    draft: true,
    merged_at: null,
    title: "Add health check",
    body: "body",
    ...overrides,
  };
}

function providerFor(transport: GitHubTransport): ForgeProvider {
  return createGitHubProvider({
    baseUrl: "http://127.0.0.1:1",
    transport,
    token: "gho_test",
  });
}

interface FakeServer {
  readonly baseUrl: string;
  readonly requests: { method: string; url: string; authorization: string | null }[];
  stop(): void;
}

function startFakeServer(handler: (request: Request) => Response): FakeServer {
  const requests: { method: string; url: string; authorization: string | null }[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      requests.push({
        method: request.method,
        url: request.url,
        authorization: request.headers.get("authorization"),
      });
      return handler(request);
    },
  });
  return {
    baseUrl: `http://127.0.0.1:${String(server.port)}`,
    requests,
    stop: () => {
      server.stop(true);
    },
  };
}

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "dist") continue;
      sourceFiles(abs, out);
    } else if (entry.isFile() && /\.(ts|tsx|js|jsx)$/.test(entry.name)) {
      out.push(abs);
    }
  }
  return out;
}

function packageSourceFiles(): string[] {
  const packagesRoot = join(import.meta.dir, "../..");
  const files: string[] = [];
  for (const entry of readdirSync(packagesRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const src = join(packagesRoot, entry.name, "src");
    if (existsSync(src)) sourceFiles(src, files);
  }
  return files;
}

describe("remote", () => {
  test("parseGitHubRemote accepts the standard GitHub HTTPS and SSH URLs", () => {
    for (const url of [
      "https://github.com/acme/app.git",
      "https://github.com/acme/app",
      "git@github.com:acme/app.git",
      "ssh://git@github.com/acme/app.git",
    ]) {
      expect(parseGitHubRemote(url)).toEqual({ owner: "acme", repo: "app" });
    }
  });

  test("parseGitHubRemote rejects a non-GitHub host", () => {
    let caught: unknown;
    try {
      parseGitHubRemote("git@github.example.com:acme/app.git");
    } catch (err) {
      caught = err;
    }
    if (!(caught instanceof PreconditionError)) throw new Error("expected PreconditionError");
    expect(caught.exitCode).toBe(ExitCode.Precondition);
    expect(caught.message).toContain("github.example.com");
  });

  test("parseGitHubRemote rejects an unparsable remote", () => {
    expect(() => parseGitHubRemote("not a remote")).toThrow(PreconditionError);
    expect(() => parseGitHubRemote("/tmp/remotes/app.git")).toThrow(PreconditionError);
  });

  test("parseGitHubRemote errors never echo credentials embedded in the remote", () => {
    for (const url of [
      "https://user:ghp_secret@gitlab.example/o/r.git",
      "https://user:ghp_secret@[invalid/o/r.git",
      "user:ghp_secret@gitlab.example:o/r.git",
    ]) {
      let caught: unknown;
      try {
        parseGitHubRemote(url);
      } catch (err) {
        caught = err;
      }
      if (!(caught instanceof PreconditionError)) throw new Error("expected PreconditionError");
      const text = `${caught.message} ${caught.details.join(" ")}`;
      expect(text).not.toContain("ghp_secret");
      expect(text).not.toContain("user:");
    }
  });

  test("remoteUrl reads the configured git remote", async () => {
    expect(await remoteUrl(repoDir, "origin")).toBe("https://github.com/acme/app.git");
  });

  test("remoteUrl with a missing or misnamed remote throws PreconditionError naming the remote", async () => {
    const dir = mkdtempSync(join(tmpdir(), "forge-remote-missing-"));
    tempDirs.push(dir);
    await execOk(["git", "init", "-q", "-b", "main"], { cwd: dir });
    let caught: unknown;
    try {
      await remoteUrl(dir, "upstream");
    } catch (err) {
      caught = err;
    }
    if (!(caught instanceof PreconditionError)) throw new Error("expected PreconditionError");
    expect(caught.exitCode).toBe(ExitCode.Precondition);
    expect(caught.message).toContain("upstream");
    const text = `${caught.message} ${caught.details.join(" ")}`;
    expect(text).toContain("git remote add upstream");
    expect(text).toContain("forge.remote");
  });
});

describe("forge auth", () => {
  test("gh-cli resolves the token from gh once per process", async () => {
    const logDir = mkdtempSync(join(tmpdir(), "forge-gh-log-"));
    tempDirs.push(logDir);
    const log = join(logDir, "gh.log");
    const env = { LOOMWRIGHT_GH_BIN: GH_STUB, GH_STUB_LOG: log };
    expect(await resolveToken("gh-cli", env)).toBe("gho_test");
    expect(await resolveToken("gh-cli", env)).toBe("gho_test");
    expect(readFileSync(log, "utf8").trim().split("\n")).toEqual(["auth token"]);
  });

  test("env mode reads GITHUB_TOKEN", async () => {
    expect(await resolveToken("env", { GITHUB_TOKEN: "gho_env" })).toBe("gho_env");
  });

  test("env mode without GITHUB_TOKEN names the variable and forge.auth", async () => {
    for (const env of [{}, { GITHUB_TOKEN: "" }]) {
      let caught: unknown;
      try {
        await resolveToken("env", env);
      } catch (err) {
        caught = err;
      }
      if (!(caught instanceof PreconditionError)) throw new Error("expected PreconditionError");
      const text = `${caught.message} ${caught.details.join(" ")}`;
      expect(text).toContain("GITHUB_TOKEN");
      expect(text).toContain("forge.auth");
    }
  });

  test("gh-cli missing binary is a precondition error naming the mode and fix", async () => {
    let caught: unknown;
    try {
      await resolveToken("gh-cli", {
        LOOMWRIGHT_GH_BIN: join(tmpdir(), "missing-gh-binary"),
      });
    } catch (err) {
      caught = err;
    }
    if (!(caught instanceof PreconditionError)) throw new Error("expected PreconditionError");
    const text = `${caught.message} ${caught.details.join(" ")}`;
    expect(text).toContain("gh-cli");
    expect(text).toContain("gh auth login");
    expect(text).toContain("forge.auth");
  });

  test("gh-cli empty token output is a precondition error", async () => {
    let caught: unknown;
    try {
      await resolveToken("gh-cli", { LOOMWRIGHT_GH_BIN: GH_STUB, GH_STUB_TOKEN: "" });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(PreconditionError);
    if (caught instanceof PreconditionError) {
      expect(`${caught.message} ${caught.details.join(" ")}`).toContain("gh auth login");
    }
  });
});

describe("github provider", () => {
  test("The GitHub provider satisfies the interface", async () => {
    const calls: RecordedRequest[] = [];
    let pullState: "open" | "merged" | "closed" = "open";
    const transport: GitHubTransport = async (input, init) => {
      const rawUrl =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const url = new URL(rawUrl);
      const method = init?.method ?? "GET";
      const bodyText = typeof init?.body === "string" ? init.body : undefined;
      let body: unknown;
      if (bodyText !== undefined) body = JSON.parse(bodyText);
      calls.push({
        method,
        url,
        authorization: new Headers(init?.headers).get("authorization"),
        body,
      });
      if (
        method === "GET" &&
        url.pathname === "/repos/acme/app/pulls" &&
        url.searchParams.get("head") === "acme:change/h1"
      ) {
        return jsonResponse([]);
      }
      if (method === "POST" && url.pathname === "/repos/acme/app/pulls") {
        return jsonResponse(pullPayload({ number: 12 }));
      }
      if (method === "POST" && url.pathname.endsWith("/labels")) return jsonResponse([]);
      if (method === "POST" && url.pathname.endsWith("/requested_reviewers")) {
        return jsonResponse(pullPayload());
      }
      if (method === "GET" && url.pathname === "/repos/acme/app/pulls/12") {
        return jsonResponse(
          pullPayload({
            number: 12,
            state: pullState === "open" ? "open" : "closed",
            merged_at: pullState === "merged" ? "2027-01-02T00:00:00Z" : null,
          }),
        );
      }
      if (method === "PATCH" && url.pathname === "/repos/acme/app/pulls/12") {
        return jsonResponse(pullPayload({ number: 12 }));
      }
      if (
        method === "GET" &&
        url.pathname === "/repos/acme/app/pulls" &&
        url.searchParams.get("state") === "closed"
      ) {
        return jsonResponse([
          pullPayload({
            number: 9,
            state: "closed",
            merged_at: "2027-01-02T00:00:00Z",
            draft: false,
          }),
          pullPayload({
            number: 8,
            state: "closed",
            merged_at: "2026-12-01T00:00:00Z",
            draft: false,
          }),
          pullPayload({ number: 10, state: "closed", merged_at: null, draft: false }),
        ]);
      }
      return jsonResponse({ message: "unexpected" }, 500);
    };
    const pushes: string[][] = [];
    const provider = createGitHubProvider({
      baseUrl: "http://127.0.0.1:1",
      transport,
      token: "gho_test",
      exec: async (command) => {
        pushes.push([...command]);
        return { command, code: 0, stdout: "", stderr: "", timedOut: false, durationMs: 0 };
      },
    });
    for (const method of [
      "pushBranch",
      "openChange",
      "getChangeState",
      "updateDescription",
      "listMergedSince",
    ] as const) {
      expect(typeof provider[method]).toBe("function");
    }

    await provider.pushBranch({ dir: repoDir, remote: "origin", branch: "change/h1" });
    expect(pushes).toEqual([
      ["git", "push", "origin", "refs/heads/change/h1:refs/heads/change/h1"],
    ]);

    const ref = await provider.openChange({
      repo: "api",
      dir: repoDir,
      remote: "origin",
      branch: "change/h1",
      base: "main",
      title: "Add health check",
      body: "body",
      draft: true,
      labels: ["factory"],
      reviewers: ["alice"],
    });
    expect(ref).toEqual({
      repo: "api",
      number: 12,
      url: "https://github.com/acme/app/pull/12",
      state: "open",
      draft: true,
    });
    const createCall = calls.find(
      (call) => call.method === "POST" && call.url.pathname === "/repos/acme/app/pulls",
    );
    expect(createCall?.body).toEqual({
      title: "Add health check",
      body: "body",
      head: "change/h1",
      base: "main",
      draft: true,
    });
    expect(
      calls.some(
        (call) =>
          call.method === "POST" && call.url.pathname === "/repos/acme/app/issues/12/labels",
      ),
    ).toBe(true);
    expect(
      calls.some(
        (call) =>
          call.method === "POST" &&
          call.url.pathname === "/repos/acme/app/pulls/12/requested_reviewers",
      ),
    ).toBe(true);

    pullState = "open";
    expect(
      await provider.getChangeState({ repo: "api", dir: repoDir, remote: "origin", number: 12 }),
    ).toBe("open");
    pullState = "closed";
    expect(
      await provider.getChangeState({ repo: "api", dir: repoDir, remote: "origin", number: 12 }),
    ).toBe("closed");
    pullState = "merged";
    expect(
      await provider.getChangeState({ repo: "api", dir: repoDir, remote: "origin", number: 12 }),
    ).toBe("merged");

    await provider.updateDescription({
      repo: "api",
      dir: repoDir,
      remote: "origin",
      number: 12,
      title: "Updated",
      body: "Updated body",
    });
    const patch = calls.find((call) => call.method === "PATCH");
    expect(patch?.url.pathname).toBe("/repos/acme/app/pulls/12");
    expect(patch?.body).toEqual({ title: "Updated", body: "Updated body" });

    const merged = await provider.listMergedSince({
      repo: "api",
      dir: repoDir,
      remote: "origin",
      since: "2027-01-01T00:00:00Z",
    });
    expect(merged).toEqual([
      {
        repo: "api",
        number: 9,
        url: "https://github.com/acme/app/pull/9",
        state: "merged",
        draft: false,
      },
    ]);
    for (const call of calls) expect(call.authorization).toBe("Bearer gho_test");
  });

  test("listMergedSince paginates beyond the first page of closed PRs", async () => {
    const { transport, requests } = fakeTransport((request) => {
      if (request.method === "GET" && request.url.pathname === "/repos/acme/app/pulls") {
        const page = request.url.searchParams.get("page");
        if (page === "1") {
          return jsonResponse(
            Array.from({ length: 100 }, (_, index) =>
              pullPayload({
                number: 1000 - index,
                state: "closed",
                merged_at: "2027-01-03T00:00:00Z",
                updated_at: "2027-01-05T00:00:00Z",
                draft: false,
              }),
            ),
          );
        }
        return jsonResponse([
          pullPayload({
            number: 9,
            state: "closed",
            merged_at: "2027-01-02T00:00:00Z",
            updated_at: "2027-01-04T00:00:00Z",
            draft: false,
          }),
        ]);
      }
      return jsonResponse({ message: "unexpected" }, 500);
    });
    const provider = providerFor(transport);
    const merged = await provider.listMergedSince({
      repo: "api",
      dir: repoDir,
      remote: "origin",
      since: "2027-01-01T00:00:00Z",
    });
    expect(merged.map((ref) => ref.number)).toContain(9);
    expect(requests).toHaveLength(2);
  });

  test("listMergedSince compares merged_at as instants across precision and offsets", async () => {
    const { transport } = fakeTransport((request) => {
      if (request.method === "GET" && request.url.pathname === "/repos/acme/app/pulls") {
        return jsonResponse([
          pullPayload({
            number: 1,
            state: "closed",
            merged_at: "2027-01-01T00:00:00.000Z",
            draft: false,
          }),
          pullPayload({
            number: 2,
            state: "closed",
            merged_at: "2027-01-01T01:00:00+01:00",
            draft: false,
          }),
          pullPayload({
            number: 3,
            state: "closed",
            merged_at: "2026-12-31T23:59:59.999Z",
            draft: false,
          }),
        ]);
      }
      return jsonResponse({ message: "unexpected" }, 500);
    });
    const provider = providerFor(transport);
    const merged = await provider.listMergedSince({
      repo: "api",
      dir: repoDir,
      remote: "origin",
      since: "2027-01-01T00:00:00Z",
    });
    expect(merged.map((ref) => ref.number)).toEqual([1, 2]);
  });

  test("openChange reuses an existing PR when the description is unchanged", async () => {
    const { transport, requests } = fakeTransport((request) => {
      if (request.method === "GET") {
        return jsonResponse([pullPayload({ number: 5, title: "Same", body: "Same body" })]);
      }
      return jsonResponse({ message: "unexpected" }, 500);
    });
    const provider = providerFor(transport);
    const ref = await provider.openChange({
      repo: "api",
      dir: repoDir,
      remote: "origin",
      branch: "change/h1",
      base: "main",
      title: "Same",
      body: "Same body",
      draft: true,
      labels: [],
      reviewers: [],
    });
    expect(ref.descriptionChanged).toBe(false);
    expect(ref.number).toBe(5);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url.pathname).toBe("/repos/acme/app/pulls");
    expect(requests[0]?.url.searchParams.get("head")).toBe("acme:change/h1");
    expect(requests[0]?.url.searchParams.get("state")).toBe("all");
  });

  test("openChange returns an existing PR whose description differs without patching", async () => {
    const { transport, requests } = fakeTransport((request) => {
      if (request.method === "GET") {
        return jsonResponse([pullPayload({ number: 5, title: "Old title", body: "Old body" })]);
      }
      return jsonResponse({ message: "unexpected" }, 500);
    });
    const provider = providerFor(transport);
    const ref = await provider.openChange({
      repo: "api",
      dir: repoDir,
      remote: "origin",
      branch: "change/h1",
      base: "main",
      title: "New title",
      body: "New body",
      draft: true,
      labels: [],
      reviewers: [],
    });
    expect(ref.descriptionChanged).toBe(true);
    expect(ref.number).toBe(5);
    expect(requests.map((request) => request.method)).toEqual(["GET"]);
  });

  test("openChange refuses when the only PR for the head branch is merged", async () => {
    const { transport, requests } = fakeTransport((request) => {
      if (request.method === "GET") {
        return jsonResponse([
          pullPayload({
            number: 5,
            state: "closed",
            merged_at: "2027-01-02T00:00:00Z",
            draft: false,
          }),
        ]);
      }
      return jsonResponse({ message: "unexpected" }, 500);
    });
    const provider = providerFor(transport);
    let caught: unknown;
    try {
      await provider.openChange({
        repo: "api",
        dir: repoDir,
        remote: "origin",
        branch: "change/h1",
        base: "main",
        title: "Add health check",
        body: "body",
        draft: true,
        labels: [],
        reviewers: [],
      });
    } catch (err) {
      caught = err;
    }
    if (!(caught instanceof PreconditionError)) throw new Error("expected PreconditionError");
    expect(caught.exitCode).toBe(ExitCode.Precondition);
    expect(caught.message).toContain("api #5");
    expect(caught.message).toContain("https://github.com/acme/app/pull/5");
    expect(caught.message).toContain("merged");
    expect(requests.map((request) => request.method)).toEqual(["GET"]);
  });

  test("openChange picks the non-merged PR when a merged one shares the head branch", async () => {
    const { transport, requests } = fakeTransport((request) => {
      if (request.method === "GET") {
        return jsonResponse([
          pullPayload({
            number: 4,
            state: "closed",
            merged_at: "2027-01-01T00:00:00Z",
            draft: false,
          }),
          pullPayload({ number: 5, title: "Same", body: "Same body" }),
        ]);
      }
      return jsonResponse({ message: "unexpected" }, 500);
    });
    const provider = providerFor(transport);
    const ref = await provider.openChange({
      repo: "api",
      dir: repoDir,
      remote: "origin",
      branch: "change/h1",
      base: "main",
      title: "Same",
      body: "Same body",
      draft: true,
      labels: [],
      reviewers: [],
    });
    expect(ref.number).toBe(5);
    expect(ref.state).toBe("open");
    expect(requests.map((request) => request.method)).toEqual(["GET"]);
  });

  test("gh-cli resolves the token from gh", async () => {
    const server = startFakeServer(() => jsonResponse(pullPayload({ number: 7 })));
    try {
      const provider = createGitHubProvider({
        baseUrl: server.baseUrl,
        auth: "gh-cli",
        env: { LOOMWRIGHT_GH_BIN: GH_STUB },
      });
      const state = await provider.getChangeState({
        repo: "api",
        dir: repoDir,
        remote: "origin",
        number: 7,
      });
      expect(state).toBe("open");
      expect(server.requests.length).toBeGreaterThan(0);
      for (const request of server.requests) {
        expect(request.authorization).toBe("Bearer gho_test");
      }
      expect(new URL(server.requests[0]?.url ?? "").pathname).toBe("/repos/acme/app/pulls/7");
    } finally {
      server.stop();
    }
  });

  test("env mode without a token", async () => {
    const { transport, requests } = fakeTransport(() => jsonResponse(pullPayload()));
    const pushes: string[][] = [];
    const provider = createGitHubProvider({
      baseUrl: "http://127.0.0.1:1",
      auth: "env",
      env: {},
      transport,
      exec: async (command) => {
        pushes.push([...command]);
        return { command, code: 0, stdout: "", stderr: "", timedOut: false, durationMs: 0 };
      },
    });
    for (const call of [
      () => provider.pushBranch({ dir: repoDir, remote: "origin", branch: "change/h1" }),
      () =>
        provider.openChange({
          repo: "api",
          dir: repoDir,
          remote: "origin",
          branch: "change/h1",
          base: "main",
          title: "Title",
          body: "Body",
          draft: true,
          labels: [],
          reviewers: [],
        }),
    ]) {
      let caught: unknown;
      try {
        await call();
      } catch (err) {
        caught = err;
      }
      if (!(caught instanceof PreconditionError)) throw new Error("expected PreconditionError");
      expect(caught.exitCode).toBe(ExitCode.Precondition);
      const text = `${caught.message} ${caught.details.join(" ")}`;
      expect(text).toContain("GITHUB_TOKEN");
      expect(text).toContain("forge.auth");
    }
    expect(pushes).toHaveLength(0);
    expect(requests).toHaveLength(0);
  });

  test("A 401 does not leak the token", async () => {
    const token = "gho_secret_token_value";
    const server = startFakeServer(() =>
      jsonResponse({ message: `bad credentials for Bearer ${token}` }, 401),
    );
    try {
      const provider = createGitHubProvider({
        baseUrl: server.baseUrl,
        auth: "gh-cli",
        ghBin: GH_STUB,
        env: { GH_STUB_TOKEN: token },
      });
      let caught: unknown;
      try {
        await provider.getChangeState({
          repo: "api",
          dir: repoDir,
          remote: "origin",
          number: 7,
        });
      } catch (err) {
        caught = err;
      }
      if (!(caught instanceof PreconditionError)) throw new Error("expected PreconditionError");
      const text = [caught.message, ...caught.details, String(caught), JSON.stringify(caught)].join(
        "\n",
      );
      expect(text).not.toContain(token);
      expect(caught.message).toContain("401");
    } finally {
      server.stop();
    }
  });

  test("A stalled GitHub request times out as a precondition error", async () => {
    let seen: AbortSignal | undefined;
    const transport: GitHubTransport = (_input, init) => {
      seen = init?.signal ?? undefined;
      return Promise.reject(
        new DOMException("The operation was aborted due to timeout", "TimeoutError"),
      );
    };
    const provider = providerFor(transport);
    let caught: unknown;
    try {
      await provider.getChangeState({ repo: "api", dir: repoDir, remote: "origin", number: 12 });
    } catch (err) {
      caught = err;
    }
    expect(seen).toBeInstanceOf(AbortSignal);
    if (!(caught instanceof PreconditionError)) throw new Error("expected PreconditionError");
    expect(caught.exitCode).toBe(ExitCode.Precondition);
    expect(caught.message).toMatch(/timeout/i);
  });

  test("Tests never reach the real API", async () => {
    const { transport, requests } = fakeTransport(() => jsonResponse(pullPayload()));
    const provider = providerFor(transport);
    await provider.getChangeState({ repo: "api", dir: repoDir, remote: "origin", number: 12 });
    expect(requests.length).toBeGreaterThan(0);
    for (const request of requests) expect(request.url.hostname).toBe("127.0.0.1");
    const realApi = ["https://api", "github", "com"].join(".");
    for (const file of ["forge-provider.test.ts", "forge-state.test.ts"]) {
      const text = readFileSync(join(import.meta.dir, file), "utf8");
      expect(text).not.toContain(realApi);
    }
  });

  test("the default base URL is the GitHub REST API", () => {
    expect(DEFAULT_GITHUB_API_URL).toBe(["https://api", "github", "com"].join("."));
  });

  test("pushBranch leaves terminal prompts enabled", async () => {
    const envs: (Readonly<Record<string, string>> | undefined)[] = [];
    const provider = createGitHubProvider({
      token: "gho_test",
      exec: async (command, options) => {
        envs.push(options.env);
        return { command, code: 0, stdout: "", stderr: "", timedOut: false, durationMs: 0 };
      },
    });
    await provider.pushBranch({ dir: repoDir, remote: "upstream", branch: "change/h1" });
    expect(envs).toEqual([undefined]);
  });

  test("No bypass flag in the push argv", async () => {
    const captured: string[][] = [];
    const provider = createGitHubProvider({
      token: "gho_test",
      exec: async (command) => {
        captured.push([...command]);
        return { command, code: 0, stdout: "", stderr: "", timedOut: false, durationMs: 0 };
      },
    });
    await provider.pushBranch({ dir: repoDir, remote: "upstream", branch: "change/h1" });
    expect(captured).toEqual([
      ["git", "push", "upstream", "refs/heads/change/h1:refs/heads/change/h1"],
    ]);
    const argv = captured[0]?.slice(1) ?? [];
    expect(argv).toEqual(["push", "upstream", "refs/heads/change/h1:refs/heads/change/h1"]);
    expect(argv).not.toContain("--no-verify");
    expect(argv).not.toContain("--force");
    expect(argv).not.toContain("--force-with-lease");
  });

  test("pushBranch reports a failed push as a precondition error", async () => {
    const provider = createGitHubProvider({
      token: "gho_test",
      exec: async (command) => ({
        command,
        code: 1,
        stdout: "",
        stderr: "rejected by remote",
        timedOut: false,
        durationMs: 1,
      }),
    });
    let caught: unknown;
    try {
      await provider.pushBranch({ dir: repoDir, remote: "origin", branch: "change/h1" });
    } catch (err) {
      caught = err;
    }
    if (!(caught instanceof PreconditionError)) throw new Error("expected PreconditionError");
    expect(caught.exitCode).toBe(ExitCode.Precondition);
    expect(caught.message).toContain("origin");
  });

  test("pushBranch redacts credentials and the token from failed push stderr", async () => {
    const token = "gho_secret_token_value";
    const provider = createGitHubProvider({
      token,
      exec: async (command) => ({
        command,
        code: 1,
        stdout: "",
        stderr: `fatal: unable to access 'https://user:remote_password@github.com/acme/app.git/': authentication failed for ${token}`,
        timedOut: false,
        durationMs: 1,
      }),
    });
    let caught: unknown;
    try {
      await provider.pushBranch({ dir: repoDir, remote: "origin", branch: "change/h1" });
    } catch (err) {
      caught = err;
    }
    if (!(caught instanceof PreconditionError)) throw new Error("expected PreconditionError");
    const text = `${caught.message} ${caught.details.join(" ")}`;
    expect(text).not.toContain("remote_password");
    expect(text).not.toContain("user:");
    expect(text).not.toContain(token);
    expect(text).toContain("origin");
  });

  test("Commands do not import the client", () => {
    const packagesRoot = join(import.meta.dir, "../..");
    const githubFile = join(packagesRoot, "core", "src", "forge", "github.ts");
    // `forge/index.ts` is the single wiring seam that re-exports the provider for commands.
    const indexFile = join(packagesRoot, "core", "src", "forge", "index.ts");
    const files = packageSourceFiles().filter((file) => file !== githubFile && file !== indexFile);
    expect(files.length).toBeGreaterThan(0);
    const forbiddenHost = ["api", "github", "com"].join(".");
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      expect(text.includes(forbiddenHost)).toBe(false);
      const specifiers = [
        ...text.matchAll(/\bfrom\s+["']([^"']+)["']/g),
        ...text.matchAll(/\bimport\s*\(\s*["']([^"']+)["']/g),
      ].map((match) => match[1] ?? "");
      for (const specifier of specifiers) {
        const importsClient =
          /(^|\/)github(?:\.ts)?$/.test(specifier) || specifier.includes("forge/github");
        if (importsClient) {
          throw new Error(`${file} imports the GitHub client: ${specifier}`);
        }
      }
    }
  });

  test("Only the GitHub provider ships", () => {
    const forgeDir = join(import.meta.dir, "../src/forge");
    const files = readdirSync(forgeDir).filter((name) => name.endsWith(".ts"));
    expect(files).toContain("github.ts");
    expect(files.filter((name) => /gitlab/i.test(name))).toEqual([]);
    const creators = files.flatMap((name) => {
      const text = readFileSync(join(forgeDir, name), "utf8");
      return [...text.matchAll(/export function create([A-Za-z0-9]+)Provider/g)].map(
        (match) => match[1],
      );
    });
    expect(creators).toEqual(["GitHub"]);
  });
});
