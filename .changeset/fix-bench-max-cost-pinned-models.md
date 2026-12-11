---
"@loomwright/cli": patch
---

Fix `bench run --max-cost` letting an unpriced model through: every pinned model (all roles, including `contractReviewer`, and per-repo overrides) must now have a price, else the run exits 4.
