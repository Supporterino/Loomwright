import { existsSync } from "node:fs";
import { join } from "node:path";
import { specHash } from "../approval/approval.ts";
import { allInstructionPaths } from "../config/instructions.ts";
import { gitOk } from "../exec.ts";
import { branchAiRepo } from "../git/branching.ts";
import { CHANGE_ID, changeBranch, currentBranch, refExists, revParse } from "../git/repo.ts";
import { graphStatus, updateGraph } from "../graph/graph.ts";
import { checkDesign, newChange } from "../openspec/cli.ts";
import { decisionValues } from "../runtime/handoff.ts";
import { readActive } from "../state/active.ts";
import { factoryDir } from "../state/files.ts";
import { type Clarification, loadRun, newRun, saveRun } from "../state/run.ts";
import { recordUsage } from "../usage/usage.ts";
import { inboxAnswerSource } from "./answer.ts";
import {
  type Ask,
  askQuestions,
  keepSettledClarifications,
  normalizePendingClarifications,
  recordPending,
  recordUnanswered,
  specDirFor,
  unansweredQuestions,
  upsertClarifications,
  writeClarifications,
} from "./clarify.ts";
import { ChangeAborted, type Pipeline } from "./context.ts";
import {
  adoptPrompt,
  clarifyPrompt,
  designPrompt,
  designRepairPrompt,
  explorePrompt,
  intakePrompt,
} from "./prompts.ts";

/** Directory holding the change's AI-repo checkout: a draft worktree or the workspace root. */
export function specDir(p: Pipeline, draft: string | undefined): string {
  return specDirFor(p.root, draft);
}

/** The ask function, when clarification is enabled: an injected ask wins over the runtime. */
function asker(p: Pipeline): Ask | undefined {
  if (!p.config.workflow.refine || p.deps.clarify === false) return undefined;
  if (p.deps.ask !== undefined) return p.deps.ask;
  return (question, initial, signal) => p.deps.runtime.ask(question, initial, signal);
}

const questionsLabel = (count: number): string => `${count} question${count === 1 ? "" : "s"}`;

/** Positive `workflow.clarifyTimeoutMinutes` as a per-question millisecond limit; 0 disables it. */
function clarifyTimeoutMs(p: Pipeline): number | undefined {
  const minutes = p.config.workflow.clarifyTimeoutMinutes;
  return minutes > 0 ? minutes * 60_000 : undefined;
}

/** Asks the questions while marking the session as waiting for the heartbeat. */
async function askWithWait(
  p: Pipeline,
  input: {
    readonly ask: Ask;
    readonly step: string;
    readonly sessionStep: string;
    readonly label: string;
    readonly questions: readonly string[];
    /** The run owning `answer` commands in the inbox; absent during intake (no run yet). */
    readonly runId?: string;
  },
): Promise<Clarification[]> {
  const first = input.questions[0];
  if (first === undefined) return [];
  const waiting = (question: string): void =>
    p.progress.waitingStarted({
      step: input.sessionStep,
      label: input.label,
      questionCount: input.questions.length,
      question,
    });
  waiting(first);
  const timeoutMs = clarifyTimeoutMs(p);
  try {
    return await askQuestions({
      ask: input.ask,
      step: input.step,
      questions: input.questions,
      signal: p.deps.signal,
      onQuestion: waiting,
      ...(timeoutMs === undefined
        ? {}
        : {
            timeoutMs,
            onTimeout: () => p.out("  clarify timed out; answer in loomwright tui (Q) and resume"),
          }),
      ...(input.runId === undefined
        ? {}
        : {
            externalAnswers: inboxAnswerSource({
              target: p,
              id: input.runId,
              step: input.step,
              questions: input.questions,
            }),
          }),
    });
  } finally {
    p.progress.waitingEnded(input.sessionStep);
  }
}

/** Emits one clarification as its event; intake replays its records once the stream is bound. */
export function emitQuestion(p: Pipeline, record: Clarification): void {
  p.emit("question.raised", {
    step: record.step,
    question: record.question,
    status: record.status,
    ...(record.answer === undefined ? {} : { answer: record.answer }),
  });
}

function slug(text: string): string {
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 5);
  return words.join("-") || "change";
}

function uniqueId(p: Pipeline, wanted: string): string {
  // A landed change keeps its event log after its run state and spec are gone; reusing its id
  // would make the new run append to that stream instead of starting at seq 1 with run.started.
  const taken = (id: string): boolean =>
    loadRun(p.root, id) !== undefined ||
    existsSync(factoryDir(p.root, "events", `${id}.jsonl`)) ||
    existsSync(join(p.root, "openspec", "changes", id)) ||
    existsSync(join(p.root, ".factory", "drafts", id));
  let id = wanted;
  for (let n = 2; taken(id); n++) id = `${wanted}-${n}`;
  return id;
}

/**
 * §7 step 1: the AI repo branches before design. If another change occupies the checkout
 * (active, or awaiting approval on its branch), the new change is drafted in its own AI-repo
 * worktree under `.factory/drafts/<id>`, from the commit the occupying change started from.
 */
async function branchForDesign(p: Pipeline, id: string): Promise<{ base: string; draft?: string }> {
  const current = await currentBranch(p.root);
  const occupiedBy =
    readActive(p.root)?.changeId ??
    (current?.startsWith("change/") ? current.slice("change/".length) : undefined);
  if (occupiedBy === undefined) {
    const branched = await branchAiRepo(p.root, id);
    return { base: branched.base };
  }
  // The occupying change may have an uncommitted spec in the main checkout; a worktree does not care.
  const base = loadRun(p.root, occupiedBy)?.branches["."]?.base ?? (await revParse(p.root, "HEAD"));
  const draft = `.factory/drafts/${id}`;
  if (!existsSync(join(p.root, draft))) {
    const args = (await refExists(p.root, `refs/heads/${changeBranch(id)}`))
      ? ["worktree", "add", "-q", join(p.root, draft), changeBranch(id)]
      : ["worktree", "add", "-q", "-b", changeBranch(id), join(p.root, draft), base];
    await gitOk(args, { cwd: p.root });
  }
  return { base, draft };
}

/** §7 step 0: intake by the orchestrator, then the AI-repo branch. Returns the change id. */
export async function intake(p: Pipeline, request: string): Promise<string> {
  p.out("▶ intake");
  const repos = p.codeRepos();
  const asked: Clarification[] = [];
  const result = await p.call({
    changeId: "intake",
    agent: "orchestrator",
    role: "orchestrator",
    modelRole: "orchestrator",
    context: { directory: p.root, workspace: p.root },
    title: "intake",
    step: "intake",
    prompt: intakePrompt(request, repos),
    clarify: async (handoff, round) => {
      const questions = unansweredQuestions(handoff, asked, "intake");
      if (questions.length === 0) return undefined;
      const ask = asker(p);
      if (ask === undefined || round > p.config.workflow.clarifyRounds) {
        asked.push(...recordUnanswered("intake", questions));
        return undefined;
      }
      p.out(`▶ clarify: ${questionsLabel(questions.length)} from intake`);
      const records = await askWithWait(p, {
        ask,
        step: "intake",
        sessionStep: "intake",
        label: "intake",
        questions,
      });
      asked.push(...records);
      if (!records.some((record) => record.status !== "unanswered")) return undefined;
      return clarifyPrompt("intake", records);
    },
  });
  const values = result.handoff ? decisionValues(result.handoff) : new Map<string, string>();
  const proposed = values.get("change-id") ?? "";
  const id = uniqueId(p, CHANGE_ID.test(proposed) ? proposed : slug(request));
  const likely = (values.get("repos") ?? "")
    .split(/[,\s]+/)
    .filter((r) => repos.some((x) => x.name === r));

  const run = newRun(id, request, "design");
  run.summary = values.get("summary") ?? request;
  run.likelyRepos = likely;
  run.clarifications = upsertClarifications([], asked);
  if (result.handoff) run.handoffs.intake = result.handoff;
  saveRun(p.root, run);
  // The run file now exists: this is where the stream starts. Everything before (the intake
  // banner, its questions and the orchestrator session) stays terminal-only.
  p.bindRun(id);
  if (p.events.lastSeq === 0) p.events.emit("run.started", { phase: "design" });
  p.flushBudgetWarnings();
  // Intake asked before the run file (and its stream) existed: replay its questions the way
  // `backfillIntakeUsage` replays the intake usage entry, so `reduce` sees them.
  for (const record of run.clarifications) emitQuestion(p, record);
  if (run.clarifications.length > 0) {
    writeClarifications({ root: p.root, id, records: run.clarifications });
  }
  await recordUsage(p.root, id, {
    at: new Date().toISOString(),
    sessionId: result.sessionId,
    agent: "orchestrator",
    role: "orchestrator",
    model: result.model,
    step: "intake",
    kind: "step",
    usage: result.usage,
  });

  const draft = p.budgetExceeded === undefined ? await ensureDesignBranch(p, id) : undefined;
  p.out(`  change ${id}${draft ? ` (drafted in ${draft}; another change is active)` : ""}`);
  return id;
}

/**
 * The AI-repo branch the spec is written on (§7 step 1). Idempotent: a run whose branching
 * failed after intake (a dirty checkout) branches on resume instead of designing on main.
 */
export async function ensureDesignBranch(p: Pipeline, id: string): Promise<string | undefined> {
  const run = p.run(id);
  if (run.branches["."] !== undefined) return run.draft;
  const { base, draft } = await branchForDesign(p, id);
  const updated = await p.update(id, (d) => {
    d.branches["."] = { branch: changeBranch(id), base };
    if (draft !== undefined) d.draft = draft;
  });
  p.emit("run.branches", { branches: updated.branches });
  return draft;
}

/**
 * A crash between persisting a pending clarification and settling it must not leave the run
 * waiting forever: on pick-up every stale `pending` becomes `unanswered` and both files follow.
 */
export async function normalizeStalePending(p: Pipeline, id: string): Promise<void> {
  const run = p.run(id);
  const pending = run.clarifications.filter((record) => record.status === "pending");
  if (pending.length === 0) return;
  const updated = await p.update(id, (d) => {
    d.clarifications = normalizePendingClarifications(d.clarifications);
  });
  writeClarifications({
    root: p.root,
    id,
    specDir: specDir(p, run.draft),
    records: updated.clarifications,
  });
  for (const record of updated.clarifications) {
    if (record.status !== "unanswered") continue;
    if (!pending.some((old) => old.step === record.step && old.question === record.question))
      continue;
    emitQuestion(p, record);
  }
}

/** §7 step 2: explorers in parallel, then the architect, then validation with repair rounds. */
export async function design(p: Pipeline, id: string): Promise<{ ok: boolean; issues: string[] }> {
  p.bindRun(id);
  await ensureDesignBranch(p, id);
  await normalizeStalePending(p, id);
  const run = p.run(id);
  const adopting = run.origin === "openspec" && run.tasks.length === 0;
  const dir = specDir(p, run.draft);
  const repos = p
    .codeRepos()
    .filter((r) => run.likelyRepos.length === 0 || run.likelyRepos.includes(r.name));

  if (graphStatus(p.root).state !== "ok") {
    p.out("▶ graph: building the workspace graph");
    const built = await updateGraph(p.root, { full: true, changeId: id });
    if (!built.ok) p.out(`  ! graph build failed (agents fall back to grep): ${built.error ?? ""}`);
  }
  p.out(`▶ explore: ${repos.map((r) => r.name).join(", ")}`);
  const explorations: Record<string, string> = {};
  // Explorers are context, not a gate: one that fails is noted, the others still count (P20).
  const settled = await Promise.allSettled(
    repos.map((repo) =>
      p.agents.run(async () => {
        const res = await p.call({
          changeId: id,
          agent: "explorer",
          role: "explorer",
          modelRole: "explorer",
          context: { directory: p.repoDir(repo), workspace: dir, repo: repo.name },
          title: `explore ${repo.name}`,
          step: `explore:${repo.name}`,
          prompt: explorePrompt(repo, run.summary),
        });
        explorations[repo.name] =
          res.handoff?.decisions.slice(0, 40).join("\n") ??
          `(explorer failed: ${res.problem ?? "no handoff"})`;
      }),
    ),
  );
  const failures = settled.flatMap((s) => (s.status === "rejected" ? [s.reason as unknown] : []));
  const aborted = failures.find((e) => e instanceof ChangeAborted);
  if (aborted !== undefined) throw aborted;
  // Every explorer down means the runtime is: the architect would fail the same way.
  if (failures.length === repos.length && failures[0] !== undefined) throw failures[0];
  settled.forEach((s, i) => {
    const name = repos[i]?.name;
    if (s.status === "rejected" && name !== undefined)
      explorations[name] =
        `(explorer failed: ${s.reason instanceof Error ? s.reason.message : String(s.reason)})`;
  });

  p.out(`▶ ${adopting ? "adopt" : "design"}: openspec/changes/${id}`);
  await newChange(p.root, dir, id);
  if (run.clarifications.length > 0) {
    writeClarifications({ root: p.root, id, specDir: dir, records: run.clarifications });
  }
  const names = p.codeRepos().map((r) => r.name);
  const sessionStep = adopting ? "adopt" : "design";
  const result = await p.call({
    changeId: id,
    agent: "architect",
    role: "architect",
    modelRole: "architect",
    context: { directory: dir, workspace: dir },
    title: adopting ? `adopt ${id}` : `design ${id}`,
    step: sessionStep,
    prompt: adopting
      ? adoptPrompt({
          id,
          summary: run.summary,
          request: run.request,
          explorations,
          repos: p.codeRepos(),
          contracts: p.config.contracts,
          instructions: allInstructionPaths(p.config),
          preserveProgress: run.preserveProgress,
        })
      : designPrompt({
          id,
          summary: run.summary,
          request: run.request,
          explorations,
          repos: p.codeRepos(),
          contracts: p.config.contracts,
          instructions: allInstructionPaths(p.config),
          clarifications: run.clarifications,
        }),
    clarify: async (handoff, round) => {
      const current = p.run(id).clarifications;
      const questions = unansweredQuestions(handoff, current, "design");
      if (questions.length === 0) return undefined;
      const ask = asker(p);
      let records: Clarification[];
      if (ask === undefined || round > p.config.workflow.clarifyRounds) {
        records = recordUnanswered("design", questions);
      } else {
        p.out(`▶ clarify: ${questionsLabel(questions.length)} from design`);
        const pending = recordPending("design", questions);
        const pendingRun = await p.update(id, (d) => {
          d.clarifications = upsertClarifications(d.clarifications, pending);
        });
        for (const record of pending) emitQuestion(p, record);
        writeClarifications({
          root: p.root,
          id,
          specDir: dir,
          records: pendingRun.clarifications,
        });
        records = await askWithWait(p, {
          ask,
          step: "design",
          sessionStep,
          label: "design",
          questions,
          runId: id,
        });
      }
      let settled: readonly Clarification[] = records;
      const updated = await p.update(id, (d) => {
        settled = keepSettledClarifications(d.clarifications, records);
        d.clarifications = upsertClarifications(d.clarifications, settled);
      });
      for (const record of settled) emitQuestion(p, record);
      writeClarifications({
        root: p.root,
        id,
        specDir: dir,
        records: updated.clarifications,
      });
      if (ask === undefined || !settled.some((record) => record.status !== "unanswered"))
        return undefined;
      return clarifyPrompt("design", settled);
    },
    retry: async (_handoff, attempt) => {
      if (attempt > p.config.gates.maxRetries) return undefined;
      const { issues } = await checkDesign(p.root, dir, id, names, p.config.contracts);
      return issues.length === 0 ? undefined : designRepairPrompt(issues);
    },
  });

  const { issues } = await checkDesign(p.root, dir, id, names, p.config.contracts);
  const from = p.run(id).phase;
  const updated = await p.update(id, (d) => {
    if (result.handoff) d.handoffs.design = result.handoff;
    if (issues.length === 0) {
      d.phase = "awaiting-approval";
      delete d.pausedReason;
    } else {
      d.phase = "paused";
      d.pausedReason = `the spec does not validate (${issues.length} issue${issues.length === 1 ? "" : "s"}); fix it and run approve, or resume`;
    }
  });
  p.emit("phase.changed", {
    from,
    to: updated.phase,
    ...(updated.phase === "paused" && updated.pausedReason !== undefined
      ? { reason: updated.pausedReason }
      : {}),
  });
  if (updated.phase === "paused" && updated.pausedReason !== undefined)
    p.emit("run.paused", { reason: updated.pausedReason });
  if (updated.phase === "awaiting-approval") {
    p.emit("approval.pending", {
      specHash: specHash(dir, id),
      changeDir:
        run.draft === undefined ? `openspec/changes/${id}` : `${run.draft}/openspec/changes/${id}`,
    });
  }
  return { ok: issues.length === 0, issues };
}
