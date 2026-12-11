---
"@loomwright/cli": minor
---

`loomwright reapprove <id> --resume` re-approves the spec and continues the change in the same command. A runtime whose `close()` throws no longer leaves the exited command holding the driver lock, so `resume` right after `reapprove` or `retry` is never refused.
