---
"@loomwright/cli": patch
---

Reconnect to an unreachable opencode server with exponential backoff (1, 2, 4, 8 and 16 seconds)
before raising the transient error that pauses the run. A turn is never sent twice: a POST is only
retried when the connection was refused. An abort ends the wait at once.
