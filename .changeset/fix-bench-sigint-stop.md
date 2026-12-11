---
"@loomwright/cli": patch
"@loomwright/core": patch
---

`bench run` now stops on Ctrl-C/SIGTERM instead of starting the next paid run; the result stays `complete: false` with `stoppedReason: "interrupted"`.
