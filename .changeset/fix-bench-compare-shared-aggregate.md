---
"@loomwright/cli": patch
---

Fix `bench compare` reporting false regressions when the two runs cover different tasks: the aggregate rows now cover the shared tasks only.
