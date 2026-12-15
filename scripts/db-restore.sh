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
# Create the dump's extensions (postgis) up front and leave them out of the restore: --clean would
# try to drop postgis, which fails when other extensions depend on it (postgis_topology and
# postgis_tiger_geocoder come preinstalled in the postgis images).
toc="$(mktemp)"
trap 'rm -f "$toc"' EXIT
pg_restore --list "$dump" > "$toc"
awk '$4 == "EXTENSION" && $5 == "-" { print $6 }' "$toc" | while read -r extension; do
  psql "$target" -v ON_ERROR_STOP=1 -qc "CREATE EXTENSION IF NOT EXISTS \"$extension\""
done
grep -v -E ' EXTENSION - | COMMENT - EXTENSION ' "$toc" > "$toc.filtered" && mv "$toc.filtered" "$toc"
# Restore as SQL in one transaction (all or nothing). Neon dumps carry a Neon-only column option
# (SET (pg_attver=...)) that plain Postgres rejects, so those lines are dropped on the way.
pg_restore --clean --if-exists --no-owner --no-privileges --use-list="$toc" --file=- "$dump" |
  grep -v -E '^ALTER TABLE ONLY .* SET \(pg_attver=[0-9]+\);$' |
  psql "$target" -v ON_ERROR_STOP=1 --single-transaction --quiet --output=/dev/null
echo "Restored $dump"
psql "$target" -tAc "select 'migrations applied: ' || count(*) from \"_prisma_migrations\""
