#!/usr/bin/env bash
# Builds dist/watch-history-saver-VERSION.zip with manifest.json at its root.
# The feedback page stays out: it works only on the website.
# Needs bash, python3 and zip.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"

version=$(python3 -c 'import json; print(json.load(open("manifest.json", encoding="utf-8"))["version"])')
if [[ ! $version =~ ^[0-9]+(\.[0-9]+){0,3}$ ]]; then
  echo "Unexpected version in manifest.json" >&2
  exit 1
fi

mkdir -p dist
out="dist/watch-history-saver-$version.zip"
rm -f "$out"
zip -q -r -X "$out" manifest.json LICENSE src docs icons -x '*.DS_Store' '*/.*' 'docs/feedback.*'
echo "$out"
