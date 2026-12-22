import {
  applyEdits,
  type Edit,
  type FormattingOptions,
  findNodeAtLocation,
  type JSONPath,
  modify,
  type Node,
  type ParseError,
  parse,
  parseTree,
  printParseErrorCode,
  stripComments,
} from "jsonc-parser/lib/esm/main.js"; // ESM build: the UMD one breaks bundling

/**
 * JSONC helpers. Edits go through jsonc-parser's `modify`, which only rewrites the touched
 * value, so comments and formatting elsewhere in the file survive.
 */

export interface JsoncParseResult {
  readonly value: unknown;
  /** Human-readable "line:col message" entries; empty when the text parsed cleanly. */
  readonly errors: readonly string[];
}

export function parseJsonc(text: string): JsoncParseResult {
  const raw: ParseError[] = [];
  const value: unknown = parse(text, raw, { allowTrailingComma: true, disallowComments: false });
  const errors = raw.map((e) => {
    const { line, col } = lineCol(text, e.offset);
    return `${line}:${col} ${printParseErrorCode(e.error)}`;
  });
  return { value, errors };
}

function lineCol(text: string, offset: number): { line: number; col: number } {
  const before = text.slice(0, offset).split("\n");
  return { line: before.length, col: (before.at(-1)?.length ?? 0) + 1 };
}

/** Guesses the file's indentation so inserted values match it. */
export function detectFormatting(text: string): FormattingOptions {
  const indented = text.split("\n").find((line) => /^[ \t]+\S/.test(line));
  if (indented?.startsWith("\t")) return { insertSpaces: false, tabSize: 1, eol: "\n" };
  const width = indented ? indented.length - indented.trimStart().length : 2;
  return { insertSpaces: true, tabSize: Math.min(Math.max(width, 2), 8), eol: "\n" };
}

/** Sets (or, with `undefined`, removes) the value at `path`. */
export function setJsonc(text: string, path: JSONPath, value: unknown): string {
  const edits = modify(text, path, value, { formattingOptions: detectFormatting(text) });
  return applyEdits(text, edits);
}

/** Appends `value` to the array at `path`. */
export function appendJsonc(text: string, path: JSONPath, value: unknown): string {
  const edits = modify(text, [...path, -1], value, {
    formattingOptions: detectFormatting(text),
    isArrayInsertion: true,
  });
  return applyEdits(text, edits);
}

function parseTreeRoot(text: string): Node | undefined {
  const errors: ParseError[] = [];
  return parseTree(text, errors, { allowTrailingComma: true, disallowComments: false });
}

function objectNodeAt(text: string, path: JSONPath): Node | undefined {
  const root = parseTreeRoot(text);
  if (root === undefined) return undefined;
  const node = path.length === 0 ? root : findNodeAtLocation(root, path);
  return node?.type === "object" ? node : undefined;
}

function lineStartOf(text: string, offset: number): number {
  return text.lastIndexOf("\n", offset - 1) + 1;
}

function lineIndentAt(text: string, offset: number): string | undefined {
  const prefix = text.slice(lineStartOf(text, offset), offset);
  return /^[ \t]*$/.test(prefix) ? prefix : undefined;
}

function lineLeadingWhitespace(text: string, offset: number): string {
  const match = /^[ \t]*/.exec(text.slice(lineStartOf(text, offset)));
  return match?.[0] ?? "";
}

function indentUnit(text: string): string {
  const formatting = detectFormatting(text);
  return formatting.insertSpaces ? " ".repeat(formatting.tabSize ?? 2) : "\t";
}

/**
 * Inserts `"key": <valueText>` into the object at `objectPath` before its closing brace,
 * adding optional `//` comment lines above it. Existing bytes stay untouched.
 */
export function insertJsonProperty(
  text: string,
  objectPath: JSONPath,
  key: string,
  valueText: string,
  comment: readonly string[] = [],
): string {
  const object = objectNodeAt(text, objectPath);
  if (object === undefined) return text;
  const closeOffset = object.offset + object.length - 1;
  const children = object.children ?? [];
  const lastChild = children.at(-1);
  const lastEnd = lastChild === undefined ? undefined : lastChild.offset + lastChild.length;
  const between = lastEnd === undefined ? "" : stripComments(text.slice(lastEnd, closeOffset));
  const trailingComma = lastEnd !== undefined && between.trim().endsWith(",");
  const edits: Edit[] = [];
  if (lastEnd !== undefined && !trailingComma) {
    edits.push({ offset: lastEnd, length: 0, content: "," });
  }
  const propertyText = `${JSON.stringify(key)}: ${valueText}`;
  const multiline = text.slice(object.offset, closeOffset).includes("\n") || comment.length > 0;
  if (multiline) {
    const objectIndent = lineLeadingWhitespace(text, object.offset);
    const existingIndent = children
      .map((child) => lineIndentAt(text, child.offset))
      .find((indent) => indent !== undefined);
    const propertyIndent = existingIndent ?? `${objectIndent}${indentUnit(text)}`;
    const commentText = comment.map((line) => `${propertyIndent}${line}`).join("\n");
    const propertyLine = `${propertyIndent}${propertyText}`;
    const body = comment.length > 0 ? `${commentText}\n${propertyLine}` : propertyLine;
    const closeLineStart = lineStartOf(text, closeOffset);
    if (/^[ \t]*$/.test(text.slice(closeLineStart, closeOffset))) {
      edits.push({ offset: closeLineStart, length: 0, content: `${body}\n` });
    } else {
      edits.push({ offset: closeOffset, length: 0, content: `\n${body}\n${objectIndent}` });
    }
  } else {
    const before = closeOffset > 0 ? text[closeOffset - 1] : undefined;
    const spaced = before === " " || before === "\t" || before === "\n";
    edits.push({
      offset: closeOffset,
      length: 0,
      content: `${spaced ? "" : " "}${propertyText} `,
    });
  }
  return applyEdits(text, edits);
}

/**
 * Inserts missing `//` comment lines directly above the property at `path`. Already present
 * comment lines are kept and skipped, so repeated calls are a no-op.
 */
export function insertCommentAbove(
  text: string,
  path: JSONPath,
  comment: readonly string[],
): string {
  if (comment.length === 0) return text;
  const root = parseTreeRoot(text);
  if (root === undefined) return text;
  const valueNode = path.length === 0 ? root : findNodeAtLocation(root, path);
  const property = valueNode?.parent;
  if (property?.type !== "property") return text;
  const lineStart = lineStartOf(text, property.offset);
  const indent = text.slice(lineStart, property.offset);
  if (!/^[ \t]*$/.test(indent)) return text;
  const present = new Set<string>();
  let cursor = lineStart;
  while (cursor > 0) {
    const previousEnd = cursor - 1;
    const previousStart = lineStartOf(text, previousEnd);
    const line = text.slice(previousStart, previousEnd).trim();
    if (!line.startsWith("//")) break;
    present.add(line);
    cursor = previousStart;
  }
  const missing = comment.filter((line) => !present.has(line.trim()));
  if (missing.length === 0) return text;
  const inserted = `${missing.map((line) => `${indent}${line}`).join("\n")}\n`;
  return `${text.slice(0, lineStart)}${inserted}${text.slice(lineStart)}`;
}
