---
"@loomwright/core": patch
"@loomwright/cli": patch
---

`reapprove --allow-plan-change` now re-plans the run before re-stamping the approval, so an interrupted run can be retried instead of losing the plan change.
