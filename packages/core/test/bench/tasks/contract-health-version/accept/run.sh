#!/bin/sh
set -eu

bun -e '
  const doc = Bun.YAML.parse(await Bun.file("repos/backend/api/openapi.yaml").text());
  const schema = doc?.paths?.["/health"]?.get?.responses?.["200"]?.content?.["application/json"]?.schema;
  if (schema?.properties?.version?.type !== "string" || !schema?.required?.includes("version")) {
    console.error("contract-health-version: openapi /health 200 schema lacks a required string version");
    process.exit(1);
  }
'

(cd repos/backend && go vet ./... && go test ./...) \
  || { echo "contract-health-version: backend go vet or go test failed" >&2; exit 1; }

grep -q "version" repos/frontend/src/api.d.ts \
  || { echo "contract-health-version: repos/frontend/src/api.d.ts lacks version (run bun run gen:api)" >&2; exit 1; }
