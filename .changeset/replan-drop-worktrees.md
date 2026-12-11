---
"@loomwright/cli": patch
---

`reapprove --allow-plan-change` saves the work of replaced and removed tasks as `.factory/runs/<id>/stale/<task>-replanned.patch` before dropping their worktrees and branches.
