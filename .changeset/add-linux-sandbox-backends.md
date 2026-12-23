---
"@loomwright/cli": minor
---

Add Linux bubblewrap and opt-in Docker/Podman containers as sandbox backends, `security.network` modes (`"allow"`, `"install-only"`, `"deny"`) and `security.container.image`. Linux agent shells and gates now run under `bwrap`; `doctor` reports the active backend and runs a self-test.
