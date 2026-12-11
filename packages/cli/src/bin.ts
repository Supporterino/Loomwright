#!/usr/bin/env node
import { aliasDeprecationNotice } from "./deprecation.ts";
import { askText, askYesNo, runCli } from "./main.ts";

// The executable entry (dist/cli.js). Kept apart from main.ts so importing the CLI never runs it.
const notice = aliasDeprecationNotice(process.argv[1], process.env);
if (notice !== undefined) process.stderr.write(`${notice}\n`);
const code = await runCli(process.argv.slice(2), {
  cwd: process.cwd(),
  out: (text) => process.stdout.write(`${text}\n`),
  err: (text) => process.stderr.write(`${text}\n`),
  tty: process.stdout.isTTY === true,
  ...(process.stdin.isTTY ? { confirm: askYesNo, ask: askText } : {}),
});
// Pipe writes are async on macOS: wait for queued output to reach the OS before exiting.
const flush = (stream: NodeJS.WriteStream): Promise<void> =>
  new Promise((resolve) => stream.write("", () => resolve()));
await Promise.all([flush(process.stdout), flush(process.stderr)]);
process.exit(code);
