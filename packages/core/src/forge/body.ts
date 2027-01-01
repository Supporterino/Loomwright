import { z } from "zod";

/** The trailing footer embedded in every published PR body. */
export interface ForgeFooter {
  readonly change: string;
  readonly repo: string;
  readonly siblings: Readonly<Record<string, string>>;
}

const ForgeFooterSchema = z.strictObject({
  change: z.string().min(1),
  repo: z.string().min(1),
  siblings: z.record(z.string(), z.string()),
});

const FOOTER_PREFIX = "<!-- loomwright-forge:";
const FOOTER_SUFFIX = "-->";
const FOOTER_PATTERN = /<!--\s*loomwright-forge:\s*(\{[\s\S]*\})\s*-->\s*$/;

/** The first H1 of the report without `# `, or the change id when the report has none. */
export function prTitle(report: string, change: string): string {
  for (const line of report.split("\n")) {
    const match = /^#\s+(.+?)\s*$/.exec(line);
    if (match?.[1] !== undefined && match[1] !== "") return match[1];
  }
  return change;
}

/** The footer as one HTML comment, invisible when the PR body is rendered. */
export function forgeFooter(footer: ForgeFooter): string {
  const json = JSON.stringify({
    change: footer.change,
    repo: footer.repo,
    siblings: footer.siblings,
  });
  return `${FOOTER_PREFIX} ${json} ${FOOTER_SUFFIX}`;
}

/** The report verbatim followed by one trailing footer line. */
export function prBody(report: string, footer: ForgeFooter): string {
  const tail = forgeFooter(footer);
  if (report === "") return tail;
  const separator = report.endsWith("\n") ? "\n" : "\n\n";
  return `${report}${separator}${tail}`;
}

/** Reads the trailing footer from a PR body; undefined when there is none or it is malformed. */
export function parseForgeFooter(body: string): ForgeFooter | undefined {
  const match = FOOTER_PATTERN.exec(body);
  if (match?.[1] === undefined) return undefined;
  let raw: unknown;
  try {
    raw = JSON.parse(match[1]);
  } catch {
    // A malformed footer is treated as absent by the next run.
    return undefined;
  }
  const parsed = ForgeFooterSchema.safeParse(raw);
  if (!parsed.success) return undefined;
  return {
    change: parsed.data.change,
    repo: parsed.data.repo,
    siblings: parsed.data.siblings,
  };
}

/** Alias kept for callers that read the footer by its short name. */
export const parseFooter = parseForgeFooter;
