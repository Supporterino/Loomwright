---
"@loomwright/cli": minor
---

Enforceable token and cost budgets: `tokens.mode` (`"report"`, `"warn"`, `"enforce"`), `tokens.budgets` (`change`, `task`, `quick` caps and `tokens.budgets.warnAt` default `0.8`), `tokens.prices`, `--max-cost <usd>` on `run`/`quick`, `--raise-budget <tokens|cost>` on `resume`, additive `budget.warning`/`budget.exceeded`/`budget.raised` events, status/usage/TUI visibility and exit code 6 budget pauses.
