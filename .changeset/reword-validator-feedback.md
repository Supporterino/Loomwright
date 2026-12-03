---
"@loomwright/cli": patch
---

Feed OpenSpec validation issues back to the reword architect: the same session gets each
remaining `checkDesign` issue as a follow-up prompt (up to `gates.maxRetries` rounds), with
extra guidance when a `MODIFIED` requirement drops a scenario the current spec still has.
Nothing is committed, re-stamped or rolled back between rounds; an exhausted loop restores
the change folder and keeps the findings. No new flag, config key or exit code.
