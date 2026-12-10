---
"@loomwright/cli": patch
---

A failed artifact sync at merge time now pauses the run at once with its reason, instead of re-running the failing build before each consumer task.
