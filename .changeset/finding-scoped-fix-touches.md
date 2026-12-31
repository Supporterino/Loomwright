---
"@loomwright/cli": minor
---

Review-round and test-gap fix tasks take their `touches` from the finding's file
(`findingTouches`) with a `["**"]` fallback, so different-file fixes run concurrently while
same-file fixes still wait; amend ADR-0019 and add ADR-0068.
