#!/bin/sh
set -eu
cd repos/frontend
if [ -f bun.lock ]; then bun install --frozen-lockfile; else bun install; fi
bun test src/StatusBadge.bench-accept.test.tsx
