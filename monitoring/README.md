# Monitoring assets

- `grafana-dashboard.json`: import into Grafana (_Dashboards → Import_) and pick your Prometheus data source.
  It shows request rate, latency (p50/p95/p99 and slowest routes), 5xx error rate, queue depth, database
  connections and ping, and process memory.
- `alert-rules.yml`: Prometheus alert rules (API down, error rate, latency, queue backlog, database).

Scrape `GET /api/metrics` with `Authorization: Bearer $METRICS_TOKEN` every 30 s, for example with
Grafana Cloud's free tier using Grafana Alloy or a hosted Prometheus scrape job. Details and the full alert
list are in [docs/OPERATIONS.md](../docs/OPERATIONS.md).
