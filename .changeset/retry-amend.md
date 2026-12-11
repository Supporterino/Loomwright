---
"@loomwright/cli": minor
---

`loomwright retry` accepts repeatable `--add-touch <glob>` and one of `--answer <text>` or `--answer-file <path>`, records a `task.amended` event and shows both to the next attempt. `retry` now refuses (exit 4) before `approve`, where `tasks.md` is still the task plan.
