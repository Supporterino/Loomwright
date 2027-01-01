# agent-shell-guard Specification

## ADDED Requirements

### Requirement: Forge settings never widen the agent guard

Enabling the `forge` block in `factory.config.jsonc` MUST NOT change the shell guard or the plugin rules: `git push`, `gh` and `glab` SHALL stay blocked with their existing reasons. Because no policy or plugin source changes, the bundled `templates/plugin/factory-plugin.txt` SHALL remain byte-identical to a fresh build.

#### Scenario: gh is still blocked with forge enabled
- **WHEN** the guard checks `gh pr create --fill` and `gh api repos/o/r/pulls` in a workspace whose config sets `forge.enabled: true`
- **THEN** each verdict is blocked

#### Scenario: git push is still blocked with forge enabled
- **WHEN** the guard checks `git push`, `git push origin change/h1` and `git push upstream refs/heads/change/h1:refs/heads/change/h1` in that workspace
- **THEN** each verdict is blocked and names `git push`

#### Scenario: The plugin bundle is unchanged
- **WHEN** the plugin test compares `templates/plugin/factory-plugin.txt` with a fresh build
- **THEN** the two are byte-identical
