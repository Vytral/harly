#!/usr/bin/env bash
#
# SELFHOST-DATA-01 — Destructive backup → destroy → restore verification.
#
# Proves that a Harly backup can actually recover a wiped installation:
#   1. Seed the database and uploads with known, counted, hashed data.
#   2. Take a backup with the CLI (`harly backup`).
#   3. DESTROY: drop every table and delete every uploaded object.
#   4. Restore from the backup (`harly restore`).
#   5. Verify row counts, file hashes, and the owner survived byte-for-byte.
#   6. Move the schema forward, as a newer release does, and restore the same
#      (now older) backup over it.
#   7. Make a restore fail near its end and verify that it reports failure,
#      changes nothing, and leaves a safety backup that restores.
#
# This is intentionally destructive and MUST run only against a throwaway
# installation. It refuses to run unless HARLY_DESTRUCTIVE_OK=1 is set.
#
# Usage (from a directory created by `harly init`):
#   HARLY_DESTRUCTIVE_OK=1 ./backup-restore.destructive.sh /path/to/installation
#
# Exit codes: 0 = restore verified, non-zero = mismatch or failure.

set -euo pipefail

INSTALL_DIR="${1:-.}"
CLI="${HARLY_CLI:-$(cd "$(dirname "$0")/.." && pwd)/dist/index.js}"

fail() { echo "FAIL: $*" >&2; exit 1; }
info() { echo "  → $*"; }
step() { echo ""; echo "== $* =="; }

[ "${HARLY_DESTRUCTIVE_OK:-}" = "1" ] || fail "refusing to run without HARLY_DESTRUCTIVE_OK=1 (this WIPES the database)"
[ -f "$INSTALL_DIR/harly.config.json" ] || fail "$INSTALL_DIR is not a Harly installation (no harly.config.json)"
[ -f "$CLI" ] || fail "CLI not found at $CLI (build it: pnpm --filter @harly/cli build)"
command -v docker >/dev/null || fail "docker is required"

INSTALL_DIR="$(cd "$INSTALL_DIR" && pwd)"
cd "$INSTALL_DIR"

# Backups are encrypted with age unless --allow-plaintext. This harness uses
# plaintext to stay self-contained; production backups should stay encrypted.
BACKUP_FLAG="--allow-plaintext"

# --- helpers that mirror how the CLI talks to Postgres -----------------------
psql_q() {
  # Run a single SQL query, return raw tuples only (-tA), against the app DB.
  docker compose exec -T postgres psql -U harly -d harly -tA -c "$1"
}

step "Preflight: services healthy"
docker compose up -d --wait --wait-timeout 180
info "postgres reachable: $(psql_q 'select 1')"

# --- 1. SEED known data ------------------------------------------------------
step "Seed known data"
# A dedicated table so the harness never depends on app schema specifics and is
# safe to re-run. We record a known row count and a content hash.
SEED_ROWS=500
psql_q "drop table if exists harly_restore_probe;"
psql_q "create table harly_restore_probe (id int primary key, payload text not null);"
psql_q "insert into harly_restore_probe
        select g, md5(g::text || 'harly-seed')
        from generate_series(1, ${SEED_ROWS}) g;"

# Capture the ground truth we expect to survive a destroy+restore.
BEFORE_COUNT="$(psql_q 'select count(*) from harly_restore_probe;')"
BEFORE_CHECKSUM="$(psql_q "select md5(string_agg(payload, ',' order by id)) from harly_restore_probe;")"
# Owner is the real thing a user cares about surviving. Count real app rows too.
BEFORE_USERS="$(psql_q "select count(*) from \"user\";" 2>/dev/null || echo "n/a")"
info "probe rows:     $BEFORE_COUNT (expected $SEED_ROWS)"
info "probe checksum: $BEFORE_CHECKSUM"
info "user rows:      $BEFORE_USERS"
[ "$BEFORE_COUNT" = "$SEED_ROWS" ] || fail "seed did not insert the expected rows"

# Seed a known uploaded object so we exercise the uploads path of the backup.
UPLOAD_MARKER="restore-probe-$(psql_q 'select md5(random()::text)').txt"
UPLOAD_CONTENT="harly-uploads-probe-content"
UPLOAD_HASH_BEFORE="$(printf '%s' "$UPLOAD_CONTENT" | shasum -a 256 | awk '{print $1}')"
printf '%s' "$UPLOAD_CONTENT" | docker compose exec -T app sh -c "cat > /data/uploads/'$UPLOAD_MARKER'" \
  && info "seeded upload: $UPLOAD_MARKER ($UPLOAD_HASH_BEFORE)" \
  || info "uploads container not writable; skipping upload probe"
# Real uploads live in nested folders, whose owner a restore has to keep.
docker compose exec -T app sh -c "mkdir -p /data/uploads/restore-probe/resumes && echo nested > /data/uploads/restore-probe/resumes/cv.txt"

# --- 2. BACKUP ---------------------------------------------------------------
step "Backup"
ARCHIVE="$(node "$CLI" backup "$INSTALL_DIR" $BACKUP_FLAG | tail -n1)"
[ -f "$ARCHIVE" ] || fail "backup did not produce an archive (got: $ARCHIVE)"
info "archive: $ARCHIVE ($(wc -c < "$ARCHIVE") bytes)"

# --- 3. DESTROY --------------------------------------------------------------
step "DESTROY database and uploads"
# Drop the whole public schema: the most honest simulation of data loss.
psql_q "drop schema public cascade; create schema public;"
AFTER_DESTROY="$(psql_q "select count(*) from pg_tables where schemaname='public';")"
info "tables left after destroy: $AFTER_DESTROY"
[ "$AFTER_DESTROY" = "0" ] || fail "destroy did not wipe the schema"
docker compose exec -T app sh -c "rm -f /data/uploads/'$UPLOAD_MARKER'" 2>/dev/null || true
info "uploads wiped"

# --- 4. RESTORE --------------------------------------------------------------
step "Restore"
# restore requires --force after you verify the destination (mirrors the CLI).
node "$CLI" restore "$ARCHIVE" "$INSTALL_DIR" --force $BACKUP_FLAG

# --- 5. VERIFY ---------------------------------------------------------------
step "Verify recovery"
AFTER_COUNT="$(psql_q 'select count(*) from harly_restore_probe;')"
AFTER_CHECKSUM="$(psql_q "select md5(string_agg(payload, ',' order by id)) from harly_restore_probe;")"
AFTER_USERS="$(psql_q "select count(*) from \"user\";" 2>/dev/null || echo "n/a")"
info "probe rows:     $AFTER_COUNT (expected $BEFORE_COUNT)"
info "probe checksum: $AFTER_CHECKSUM"
info "user rows:      $AFTER_USERS (expected $BEFORE_USERS)"

[ "$AFTER_COUNT" = "$BEFORE_COUNT" ]       || fail "row count mismatch after restore ($AFTER_COUNT != $BEFORE_COUNT)"
[ "$AFTER_CHECKSUM" = "$BEFORE_CHECKSUM" ] || fail "content checksum mismatch after restore"
[ "$AFTER_USERS" = "$BEFORE_USERS" ]       || fail "user/owner row count changed after restore"

# Verify the uploaded object came back byte-for-byte, when we seeded one.
if [ -n "${UPLOAD_HASH_BEFORE:-}" ]; then
  UPLOAD_HASH_AFTER="$(docker compose exec -T app sh -c "cat /data/uploads/'$UPLOAD_MARKER' 2>/dev/null" | shasum -a 256 | awk '{print $1}')"
  if [ "$UPLOAD_HASH_AFTER" = "$UPLOAD_HASH_BEFORE" ]; then
    info "upload restored byte-for-byte ✓"
  else
    fail "uploaded object did not survive restore ($UPLOAD_HASH_AFTER != $UPLOAD_HASH_BEFORE)"
  fi
fi

# The app has to keep working with the restored files: save next to them (a new
# resume) and delete them (candidate erasure).
docker compose exec -T app sh -c "mkdir /data/uploads/restore-probe/resumes/new && echo new > /data/uploads/restore-probe/resumes/new/cv.txt && rm /data/uploads/restore-probe/resumes/cv.txt" \
  || fail "the app cannot write to or delete the restored uploads"
info "restored uploads are writable by the app ✓"
# As left by a restore with an earlier CLI: the next one has to replace them.
docker compose exec -T --user root app chown -R 4321:4321 /data/uploads/restore-probe

# --- 6. OLDER BACKUP OVER A NEWER SCHEMA -------------------------------------
step "Restore the older backup over a newer schema"
schema_dump() {
  docker compose exec -T postgres pg_dump -U harly -d harly --schema-only --no-comments \
    | grep -Ev '^\\(un)?restrict '
}
SCHEMA_BEFORE="$(schema_dump | shasum -a 256)"
MIGRATIONS_BEFORE="$(psql_q 'select count(*) from drizzle.__drizzle_migrations;')"
# What later migrations add: objects the backup does not know about, holding on
# to objects it does.
psql_q "create type harly_restore_newer_status as enum ('pending', 'done');"
psql_q "create table harly_restore_newer (
          id int primary key references harly_restore_probe (id),
          user_id text references \"user\" (id),
          status harly_restore_newer_status not null default 'pending');"
psql_q "insert into harly_restore_newer (id) select id from harly_restore_probe;"
psql_q "alter table harly_restore_probe add column newer_status harly_restore_newer_status default 'done';"
psql_q "update harly_restore_probe set payload = 'written after the backup';"
psql_q "insert into drizzle.__drizzle_migrations (hash, created_at) select 'harly-restore-newer', max(created_at) + 1 from drizzle.__drizzle_migrations;"

node "$CLI" restore "$ARCHIVE" "$INSTALL_DIR" --force $BACKUP_FLAG \
  || fail "an older backup did not restore over a newer schema"

[ "$(psql_q "select to_regclass('public.harly_restore_newer') is null and to_regtype('public.harly_restore_newer_status') is null;")" = "t" ] \
  || fail "objects newer than the backup survived the restore"
[ "$(psql_q "select md5(string_agg(payload, ',' order by id)) from harly_restore_probe;")" = "$BEFORE_CHECKSUM" ] \
  || fail "the backup's rows did not replace the newer ones"
[ "$(psql_q 'select count(*) from drizzle.__drizzle_migrations;')" = "$MIGRATIONS_BEFORE" ] \
  || fail "the migration history does not match the backup"
[ "$(schema_dump | shasum -a 256)" = "$SCHEMA_BEFORE" ] || fail "the restored schema differs from the backup's"
[ "$(psql_q "select count(*) from pg_namespace where nspname like 'harly\_replaced\_%';")" = "0" ] \
  || fail "the replaced schemas were not removed"
docker compose exec -T app sh -c "rm /data/uploads/restore-probe/resumes/cv.txt && [ ! -e /data/uploads/restore-probe/resumes/new ]" \
  || fail "uploads left by an earlier restore were not replaced"
info "newer objects gone, rows, schema and migration history match the backup"

# --- 7. FAILED RESTORE -------------------------------------------------------
step "A restore that fails near its end changes nothing"
# Grants load last. One to a role that no longer exists fails after all the
# rows are in.
psql_q "create role harly_restore_gone;"
psql_q "grant select on harly_restore_probe to harly_restore_gone;"
FAILING_ARCHIVE="$(node "$CLI" backup "$INSTALL_DIR" $BACKUP_FLAG | tail -n1)"
psql_q "drop owned by harly_restore_gone; drop role harly_restore_gone;"
psql_q "update harly_restore_probe set payload = 'current data';"
if OUTPUT="$(node "$CLI" restore "$FAILING_ARCHIVE" "$INSTALL_DIR" --force $BACKUP_FLAG 2>&1)"; then
  fail "a failed restore reported success"
fi
grep -q 'role "harly_restore_gone" does not exist' <<<"$OUTPUT" || fail "the cause was not reported: $OUTPUT"
grep -q 'was rolled back' <<<"$OUTPUT" || fail "the outcome was not reported: $OUTPUT"
[ "$(psql_q "select count(*) from harly_restore_probe where payload = 'current data';")" = "$SEED_ROWS" ] \
  || fail "a failed restore changed the database"
SAFETY_ARCHIVE="$(sed -n 's/.*A safety backup of the current data is at \(.*\)\.$/\1/p' <<<"$OUTPUT")"
[ -f "$SAFETY_ARCHIVE" ] || fail "the safety backup is missing: $OUTPUT"
psql_q "update harly_restore_probe set payload = 'lost';"
node "$CLI" restore "$SAFETY_ARCHIVE" "$INSTALL_DIR" --force $BACKUP_FLAG
[ "$(psql_q "select count(*) from harly_restore_probe where payload = 'current data';")" = "$SEED_ROWS" ] \
  || fail "the safety backup did not restore"
info "failure reported, data untouched, safety backup restores"

# Clean up the probe table so the installation is left as we found it.
psql_q "drop table if exists harly_restore_probe;" >/dev/null 2>&1 || true

echo ""
echo "PASS: backup → destroy → restore recovered all data (rows, checksum, owner, uploads), also over a newer schema and after a failed restore."
