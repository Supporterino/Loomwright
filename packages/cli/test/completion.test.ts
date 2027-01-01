import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExitCode } from "@loomwright/core/exit-codes";
import { newRun, saveRun, TaskState } from "@loomwright/core/state/run";
import {
  createSingleRepoFixture,
  type Fixture,
  writeFiles,
} from "../../../test/fixtures/workspaces.ts";
import { cli } from "../../../test/helpers.ts";
import { completeWords } from "../src/completion/engine.ts";
import { completionScript } from "../src/completion/scripts.ts";
import { COMMANDS } from "../src/main.ts";

const values = async (words: readonly string[], cwd: string): Promise<string[]> =>
  (await completeWords(words, cwd)).candidates?.map((candidate) => candidate.value) ?? [];

describe("completion metadata", () => {
  test("every visible command declares its flags and documents them", () => {
    for (const command of COMMANDS.filter((candidate) => candidate.hidden !== true)) {
      expect(command.options).toBeDefined();
      for (const flag of Object.keys(command.options ?? {}))
        expect(command.help).toContain(`--${flag}`);
    }
    expect(COMMANDS.some((command) => command.hidden === true)).toBe(true);
  });

  test("the hidden endpoint is not listed in help", async () => {
    const fx = await createSingleRepoFixture();
    try {
      const help = await cli(fx.root, "--help");
      expect(help.code).toBe(ExitCode.Ok);
      expect(help.out).not.toContain("__complete");
      expect(help.out).toContain("completion");
      expect(help.out).toContain("usage");
    } finally {
      fx.cleanup();
    }
  });
});

describe("completion candidates", () => {
  let fx: Fixture;
  beforeEach(async () => {
    fx = await createSingleRepoFixture();
    writeFiles(fx.root, {
      ".factory/usage/add-x.json": JSON.stringify({
        version: 1,
        changeId: "add-x",
        entries: [],
      }),
    });
    const run = newRun("add-x", "Add a health endpoint");
    run.tasks = [
      TaskState.parse({
        id: "1.1",
        title: "Add the endpoint",
        repo: "app",
        deps: [],
        touches: ["src/**"],
        status: "failed",
      }),
    ];
    saveRun(fx.root, run);
  });
  afterEach(() => fx.cleanup());

  test("scenario: Help and completion list publish", async () => {
    expect(await values([""], fx.root)).toContain("publish");
    expect(await values(["publish", ""], fx.root)).toContain("add-x");
    expect(await values(["publish", "--"], fx.root)).toEqual(
      expect.arrayContaining(["--dry-run", "--no-draft", "--json"]),
    );
  });

  test("commands, global flags and command flags", async () => {
    expect(await values([""], fx.root)).toContain("run");
    expect(await values(["r"], fx.root)).toEqual(
      expect.arrayContaining(["run", "resume", "retry", "rollback", "repoint"]),
    );
    expect(await values(["-"], fx.root)).toEqual(
      expect.arrayContaining(["-C", "-h", "--help", "-V", "--version"]),
    );
    expect(await values(["run", "--"], fx.root)).toEqual(
      expect.arrayContaining([
        "--request",
        "--no-interactive",
        "--rewords",
        "--verbose",
        "--quiet",
      ]),
    );
    expect(await values(["run", "--verbose", "--"], fx.root)).not.toContain("--verbose");
    expect(await values(["run", "--verbose", "--"], fx.root)).toContain("--quiet");
  });

  test("completion offers the flag", async () => {
    expect(await values(["run", "--"], fx.root)).toEqual(
      expect.arrayContaining([
        "--rewords",
        "--request",
        "--no-interactive",
        "--verbose",
        "--quiet",
      ]),
    );
    expect(await values(["resume", "--"], fx.root)).toEqual(
      expect.arrayContaining(["--rewords", "--verbose", "--quiet"]),
    );
  });

  test("an empty word after a command offers flags and positional values", async () => {
    expect(await values(["run", ""], fx.root)).toEqual(
      expect.arrayContaining(["--request", "--no-interactive", "--verbose", "--quiet", "--help"]),
    );
    expect(await values(["run", "--verbose", ""], fx.root)).not.toContain("--verbose");
    expect(await values(["run", "--help", ""], fx.root)).not.toContain("--help");
    expect(await values(["completion", ""], fx.root)).toEqual(
      expect.arrayContaining(["bash", "zsh", "fish", "--install", "--rc", "--help"]),
    );
    // After `--`, words are literals, so no flags are suggested.
    expect(await values(["run", "--", ""], fx.root)).toEqual([]);
  });

  test("value providers and static choices", async () => {
    expect(await values(["completion", ""], fx.root)).toEqual(
      expect.arrayContaining(["bash", "zsh", "fish"]),
    );
    expect(await values(["completion", "z"], fx.root)).toEqual(["zsh"]);
    expect(await values(["status", ""], fx.root)).toContain("add-x");
    expect(await values(["usage", "--change", ""], fx.root)).toContain("add-x");
    expect(await values(["gate", "add-x", "--task", ""], fx.root)).toContain("1.1");
    expect(await values(["retry", "add-x", "--task", ""], fx.root)).toContain("1.1");
    expect(await values(["usage", "--by", ""], fx.root)).toEqual([
      "change",
      "agent",
      "model",
      "day",
    ]);
    expect(await values(["usage", "--by", "change,"], fx.root)).toEqual([
      "change,agent",
      "change,model",
      "change,day",
    ]);
    expect(await values(["bench", ""], fx.root)).toEqual(
      expect.arrayContaining([
        "ponytail",
        "run",
        "compare",
        "list",
        "--runs",
        "--case",
        "--levels",
        "--suite",
      ]),
    );
    expect(await values(["bench", "run", "--"], fx.root)).toEqual(
      expect.arrayContaining(["--suite", "--task", "--repeat", "--max-cost", "--dir"]),
    );
    expect(await values(["bench", "list", "--"], fx.root)).toEqual(
      expect.arrayContaining(["--dir", "--json"]),
    );
    expect(await values(["bench", "ponytail", "--"], fx.root)).toContain("--runs");
    expect(await values(["bench", "--levels", "l"], fx.root)).toEqual(["lite"]);
    expect(await values(["bench", "--levels", "lite,"], fx.root)).toEqual([
      "lite,full",
      "lite,ultra",
    ]);
  });

  test("files and directories use the shell fallback", async () => {
    expect((await completeWords(["run", "--request", ""], fx.root)).fallback).toBe("files");
    expect((await completeWords(["-C", ""], fx.root)).fallback).toBe("dirs");
  });

  test("repo, agent and model values come from the config", async () => {
    const init = await cli(fx.root, "init", "--no-graph");
    if (init.code !== ExitCode.Ok) return; // Tool-less environments still exercise the rest.
    expect(await values(["quick", "--repo", ""], fx.root)).toContain("app");
    expect(await values(["quick", "--agent", ""], fx.root)).toContain("implementer-app");
    expect(await values(["usage", "--model", ""], fx.root)).toContain(
      "anthropic/claude-sonnet-5-5",
    );
  });
});

describe("completion install and scripts", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "loomwright-completion-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  test("prints a script for each shell", async () => {
    const fx = await createSingleRepoFixture();
    try {
      for (const shell of ["bash", "zsh", "fish"] as const) {
        const run = await cli(fx.root, "completion", shell);
        expect(run.code).toBe(ExitCode.Ok);
        expect(run.out).toContain(`__complete ${shell}`);
      }
    } finally {
      fx.cleanup();
    }
    const bash = spawnSync("bash", ["-n"], { input: completionScript("bash"), encoding: "utf8" });
    expect(bash.status).toBe(0);
    if (spawnSync("zsh", ["--version"], { encoding: "utf8" }).status === 0) {
      const zsh = spawnSync("zsh", ["-n"], { input: completionScript("zsh"), encoding: "utf8" });
      expect(zsh.status).toBe(0);
    }
  });

  test("registers both commands and calls loomwright __complete", () => {
    for (const shell of ["bash", "zsh", "fish"] as const) {
      const script = completionScript(shell);
      expect(script).toContain(`loomwright __complete ${shell}`);
      expect(script).toContain("loomwright");
      expect(script).toContain("ai-factory");
    }
    expect(completionScript("bash")).toContain("complete -F _ai_factory_complete loomwright");
    expect(completionScript("bash")).toContain("complete -F _ai_factory_complete ai-factory");
    expect(completionScript("zsh")).toContain("#compdef loomwright ai-factory");
    expect(completionScript("zsh")).toContain("compdef _ai_factory loomwright ai-factory");
    expect(completionScript("fish")).toContain(
      "complete -c loomwright -f -a '(__ai_factory_complete)'",
    );
    expect(completionScript("fish")).toContain(
      "complete -c ai-factory -f -a '(__ai_factory_complete)'",
    );
  });

  test("the bash script forwards each word and falls back to files", () => {
    if (spawnSync("bash", ["--version"], { encoding: "utf8" }).status !== 0) return;
    const harness = `
loomwright() { printf 'ARGC=%s\\n' "$#" >&2; echo candidate; }
compopt() { echo COMPOPT; }
complete() { :; }
${completionScript("bash")}
COMP_WORDS=(loomwright run --req); COMP_CWORD=2; _ai_factory_complete
printf 'REPLY=%s\\n' "\${COMPREPLY[@]}" >&2
loomwright() { echo ":files"; }
COMP_WORDS=(loomwright run --request ""); COMP_CWORD=3; _ai_factory_complete
printf 'FALLBACK=%s\\n' "\${#COMPREPLY[@]}" >&2
`;
    const run = spawnSync("bash", ["-f", "-c", harness], { encoding: "utf8" });
    expect(run.status).toBe(0);
    expect(run.stderr).toContain("ARGC=4");
    expect(run.stderr).toContain("REPLY=candidate");
    expect(run.stdout).toContain("COMPOPT");
    expect(run.stderr).toContain("FALLBACK=0");
  });

  test("the zsh script forwards each word and falls back to files", () => {
    if (spawnSync("zsh", ["--version"], { encoding: "utf8" }).status !== 0) return;
    const harness = `
loomwright() {
  printf 'ARGC=%s\\n' "$#" >&2
  printf '%s\\t%s\\n' "--request" "Read the request from a file"
}
_describe() { print -r -- "DESCRIBE=\${(j:,:)described}" >&2; }
compadd() { print -r -- "COMPADD=\${(j:,:)plain}" >&2; }
_files() { print -r -- "FILES_CALLED" >&2; }
compdef() { :; }
${completionScript("zsh")}
words=(loomwright run --req); CURRENT=3; _ai_factory
loomwright() { print -r -- "plainvalue" }
words=(loomwright completion ""); CURRENT=3; _ai_factory
loomwright() { print -r -- ":files" }
words=(loomwright run --request ""); CURRENT=4; _ai_factory
`;
    const run = spawnSync("zsh", ["-f", "-c", harness], { encoding: "utf8" });
    expect(run.status).toBe(0);
    expect(run.stderr).toContain("ARGC=4");
    expect(run.stderr).toContain("DESCRIBE=--request:Read the request from a file");
    expect(run.stderr).toContain("COMPADD=plainvalue");
    expect(run.stderr).toContain("FILES_CALLED");
  });

  test("installs one idempotent block and preserves the rc file", async () => {
    const fx = await createSingleRepoFixture();
    try {
      const rc = join(dir, "zshrc");
      writeFileSync(rc, "export PATH=$PATH\n");
      const first = await cli(fx.root, "completion", "zsh", "--install", "--rc", rc);
      expect(first.code).toBe(ExitCode.Ok);
      const afterFirst = readFileSync(rc, "utf8");
      expect(afterFirst).toContain("export PATH=$PATH");
      expect(afterFirst).toContain("# >>> loomwright completion >>>");
      expect(afterFirst.match(/# >>> loomwright completion >>>/g)).toHaveLength(1);
      expect(afterFirst).not.toContain("ai-factory completion");
      const second = await cli(fx.root, "completion", "zsh", "--install", "--rc", rc);
      expect(second.code).toBe(ExitCode.Ok);
      expect(readFileSync(rc, "utf8")).toBe(afterFirst);
      expect((await cli(fx.root, "completion", "zsh", "--rc", rc)).code).toBe(ExitCode.Usage);
      expect((await cli(fx.root, "completion", "powershell")).code).toBe(ExitCode.Usage);
    } finally {
      fx.cleanup();
    }
  });

  test("completion install replaces an old rc block", async () => {
    const fx = await createSingleRepoFixture();
    try {
      const rc = join(dir, "zshrc");
      writeFileSync(
        rc,
        "export A=1\n# >>> ai-factory completion >>>\nold\n# <<< ai-factory completion <<<\nexport B=2\n",
      );
      const run = await cli(fx.root, "completion", "zsh", "--install", "--rc", rc);
      expect(run.code).toBe(ExitCode.Ok);
      const text = readFileSync(rc, "utf8");
      expect(text.match(/# >>> loomwright completion >>>/g)).toHaveLength(1);
      expect(text).not.toContain("ai-factory completion");
      expect(text).not.toContain("old\n");
      expect(text.startsWith("export A=1\n# >>> loomwright completion >>>\n")).toBe(true);
      expect(text.endsWith("# <<< loomwright completion <<<\nexport B=2\n")).toBe(true);
      const again = await cli(fx.root, "completion", "zsh", "--install", "--rc", rc);
      expect(again.code).toBe(ExitCode.Ok);
      expect(readFileSync(rc, "utf8")).toBe(text);
      expect(readdirSync(dir)).toEqual(["zshrc"]);
    } finally {
      fx.cleanup();
    }
  });

  test("a malformed new block stops instead of overwriting the file", async () => {
    const fx = await createSingleRepoFixture();
    try {
      const rc = join(dir, "zshrc");
      writeFileSync(rc, "# >>> loomwright completion >>>\nold\n");
      const run = await cli(fx.root, "completion", "zsh", "--install", "--rc", rc);
      expect(run.code).toBe(ExitCode.Precondition);
      expect(readFileSync(rc, "utf8")).toContain("old");
    } finally {
      fx.cleanup();
    }
  });

  test("a malformed block stops instead of overwriting the file", async () => {
    const fx = await createSingleRepoFixture();
    try {
      const rc = join(dir, "zshrc");
      writeFileSync(rc, "# >>> ai-factory completion >>>\nold\n");
      const run = await cli(fx.root, "completion", "zsh", "--install", "--rc", rc);
      expect(run.code).toBe(ExitCode.Precondition);
      expect(readFileSync(rc, "utf8")).toContain("old");
    } finally {
      fx.cleanup();
    }
  });
});
