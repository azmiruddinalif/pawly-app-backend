# Pawly cache and job queue (BullMQ): Redis 7 with append-only persistence and a required password.
FROM redis:7-alpine

COPY redis.conf /usr/local/etc/redis/redis.conf
COPY entrypoint.sh /usr/local/bin/pawly-redis-entrypoint.sh
# Strip Windows line endings in case the file was checked out with CRLF.
RUN sed -i 's/\r$//' /usr/local/bin/pawly-redis-entrypoint.sh /usr/local/etc/redis/redis.conf \
  && chmod +x /usr/local/bin/pawly-redis-entrypoint.sh

HEALTHCHECK --interval=5s --timeout=3s --retries=10 \
  CMD redis-cli --no-auth-warning -a "$REDIS_PASSWORD" ping | grep -q PONG || exit 1

EXPOSE 6379
ENTRYPOINT ["/usr/local/bin/pawly-redis-entrypoint.sh"]
