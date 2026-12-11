---
"@loomwright/cli": patch
---

Fix `bench` accept scripts leaking child processes after a timeout: the script now runs in its own process group and the whole group is killed.
