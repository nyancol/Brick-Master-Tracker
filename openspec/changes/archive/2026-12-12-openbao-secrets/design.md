# Design

## Context

Today secret-bearing values reach the app as plaintext at rest: prod via a
project `.env` consumed by compose interpolation, preprod via the
`PREPROD_ENV` GitHub repo secret written to `.env.preprod` by
`preprod-preview.yml`, dev via hand-maintained env files. The server
validates what it gets in `server/env.ts` / `src/config` equivalents and
fails fast on missing required values (e.g. `SESSION_SECRET`). The
container is a plain `CMD ["node", "dist/server.mjs"]` with no entrypoint
fetcher. The runner host already runs OpenBao
(`openbao` container on the `openbao_default` docker network, reachable as
`http://openbao:8200` from containers and `http://127.0.0.1:8200` from the
host).

The secret-santa project on this machine runs the identical delivery model
in all three environments and is the reference implementation:
- dev: `with-santa-dev` launcher (AppRole `santa-dev`, creds in
  `~/.config/openbao/santa-dev/`, fetch → revoke → exec)
- preprod CI: `.agents/skills/ops-preview/scripts/preprod-secrets.sh`
  (GitHub OIDC JWT, audience `openbao`, role `santa-preprod`, reads only
  `secret/santa/preprod/*`, runner on `openbao_default`)
- prod: `docker/prod-entrypoint.mjs` (AppRole `santa-prod`,
  login → fetch → revoke → exec, fail-closed, passthrough when no
  bootstrap pair)

## Goals / Non-Goals

**Goals:**
- One frozen secret-delivery contract for dev, preprod and prod
  (capability `secret-delivery`), verified against observable behaviour.
- No secret-bearing value at rest in the repo, a repo secret, or an env
  file on a running host (bootstrap pair excepted — see decisions).
- Rotation of any secret is an OpenBao edit plus a process restart.
- Fail-closed boots that never print secret material.

**Non-Goals:**
- Provisioning OpenBao (AppRoles, OIDC auth method, KV records) — owner
  action, scripted documentation only.
- Changing any app-visible behaviour, config key name, or the OIDC/
  telemetry setup; `server/env.ts` validation is untouched.
- Migrating dev off `process.env` — the launcher injects env exactly as
  the secret-santa launcher does.
- Removing the legacy delivery paths in the same PR — they become the
  rollback path until cutover verification, and their removal
  (`PREPROD_ENV` secret, `.env` values) is an owner action afterwards.

## Decisions

- **D1 — Same trust model as secret-santa, one capability.** Dev and prod
  authenticate with AppRole (long-lived machine identity, credentials
  outside every repo); preprod CI authenticates with a GitHub-OIDC JWT
  (no stored credential at all, bound to repo + environment + audience).
  Alternatives: JWT everywhere (prod has no OIDC issuer to mint a token —
  the app is the workload), AppRole in CI (adds a stored secret_id —
  strictly worse than the JWT there).
- **D2 — KV layout `secret/brick/<env>/…` mirroring santa's names.**
  Blocks: `app` (`app_url`, `session_secret`) and
  `pocketid/client_u2m` (`client_id`, `client_secret`, `issuer`).
  Owner subjects stay structural: they are user identifiers, not
  credentials. Adding a future block is a matrix row plus a KV record.
  The provisioned names (Bao Operator, 2026-12-12) are authoritative:
  AppRoles `brick-dev` / `brick-prod` (token 1h/24h, SecretID TTL 30d),
  policies `brick-{dev,preprod,prod}-policy` (read on
  `secret/data/brick/<env>/*`, list+read on
  `secret/metadata/brick/<env>`), JWT role `brick-preprod` on the GitHub
  auth method (audience `openbao`, bound to
  `nyancol/Brick-Master-Tracker`, environment `preprod`,
  `job_workflow_ref` `…preprod-preview.yml@*`, token 15m/30m). Dev
  policy additionally reads `secret/tooling/*` (launcher may fetch a
  tooling token on demand, like santa's stitch token).
- **D3 — Prod entrypoint in the image, not a host-side wrapper.** A small
  `docker/prod-entrypoint.mjs` (Node, no new dependencies): login → fetch
  → revoke → `exec` the existing server command. Kept dependency-free and
  in-process-memory only, matching PR #61 of secret-santa; the
  `Dockerfile` ENTRYPOINT change is the only image delta.
- **D4 — `with-brick-dev` ships in the repo, credentials don't.** The
  launcher is a bash script at `scripts/with-brick-dev` (not a second
  Node entry point): the dev host already has the `bao` CLI on PATH via
  mise, and the prod path's dependency-free-Node constraint does not
  apply to a host-side dev tool. Living in the repo means every worktree
  has it; `role_id`/`secret_id` stay at `~/.config/openbao/brick-dev/`
  exactly like `santa-dev` (a `~/.local/bin/with-brick-dev` symlink onto
  PATH is a convenience, not the source of truth). `mise run dev` execs
  `scripts/with-brick-dev pnpm dev …` when the launcher is present and
  errors loudly when it is not — no `.env.dev` fallback. The launcher
  passes through untouched when `SESSION_SECRET`/`OIDC_CLIENT_SECRET`
  are already exported, so `with-brick-dev mise run dev` (launcher →
  mise → launcher) logs in once, not twice.
- **D5 — Preprod fetcher replaces `PREPROD_ENV`, not the env contract.**
  `.agents/skills/ops-preview/scripts/preprod-secrets.sh` (adapted from
  santa's) assembles `.env.preprod` at deploy time: secret-bearing values
  from OpenBao, structural values emitted by the script itself. The
  workflow gains `id-token: write` and `environment: preprod`; the repo
  secret is deleted after cutover verification (owner action).
- **D6 — Bootstrap pair is the only secret-at-rest exception, and it is
  rotationally cheap.** The AppRole SecretID in the Arcane prod `.env`
  (`~/Documents/selfhosted-deployments/brick-tracker/.env`) is itself
  a credential, but it is single-purpose, read-only, scoped to
  `secret/brick/prod/*`, and rotated in OpenBao without touching app
  secrets. It is already in place there (issued 2026-12-11 by Bao
  Operator) — the entrypoint can be developed against it directly.
  This is santa's accepted trade-off.
- **D7 — Legacy paths stay working as the rollback.** Explicit env values
  win when no bootstrap pair is present; the preprod fetcher passes any
  pre-assembled `.env.preprod` through when it cannot reach OpenBao only
  if told to (local testing path: explicit `BAO_TOKEN`), otherwise it
  fails the deploy loudly.

## Risks / Trade-offs

- **OpenBao unavailability takes the app down at boot** (fail-closed).
  Accepted, same as secret-santa; mitigated by `restart: unless-stopped`
  and OpenBao living on the same host. The `ops-incident` runbook gains
  "check OpenBao first" guidance.
- **Prod cutover can brick the app** if bootstrap is set before the KV
  records/AppRole exist. Mitigation: cutover order in tasks — provision
  first, verify the entrypoint in preprod, flip prod last, keep the
  passthrough fallback untested-and-intact.
- **The JWT path depends on the GitHub OIDC provider and job identity
  binding.** Bound claims (repo, environment, audience) are checked by
  OpenBao; a mis-binding fails closed at deploy time, visibly, not
  silently.
- **Two delivery paths in the code for a while** (OpenBao + legacy
  passthrough). Bounded: the matrix in the spec names which is
  authoritative per environment, and the legacy path is removed by owner
  action after cutover.
