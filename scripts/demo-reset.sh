#!/usr/bin/env bash
# P22-05 · Returns the LOCAL database to a clean demo state: db reset (migrations + seed.sql), then
# the sample customers (pnpm db:seed:sample: Tunde with a funded payout partner, recipients,
# the demo tenant in first-line review). Local only: refuses any database that is not on this machine.
# Usage: pnpm demo:reset     (stop the API first so it holds no old connections)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
ENV_FILE="${DEMO_ENV_FILE:-apps/api/.env.local}"
TURN="${SUPABASE_TURN_SCRIPT:-D:/Sunil/Nexus/Projects/supabase-turn.sh}"

[ -f "$ENV_FILE" ] || { echo "demo-reset: $ENV_FILE is missing (copy apps/api/.env.example)"; exit 1; }

# Every database URL the API and the seed use must point at this machine.
checked=0
for name in DATABASE_URL DATABASE_URL_DIRECT DATABASE_URL_PLATFORM; do
  line="$(grep -E "^${name}=" "$ENV_FILE" | head -1 || true)"
  value="${line#*=}"
  [ -n "$value" ] || continue
  host="$(printf '%s' "$value" | sed -E 's#^[a-z]+://[^@]*@([^:/?]+).*$#\1#')"
  case "$host" in
    127.0.0.1|localhost) checked=$((checked + 1)) ;;
    *) echo "demo-reset: refusing: $name points at '$host'. Local databases only (127.0.0.1 or localhost)."; exit 1 ;;
  esac
done
[ "$checked" -gt 0 ] || { echo "demo-reset: no DATABASE_URL found in $ENV_FILE; refusing."; exit 1; }
echo "demo-reset: $checked database URL(s) checked, all local."

if ! docker ps --format '{{.Names}}' 2>/dev/null | grep -q '^supabase_db_'; then
  echo "demo-reset: the local Supabase is not running. Start Docker, then: supabase start"; exit 1
fi

if netstat -ano 2>/dev/null | grep -qE '[:.]3002 .*LISTEN'; then
  echo "demo-reset: the API is running on :3002. Stop it first (it would hold stale connections)."; exit 1
fi

if [ -f "$TURN" ]; then
  # Shared local Supabase: one lane at a time. The lock is held until the seed has finished.
  bash "$TURN" with pnpm db:seed:sample
else
  echo "demo-reset: $TURN not found, resetting without the shared lock."
  supabase db reset
  pnpm db:seed:sample
fi

echo "demo-reset: clean. Start the servers (docs/demo/transfer-journey.md) and open the website."
