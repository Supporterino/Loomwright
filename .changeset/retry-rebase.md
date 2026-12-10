---
"@loomwright/cli": minor
---

Each implementation attempt in a kept task worktree now starts on the current head of the change branch: the factory rebases the task branch onto it (uncommitted work travels along) and records the base in `task.started`, the task's `base` and its history. Work that conflicts is saved to `.factory/runs/<id>/stale/<task>-<attempt>.patch` and the worktree is reset (`task.rebased`).
