---
"@loomwright/cli": patch
---

Agent prompts and rendered workspace rules now require updating matching documentation when a change affects user-visible behaviour: the architect includes docs files in task touches, the implementer updates them or blocks when they lie outside `touches`, and the reviewer reports stale docs.
