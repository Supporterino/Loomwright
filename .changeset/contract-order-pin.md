---
"@loomwright/cli": minor
---

The contract-order rule honours a contract's `pin`: for a pinned consumer repo only tasks that touch the pin's `to` or `reads` must depend on the provider's contract-changing tasks. Unpinned consumers keep the strict rule.
