---
"@loomwright/cli": patch
---

Cross-repo artifact syncs now fast-forward the consumer's change branch through the same per-repo merge queue as task merges (rebasing over merges that landed meanwhile), and syncs of one step run one at a time, so parallel tasks no longer fail at random or delete each other's sync worktree.
