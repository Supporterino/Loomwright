---
"@loomwright/cli": patch
---

Artifact syncs read the run after waiting in the step queue, so a sync that finished meanwhile is skipped instead of rebuilt.
