#!/bin/bash
# Proves the way back from this checkout to an older release, against a throwaway database.
#   tooling/rollback/run.sh [hazards|roundtrip]
# hazards    what the old release does with newer data, nothing prepared
# roundtrip  seed, prepare, old release, restore, compare row by row (default)
# env: ROLLBACK_PG_URL (server without database), ROLLBACK_OLD_REF (v0.6.4),
#      ROLLBACK_OLD_DIR (existing checkout of that ref, installed), ROLLBACK_OUT
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
MODE="${1:-roundtrip}"
PG="${ROLLBACK_PG_URL:-postgresql://harly:harly@127.0.0.1:5432}"
REF="${ROLLBACK_OLD_REF:-v0.6.4}"
OUT="${ROLLBACK_OUT:-$(mktemp -d)}"
OLD="${ROLLBACK_OLD_DIR:-}"
mkdir -p "$OUT"
if [ -z "$OLD" ]; then
  OLD="$OUT/old"
  [ -d "$OLD" ] || git -C "$ROOT" worktree add --detach "$OLD" "$REF"
  (cd "$OLD" && pnpm install --frozen-lockfile --prefer-offline)
fi
DB="harly_rollback_$$"
export DATABASE_URL="$PG/$DB" NODE_ENV=test HARLY_URL=https://ci.example.invalid NEXT_PUBLIC_APP_URL=https://ci.example.invalid
export BETTER_AUTH_SECRET=ci-test-secret-do-not-use-in-production STORAGE_UPLOAD_SECRET=ci-only-upload-Tg4Ke7Ow2Mi9Rv5Cn1Ly
export AI_ENCRYPTION_KEY=ci-only-ai-key-Hn3Zc6Yd1Fs5Jb0Xu8Pa CRON_SECRET=ci-only-cron-secret-Bp6Qa3Xe8Uz1Wk4Dj7
db() { (cd "$ROOT/packages/db" && pnpm exec tsx "$ROOT/tooling/rollback/db.ts" "$@"); }
cleanup() {
  rm -rf "$OLD/apps/web/src/__rollback__"
  [ -n "${ROLLBACK_KEEP_DB:-}" ] || db drop "$PG" "$DB" >/dev/null 2>&1 || true
}
trap cleanup EXIT

db create "$PG" "$DB"
(cd "$ROOT" && pnpm --filter @harly/db db:migrate:local >"$OUT/migrate.log" 2>&1)
db file "$ROOT/tooling/rollback/seed.sql"

old_release() { # $1 = result name
  mkdir -p "$OLD/apps/web/src/__rollback__"
  cp "$ROOT/tooling/rollback/probes-0.6.test.ts" "$OLD/apps/web/src/__rollback__/"
  (cd "$OLD" && pnpm --filter @harly/db db:migrate:local >"$OUT/$1.old-migrate.log" 2>&1)
  (cd "$OLD" && ROLLBACK_PROBE_OUT="$OUT/$1.json" pnpm --filter web exec vitest run src/__rollback__ >"$OUT/$1.log" 2>&1) ||
    { tail -40 "$OUT/$1.log"; exit 1; }
}

# The triggers prepare installs, then restore without them. No old release needed.
second_database() {
  export DATABASE_URL="$PG/${DB}_$1"
  db create "$PG" "${DB}_$1"
  (cd "$ROOT" && pnpm --filter @harly/db db:migrate:local >"$OUT/migrate.log" 2>&1)
  db file "$ROOT/tooling/rollback/seed.sql"
  db downgrade prepare >/dev/null
}
if [ "$MODE" != hazards ]; then
  second_database triggers
  db file "$ROOT/tooling/rollback/triggers.sql"
  db drop "$PG" "${DB}_triggers"
  second_database barrier
  db file "$ROOT/tooling/rollback/erasure.sql"
  db downgrade restore >/dev/null
  db file "$ROOT/tooling/rollback/people.sql"
  db drop "$PG" "${DB}_barrier"
  export DATABASE_URL="$PG/$DB"
  echo "triggers and restore barrier ok"
fi

if [ "$MODE" = hazards ]; then
  old_release hazards
  cat "$OUT/hazards.json"
  exit 0
fi

db snapshot "$OUT/before.json"
db downgrade check
# A failure in the middle changes nothing.
db file "$ROOT/tooling/rollback/break.sql"
if db downgrade prepare 2>"$OUT/broken.log"; then echo "prepare should have failed"; exit 1; fi
db file "$ROOT/tooling/rollback/unbreak.sql"
db snapshot "$OUT/broken.json"
cmp "$OUT/before.json" "$OUT/broken.json"
db downgrade prepare
# A restart of this release before the image is swapped keeps the preparation.
db upgrade | grep -q '"kept"'
db downgrade prepare   # idempotent
db snapshot "$OUT/prepared.json"
# The old release runs on a copy, so the round trip below only measures prepare + restore
# plus whatever the old release itself wrote.
old_release prepared
db snapshot "$OUT/old.json"
db file "$ROOT/tooling/rollback/people.sql" # gone as soon as 0.6 erased them
db upgrade           # restores by itself: the old release has run
db downgrade restore   # idempotent
db file "$ROOT/tooling/rollback/people.sql"
db snapshot "$OUT/after.json"
db vocabulary "$OUT/vocabulary.json"
node "$ROOT/tooling/rollback/assert.mjs" "$OUT"
echo "results in $OUT"
