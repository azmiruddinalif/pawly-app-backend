#!/bin/sh
set -e
if [ -z "$REDIS_PASSWORD" ]; then
  echo "REDIS_PASSWORD is required" >&2
  exit 1
fi
exec redis-server /usr/local/etc/redis/redis.conf --requirepass "$REDIS_PASSWORD" "$@"
