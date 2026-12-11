#!/usr/bin/env node
import { aliasDeprecationNotice } from "./deprecation.ts";
import { askText, askYesNo, runCli } from "./main.ts";

// The executable entry (dist/cli.js). Kept apart from main.ts so importing the CLI never runs it.

// Pipe writes are async on macOS and `process.exit` drops what is still queued. Bun reports
// `writableLength` 0 while it buffers, so the only reliable signal is `write()` returning false:
// remember a `drain` wait for that stream and await it before exiting.
const draining = new Map<NodeJS.WriteStream, Promise<void>>();
const write = (stream: NodeJS.WriteStream, text: string): void => {
  if (stream.write(text) || draining.has(stream)) return;
  draining.set(
    stream,
    new Promise((resolve) =>
      stream.once("drain", () => {
        draining.delete(stream);
        resolve();
      }),
    ),
  );
};
const flush = async (stream: NodeJS.WriteStream): Promise<void> => {
  for (let wait = draining.get(stream); wait !== undefined; wait = draining.get(stream)) {
    await wait;
  }
  await new Promise<void>((resolve) => stream.write("", () => resolve()));
};

const notice = aliasDeprecationNotice(process.argv[1], process.env);
if (notice !== undefined) write(process.stderr, `${notice}\n`);
const code = await runCli(process.argv.slice(2), {
  cwd: process.cwd(),
  out: (text) => write(process.stdout, `${text}\n`),
  err: (text) => write(process.stderr, `${text}\n`),
  tty: process.stdout.isTTY === true,
  ...(process.stdin.isTTY ? { confirm: askYesNo, ask: askText } : {}),
});
await Promise.all([flush(process.stdout), flush(process.stderr)]);
process.exit(code);
