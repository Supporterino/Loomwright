---
"@loomwright/cli": minor
---

Cross-repo artifacts and contract pins now sync inside the provider's merge. A failing build pauses the run (exit 6) naming the artifact and the exit code, without spending retry budget; `resume` retries the step before a dependent consumer task starts. A re-sync that commits to a consumer clears the gate results of its unmerged tasks.
