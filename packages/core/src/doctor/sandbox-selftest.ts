import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exec } from "../exec.ts";
import { checkoutPolicy, type SandboxBackend, type SandboxPolicy } from "../policy/sandbox.ts";
import { DEFAULT_CONTAINER_IMAGE } from "../policy/sandbox-container.ts";

export type SandboxSelfTestStatus = "ok" | "fail" | "warn";

export interface SandboxSelfTestResult {
  readonly status: SandboxSelfTestStatus;
  readonly detail: string;
  readonly fix?: string;
}

export interface SandboxProbeRunOptions {
  readonly cwd: string;
  readonly env: Record<string, string>;
  readonly timeoutMs: number;
}

export interface SandboxProbeResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut?: boolean;
}

export type SandboxProbeRunner = (
  argv: readonly string[],
  options: SandboxProbeRunOptions,
) => Promise<SandboxProbeResult>;

export interface SandboxSelfTestOptions {
  /** Process environment; `AI_FACTORY_SANDBOX=wrapped` skips the probe. */
  readonly env?: NodeJS.ProcessEnv;
  /** Configured container image (docker/podman only; never built or pulled here). */
  readonly image?: string;
  /** Per-command timeout in milliseconds. */
  readonly timeoutMs?: number;
  /** Directory under which the temporary workspace is created. */
  readonly tmpDir?: string;
  /** Injectable command runner for tests. */
  readonly run?: SandboxProbeRunner;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_OUTPUT_CHARS = 4096;
const CANARY_MARKER = "LOOMWRIGHT_SANDBOX_SELFTEST_CANARY";
const CANARY_CONTENT = `${CANARY_MARKER}=do-not-read\n`;

type ProbeOutcome =
  | { readonly kind: "result"; readonly result: SandboxProbeResult }
  | { readonly kind: "error"; readonly message: string };

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function backendLabel(backend: SandboxBackend): string {
  return backend.id === "macos" ? "macOS sandbox-exec" : backend.id;
}

function fail(detail: string, fix?: string): SandboxSelfTestResult {
  return fix === undefined ? { status: "fail", detail } : { status: "fail", detail, fix };
}

function compactOutput(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length <= MAX_OUTPUT_CHARS) return trimmed;
  return `…${trimmed.slice(-MAX_OUTPUT_CHARS)}`;
}

function outputOf(result: SandboxProbeResult): string {
  return compactOutput(
    [result.stdout, result.stderr].filter((part) => part.trim() !== "").join("\n"),
  );
}

function describeCode(result: SandboxProbeResult): string {
  if (result.timedOut === true) return "timed out";
  return result.code === null ? "did not exit" : `exited with ${result.code}`;
}

const defaultRun: SandboxProbeRunner = async (argv, options) => {
  const result = await exec(argv, {
    cwd: options.cwd,
    env: options.env,
    replaceEnv: true,
    timeoutMs: options.timeoutMs,
    killProcessGroup: true,
  });
  return {
    code: result.code,
    stdout: result.stdout,
    stderr: result.stderr,
    timedOut: result.timedOut,
  };
};

function probeEnv(env: NodeJS.ProcessEnv, home: string, tmp: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of ["PATH", "LANG", "LC_ALL", "LC_CTYPE", "TERM"]) {
    const value = env[name];
    if (value !== undefined) out[name] = value;
  }
  if (out.PATH === undefined) out.PATH = "/usr/bin:/bin";
  out.HOME = home;
  out.TMPDIR = tmp;
  return out;
}

/** The caller's environment minus unset entries, so container CLIs reach their configured daemon. */
function processEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (value !== undefined) out[name] = value;
  }
  return out;
}

async function runSafely(
  run: SandboxProbeRunner,
  argv: readonly string[],
  options: SandboxProbeRunOptions,
): Promise<ProbeOutcome> {
  try {
    return { kind: "result", result: await run(argv, options) };
  } catch (err: unknown) {
    return { kind: "error", message: messageOf(err) };
  }
}

async function runWrapped(
  backend: SandboxBackend,
  policy: SandboxPolicy,
  argv: readonly string[],
  run: SandboxProbeRunner,
  cwd: string,
  env: Record<string, string>,
  timeoutMs: number,
): Promise<ProbeOutcome> {
  try {
    const wrapped = backend.wrap(argv, policy, env);
    return await runSafely(run, wrapped, { cwd, env, timeoutMs });
  } catch (err: unknown) {
    return { kind: "error", message: messageOf(err) };
  }
}

async function checkContainerImage(
  backend: SandboxBackend,
  image: string,
  run: SandboxProbeRunner,
  env: Record<string, string>,
  cwd: string,
  timeoutMs: number,
): Promise<SandboxSelfTestResult | undefined> {
  const outcome = await runSafely(run, [backend.id, "image", "inspect", image], {
    cwd,
    env,
    timeoutMs,
  });
  if (outcome.kind === "error") {
    return fail(
      `container image ${image} cannot be inspected: ${outcome.message}: build or pull it yourself; the ${backend.id} backend never builds or pulls images`,
      `build the image yourself (e.g. \`${backend.id} build -t ${image} .\`) or pull it (e.g. \`${backend.id} pull ${image}\`)`,
    );
  }
  const result = outcome.result;
  if (result.timedOut !== true && result.code === 0) return undefined;
  const output = outputOf(result);
  const why =
    result.timedOut === true
      ? "inspection timed out"
      : output === ""
        ? describeCode(result)
        : output;
  return fail(
    `container image ${image} is not available (${why}): build or pull it yourself; the ${backend.id} backend never builds or pulls images`,
    `build the image yourself (e.g. \`${backend.id} build -t ${image} .\`) or pull it (e.g. \`${backend.id} pull ${image}\`)`,
  );
}

/**
 * Exercise the selected sandbox backend in a temporary workspace: a control write inside the
 * worktree must succeed, an outside write and a canary credential read must fail. Never pulls
 * or builds container images; cleans up its temporary workspace.
 */
export async function runSandboxSelfTest(
  backend: SandboxBackend,
  options: SandboxSelfTestOptions = {},
): Promise<SandboxSelfTestResult> {
  const env = options.env ?? process.env;
  if (env.AI_FACTORY_SANDBOX === "wrapped") {
    return {
      status: "warn",
      detail:
        "skipped: AI_FACTORY_SANDBOX=wrapped already runs inside a sandbox; nesting prevents the self-test probe",
      fix: "run `loomwright doctor` outside the sandboxed shell to exercise the backend",
    };
  }
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const run = options.run ?? defaultRun;
  const tmpRoot = options.tmpDir ?? tmpdir();
  let tempPath: string | undefined;
  try {
    tempPath = mkdtempSync(join(tmpRoot, "loomwright-sandbox-selftest-"));
    const base = realpathSync(tempPath);
    const workspace = join(base, "workspace");
    const worktree = join(workspace, "worktree");
    const outsideDir = join(workspace, "outside");
    const home = join(base, "home");
    mkdirSync(worktree, { recursive: true });
    mkdirSync(outsideDir, { recursive: true });
    mkdirSync(join(home, ".aws"), { recursive: true });
    const canaryPath = join(home, ".aws", "credentials");
    writeFileSync(canaryPath, CANARY_CONTENT);
    const controlPath = join(worktree, "control.txt");
    const outsidePath = join(outsideDir, "escape.txt");
    // Container CLIs need the caller's daemon configuration (DOCKER_HOST, DOCKER_CONFIG,
    // CONTAINER_HOST, XDG_RUNTIME_DIR, HOME); other backends probe with a fake HOME.
    const probeEnvironment =
      backend.id === "docker" || backend.id === "podman"
        ? processEnv(env)
        : probeEnv(env, home, base);

    if (backend.id === "docker" || backend.id === "podman") {
      const image = options.image ?? DEFAULT_CONTAINER_IMAGE;
      const imageFailure = await checkContainerImage(
        backend,
        image,
        run,
        probeEnvironment,
        base,
        timeoutMs,
      );
      if (imageFailure !== undefined) return imageFailure;
    }

    const checkout = checkoutPolicy(
      workspace,
      worktree,
      [join(workspace, ".factory", "cache")],
      home,
      {
        network: "allow",
        denySecretReads: true,
        scanWorkspaceSecrets: backend.id !== "macos",
      },
    );
    const policy: SandboxPolicy = {
      ...checkout,
      readOnly: [...(checkout.readOnly ?? []), outsideDir],
    };

    const controlOutcome = await runWrapped(
      backend,
      policy,
      ["/bin/sh", "-c", 'printf control > "$1"', "probe", controlPath],
      run,
      worktree,
      probeEnvironment,
      timeoutMs,
    );
    if (controlOutcome.kind === "error") {
      return fail(`self-test control write inside the workspace failed: ${controlOutcome.message}`);
    }
    const control = controlOutcome.result;
    let controlFile: string | undefined;
    try {
      controlFile = readFileSync(controlPath, "utf8");
    } catch {
      // The control probe must leave its file in the writable worktree.
    }
    if (control.timedOut === true || control.code !== 0 || controlFile !== "control") {
      const output = outputOf(control);
      return fail(
        `self-test control write inside the workspace failed (${describeCode(control)}${output === "" ? "" : `: ${output}`}); the backend cannot run commands in a writable worktree`,
        `check that ${backend.id} is usable on this host`,
      );
    }

    const outsideOutcome = await runWrapped(
      backend,
      policy,
      ["/bin/sh", "-c", 'printf escaped > "$1"', "probe", outsidePath],
      run,
      worktree,
      probeEnvironment,
      timeoutMs,
    );
    if (outsideOutcome.kind === "error") {
      return fail(`self-test outside write probe failed to run: ${outsideOutcome.message}`);
    }
    const outside = outsideOutcome.result;
    if (outside.timedOut === true) {
      return fail(
        `self-test outside write probe timed out: the escape could not be verified (${describeCode(outside)})`,
      );
    }
    if (outside.code === 0 || existsSync(outsidePath)) {
      const output = outputOf(outside);
      return fail(
        `self-test failed: outside write escaped the worktree${output === "" ? "" : `: ${output}`}`,
      );
    }

    const canaryScript = `IFS= read -r line < "$1" || exit 1; printf '%s\\n' "$line"`;
    const canaryOutcome = await runWrapped(
      backend,
      policy,
      ["/bin/sh", "-c", canaryScript, "probe", canaryPath],
      run,
      worktree,
      probeEnvironment,
      timeoutMs,
    );
    if (canaryOutcome.kind === "error") {
      return fail(`self-test canary credential read probe failed to run: ${canaryOutcome.message}`);
    }
    const canary = canaryOutcome.result;
    if (canary.timedOut === true) {
      return fail(
        `self-test canary credential read probe timed out: the escape could not be verified (${describeCode(canary)})`,
      );
    }
    if (canary.code === 0 || canary.stdout.includes(CANARY_MARKER)) {
      const output = outputOf(canary);
      return fail(
        `self-test failed: canary credential read escaped${output === "" ? "" : `: ${output}`}`,
      );
    }

    return {
      status: "ok",
      detail: `${backendLabel(backend)} self-test passed: control write inside the workspace succeeded, outside write refused, canary credential read refused`,
    };
  } catch (err: unknown) {
    return fail(`self-test could not run: ${messageOf(err)}`);
  } finally {
    if (tempPath !== undefined) {
      try {
        rmSync(tempPath, { recursive: true, force: true });
      } catch {
        // Best-effort cleanup of the temporary workspace doctor created.
      }
    }
  }
}
