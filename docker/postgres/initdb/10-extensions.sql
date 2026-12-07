-- Extensions the API needs. Prisma migrations also create PostGIS; this makes a fresh volume ready before migrate runs.
CREATE EXTENSION IF NOT EXISTS postgis;
