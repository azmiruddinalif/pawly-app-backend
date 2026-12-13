#!/usr/bin/env bash
# Restore a backup made by db-backup.sh (KAN-135).
#   scripts/db-restore.sh backup.dump postgresql://user:pass@host:5432/db [--yes]
# DESTRUCTIVE: drops and recreates every object in the target that the dump contains.
# Restore into a NEW database first, check it, then repoint DATABASE_URL (see docs/OPERATIONS.md).
set -euo pipefail
dump="${1:?Usage: db-restore.sh <file.dump> <target-url> [--yes]}"
target="${2:?Usage: db-restore.sh <file.dump> <target-url> [--yes]}"
target="${target%%\?*}"
if [ "${3:-}" != "--yes" ]; then
  read -r -p "Overwrite objects in ${target%%@*}@***? Type 'restore' to continue: " answer
  [ "$answer" = "restore" ] || { echo "Aborted"; exit 1; }
fi
psql "$target" -v ON_ERROR_STOP=1 -qc 'CREATE EXTENSION IF NOT EXISTS postgis'
pg_restore --clean --if-exists --no-owner --no-privileges --exit-on-error --dbname="$target" "$dump"
echo "Restored $dump"
psql "$target" -tAc "select 'migrations applied: ' || count(*) from \"_prisma_migrations\""
