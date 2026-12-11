---
"@loomwright/cli": patch
"@loomwright/core": patch
---

`bench run` now stops (`stoppedReason: "interrupted"`) when a timed-out run is still active after the abort, and its temp workspace is removed only after that run has ended.
