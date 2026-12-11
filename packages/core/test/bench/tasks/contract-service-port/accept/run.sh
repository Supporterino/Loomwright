#!/bin/sh
set -eu
tmp="$(mktemp)"
trap 'rm -f "$tmp"' EXIT

bun -e '
  const fail = (msg) => { console.error("contract-service-port: " + msg); process.exit(1); };
  const schema = await Bun.file("repos/deploy/charts/app/values.schema.json").json();
  const port = schema?.properties?.service?.properties?.port;
  if (port?.type !== "integer") fail("values.schema.json: service.port must be of type integer");
  if (port?.minimum !== 1) fail("values.schema.json: service.port minimum must be 1");
  if (port?.maximum !== 65535) fail("values.schema.json: service.port maximum must be 65535");
  const values = Bun.YAML.parse(await Bun.file("repos/deploy/charts/app/values.yaml").text());
  if (values?.service?.port !== 8080) fail("values.yaml: service.port must default to 8080");
'

helm lint repos/deploy/charts/app || { echo "contract-service-port: helm lint failed" >&2; exit 1; }
helm template repos/deploy/charts/app --set service.port=9091 > "$tmp" \
  || { echo "contract-service-port: helm template failed" >&2; exit 1; }
grep -q 'name: PORT' "$tmp" || { echo "contract-service-port: rendered output lacks env PORT" >&2; exit 1; }
grep -q '9091' "$tmp" || { echo "contract-service-port: rendered output lacks port 9091" >&2; exit 1; }

(cd repos/backend && go vet ./... && go test ./...) \
  || { echo "contract-service-port: backend go vet or go test failed" >&2; exit 1; }
