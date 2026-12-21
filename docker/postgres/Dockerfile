# Pawly database: PostgreSQL 17 with PostGIS (vet map search uses geography columns).
FROM postgis/postgis:17-3.7-alpine

# Scripts here run once, when the data volume is empty.
COPY initdb/ /docker-entrypoint-initdb.d/

HEALTHCHECK --interval=5s --timeout=5s --retries=10 \
  CMD pg_isready -U "$POSTGRES_USER" -d "$POSTGRES_DB" || exit 1

EXPOSE 5432
