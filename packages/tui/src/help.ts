/** The help panel behind `?`: a static key map, pure so `entry.tsx` owns when it is open. */
import type { KeyInput } from "./model/keys.ts";
import type { PanelView } from "./model/view-model.ts";
import { keyHint } from "./strings.ts";

const HELP_LINES: readonly string[] = [
  "n start a new change",
  "Tab intake text/file mode; cycle the log scope",
  "Enter open the selected run or task; confirm",
  "Esc back out of a panel; cancel",
  "j / k move; PgUp / PgDn page; g / G first or last",
  "L open the activity log; f toggle log follow",
  "a / A approve and run / approve only",
  "w reword",
  "M toggle rewords for the selected run",
  "R reapprove",
  "r resume",
  "x abort",
  "t retry the selected failed task",
  "d diff a done run",
  "l land a done run",
  "p publish a done run",
  "Q questions",
  "? help",
  "q quit",
];

export function helpPanel(): PanelView {
  return {
    kind: "help",
    title: "Help",
    lines: HELP_LINES,
    keys: [keyHint("Esc", "close"), keyHint("q", "quit")],
    notice: null,
  };
}

/** Esc closes the panel; q quits; every other key stays inert. */
export function helpKeys(input: string, key: KeyInput): "close" | "quit" | "none" {
  if (key.escape) return "close";
  if (!key.ctrl && input === "q") return "quit";
  return "none";
}
