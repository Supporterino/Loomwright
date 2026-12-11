#!/bin/sh
set -eu
cd repos/deploy
tmp="$(mktemp)"
trap 'rm -f "$tmp"' EXIT

helm lint charts/app || { echo "helm-resources: helm lint failed" >&2; exit 1; }

helm template charts/app --set resources.limits.cpu=750m --set resources.limits.memory=300Mi > "$tmp" \
  || { echo "helm-resources: helm template failed" >&2; exit 1; }
grep -q '750m' "$tmp" || { echo "helm-resources: rendered output lacks the cpu limit 750m" >&2; exit 1; }
grep -q '300Mi' "$tmp" || { echo "helm-resources: rendered output lacks the memory limit 300Mi" >&2; exit 1; }

BENCH_RENDERED="$tmp" bun -e '
  const fail = (msg) => { console.error("helm-resources: " + msg); process.exit(1); };
  const schema = await Bun.file("charts/app/values.schema.json").json();
  if (schema?.properties?.resources?.type !== "object") {
    fail("values.schema.json: properties.resources must be of type object");
  }
  const docs = (await Bun.file(process.env.BENCH_RENDERED).text())
    .split(/^---$/m).map((d) => Bun.YAML.parse(d)).filter((d) => d?.kind === "Deployment");
  const container = docs[0]?.spec?.template?.spec?.containers?.[0];
  if (container?.name !== "app") fail("deployment lacks a container named app");
  if (container?.resources?.limits?.cpu !== "750m") fail("container resources.limits.cpu is not 750m");
  if (container?.resources?.limits?.memory !== "300Mi") fail("container resources.limits.memory is not 300Mi");
'

if helm template charts/app --set resources=bogus >/dev/null 2>&1; then
  echo "helm-resources: resources=bogus should fail schema validation" >&2
  exit 1
fi
