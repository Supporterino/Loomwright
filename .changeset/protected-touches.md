---
"@loomwright/cli": patch
---

Reject a task whose `touches` names a path only the factory or a human may edit (`AGENTS.md`, `.opencode/**`, `factory.config.jsonc`, …) before approval, instead of pausing the change when the implementer is blocked.
