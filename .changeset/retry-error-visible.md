---
"@loomwright/cli": patch
---

Every `task.retried` event now carries the failure message in `error` (500 characters at most), and the console retry line shows it, with a `loomwright status <id> --task <n>` hint when it was cut.
