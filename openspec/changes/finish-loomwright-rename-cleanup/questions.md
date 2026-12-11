<!-- ai-factory:questions:start -->
## Clarifications

### intake: Which version should the deprecated names be removed in? The request doesn't say. The assumption is the next major (2.0.0), with 1.0.x as the first deprecated version.

**Answer:** yes drop in 2.0.0 and announce in next version

### intake: Should other AI_FACTORY_* env vars (AI_FACTORY_E2E, AI_FACTORY_STRESS, AI_FACTORY_GRAPH) and the ai-factory:start/end managed-block markers get LOOMWRIGHT_* equivalents now, or only be listed as deprecated? The assumption is to list them only.

**Answer:** get new ones and also update them when they already exists

### design: package.json repository.url/homepage/bugs still point at Supporterino/AI-Factory (package-identity spec keeps them). If the GitHub repo is now Supporterino/Loomwright, trusted publishing will fail: should this change flip them, or leave it to a follow-up?

**Answer:** flip them

<!-- ai-factory:questions:end -->
