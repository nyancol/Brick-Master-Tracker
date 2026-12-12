# secret-delivery Specification

## Purpose

How the dev, preprod and prod deployments of brick-tracker receive their
secret-bearing configuration: OpenBao is the single source, fetched into
process memory at start (never at rest in a file or repository), via
AppRole for dev and prod and a GitHub-OIDC JWT for preprod CI.

## Requirements

### Requirement: OpenBao is the single source of secret-bearing values

Secret-bearing values (`SESSION_SECRET`, `OIDC_CLIENT_SECRET`, and any
future value classified as secret-bearing in the key matrix) MUST be
delivered to the running process from OpenBao KV at
`secret/brick/{dev,preprod,prod}/…`. They MUST NOT be committed to the
repository, stored in a GitHub repository secret, or left at rest in an
environment file on a machine that runs the app. Structural (non-secret)
values MAY stay versioned in compose files, `.env.example` and the
secrets scripts; together with the OpenBao block names they form the
authoritative env contract.

#### Scenario: fresh dev worktree runs without any env file
- **WHEN** a developer runs `with-brick-dev mise run dev` in a worktree that
  contains no `.env*` file
- **THEN** the launcher authenticates to OpenBao with the `brick-dev`
  AppRole, exports the values from `secret/brick/dev/*` into the process
  environment, revokes its token, and the server starts fully configured

#### Scenario: preprod deploy needs no repository secret
- **WHEN** the preprod deploy job runs with `id-token: write` and the
  `preprod` GitHub environment
- **THEN** it mints a GitHub OIDC JWT with audience `openbao`, exchanges it
  at the OpenBao GitHub auth endpoint for a token scoped by the
  `brick-preprod` role, reads only `secret/brick/preprod/*` to assemble
  `.env.preprod` at deploy time, and no `PREPROD_ENV` repository secret is
  consulted

#### Scenario: prod container boots from OpenBao
- **WHEN** the prod container starts with `BAO_ROLE_ID` and `BAO_SECRET_ID`
  set in its environment
- **THEN** the entrypoint logs in with the `brick-prod` AppRole, fetches
  `secret/brick/prod/*` into memory, revokes the token, and execs the
  server with the values as environment; no secret-bearing value is
  written to disk inside or outside the container

### Requirement: token lifetime is minimal

Every OpenBao client path (dev launcher, preprod fetcher, prod
entrypoint) MUST revoke its OpenBao token as soon as the values are in
process memory, and MUST NOT persist the token or the fetched values to
disk. Ad-hoc interactive reads use a separately authenticated admin
session, never an AppRole identity.

#### Scenario: no live token after launch
- **WHEN** the launcher, fetcher or entrypoint has finished fetching values
- **THEN** the OpenBao token is revoked (or expired-and-unusable) before
  the application process starts, and no file created by the process
  contains a token or a secret value

### Requirement: fail-closed boot when OpenBao is the configured source

When an OpenBao bootstrap is present (`BAO_ROLE_ID`/`BAO_SECRET_ID` pair),
a failed login, an unreachable OpenBao, or a missing required key in the
fetched values MUST abort the start with a clear error that never contains
secret values or token material. A half bootstrap pair (one key set, the
other empty) is an error, not a silent fallback.

#### Scenario: unreachable OpenBao blocks a half-configured boot
- **WHEN** the prod entrypoint cannot reach OpenBao or receives fewer than
  the required keys
- **THEN** the container exits non-zero with an error naming the failed
  step and the missing block or key names only, and restart behaviour is
  left to compose (`restart: unless-stopped`)

### Requirement: explicit values remain the rollback path

When no OpenBao bootstrap is present, the entrypoint and the preprod
fetcher MUST pass through existing explicit environment values unchanged
(direct `.env` composition as before this change), so restoring the
previous delivery method is a data change with no code change.

#### Scenario: rollback without code change
- **WHEN** the prod `.env` contains the former secret-bearing values and no
  `BAO_ROLE_ID`/`BAO_SECRET_ID`
- **THEN** the container boots exactly as before this change, OpenBao is
  not contacted, and a warning is logged that the legacy path is in use

### Requirement: secret classification is explicit per key

The change MUST document a key matrix classifying every environment
variable the app consumes as secret-bearing (delivered only from OpenBao)
or structural (versioned in the repo). New environment variables MUST be
classified in the same matrix as part of any change that introduces them.

The matrix (sources of truth: `compose.yaml` interpolation block,
`compose.preprod.yaml` pins, `server/env.ts` / `server/auth.ts` /
`server/app.ts` / `server/db.ts` consumers, and the provisioned OpenBao
layout — Bao Operator, verified live 2026-12-12). **Vault-delivered** =
fetched at start from `secret/brick/<env>/…` into process memory (never at
rest in a repo, repo secret, or env file on a running host). **Structural**
= versioned in the repo (compose files, `.env.example`, the fetcher's
structural block); it may be overridden per deployment via env files but is
never a credential. **Bootstrap** = the single at-rest exception (design
D6): the `brick-prod` AppRole pair in the Arcane prod `.env`,
single-purpose, read-only, rotated in OpenBao without touching app secrets.

| Variable | Class | Vault source (KV v2 mount `secret`) | Notes |
| --- | --- | --- | --- |
| `SESSION_SECRET` | vault-delivered (secret-bearing) | `brick/<env>/app` → `session_secret` | required in production (`server/auth.ts`); random-dev fallback otherwise |
| `OIDC_CLIENT_SECRET` | vault-delivered (secret-bearing) | `brick/<env>/pocketid/client_u2m` → `client_secret` | the OIDC client credential |
| `APP_URL` | vault-delivered (identity, not a credential) | `brick/<env>/app` → `app_url` | public base URL; drives OIDC redirects (`APP_URL` wins over `OIDC_REDIRECT_URL`) and `secure: "auto"` cookies |
| `OIDC_ISSUER` | vault-delivered (identity, not a credential) | `brick/<env>/pocketid/client_u2m` → `issuer` | Pocket ID issuer URL |
| `OIDC_CLIENT_ID` | vault-delivered (identity, not a credential) | `brick/<env>/pocketid/client_u2m` → `client_id` | OIDC client identifier |
| `OIDC_OWNER_RED` / `OIDC_OWNER_BLUE` | structural | — (not vault-delivered) | user identifiers, not credentials; stay in env files / versioned defaults |
| `OIDC_GROUP_KNIGHTS` | structural | — | default `chovaliers` |
| `OIDC_GROUP_SERVICE` | structural | — | default empty |
| `OIDC_REDIRECT_URL` | structural | — | only consumed when `APP_URL` is unset |
| `OIDC_API_RESOURCE` / `API_RESOURCE` | structural | — | Pocket ID API resource (audience); `OIDC_API_RESOURCE` wins |
| `API_READ_SCOPE` / `API_WRITE_SCOPE` | structural | — | defaults `read:bricks` / `write:bricks` |
| `SERVICE_SUB` / `SERVICE_EMAIL` / `SERVICE_USERNAME` / `SERVICE_DISPLAY_NAME` | structural | — | seeded service user constants |
| `PORT` | structural | — | compose pins per tier (prod 5000, preprod 5173); required by the prod entry point |
| `DB_PATH` / `IMAGE_PATH` / `DATA_PATH` | structural | — | compose pins `/app/data` inside containers; mise dev task pins `./brick-tracker-data` on the host |
| `NODE_ENV` / `APP_ENV` | structural | — | pinned per tier in compose (`production`/`production`, preprod `staging`/`staging`); the dev launcher pins `APP_ENV=dev` + `NODE_ENV=development` on the host |
| `DEV_LOGIN` | structural | — | default on in dev only (`APP_ENV=dev` + `NODE_ENV≠production`); compose passes it empty in prod |
| `OTEL_EXPORTER_OTLP_ENDPOINT` / `OTEL_EXPORTER_OTLP_LOGS_ENDPOINT` | structural | — | LGTM endpoint; structural, telemetry is not secret-bearing |
| `OTEL_RESOURCE_ATTRIBUTES` / `OTEL_SERVICE_NAME` / `OTEL_SDK_DISABLED` | structural | — | env tagging; preprod pins `deployment.environment.name=preprod` in `compose.preprod.yaml` |
| `LOG_LEVEL` / `SLOW_QUERY_THRESHOLD_MS` | structural | — | defaults `info` / `100` |
| `BAO_ADDR` | structural | — | OpenBao base URL; default `http://openbao:8200` in containers, `http://127.0.0.1:8200` on the host |
| `BAO_ROLE_ID` / `BAO_SECRET_ID` | bootstrap (D6 exception) | — | AppRole login pair only; never app secrets; the entrypoint deletes them from the child env after login |

Nothing else is interpolated by `compose.yaml` today. Adding a future
block is one matrix row plus one KV record (design D2).

#### Scenario: a new variable cannot fall through unclassified
- **WHEN** a change introduces a new environment variable
- **THEN** the secret-delivery spec's key matrix names it as either
  secret-bearing (OpenBao blocks) or structural (versioned), and the
  launcher, fetcher and entrypoint treat it accordingly
