import {
  EVENT_TYPES,
  type Phase,
  PROTOCOL_VERSION,
  type RunEvent,
  type TaskStatus,
  type Usage,
} from "./events.ts";

/** The reader's view of a run, rebuilt from the event stream without reading `.factory/`. */
export interface RunSnapshot {
  v: typeof PROTOCOL_VERSION;
  runId: string;
  lastSeq: number;
  phase: Phase | null;
  pausedReason: string | null;
  abortRequested: boolean;
  branches: Record<string, { branch: string; base: string }>;
  tasks: Record<string, { status: TaskStatus; attempt: number }>;
  questions: {
    step: string;
    question: string;
    status: "pending" | "answered" | "skipped" | "unanswered";
    answer?: string;
  }[];
  approval: { specHash: string; specCommit: string; approver: string } | null;
  pendingApproval: { specHash: string; changeDir: string } | null;
  usage: Usage;
  gates: Record<string, { status: string; durationMs: number }>;
}

const ZERO_USAGE: Usage = {
  input: 0,
  output: 0,
  reasoning: 0,
  cacheRead: 0,
  cacheWrite: 0,
  cost: 0,
};

/** An empty snapshot for a run that has emitted nothing yet. */
export function emptySnapshot(runId: string): RunSnapshot {
  return {
    v: PROTOCOL_VERSION,
    runId,
    lastSeq: 0,
    phase: null,
    pausedReason: null,
    abortRequested: false,
    branches: {},
    tasks: {},
    questions: [],
    approval: null,
    pendingApproval: null,
    usage: { ...ZERO_USAGE },
    gates: {},
  };
}

function addUsage(a: Usage, b: Usage): Usage {
  return {
    input: a.input + b.input,
    output: a.output + b.output,
    reasoning: a.reasoning + b.reasoning,
    cacheRead: a.cacheRead + b.cacheRead,
    cacheWrite: a.cacheWrite + b.cacheWrite,
    cost: a.cost + b.cost,
  };
}

const KNOWN_TYPES: ReadonlySet<string> = new Set(EVENT_TYPES);

type SnapshotQuestion = RunSnapshot["questions"][number];

interface QuestionInput {
  step: string;
  question: string;
  status: SnapshotQuestion["status"];
  answer?: string | undefined;
}

function toQuestion(data: QuestionInput): SnapshotQuestion {
  return {
    step: data.step,
    question: data.question,
    status: data.status,
    ...(data.answer === undefined ? {} : { answer: data.answer }),
  };
}

function copySnapshot(snapshot: RunSnapshot): RunSnapshot {
  const branches: RunSnapshot["branches"] = {};
  for (const [repo, info] of Object.entries(snapshot.branches)) branches[repo] = { ...info };
  const tasks: RunSnapshot["tasks"] = {};
  for (const [id, task] of Object.entries(snapshot.tasks)) tasks[id] = { ...task };
  const gates: RunSnapshot["gates"] = {};
  for (const [name, gate] of Object.entries(snapshot.gates)) gates[name] = { ...gate };
  return {
    ...snapshot,
    branches,
    tasks,
    questions: snapshot.questions.map((question) => ({ ...question })),
    approval: snapshot.approval === null ? null : { ...snapshot.approval },
    pendingApproval: snapshot.pendingApproval === null ? null : { ...snapshot.pendingApproval },
    usage: { ...snapshot.usage },
    gates,
  };
}

/**
 * Replays a run's events into a snapshot. Pure and deterministic: it reads only the events,
 * never the filesystem, and copies every map it keeps so the input stays untouched. Passing
 * `from` folds a stream in batches: the result is the same as one pass, and `from` is untouched.
 */
export function reduce(events: readonly RunEvent[], from?: RunSnapshot): RunSnapshot {
  const first = events[0];
  const snapshot = from === undefined ? emptySnapshot(first?.runId ?? "") : copySnapshot(from);

  const upsertTask = (task: { id: string }, status: TaskStatus, attempt?: number): void => {
    const previous = snapshot.tasks[task.id];
    snapshot.tasks[task.id] = { status, attempt: attempt ?? previous?.attempt ?? 0 };
  };

  const upsertQuestion = (data: QuestionInput): void => {
    const record = toQuestion(data);
    const index = snapshot.questions.findIndex(
      (q) => q.step === data.step && q.question === data.question,
    );
    if (index === -1) snapshot.questions.push(record);
    else snapshot.questions[index] = record;
  };

  for (const event of events) {
    // An unknown type is skipped completely, as if the line were absent.
    if (!KNOWN_TYPES.has(event.type)) continue;
    if (event.seq > snapshot.lastSeq) snapshot.lastSeq = event.seq;

    switch (event.type) {
      case "run.started":
        snapshot.phase = event.data.phase;
        break;
      case "run.finished":
        break;
      case "run.paused":
        snapshot.phase = "paused";
        snapshot.pausedReason = event.data.reason;
        break;
      case "run.resumed":
        snapshot.pausedReason = null;
        snapshot.abortRequested = false;
        break;
      case "run.aborted":
        snapshot.phase = "aborted";
        snapshot.abortRequested = true;
        break;
      case "run.branches": {
        const branches: RunSnapshot["branches"] = {};
        for (const [repo, info] of Object.entries(event.data.branches)) {
          branches[repo] = { branch: info.branch, base: info.base };
        }
        snapshot.branches = branches;
        break;
      }
      case "run.pause-requested":
        // Informational: only `run.paused` changes the snapshot.
        break;
      case "phase.changed":
        snapshot.phase = event.data.to;
        // Leaving `paused` drops the reason in the run file, so the replay must drop it too.
        if (event.data.to !== "paused") snapshot.pausedReason = null;
        break;
      case "task.queued":
        upsertTask(event.data.task, "pending", event.data.attempt);
        break;
      case "task.started":
        upsertTask(event.data.task, "running", event.data.attempt);
        break;
      case "task.passed":
        upsertTask(event.data.task, "running", event.data.attempt);
        break;
      case "task.failed":
        upsertTask(event.data.task, "failed", event.data.attempt);
        break;
      case "task.retried":
        upsertTask(event.data.task, "running", event.data.attempt);
        break;
      case "task.blocked":
        upsertTask(event.data.task, "failed", event.data.attempt);
        break;
      case "task.skipped":
        upsertTask(event.data.task, "cancelled");
        break;
      case "task.merging":
        upsertTask(event.data.task, "merging");
        break;
      case "task.merged":
        upsertTask(event.data.task, "merged");
        break;
      case "task.conflict":
        upsertTask(event.data.task, "merging");
        break;
      case "task.requeued":
        upsertTask(event.data.task, "pending");
        break;
      case "task.transient":
        upsertTask(event.data.task, "pending");
        break;
      case "task.interrupted":
        upsertTask(event.data.task, "pending");
        break;
      case "task.waiting":
      case "task.amended":
      case "task.rebased":
        break;
      case "task.removed":
        delete snapshot.tasks[event.data.task.id];
        break;
      case "gate.finished":
        snapshot.gates[event.data.name] = {
          status: event.data.status,
          durationMs: event.data.durationMs,
        };
        break;
      case "question.raised":
      case "question.answered":
        upsertQuestion(event.data);
        break;
      case "approval.pending":
        snapshot.pendingApproval = { ...event.data };
        break;
      case "approval.requested":
        snapshot.approval = {
          specHash: event.data.specHash,
          specCommit: event.data.specCommit,
          approver: "",
        };
        break;
      case "approval.granted":
        snapshot.pendingApproval = null;
        snapshot.approval = {
          specHash: event.data.specHash,
          specCommit: event.data.specCommit,
          approver: event.data.approver,
        };
        break;
      case "usage.delta":
        snapshot.usage = addUsage(snapshot.usage, event.data.usage);
        break;
      // Display-only or non-projection events; `agent.finished.usage` must not reach usage.
      case "budget.warning":
      case "budget.exceeded":
      case "budget.raised":
      case "gate.planned":
      case "gate.started":
      case "gate.report":
      case "gates.refreshed":
      case "agent.started":
      case "agent.finished":
      case "agent.activity":
      case "agent.retry":
      case "install.started":
      case "install.finished":
      case "install.failed":
      case "artifact.synced":
      case "artifact.failed":
      case "artifact.drift":
      case "progress.line":
      case "heartbeat":
      case "forge.published":
      case "forge.pr.opened":
      case "forge.pr.merged":
        break;
      default: {
        const unhandled: never = event;
        throw new Error(`unhandled event: ${String(unhandled)}`);
      }
    }
  }

  return snapshot;
}
