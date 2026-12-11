---
"@loomwright/cli": minor
---

Before the full suite the factory re-runs every cross-repo artifact and contract pin against the current provider heads. A consumer whose vendored files drifted gets a re-sync commit, an `artifact.drift` event and a `⚠ artifact <name> drifted in <repo>` warning, and its full suite runs on the synced content. A failing step pauses the run without spending a fix round.
