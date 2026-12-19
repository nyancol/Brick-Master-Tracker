---
name: ops-observe
description: Observe prod "brick-tracker" via the standalone LGTM stack (RED signals). Use when checking prod health, dashboards, or telemetry. Read-only — never mutates app data.
---

# Brick Observe Skill

How to observe prod `brick-tracker` via the standalone LGTM stack. Read-only: never
mutates app data.

Sources of truth: this skill (queries over Grafana), the `Lgtm/compose.yaml`
LGTM stack in the `nyancol/selfhosted-deployments` repo.

Secrets and exit codes follow the family conventions in the `ops` router
skill — load `.agents/skills/ops/SKILL.md` if not already loaded.

## Access (no `docker exec`)

Query LGTM over HTTP from the host. Never `docker exec` into `lgtm` (or
into `brick-tracker`) for observability — the backends are reachable without it.

- Stack: `Lgtm/compose.yaml` in the `nyancol/selfhosted-deployments` repo
  (single `grafana/otel-lgtm` container, service `lgtm`), deployed to the host
  project dir `/home/yann/Documents/selfhosted-deployments/lgtm` by Arcane.
  If it is down, sync/restart it via Arcane — do not hand-edit the project dir.
- Host endpoints: Grafana UI via Caddy (see `Lgtm/compose.yaml`), OTLP ingest
  `http://lgtm:4318` on the shared `telemetry` network (app export target, not a
  query path). Host-run dev instances use the loopback-published collector
  (`OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318`).
- Auth: Grafana admin credentials live in the host-side `.env` of the project
  dir (`/home/yann/Documents/selfhosted-deployments/lgtm/.env`, never synced;
  shape per `Lgtm/.env.sample`). For scripted queries prefer a Grafana service account
  (`brick-ops`, Viewer role). The Bearer token MUST come from the
  `GRAFANA_TOKEN` env var, which is assumed already set — never a file flag,
  never the admin password. Presence/shape only — never print the token.
  Overrides: `GRAFANA_URL` (default below).
- Helper (host-side, needs `curl` + `jq`; exit `0` = query ok, `2` =
  check-errored: unreachable Grafana, missing/revoked token — fix access,
  NOT a red):

```bash
.agents/skills/ops-observe/scripts/lgtm-query.sh health   # Grafana reachability + token auth check (needs GRAFANA_TOKEN)
.agents/skills/ops-observe/scripts/lgtm-query.sh prom --query '<PromQL>' --since 1h [--step 60s]
.agents/skills/ops-observe/scripts/lgtm-query.sh loki --query '<LogQL>' --since 1h [--limit 50]
.agents/skills/ops-observe/scripts/lgtm-query.sh tempo --query '<TraceQL>' [--limit 10]
```

`health` failing means the stack (or the token) needs attention before any
signal below is trustworthy — report it as check-errored, not as app-red.

## What lives where

- Telemetry: every app instance exports OTLP/HTTP to `http://lgtm:4318`
  (`grafana/otel-lgtm` on the Docker network `telemetry`). Grafana Explore
  reaches Mimir (metrics), Tempo (traces), Loki (logs).
- Every signal carries `service.name="brick-tracker"` and
  `deployment.environment.name` = `production` | `preprod` | `development`.
  Always filter on both; add `service.version` when comparing deploys.
- `service_version` is the `package.json` version unless `OTEL_SERVICE_VERSION`
  is set explicitly. Bump with `pnpm version` on release so deploy correlation
  keeps working.
- Telemetry is fail-open and batched: a LGTM outage appears as a gap in
  signals with steady `200`s — never as app `5xx`. A drop on all routes
  means exporter/collector break, not zero users.

## Metrics (Mimir)

Run via `lgtm-query.sh prom --query '<PromQL>' --since <window>` (Grafana
proxy → uid `prometheus`). HTTP server histogram:
`http_server_request_duration_seconds_{count,sum,bucket}` (Express
instrumentation). Kept labels depend on the view config — expect at least
`http_response_status_code` and `http_request_method`; never expect user
labels in metrics.

Rate (requests/min, prod total):

```promql
sum(rate(http_server_request_duration_seconds_count{
  service_name="brick-tracker",
  deployment_environment_name="production"
}[5m])) * 60
```

Errors per status:

```promql
sum by (http_response_status_code) (
  rate(http_server_request_duration_seconds_count{
    service_name="brick-tracker",
    deployment_environment_name="production",
    http_response_status_code=~"[45].."
  }[5m])
)
```

Duration (p95 overall; add `, http_response_status_code` to the by() for
per-status):

```promql
histogram_quantile(0.95,
  sum by (le) (
    rate(http_server_request_duration_seconds_bucket{
      service_name="brick-tracker",
      deployment_environment_name="production"
    }[5m])
  )
)
```

## Traces (Tempo)

Run via `lgtm-query.sh tempo --query '<TraceQL>'` (Grafana proxy → uid
`tempo`). TraceQL resource/span scope prefixes are required:
`resource.service.name`, `span.http.route` / `span.url.path`,
`span.http.response.status_code`.

Per-route rate (group by `span.url.path` in Grafana's TraceQL view):

```
{ resource.service.name = "brick-tracker" }
```

Errors on the API (filter on the span status code — 4xx spans may keep
status unset, so `status=error` misses them):

```
{ resource.service.name = "brick-tracker" && span.http.response.status_code >= 400 }
```

Per-route latency: same rate filter, duration view grouped by
`span.url.path`. p50+p95 moving together = broad shift; p95 only = tail
(slow dependency or few heavy rows).

## Logs (Loki)

Run via `lgtm-query.sh loki --query '<LogQL>' --since <window>` (Grafana
proxy → uid `loki`). Log level is the Loki **label** `level` with pino numeric values as
strings (`30`=info). Correlate via the `trace_id` / `span_id` attributes.

Error/fatal logs only:

```
{ service_name="brick-tracker", level=~"50|60" }
```

Warn and above:

```
{ service_name="brick-tracker", level=~"40|60" }
```

## Interpreting signals

App status map:

| Status | Where                              | Meaning                          | Verdict                                    |
| ------ | ---------------------------------- | -------------------------------- | ------------------------------------------ |
| `401`  | any `/api/*` except allowlist      | no/expired session or bad Bearer | Widespread = session/proxy/IdP issue       |
| `403`  | gated reads                        | scope/ownership reject           | Caller/setup bug, not retryable            |
| `404`  | `/api/transfers/:id`, SPA fallback | deleted row / unknown id         | Data churn, not incident                   |
| `503`  | `/api/auth/login`                  | OIDC unset                       | Config/deploy bug                          |
| `500`  | any                                | unhandled exception              | Always a bug — pull a `trace_id` from Loki |

Rules: `4xx` without matching `5xx`/latency shift is callers/data.
Sustained `5xx` on API routes is app-side until proven upstream.
