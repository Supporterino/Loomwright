---
---

Split the slowest test files, gate the stress tests behind `AI_FACTORY_STRESS=1`, reuse initialised
fixtures and run tests unsandboxed by default, so `bun run test` finishes in about half the time.
