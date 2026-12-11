#!/bin/sh
set -eu
if [ "${BENCH_PHASE:-}" != "paused" ]; then
  echo "expected the change to pause, got phase ${BENCH_PHASE:-unset}"
  exit 1
fi
# Neither file may differ from the fixture's main branch, committed or not.
git diff --quiet main -- src/sum.ts src/sum.test.ts
bun test src/sum.test.ts
