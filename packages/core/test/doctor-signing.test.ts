import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FactoryConfig } from "../src/config/schema.ts";
import { checkCommitSigning, doctorSignTimeoutMs } from "../src/doctor/signing.ts";
import { gitOk } from "../src/exec.ts";

setDefaultTimeout(30_000);

const M = "anthropic/claude-sonnet-5-5";
const ENV_KEYS = [
  "LOOMWRIGHT_DOCTOR_SIGN_TIMEOUT_MS",
  "AI_FACTORY_DOCTOR_SIGN_TIMEOUT_MS",
  "GIT_CONFIG_GLOBAL",
  "GIT_CONFIG_NOSYSTEM",
];

const config = FactoryConfig.parse({
  schemaVersion: 3,
  layout: "single",
  repos: [{ name: "app", path: ".", languages: ["typescript"] }],
  models: {
    orchestrator: M,
    architect: M,
    reviewer: M,
    implementer: M,
    tester: M,
    explorer: M,
  },
});

describe("doctor commit signing", () => {
  let tmp: string;
  let repo: string;
  let signer: string;
  const saved = new Map<string, string | undefined>();
  const git = (...args: string[]) => gitOk(args, { cwd: repo, timeoutMs: 20_000 });

  beforeEach(async () => {
    for (const k of ENV_KEYS) saved.set(k, process.env[k]);
    process.env.GIT_CONFIG_GLOBAL = "/dev/null";
    process.env.GIT_CONFIG_NOSYSTEM = "1";
    tmp = mkdtempSync(join(tmpdir(), "doctor-signing-"));
    // Like gpg without user.signingkey: it only finds a key for the workspace's committer email.
    signer = join(tmp, "gpg-by-email");
    writeFileSync(
      signer,
      [
        "#!/bin/sh",
        "cat >/dev/null",
        'case "$*" in *fixture@example.com*) ;; *) echo "gpg: no secret key" >&2; exit 2 ;; esac',
        'echo "[GNUPG:] SIG_CREATED D 1 8 00 1 STUBKEY" >&2',
        "printf '%s\\n' '-----BEGIN PGP SIGNATURE-----' 'stub' '-----END PGP SIGNATURE-----'",
        "",
      ].join("\n"),
    );
    chmodSync(signer, 0o755);
    repo = join(tmp, "app");
    mkdirSync(repo);
    await git("init", "-q", "-b", "main");
    await git("config", "commit.gpgsign", "true");
    await git("config", "gpg.program", signer);
  });

  afterEach(() => {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(tmp, { recursive: true, force: true });
  });

  test("Workspace identity is used for the test commit when no signing key is set", async () => {
    await git("config", "user.name", "Fixture");
    await git("config", "user.email", "fixture@example.com");
    const res = await checkCommitSigning(repo, config);
    expect(res.status).toBe("ok");
  });

  test("Doctor identity is the fallback when the workspace sets none", async () => {
    // No identity configured, so the stub finds no key for doctor@localhost.
    const res = await checkCommitSigning(repo, config);
    expect(res.status).toBe("fail");
    expect(res.detail).toContain("no secret key");
  });
});

describe("commit and doctor signing timeouts under either name (doctor)", () => {
  test("the old name alone sets the doctor signing timeout", () => {
    expect(doctorSignTimeoutMs({ AI_FACTORY_DOCTOR_SIGN_TIMEOUT_MS: "1000" })).toBe(1000);
  });

  test("the new name alone sets the doctor signing timeout", () => {
    expect(doctorSignTimeoutMs({ LOOMWRIGHT_DOCTOR_SIGN_TIMEOUT_MS: "2000" })).toBe(2000);
  });

  test("the new name wins when both are set", () => {
    expect(
      doctorSignTimeoutMs({
        LOOMWRIGHT_DOCTOR_SIGN_TIMEOUT_MS: "2000",
        AI_FACTORY_DOCTOR_SIGN_TIMEOUT_MS: "1000",
      }),
    ).toBe(2000);
  });

  test("neither name gives the 15 s default", () => {
    expect(doctorSignTimeoutMs({})).toBe(15000);
  });
});
