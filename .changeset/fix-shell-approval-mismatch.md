---
"@loomwright/cli": patch
---

Fix shell-approval mismatch when another opencode plugin rewrites a shell command: re-validate the final command at spawn, return a failing tool result instead of throwing from the shell hook, and document coexistence with external plugins. Run `loomwright update` to install the regenerated plugin bundle.
