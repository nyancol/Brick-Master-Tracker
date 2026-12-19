---
name: ops-preview
description: Deploy a branch to the single preprod preview slot and verify it green for requestor validation. Mutates preprod — invoke explicitly.
disable-model-invocation: true
---

# Brick Preview Skill

> Orca guardrail: **Brick Builder** uses this skill verify-only
> (`preprod-verify`, local preprod-up equivalent). Never add the `preview`
> label, never run `preprod-deploy --evict`, never tear down another branch's
> slot. Prepare the claim/teardown commands; the human executes. See
> `.agents/SPEC_GATED_WORKFLOW.md` + router `ops` skill.

Deploy a branch to the single staging slot for requestor validation.
Project `brick-preprod`, container `brick-tracker-preprod`, volume
`brick-tracker-preprod-data`. The slot file records `SLOT_BRANCH` / `SLOT_SHA` /
`SLOT_SINCE` / `SLOT_VALIDATED`: repo-local `.preprod-slot` (gitignored) for
manual runs, `$PREPROD_SLOT_FILE` (`/tmp/brick-preprod-slot` on the
persistent runner filesystem) in CI — runner workspaces do not reliably
persist untracked files between runs.

Sources of truth: `compose.preprod.yaml`, `Dockerfile`, `mise.toml`
(preprod tasks).

Secrets and docker-access conventions follow the family conventions in the
`ops` router skill — load `.agents/skills/ops/SKILL.md` if not already
loaded.

## Shared context

- Tier ports (authoritative: `compose.yaml` / `compose.preprod.yaml`): prod
  container `5000`; preprod container `5173` / host `5173`
  (`APP_URL=https://brique-dev.patates.club` in front of `brick-tracker-preprod:5173`).
  Preprod reuses the standalone LGTM stack (selfhosted-deployments
  `Lgtm/compose.yaml`) for telemetry,
  tagged `deployment.environment.name=preprod`.
- Docker access: `.agents/skills/ops-preview/scripts/lib-docker.sh` (sourced by the preprod scripts)
  auto-detects — runs docker directly when `docker info` already works,
  sudo only when needed. `mise run preprod-up/down/logs` honor the same
  rule. Override explicitly per host: `DOCKER_SUDO=""` (never sudo) or
  `DOCKER_SUDO="sudo"` (always sudo). If a box's sudo demands a TTY
  password, non-interactive runs must use `DOCKER_SUDO=""` (when docker
  allows it) or fix group membership — never pipe a password.

## Deploy

```bash
mise run preprod-deploy --branch <name> [--evict]
# Stateful app with its own isolated volume: no DB reseed step. Without
# --evict, a slot owned by another branch is refused, not replaced.
```

Manual deploys need `.env.preprod` in the checkout — assemble it with the
fetcher (OpenBao, role `brick-preprod`); locally without Actions OIDC use
the explicit-token path documented in the script header
(`BAO_TOKEN=<token with brick-preprod-policy>`). Never hand-write secret
values into the file.

CI behavior (`.github/workflows/preprod-preview.yml`, self-hosted runner):
the `preview` label on a PR to `main` controls whether it builds.
Label added (or slot owned by another branch) deploys with
`--evict`; `synchronize` on the already-deployed branch rebuilds
statelessly. The deploy job mints a GitHub OIDC JWT (`id-token: write`,
`environment: preprod`) and runs
`.agents/skills/ops-preview/scripts/preprod-secrets.sh` to assemble
`.env.preprod` from OpenBao (role `brick-preprod`) at deploy time — no
`PREPROD_ENV` repo secret is consulted on the happy path; if the fetcher
fails the workflow falls back to that legacy secret with a loud warning
until cutover removes it. Deploy, eviction, teardown, and red verdict
details include branch, SHA, health body, green/red cause — never secrets.
On PR close or label removal the workflow tears the preview down only if
that PR's branch owns the slot. Same-repo branches only; fork PRs are
refused. Manual `mise run preprod-deploy` stays available as fallback and
re-records the slot.

Rules:

- The wrapper never switches branches: current checkout must equal
  `--branch` or it refuses (avoids destructive checkout surprises).
- Refusal message states owner branch, owner-since, and last validation so
  the requestor knows who to ask. Take no destructive action on refuse.
- `--evict` is the only path that replaces another branch's preview; say
  so explicitly in the evidence post.
- Never copy anything from prod `brick-tracker-data` into preprod (privacy).

## Preprod green (all must hold)

- Container `brick-tracker-preprod` UP longer than 30s.
- `GET /` → 200 serving the SPA entry point (`Brick Master Tracker` HTML, not an API JSON body).
- Staging `GET /api/healthz` → 200 with `{"status":"ok"}` **at the
  `APP_URL` from `.env.preprod`**, not just localhost in the container.
- Running build matches the slot commit (`build-from-checkout` assumption is
  recorded, not hidden).
- `GET /api/auth/login` redirects (3xx) when OIDC is configured, or 4xx/5xx
  with a JSON error when it is not (accepted pre-OIDC wiring; fails the check
  only on connection errors).
- Boot logs contain no `Invalid config` / unhandled exception lines.

Read-only check any time:

```bash
mise run preprod-verify                 # all green signals
```

Exit codes: `0` = green, `1` = red, `2` = check errored (docker
unreachable, indeterminate — NOT a red, fix access
and re-run). Only exit-1 runs count toward the consecutive-failure
threshold (see `ops-incident` skill).

## Evidence summary

```
[PREVIEW] branch <name> @ <short-sha> — GREEN | RED (<cause>)
staging: <APP_URL>  direct: http://localhost:5173
health: <health body>  login: <3xx|not-configured>
slot: <owner-since>  evicted: <previous-branch|none>
```

RED names the failing signal plus the relevant log excerpt.
