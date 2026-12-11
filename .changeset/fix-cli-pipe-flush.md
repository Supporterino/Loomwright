---
"@loomwright/cli": patch
---

Fix piped CLI output being cut off on macOS when the reader is slower than the CLI (for example `loomwright events <id> | less`): the CLI now waits for every stream to drain before it exits.
