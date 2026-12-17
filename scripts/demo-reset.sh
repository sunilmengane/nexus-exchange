#!/usr/bin/env bash
# P22-05 · Returns the LOCAL database to a clean demo state: db reset (migrations + seed.sql), then
# the sample customers (pnpm db:seed:sample: Tunde with a funded payout partner, recipients,
# the demo tenant in first-line review). Local only: refuses any database that is not on this machine.
# Usage: pnpm demo:reset     (stop the API first so it holds no old connections)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
# The shared-database turn script lives next to the repository folders by default (../supabase-turn.sh);
# point SUPABASE_TURN_SCRIPT at it if yours is elsewhere. There is no fallback without it: the local
# Supabase is shared between sessions and must be reset under its lock.
TURN="${SUPABASE_TURN_SCRIPT:-$ROOT/../supabase-turn.sh}"
[ -f "$TURN" ] || { echo "demo-reset: the turn script was not found (set SUPABASE_TURN_SCRIPT to its path)."; exit 1; }

# The file the sample seed and the API read is apps/api/.env.local (the shell environment wins over it).
# Every effective database URL must be on this machine; the check never prints a URL.
[ -f apps/api/.env.local ] || { echo "demo-reset: apps/api/.env.local is missing (copy apps/api/.env.example)"; exit 1; }
(cd apps/api && pnpm exec tsx scripts/check-local-db.ts .env.local) || exit 1

if ! docker ps --format '{{.Names}}' 2>/dev/null | grep -q '^supabase_db_'; then
  echo "demo-reset: the local Supabase is not running. Start Docker, then: supabase start"; exit 1
fi

if netstat -ano 2>/dev/null | grep -qE '[:.]3002 .*LISTEN'; then
  echo "demo-reset: the API is running on :3002. Stop it first (it would hold stale connections)."; exit 1
fi

# Shared local Supabase: one session at a time. The lock is held until the seed has finished.
bash "$TURN" with pnpm db:seed:sample

echo "demo-reset: clean. Start the servers (docs/demo/transfer-journey.md) and open the website."
