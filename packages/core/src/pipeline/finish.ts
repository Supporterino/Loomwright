import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { changeShortcuts } from "../addons/shortcuts.ts";
import { isSpecPath } from "../approval/approval.ts";
import { maybeExport } from "../artifacts/export.ts";
import { sessionInstructionPaths } from "../config/instructions.ts";
import { repoLanguages } from "../config/schema.ts";
import { artifactSteps } from "../crossrepo/steps.ts";
import { applyMoved, applySync, syncStep } from "../crossrepo/sync.ts";
import { PreconditionError } from "../errors.ts";
import { gitOk } from "../exec.ts";
import type { InstallStep } from "../gates/install.ts";
import { type GateReport, runGates } from "../gates/run.ts";
import { commitPaths } from "../git/commit.ts";
import { bumpPointers } from "../git/pointers.ts";
import { changeBranch } from "../git/repo.ts";
import type { Finding, Handoff } from "../handoff/schema.ts";
import { appendLog } from "../logs/log.ts";
import { archiveChange, validateChange } from "../openspec/cli.ts";
import { profilesFor } from "../profiles/index.ts";
import type { RunSummary } from "../scheduler/scheduler.ts";
import { releaseActive } from "../state/active.ts";
import { type RunState, recordTask, TaskState } from "../state/run.ts";
import { opencodeGlobRegExp } from "../tasks/glob.ts";
import { setTaskChecked } from "../tasks/parse.ts";
import { dropAgentSnapshot } from "../update/snapshot.ts";
import { summarizeUsage, usageReport } from "../usage/usage.ts";
import { fence } from "../util/fence.ts";
import type { Pipeline } from "./context.ts";
import {
  cappedSpec,
  emitGateEvent,
  emitGateReport,
  forbidShortcuts,
  gateDefinitions,
  packPath,
  progressLine,
} from "./implement.ts";
import { installFor } from "./install.ts";
import { findingPack, findingTaskTitle, reviewPrompt } from "./prompts.ts";

const MAX_SUITE_ROUNDS = 2;

/** Why a change with spec findings pauses, and how to get past it. */
export const specPauseReason = (id: string, count: number): string =>
  `${count} review finding${count === 1 ? "" : "s"} concern the change's spec; run \`loomwright reword ${id}\` to apply them (or edit it and run \`loomwright reapprove ${id}\`), then \`loomwright resume ${id}\``;

const touchedRepos = (run: RunState): string[] => [...new Set(run.tasks.map((t) => t.repo))];

function addTask(
  p: Pipeline,
  draft: RunState,
  task: Omit<TaskState, "status" | "failures" | "serial" | "history" | "gatesPassed" | "installed">,
): boolean {
  if (draft.tasks.some((t) => t.id === task.id)) return false;
  const state = TaskState.parse({ ...task, status: "pending" });
  recordTask(state, "added", task.kind);
  draft.tasks.push(state);
  p.emit("task.queued", {
    task: { id: state.id, repo: state.repo, title: state.title },
    attempt: state.failures + 1,
  });
  return true;
}

/**
 * §7 step 8: once a repo's tasks merged, its reviewer and tester run in parallel (once per
 * repo). Must/should findings and the tester's work become tasks with their own budget.
 * With `workflow.reviewRounds > 1`, every touched repo is reviewed again after a fix round
 * until a pass reports no code findings or the cap is hit. Returns the number of tasks added.
 */
export async function review(
  p: Pipeline,
  id: string,
): Promise<{ added: number; incomplete: string[] }> {
  const run = p.run(id);
  const touched = touchedRepos(run);
  const cap = p.config.workflow.reviewRounds;
  const first = touched.filter((r) => !run.reviewed.includes(r));
  const again = (run.reReview.length > 0 ? touched : []).filter((r) => !first.includes(r));
  const round = run.reviewRound + 1;
  const incomplete: string[] = [];
  if (first.length === 0 && again.length === 0) {
    if (run.reReview.length > 0) await p.update(id, (d) => (d.reReview = []));
    return { added: 0, incomplete };
  }
  if (round > cap) {
    await p.update(id, (d) => (d.reReview = []));
    if (cap > 1) p.out(`⚠ review round cap (${cap}) reached; remaining findings are in the report`);
    return { added: 0, incomplete };
  }

  const queue = [...new Set([...first, ...again])];
  const firstPass = new Set(first);
  p.out(
    cap === 1
      ? `▶ review + tests: ${queue.join(", ")}`
      : `▶ review round ${round}/${cap}: ${queue.join(", ")}`,
  );
  const spec = cappedSpec(p, id);
  let added = 0;
  let codeFound = false;

  await Promise.all(
    queue.map((name) =>
      p.agents.run(async () => {
        const repo = p.repo(name);
        const base = run.branches[name]?.base ?? "HEAD";
        const res = await p.call({
          changeId: id,
          agent: "reviewer",
          role: "reviewer",
          modelRole: "reviewer",
          context: { directory: p.repoDir(repo), workspace: p.root, repo: name },
          title: `${id} review ${name} round ${round}`,
          step: `review:${name}`,
          prompt: reviewPrompt({
            id,
            repo,
            base,
            head: changeBranch(id),
            spec,
            profiles: profilesFor(repoLanguages(repo)).map((pr) => pr.title),
            instructions: sessionInstructionPaths(p.config, name, repo.path),
          }),
        });
        // No valid handoff (crash, timeout, garbage) is no review: the repo stays queued.
        if (res.handoff === undefined) {
          incomplete.push(`review of ${name} produced no result (${res.problem ?? res.outcome})`);
          return;
        }
        const handoff = res.handoff;
        const findings: Finding[] = handoff.findings ?? [];
        const codeFindings = findings.filter((x) => x.severity !== "nice" && !isSpecPath(x.file));
        const specFindings = findings.filter((x) => x.severity !== "nice" && isSpecPath(x.file));
        if (codeFindings.length > 0) codeFound = true;
        await p.update(id, (d) => {
          d.handoffs[`review:${name}`] = handoff;
          const testGlobs = profilesFor(repoLanguages(repo)).flatMap((pr) => [...pr.testGlobs]);
          const isTest = (f: Finding): boolean =>
            f.file !== undefined && testGlobs.some((g) => opencodeGlobRegExp(g).test(f.file ?? ""));
          const tests = codeFindings.filter(isTest);
          // One task per source finding; all test-file findings share one task.
          const groups: Finding[][] = [
            ...codeFindings.filter((f) => !isTest(f)).map((f) => [f]),
            ...(tests.length > 0 ? [tests] : []),
          ];
          let n = 0;
          for (const group of groups) {
            n++;
            const first = group[0];
            if (first === undefined) continue;
            // Round-scoped: `addTask` drops duplicates, so a fixed id per round would collide.
            const taskId = `fix-${name}-${round}-${n}`;
            const batch = group.length > 1;
            if (
              addTask(p, d, {
                id: taskId,
                title: batch
                  ? `Fix ${group.length} test findings in ${name}`
                  : findingTaskTitle(first),
                repo: name,
                deps: [],
                touches: ["**"],
                kind: "review-fix",
                answers: [],
                gapRounds: 0,
                finding: first,
              })
            )
              added++;
            mkdirSync(join(p.root, ".factory", "context", id), { recursive: true });
            writeFileSync(
              packPath(p.root, id, taskId),
              batch
                ? `These review findings all concern test files; fix them together:\n\n${group.map(findingPack).join("\n\n")}`
                : findingPack(first),
            );
          }
          // The implementer cannot edit the spec; these wait for `reword`/`reapprove`.
          d.specFindings.push(...specFindings);
          if (firstPass.has(name)) {
            if (!d.reviewed.includes(name)) d.reviewed.push(name);
            if (
              addTask(p, d, {
                id: `test-${name}`,
                title: `Ensure every scenario of ${name} has a test`,
                repo: name,
                deps: [],
                touches: ["**"],
                kind: "test",
                answers: [],
                gapRounds: 0,
              })
            )
              added++;
          }
        });
      }),
    ),
  );

  if (incomplete.length > 0) {
    // Retry the whole pass after the pause; a crashed pass does not consume the cap.
    await p.update(id, (d) => {
      d.reReview = touched;
    });
  } else {
    await p.update(id, (d) => {
      d.reviewRound = round;
      d.reReview = codeFound && round < cap ? touched : [];
    });
    if (codeFound && round >= cap && cap > 1)
      p.out(`⚠ review round cap (${cap}) reached; remaining findings are in the report`);
  }

  const specs = p.run(id).specFindings;
  if (specs.length > 0) {
    p.out(
      `  ⚐ ${specs.length} finding${specs.length === 1 ? "" : "s"} concern the spec (not code)`,
    );
    for (const f of specs)
      p.out(
        `    - [${f.severity}] ${f.file ?? "(no file)"}${f.line ? `:${f.line}` : ""} ${f.problem.split("\n")[0] ?? ""}`,
      );
  }
  return { added, incomplete };
}

export interface FullSuiteResult {
  /** Repos whose gates still fail after this pass. */
  readonly failing: readonly string[];
  /** Repos whose dependency install failed; their gates did not run. */
  readonly installFailures: readonly { readonly repo: string; readonly detail: string }[];
}

/**
 * Re-runs every artifact and pin step against the current provider heads. A consumer that
 * differs from what the provider produces (a hand-edited vendored file) gets a sync commit,
 * an `artifact.drift` event and a warning. A failing step is reported as an infrastructure
 * failure (shown by `drive.ts` as a dependency install failure; no round is spent).
 */
async function checkArtifactDrift(
  p: Pipeline,
  id: string,
): Promise<{
  readonly drifted: readonly string[];
  readonly failure?: { readonly repo: string; readonly detail: string };
}> {
  const drifted: string[] = [];
  for (const full of artifactSteps(p.config)) {
    // A consumer no task or sync branched has nothing to drift.
    const consumers = full.consumers.filter((c) => p.run(id).branches[c.repo] !== undefined);
    if (consumers.length === 0) continue;
    const step = { ...full, consumers };
    const result = await syncStep({
      root: p.root,
      config: p.config,
      id,
      step,
      run: p.run(id),
      force: true,
    });
    if (result.status === "skipped") continue;
    if (result.status === "failed") {
      const moved = result.moved ?? [];
      if (moved.length > 0) {
        await p.update(id, (d) => {
          applyMoved(d, result.key, moved);
        });
        for (const c of moved) {
          if (!c.changed) continue;
          drifted.push(c.repo);
          p.emit("artifact.drift", { name: result.name, repo: c.repo, paths: c.paths });
        }
        p.emit("artifact.synced", {
          name: result.name,
          provider: result.provider,
          providerHead: "",
          changed: true,
          consumers: moved.map(({ repo, changed, commit, paths }) => ({
            repo,
            changed,
            ...(commit === undefined ? {} : { commit }),
            paths,
          })),
        });
      }
      const reason = `artifact ${result.name} failed: \`${result.command}\` exited with ${result.exitCode ?? "no exit code"}`;
      p.emit("artifact.failed", {
        name: result.name,
        provider: result.provider,
        command: result.command,
        exitCode: result.exitCode,
        reason: result.output === "" ? reason : `${reason}\n${result.output}`,
      });
      return {
        drifted,
        failure: {
          repo: result.provider,
          detail: `artifact ${result.name}: \`${result.command}\` exited with ${result.exitCode ?? "no exit code"}`,
        },
      };
    }
    if (!result.changed) continue;
    await p.update(id, (d) => {
      applySync(d, result);
    });
    for (const c of result.consumers) {
      if (!c.changed) continue;
      drifted.push(c.repo);
      p.emit("artifact.drift", { name: result.name, repo: c.repo, paths: c.paths });
      p.out(`⚠ artifact ${result.name} drifted in ${c.repo}`);
    }
    p.emit("artifact.synced", {
      name: result.name,
      provider: result.provider,
      providerHead: result.providerHead,
      changed: true,
      consumers: result.consumers.map(({ repo, changed, commit, paths }) => ({
        repo,
        changed,
        ...(commit === undefined ? {} : { commit }),
        paths,
      })),
    });
  }
  return { drifted };
}

/**
 * §7 step 10: every touched repo installs its lockfile in the checkout it gates, then runs its
 * full gate set on `change/<id>`. A failure becomes a fix task (at most two rounds). An install
 * failure is infrastructure: no gates, no fix task, no round spent. Returns both outcomes.
 */
export async function fullSuite(p: Pipeline, id: string): Promise<FullSuiteResult> {
  const drift = await checkArtifactDrift(p, id);
  if (drift.failure !== undefined) return { failing: [], installFailures: [drift.failure] };
  const run = p.run(id);
  const repos = [
    ...new Set([
      ...touchedRepos(run),
      ...drift.drifted,
      ...Object.values(run.artifacts).flatMap((a) => Object.keys(a.consumers)),
    ]),
  ];
  p.out(`▶ full suite: ${repos.join(", ")}`);
  const failing: string[] = [];
  const installFailures: { repo: string; detail: string }[] = [];
  await Promise.all(
    repos.map(async (name) => {
      const repo = p.repo(name);
      // Install inside the gate slot: layered before `runGates`, so install writes land before
      // the guard's "before" snapshot and gate concurrency also bounds installs.
      type RepoPass =
        | { readonly report: GateReport; readonly installFailure?: undefined }
        | { readonly installFailure: InstallStep; readonly report?: undefined };
      const outcome: RepoPass = await p.gates.run(async () => {
        const installed = await installFor(p, name, repo, p.repoDir(repo));
        if (installed.failure !== undefined) return { installFailure: installed.failure };
        const started = p.progress.now();
        const gated = await runGates({
          root: p.root,
          ...gateDefinitions(p, id),
          repo,
          worktree: p.repoDir(repo),
          mode: "full",
          base: run.branches[name]?.base ?? "HEAD",
          forbidShortcuts: forbidShortcuts(p),
          onGate: (event) => {
            if (p.bound) emitGateEvent(p, id, name, event, { repo: name });
            else p.progress.gate(name, event);
          },
        });
        if (p.bound) emitGateReport(p, name, gated, p.progress.now() - started);
        else p.progress.gatesDone(name, gated, p.progress.now() - started);
        return { report: gated };
      });
      if (outcome.installFailure !== undefined) {
        installFailures.push({
          repo: name,
          detail: outcome.installFailure.detail ?? outcome.installFailure.dir,
        });
        return;
      }
      const report = outcome.report;
      appendLog(p.root, id, {
        kind: "gates",
        repo: name,
        mode: "full",
        passed: report.passed,
        results: report.results.map((r) => ({
          type: r.type,
          status: r.status,
          command: r.command,
        })),
      });
      const output = report.results
        .filter((r) => r.status !== "pass" && r.status !== "skipped")
        .map((r) => `[${r.name ?? r.type}] ${r.command ?? ""}\n${r.output}`)
        .join("\n\n");
      await p.update(id, (d) => {
        d.fullSuite[name] = { passed: report.passed, output };
      });
      if (!report.passed) failing.push(name);
    }),
  );
  if (installFailures.length > 0) return { failing: [], installFailures };
  if (failing.length === 0) return { failing: [], installFailures: [] };
  const rounds = p.run(id).suiteRounds;
  if (rounds >= MAX_SUITE_ROUNDS) return { failing, installFailures: [] };
  await p.update(id, (d) => {
    d.suiteRounds += 1;
    for (const name of failing) {
      const taskId = `suite-${name}-${d.suiteRounds}`;
      addTask(p, d, {
        id: taskId,
        title: `Fix the full-suite failures in ${name}`,
        repo: name,
        deps: [],
        touches: ["**"],
        kind: "suite-fix",
        answers: [],
        gapRounds: 0,
      });
      const t = d.tasks.find((x) => x.id === taskId);
      if (t) t.lastGateOutput = d.fullSuite[name]?.output ?? "";
    }
  });
  return { failing: [], installFailures: [] };
}

function harvest(run: RunState): { risks: string[]; questions: string[]; findings: string[] } {
  const risks: string[] = [];
  const questions: string[] = [];
  const findings: string[] = [];
  for (const [step, value] of Object.entries(run.handoffs)) {
    const h = value as Partial<Handoff>;
    for (const r of h.risks ?? []) risks.push(`${step}: ${r}`);
    for (const q of h.openQuestions ?? []) questions.push(`${step}: ${q}`);
    for (const f of h.findings ?? [])
      findings.push(
        `${step}: [${f.severity}] ${f.file ?? ""}${f.line ? `:${f.line}` : ""} ${f.problem}`,
      );
  }
  return { risks, questions, findings };
}

const reportFile = (root: string, id: string, kind: "final" | "paused"): string =>
  join(root, ".factory", "reports", kind === "final" ? `${id}.md` : `${id}-paused.md`);

/** The pause report (§7 failure semantics): what completed, failed, was cancelled, and what next. */
export function writePauseReport(p: Pipeline, id: string, summary?: RunSummary): string {
  const run = p.run(id);
  const failed = run.tasks.filter((t) => t.status === "failed");
  // A full-suite pause has no scheduler summary: the run state carries the same tallies.
  const ids = (status: TaskState["status"]): string[] =>
    run.tasks.filter((t) => t.status === status).map((t) => t.id);
  const derived: RunSummary = {
    status: run.tasks.every((t) => t.status === "merged") ? "complete" : "paused",
    merged: ids("merged"),
    failed: ids("failed"),
    cancelled: ids("cancelled"),
    pending: ids("pending"),
  };
  const counts = summary ?? derived;
  const suiteFailing = Object.entries(run.fullSuite).filter(([, result]) => !result.passed);
  const nextSteps =
    failed.length > 0
      ? [
          "1. Inspect the failed task's worktree and fix the cause (or change the spec and approve again).",
          `2. \`loomwright retry ${id} --task <task>\` resets the task's retry budget.`,
          `3. \`loomwright resume ${id}\` continues the change.`,
        ]
      : [
          "1. Inspect the output above and fix the cause (or change the spec and approve again).",
          `2. \`loomwright resume ${id}\` continues the change.`,
        ];
  const lines = [
    `# ${id}: paused`,
    "",
    `Reason: ${run.pausedReason ?? "unknown"}`,
    "",
    `- Completed: ${counts.merged.join(", ") || "none"}`,
    `- Failed: ${counts.failed.join(", ") || "none"}`,
    `- Cancelled (depend on a failed task): ${counts.cancelled.join(", ") || "none"}`,
    `- Not started: ${counts.pending.join(", ") || "none"}`,
    "",
    ...failed.flatMap((t) => [
      `## Task ${t.id}: ${t.title} (${t.repo})`,
      "",
      `Error: ${t.lastError ?? ""}`,
      ...(t.worktree ? [`Worktree (kept): ${t.worktree}`] : []),
      ...(t.lastGateOutput ? ["", "Last gate output:", fence(t.lastGateOutput)] : []),
      "",
    ]),
    ...suiteFailing.flatMap(([repo, result]) => [
      `## Full suite: ${repo}`,
      "",
      fence(result.output),
      "",
    ]),
    ...(run.specFindings.length > 0
      ? [
          "## Spec findings (not fixable by an implementer)",
          "",
          ...run.specFindings.map(
            (f) => `- [${f.severity}] ${f.file ?? ""}${f.line ? `:${f.line}` : ""} ${f.problem}`,
          ),
          "",
          `Run \`loomwright reword ${id}\` to let the architect apply them, or edit openspec/changes/${id}/ and run \`loomwright reapprove ${id}\`. Then \`loomwright resume ${id}\`.`,
          "",
        ]
      : []),
    "## Next steps",
    "",
    ...nextSteps,
    "",
    ...usageReport(summarizeUsage(p.root, id)),
  ];
  const file = reportFile(p.root, id, "paused");
  mkdirSync(join(p.root, ".factory", "reports"), { recursive: true });
  writeFileSync(file, lines.join("\n"));
  return file;
}

/** §7 step 11: pointer bumps, archive, report, release. Never pushes. */
/** The archive folder name once `openspec archive` moved the change, else undefined. */
export function archivedName(root: string, id: string): string | undefined {
  if (existsSync(join(root, "openspec", "changes", id))) return undefined;
  const archive = join(root, "openspec", "changes", "archive");
  if (!existsSync(archive)) return undefined;
  return readdirSync(archive)
    .filter((n) => n === id || n.endsWith(`-${id}`))
    .sort()
    .at(-1);
}

export async function close(p: Pipeline, id: string): Promise<string> {
  const run = p.run(id);
  const open = run.tasks.filter((t) => t.status !== "merged");
  if (open.length > 0)
    throw new PreconditionError(
      `cannot close ${id}: tasks not merged: ${open.map((t) => t.id).join(", ")}`,
    );
  p.out("▶ close");

  // Mirror task state into tasks.md (checkboxes are outside the approval hash).
  const tasksFile = join(p.root, "openspec", "changes", id, "tasks.md");
  if (existsSync(tasksFile)) {
    let text = readFileSync(tasksFile, "utf8");
    for (const t of run.tasks.filter((x) => x.kind === "task"))
      text = setTaskChecked(text, t.id, true);
    writeFileSync(tasksFile, text);
  }

  // Each step is recorded once done, so a close resumed after a crash skips it (audit P6).
  if (p.config.layout === "submodules" && !run.pointersBumped) {
    progressLine(p, "normal", "  ⚙ bumping submodule pointers");
    const repos = touchedRepos(run)
      .map((n) => p.repo(n))
      .filter((r) => r.path !== ".");
    const bump = await bumpPointers(p.root, id, repos);
    await p.update(id, (d) => {
      d.pointersBumped = true;
      if (bump === undefined) return;
      d.pointerCommit = bump.commit;
      d.pointers = bump.pointers.map(
        (ptr) => `${ptr.path}: ${ptr.from.slice(0, 12)} → ${ptr.to.slice(0, 12)}`,
      );
    });
  }

  if (p.run(id).archivedAs === undefined) {
    // A crash between `openspec archive` and its commit leaves the moved folder behind.
    let archivedAs = archivedName(p.root, id);
    if (archivedAs === undefined) {
      progressLine(p, "normal", "  ⚙ archiving the spec");
      const issues = await validateChange(p.root, p.root, id);
      if (issues.length > 0)
        throw new PreconditionError(`openspec validate ${id} failed before archive`, issues);
      archivedAs = await archiveChange(p.root, p.root, id);
    }
    const commit = await commitPaths(p.root, ["openspec"], `chore(spec): archive ${id}`, {
      "Change-Id": id,
    });
    const name = archivedAs;
    await p.update(id, (d) => {
      d.archivedAs = name;
      if (commit !== undefined) d.archiveCommit = commit;
    });
  }

  const done = p.run(id);
  const { pointerCommit, pointers, archivedAs, archiveCommit } = done;
  const shortcutLines: string[] = [];
  if (p.config.addons.ponytail.enabled && p.config.addons.ponytail.shortcutComments === "report") {
    for (const name of touchedRepos(done)) {
      const base = done.branches[name]?.base;
      if (base === undefined) continue;
      for (const s of await changeShortcuts(p.repoDir(p.repo(name)), base, changeBranch(id))) {
        shortcutLines.push(`- ${name}:${s.file}:${s.line} — ${s.text}`);
      }
    }
    if (shortcutLines.length > 0) shortcutLines.unshift("## Shortcuts (Ponytail)", "");
    if (shortcutLines.length > 0) shortcutLines.push("");
  }
  const { risks, questions, findings } = harvest(done);
  const repoLines = await Promise.all(
    touchedRepos(done).map(async (name) => {
      const dir = p.repoDir(p.repo(name));
      const head = await gitOk(["rev-parse", "--short=12", changeBranch(id)], { cwd: dir });
      const count = (
        await gitOk(
          ["rev-list", "--count", `${done.branches[name]?.base ?? head}..${changeBranch(id)}`],
          { cwd: dir },
        )
      ).trim();
      return `- ${name}: \`${changeBranch(id)}\` at ${head} (${count} commit${count === "1" ? "" : "s"})`;
    }),
  );
  const lines = [
    `# ${id}: done`,
    "",
    done.summary,
    "",
    "## Branches (local only; nothing was pushed)",
    "",
    ...repoLines,
    `- AI repo: \`${changeBranch(id)}\`${archiveCommit ? ` (archive commit ${archiveCommit.slice(0, 12)})` : ""}`,
    "",
    "## Tasks",
    "",
    ...done.tasks.map(
      (t) =>
        `- [x] ${t.id} (${t.repo}, ${t.kind}): ${t.title}${t.failures > 0 ? ` — ${t.failures} failed attempt${t.failures === 1 ? "" : "s"}` : ""}`,
    ),
    "",
    ...(pointerCommit
      ? [
          "## Submodule pointers (provisional)",
          "",
          ...pointers.map((x) => `- ${x}`),
          "",
          `Push each \`${changeBranch(id)}\` branch and open your MRs. After they merge, run \`loomwright repoint ${id}\` to replace these pointers with the merged commits.`,
          "",
        ]
      : []),
    `## Spec\n\nArchived as \`openspec/changes/archive/${archivedAs}\`.`,
    "",
    ...(findings.length > 0
      ? ["## Review findings", "", ...findings.map((f) => `- ${f}`), ""]
      : []),
    ...(risks.length > 0
      ? ["## Risks and things not checked", "", ...risks.map((r) => `- ${r}`), ""]
      : []),
    ...(questions.length > 0
      ? ["## Open questions", "", ...questions.map((q) => `- ${q}`), ""]
      : []),
    ...shortcutLines,
    ...usageReport(summarizeUsage(p.root, id)),
  ];
  const file = reportFile(p.root, id, "final");
  mkdirSync(join(p.root, ".factory", "reports"), { recursive: true });
  writeFileSync(file, lines.join("\n"));

  await p.update(id, (d) => {
    d.phase = "done";
    d.reportPath = file;
  });
  p.emit("phase.changed", { from: done.phase, to: "done" });
  // A record is a copy, never a precondition: a failure here leaves the run closed and the
  // local files intact, and `loomwright artifacts sync <id>` can retry.
  try {
    const recorded = await maybeExport(p.root, p.config, id);
    if (recorded !== undefined && recorded.written.length > 0)
      p.out(`  ⚙ recorded ${recorded.written.join(", ")}`);
  } catch (err) {
    p.out(
      `warning: could not record artifacts (${err instanceof Error ? err.message : String(err)}); run \`loomwright artifacts sync ${id}\``,
    );
  }
  dropAgentSnapshot(p.root, id);
  await releaseActive(p.root, id);
  p.out(`✓ ${id} done — report: ${file}`);
  return file;
}
