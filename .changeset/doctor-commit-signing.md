---
"@loomwright/cli": minor
---

`loomwright doctor` now makes a signed test commit in a temporary repository when `commit.gpgsign` is enabled and `commits.sign` is `inherit`, and reports a failing `commit signing` check (with a fix) when the signer hangs or fails.
