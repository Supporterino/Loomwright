---
"@loomwright/cli": minor
---

Surface clarify waits: a waiting heartbeat with the question repeated and wait time excluded from
agent duration, pending questions recorded in run state and emitted as `question.raised`,
`status`/TUI visibility with inbox answers unblocking a live wait, the optional
`workflow.clarifyTimeoutMinutes` (default 0 = disabled), Ctrl-C resume guidance and stale pending
normalization on resume.
