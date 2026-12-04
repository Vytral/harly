#!/bin/sh
set -eu

report="$(mktemp)"
trap 'rm -f "$report"' EXIT
if ! NO_COLOR=1 wrangler deploy --dry-run "$@" >"$report"; then
  cat "$report"
  exit 1
fi
cat "$report"

if ! awk '
  /^Total Upload: / && $4 == "KiB" && $3 ~ /^[0-9]+(\.[0-9]+)?$/ {
    count++
    if ($3 > 65536) too_large = 1
  }
  END {
    if (count != 1) {
      print "Could not verify the uncompressed Worker upload size." > "/dev/stderr"
      exit 1
    }
    if (too_large) {
      print "The Worker exceeds Cloudflare’s 64 MiB uncompressed limit." > "/dev/stderr"
      exit 1
    }
  }
' "$report"; then
  exit 1
fi
