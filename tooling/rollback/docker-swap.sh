#!/usr/bin/env bash
# The operator's path with real images, on a throwaway installation that this
# script creates and removes: 0.7 -> refused update -> check -> prepare ->
# update to 0.6 -> use it -> back to 0.7, which restores by itself.
#   tooling/rollback/docker-swap.sh <local 0.7 image> [old version]
# The image must be tagged ghcr.io/vytral/harly:<0.7 version> (locally, never
# pushed) so the CLI can read its version.
set -euo pipefail

NEW="${1:?usage: docker-swap.sh ghcr.io/vytral/harly:0.7.x [old-version]}"
OLD="${2:-0.6.6}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
CLI="$ROOT/tooling/harly/dist/index.js"
SCRATCH="$(mktemp -d "${TMPDIR:-/tmp}/harly-rollback.XXXXXX")"
DIR="$SCRATCH/installation"
export COMPOSE_PROJECT_NAME="harly-rollback-$$"
export HARLY_PORT
HARLY_PORT="$(node -e 'const s=require("node:net").createServer();s.listen(0,"127.0.0.1",()=>{process.stdout.write(String(s.address().port));s.close()})')"
export HARLY_REQUIRED_DISK_GB=2

cleanup() {
  if [ -f "$DIR/compose.yaml" ]; then
    (cd "$DIR" && docker compose down --volumes --remove-orphans) >/dev/null 2>&1 || true
  fi
  rm -rf -- "$SCRATCH"
}
trap cleanup EXIT
unset DATABASE_URL HARLY_IMAGE HARLY_VERSION HARLY_URL COMPOSE_PROFILES COMPOSE_FILE STORAGE_PROVIDER

step() { printf '\n=== %s\n' "$*"; }
fail() { echo "FAILED: $*" >&2; exit 1; }
psql_() { docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -At -U harly -d harly "$@"; }
image_of() { docker inspect --format '{{.Config.Image}}' "$(docker compose ps -q "$1")"; }
ready() { curl -fsS "http://127.0.0.1:$HARLY_PORT/api/health/live"; echo; curl -fsS "http://127.0.0.1:$HARLY_PORT/api/health/ready" >/dev/null; }
counts() {
  psql_ -c "select 'evaluations', count(*) from ai_evaluations union all select 'enabled automations', count(*) from workflow_definitions where enabled union all select 'new-kind email', count(*) from email_outbox where kind in ('interview.invitation','team.digest') union all select 'stages with email off', count(*) from job_stages where email_config->>'candidateUpdatesEnabled' = 'false' order by 1"
}

step "install $NEW"
HARLY_PROXY_MODE=local HARLY_URL=https://ci.example.invalid \
  HARLY_INITIAL_ADMIN_EMAIL=owner@harly-e2e.test HARLY_ORGANIZATION="Rollback swap" \
  HARLY_RESOURCE_PROFILE=compact STORAGE_PROVIDER=local HARLY_IMAGE_REF="$NEW" \
  node "$CLI" init "$DIR" >"$SCRATCH/init.log" 2>&1 || { tail -30 "$SCRATCH/init.log"; fail init; }
node -e 'const fs=require("fs"),f=process.argv[1],c=JSON.parse(fs.readFileSync(f));c.publicUrl="http://127.0.0.1:"+process.env.HARLY_PORT;fs.writeFileSync(f,JSON.stringify(c,null,2))' "$DIR/harly.config.json"
cd "$DIR"
docker compose up -d --wait --wait-timeout 240
ready

step "write 0.7 data"
docker compose stop app scheduler
psql_ -q -1 <"$ROOT/tooling/rollback/seed.sql"
docker compose up -d --wait --wait-timeout 240 app
counts | tee "$SCRATCH/before.txt"

step "update to $OLD without preparing is refused"
if node "$CLI" update "$DIR" --to "$OLD" --yes >"$SCRATCH/refused.log" 2>&1; then fail "the update was not refused"; fi
grep -m1 -i "older than the data" "$SCRATCH/refused.log" || { cat "$SCRATCH/refused.log"; fail "refused for another reason"; }
[ "$(image_of app)" = "$NEW" ] || fail "the image changed"

step "check"
node "$CLI" downgrade check "$DIR"
counts | diff "$SCRATCH/before.txt" - || fail "check changed data"

step "prepare"
node "$CLI" downgrade prepare "$DIR" --yes

step "update to $OLD"
node "$CLI" update "$DIR" --to "$OLD" --yes >"$SCRATCH/update.log" 2>&1 || { tail -30 "$SCRATCH/update.log"; fail update; }
image_of app
image_of app | grep -Eq "harly(:$OLD|@sha256:)" || fail "not running the old release"
ready

step "use $OLD for 90 seconds"
since="$(psql_ -c 'select now()')"
sleep 90
psql_ -c "select status, count(*) from cron_runs where created_at > '$since' group by 1 order by 1"
psql_ -c "select 'events stuck', count(*) from domain_event_outbox where automations_dispatched_at is null and automation_attempts > 0 union all select 'emails failed as unknown', count(*) from email_outbox where last_error like 'Unknown kind%' union all select 'emails sent', count(*) from email_outbox where status = 'sent'"
[ "$(psql_ -c "select count(*) from domain_event_outbox where automations_dispatched_at is null and automation_attempts > 0")" = 0 ] || fail "a queue is stuck"
[ "$(psql_ -c "select count(*) from email_outbox where last_error like 'Unknown kind%'")" = 0 ] || fail "email was lost"
docker compose exec -T scheduler node /app/runtime.mjs doctor | grep -E '"name"|"ok"|detail' | head -20 || true
echo "app errors logged while on $OLD:"
docker compose logs --no-log-prefix app scheduler 2>/dev/null | grep -E '"level":(50|60)|"level":"error"' | cut -c1-200 | head -10 || true

step "upgrade again"
if node "$CLI" update "$DIR" --to "${NEW##*:}" --yes >"$SCRATCH/back.log" 2>&1; then
  echo "upgraded through the CLI"
else
  # The image exists only on this machine, so the CLI cannot pull it. It
  # restored the old pin; put the new one in by hand and let compose migrate.
  echo "the CLI could not pull the local image (expected): $(grep -m1 -iE 'pull|not found|denied|manifest' "$SCRATCH/back.log" | cut -c1-160)"
  sed -i.bak -e "s|^HARLY_IMAGE=.*|HARLY_IMAGE=$NEW|" -e "s|^HARLY_VERSION=.*|HARLY_VERSION=${NEW##*:}|" .env
  docker compose up -d --wait --wait-timeout 240 --pull never
fi
[ "$(image_of app)" = "$NEW" ] || fail "not running $NEW"
docker compose logs --no-log-prefix migrate | grep -o '"event":"downgrade.restored"[^}]*"changes":{[^}]*}' | tail -1
ready
[ "$(psql_ -c "select to_regclass('harly_rollback.state') is null")" = t ] || fail "not restored"
counts | diff "$SCRATCH/before.txt" - || fail "not as before the downgrade"
counts
step "docker swap ok"
