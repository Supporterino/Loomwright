---
"@loomwright/cli": minor
---

A test task that reports a must or should finding about a non-test file now gets one `fix-<repo>-gap-<k>` fix task per finding and waits for them without spending its retry budget; after two rounds it is blocked.
