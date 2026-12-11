import { type RunState, recordTask, TaskState } from "../state/run.ts";
import type { DagTask } from "../tasks/dag.ts";

export type Replan =
  | {
      readonly ok: true;
      readonly tasks: TaskState[];
      readonly added: string[];
      readonly replaced: string[];
      readonly removed: string[];
      readonly newRepos: string[];
    }
  | { readonly ok: false; readonly problems: string[] };

/**
 * The run's tasks after `reapprove --allow-plan-change` (design decision 12): merged tasks keep
 * their state and must stay in the plan with the same repo; every other plan task is rebuilt as
 * pending. Follow-up tasks the CLI added (test, review-fix, ...) are not in `tasks.md`, so they
 * are kept as they are, merged or not, after the plan's own tasks.
 */
export function replanTasks(run: RunState, plan: readonly DagTask[]): Replan {
  const planned = new Map(plan.map((t) => [t.id, t]));
  const existing = new Map(run.tasks.map((t) => [t.id, t]));
  const problems: string[] = [];
  const merged = new Map<string, TaskState>();
  for (const task of run.tasks) {
    if (task.status !== "merged" || task.kind !== "task") continue;
    const next = planned.get(task.id);
    if (next === undefined) problems.push(`merged task ${task.id} is missing from tasks.md`);
    else if (next.repo !== task.repo)
      problems.push(
        `merged task ${task.id} changed repo from ${task.repo} to ${next.repo} in tasks.md`,
      );
    else merged.set(task.id, task);
  }
  if (problems.length > 0) return { ok: false, problems };

  const added: string[] = [];
  const replaced: string[] = [];
  const tasks: TaskState[] = plan.map((t) => {
    const kept = merged.get(t.id);
    if (kept !== undefined) return kept;
    (existing.has(t.id) ? replaced : added).push(t.id);
    const fresh = TaskState.parse({
      ...t,
      deps: [...t.deps],
      touches: [...t.touches],
      status: "pending",
    });
    recordTask(fresh, "replanned");
    return fresh;
  });
  const removed: string[] = [];
  const followUps: TaskState[] = [];
  for (const task of run.tasks) {
    if (planned.has(task.id)) continue;
    if (task.kind === "task" && task.status !== "merged") removed.push(task.id);
    else if (task.kind !== "task") followUps.push(task);
  }
  // A dep on a removed task would never be satisfied, so the follow-up would wait forever.
  for (const task of followUps) {
    tasks.push(
      task.deps.some((d) => removed.includes(d))
        ? { ...task, deps: task.deps.filter((d) => !removed.includes(d)) }
        : task,
    );
  }
  const newRepos = [...new Set(plan.map((t) => t.repo))].filter(
    (r) => run.branches[r] === undefined,
  );
  return { ok: true, tasks, added, replaced, removed, newRepos };
}
