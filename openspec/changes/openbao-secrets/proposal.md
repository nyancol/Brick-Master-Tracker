# Proposal

## Why

Secret-bearing values for brick-tracker still travel as plaintext files and a
GitHub repo secret: the Arcane-managed production `.env` (the prod deployment
is an Arcane stack) carries `SESSION_SECRET`,
`OIDC_CLIENT_SECRET` and the rest; preprod receives them as the
`PREPROD_ENV` repository secret and writes `.env.preprod` at deploy time; dev
and worktrees hand-craft env files. Every copy is a leak and rotation
liability (any reader of the repo secret, any checkout with a stray `.env*`,
any backup of a host path), and rotation means touching every environment by
hand. The owner already runs OpenBao on this host and the secret-santa
project has proven the delivery model end to end (dev launcher, CI fetcher,
prod entrypoint). This change adopts the same model here so OpenBao is the
single source of secrets and no file or repo secret carries secret-bearing
values.

## What Changes

- Freeze one secret-delivery contract for all three environments, mirroring
  the proven secret-santa trust model (authenticate → fetch into process
  memory → revoke the token → run; nothing secret is ever written to disk):
  - **Dev / worktrees**: a `with-brick-dev` launcher logs in with the
    `brick-dev` **AppRole** (credentials outside every repo at
    `~/.config/openbao/brick-dev/`), fetches `secret/brick/dev/*`, revokes
    the token immediately and execs the command with the values as
    environment. No `.env.dev` exists or is wanted; `mise run dev` flows
    launcher-injected env through untouched.
  - **Preprod (CI)**: the deploy job proves its identity with a GitHub
    Actions **OIDC JWT** (`id-token: write`, `preprod` environment, audience
    `openbao`), exchanges it at `POST $BAO_ADDR/v1/auth/github/login` with
    role `brick-preprod`, and reads only `secret/brick/preprod/*` to
    assemble `.env.preprod` at deploy time. This replaces the `PREPROD_ENV`
    repository secret.
  - **Prod**: a container entrypoint fetches `secret/brick/prod/*` at
    start via the `brick-prod` **AppRole** (login → fetch → revoke →
    exec), driven by bootstrap-only values (`BAO_ROLE_ID`/`BAO_SECRET_ID`)
    in the Arcane prod `.env`; missing required values or an unreachable
    OpenBao aborts the boot with a clear error that never contains secret
    values. The Arcane prod `.env` shrinks to structural values plus the
    bootstrap pair.
- OpenBao layout per environment mirroring the secret-santa naming:
  `secret/brick/{dev,preprod,prod}/app` (app_url, session_secret),
  `secret/brick/{dev,preprod,prod}/pocketid/client_u2m` (client_id,
  client_secret, issuer). Owner subjects (`OIDC_OWNER_RED`/
  `OIDC_OWNER_BLUE`) are user identifiers, not credentials — they stay
  structural (versioned), matching the already-provisioned vault blocks.
  (non-secret) values stay versioned in compose files, `.env.example` and
  the secrets scripts — they are the env contract.
- Fail-closed boot everywhere OpenBao is the source: a half bootstrap pair,
  missing required values, or an unreachable OpenBao aborts with an error
  that never echoes secret values. The prod entrypoint passes through
  untouched when no bootstrap pair is present (rollback path).
- Rollback: re-adding secret-bearing values to the Arcane prod `.env` (or
  `PREPROD_ENV`) restores the previous behaviour without code changes —
  the entrypoint and the deploy script prefer explicit values when no
  OpenBao bootstrap is present.

## Capabilities

### New Capabilities

- `secret-delivery`: How dev, preprod and prod receive their secrets —
  OpenBao as the single source, AppRole for dev and prod, GitHub-OIDC JWT
  for preprod CI, KV layout `secret/brick/<env>/*`, launcher/entrypoint/
  fetcher behaviour, required-vs-optional key matrix, fail-closed boot and
  rollback behaviour.

### Modified Capabilities

- None — this change decides where env values come from before
  `server/env.ts` validates them; no existing requirement (`auth`,
  `oidc-authentication`, `server-telemetry`, `dev-test-users`, …) changes
  observable behaviour.

## Impact

- **Code (small, contained)**: a prod container entrypoint
  (`docker/prod-entrypoint.mjs` + `Dockerfile` ENTRYPOINT), a
  `with-brick-dev` launcher script (repo-shipped, machine-local
  credentials), a `preprod-secrets.sh` fetcher under
  `.agents/skills/ops-preview/scripts/`, and workflow edits in
  `.github/workflows/preprod-preview.yml` (`id-token: write`, `preprod`
  environment, script call instead of `PREPROD_ENV`).
- **Compose / Dockerfile**: `compose.yaml` gains the bootstrap-only env
  keys (`BAO_ADDR`, `BAO_ROLE_ID`, `BAO_SECRET_ID`) and joins the shared
  `openbao_default` docker network; no secret-bearing keys leave the
  interpolation block, but their sources move to OpenBao.
- **OpenBao (owner actions, out of scope for the code PR)**: provision
  AppRoles `brick-dev`/`brick-prod` with read-only policies scoped to
  `secret/brick/{dev,prod}/*`, the GitHub OIDC auth method with role
  `brick-preprod` (bound claim: this repo, `preprod` environment, audience
  `openbao`), and the KV records. Credentials stored outside every repo
  next to the santa-dev role's. The Arcane prod `.env` cutover (bootstrap
  pair in, secret-bearing values out) is owner-managed — agents never
  touch prod or Arcane.
- **Ops skills**: `ops-preview` documents the JWT fetcher; `ops-data` and
  `ops-incident` gain the note that OpenBao unavailability at boot takes
  the app down with it (accepted trade-off, same as secret-santa,
  mitigated by `restart: unless-stopped` and OpenBao living on the same
  host).
- **Removed**: the `PREPROD_ENV` GitHub repository secret (after cutover
  verification — owner action).
- **Telemetry**: untouched — the OTEL endpoint stays structural.
