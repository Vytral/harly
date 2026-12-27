#!/bin/sh
set -eu

report="$(mktemp)"
trap 'rm -f "$report"' EXIT
if ! NO_COLOR=1 wrangler deploy --dry-run "$@" >"$report"; then
  cat "$report"
  exit 1
fi
cat "$report"

node "$(dirname "$0")/size-report.mjs" "$report"
