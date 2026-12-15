#!/usr/bin/env bash
# Logical backup of the Pawly database (KAN-135).
#   DATABASE_URL=postgresql://... scripts/db-backup.sh [output.dump]
# Custom format (-Fc): compressed, restorable table by table with pg_restore. Needs pg_dump >= the server major version (18 for Neon staging).
set -euo pipefail
: "${DATABASE_URL:?Set DATABASE_URL to the database to back up}"
out="${1:-pawly-$(date -u +%Y%m%dT%H%M%SZ).dump}"
# Prisma-only query parameters (schema, connection_limit, ...) are not understood by libpq.
url="${DATABASE_URL%%\?*}"
pg_dump --format=custom --no-owner --no-privileges --compress=9 --file="$out" "$url"
size=$(wc -c < "$out")
[ "$size" -gt 1024 ] || { echo "Backup suspiciously small ($size bytes)" >&2; exit 1; }
pg_restore --list "$out" > /dev/null # the archive's table of contents must be readable
echo "Backup written: $out ($size bytes)"
