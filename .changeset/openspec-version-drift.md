---
"@loomwright/cli": minor
---

Record the installed OpenSpec version in `factory.lock.json` (`tools.openspec.installed`) and in the run at approval, and warn about drift in `doctor` and `reapprove`. The lock format is now version 2: a CLI older than this release cannot read it (the strict v1 schema rejects the new key), so upgrade every checkout together. Version 1 locks still read and become version 2 on `update`.
