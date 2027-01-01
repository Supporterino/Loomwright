/** Eagerly bundled labels and help: kept free of Ink so the CLI stays light. */
import type { BudgetFigures } from "@loomwright/core/budget/accounting";
import type { Phase } from "@loomwright/protocol";
import { formatTokensShort } from "./model/format.ts";
import type { KeyHint } from "./model/view-model.ts";
import type { GlyphSet } from "./theme/glyphs.ts";

export const TUI_SUMMARY = "Watch and drive runs in the terminal";

/** Phase names as the UI spells them; `awaiting-approval` reads as two words. */
export const LABELS: Readonly<Record<Phase, string>> = {
  intake: "intake",
  design: "design",
  "awaiting-approval": "awaiting approval",
  queued: "queued",
  implementing: "implementing",
  reviewing: "reviewing",
  contracts: "contracts",
  "full-suite": "full suite",
  closing: "closing",
  done: "done",
  paused: "paused",
  aborted: "aborted",
};

export const answerRecorded = "recorded — applies at the next step";

/** The run-view toggle's footer label; the toggle reads the same `RunDetail.rewords` value. */
export function rewordsLabel(enabled: boolean): string {
  return enabled ? "rewords on" : "rewords off";
}

export const emptyWorkspace = "No changes exist yet. Press n to start one.";

export const replayNotice = "Replay — read-only; the workspace is not touched.";

/** The land confirmation's central promise: merges happen locally, nothing leaves the machine. */
export const landConfirmNote = "the change branches are merged into their base branches locally";

export function landedNotice(id: string): string {
  return `landed ${id} — the run is gone`;
}

/** The publish confirmation's central promise: branches leave the machine and PRs open. */
export const publishConfirmNote = "the change branches are pushed and pull requests are opened";

/** `p` is inert outside a done run and says why. */
export const publishNeedsDone = "publish needs a done change";

export function publishFinished(id: string): string {
  return `publish ${id} finished`;
}

/** The run-list marker beside the id and summary; only shown when there are any findings. */
export function findingsCount(count: number): string {
  return count === 1 ? "1 finding" : `${count} findings`;
}

/** The run view's words for a run that stopped on spec findings; the view passes the dash. */
export function pausedFindings(dash: string, count: number): string {
  if (count === 1) return `paused ${dash} 1 spec finding needs reword`;
  return `paused ${dash} ${count} spec findings need reword`;
}

/** Spent and effective cap fields for one budget figure, e.g. `850/1.0k tokens (85%)`. */
export function budgetFields(figures: BudgetFigures): readonly string[] {
  const fields: string[] = [];
  const maxTokens = figures.cap.maxTokens;
  if (maxTokens === undefined) {
    fields.push(`${formatTokensShort(figures.spent.tokens)} tokens`);
  } else {
    const percent = figures.percent.tokens ?? 0;
    fields.push(
      `${formatTokensShort(figures.spent.tokens)}/${formatTokensShort(maxTokens)} tokens (${percent}%)`,
    );
  }
  const maxCost = figures.cap.maxCost;
  if (maxCost === undefined) {
    fields.push(`$${figures.spent.cost.toFixed(2)}`);
  } else {
    const percent = figures.percent.cost ?? 0;
    fields.push(`$${figures.spent.cost.toFixed(2)}/$${maxCost.toFixed(2)} (${percent}%)`);
  }
  return fields;
}

/** The warning marker beside budget figures once spend reaches `warnAt`. */
export function budgetWarning(glyphs: GlyphSet): string {
  return `${glyphs.blocked} budget warning`;
}

/** A task-detail budget row: spent, cap, percentage and warning marker. */
export function budgetText(figures: BudgetFigures, glyphs: GlyphSet): string {
  const fields = [...budgetFields(figures)];
  if (figures.warning) fields.push(budgetWarning(glyphs));
  return fields.join(` ${glyphs.bullet} `);
}

/** The run view's words for a run paused because a budget cap was exceeded. */
export function pausedBudget(dash: string): string {
  return `paused ${dash} budget cap exceeded`;
}

/** The diff pane's title; `dash` is the glyph set's dash (`—` or ASCII `-`). */
export function diffTitle(dash: string, id: string): string {
  return `Diff ${dash} ${id}`;
}

export function keyHint(key: string, label: string): KeyHint {
  return { key, label, enabled: true };
}

export function tuiHelp(): string {
  return `Usage: loomwright tui [--replay <file>] [--once] [--ascii]

Watch and drive runs in the terminal. On a terminal the run list opens, newest first.
Without a terminal use \`status --watch\` or \`events --follow\` instead.

  --replay <file>    Render a recorded event stream instead of a workspace
  --once             Render one frame and exit (requires --replay)
  --ascii            Force the ASCII glyph set

Keys on a done run:
  d                  Show the diff
  l                  Land the change locally
  p                  Publish the change (push branches, open pull requests)

Exit codes: 0 ok, 2 invalid flags or an unreadable --replay file.`;
}
