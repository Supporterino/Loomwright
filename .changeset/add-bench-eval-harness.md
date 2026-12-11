---
"@loomwright/cli": minor
---

Add `loomwright bench run`, `bench compare` and `bench list`: a golden-task eval harness that runs ten fixed
changes in throwaway workspaces, records schema-versioned results with a cost estimate and cap, and flags
regressions between two runs. `bench ponytail` now runs on the same runner and its output is unchanged.
