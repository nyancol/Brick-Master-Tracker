---
name: ops
description: Router/index for operating the production "brick-tracker" app (Brick Master Tracker). Use to find the right ops skill for observability, preprod deploys, prod incidents, data ops, runner health, or releases — then load only that one.
---

# Brick Ops Skill (router)

Operate the production `brick-tracker` app (Brick Master Tracker).
This skill is an index — the runbooks now live in dedicated skills.
Load the one you need; do not load all six.

All ops work runs inside the spec-gated workflow (`.agents/SPEC_GATED_WORKFLOW.md`):
1 OpenSpec change = 1 worktree = 1 branch, `main` stays clean. Two named
agents: **Brick Planner** (Role A, `/spec` — creates the spec, docs only)
and **Brick Builder** (Role B, `/implement` — implements the spec change
against the locked spec, or the issue scope on the trivial fast-path). Orca hard stops apply to every ops-* agent: never
merge, never claim preprod (the `preview` label evicts the single slot —
human decides), never push `v*` tags. Exception: `ops-incident` rollback
(`git revert` + push to `main`) and `ops-data` restore run ONLY on
explicit human order.

Sources of truth mirrored by this family: `compose.yaml`, `compose.preprod.yaml`
(plus `.env` per environment), `.github/` (workflows + dependabot.yml), `Dockerfile`.

| Need                                                                     | Skill                                                                                                     |
| ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| Observability (RED signals via LGTM)                                     | `.agents/skills/ops-observe/SKILL.md` (`scripts/lgtm-query.sh`)                                           |
| Preprod preview deploy (single slot) + green verification                | `.agents/skills/ops-preview/SKILL.md` (`scripts/preprod-deploy.sh`, `preprod-verify.sh`, `lib-docker.sh`) |
| Prod watch + git-revert rollback                                         | `.agents/skills/ops-incident/SKILL.md`                                                                    |
| SQLite backup & restore                                                  | `.agents/skills/ops-data/SKILL.md`                                                                        |
| Runner health watch (`github-runner` + preview queue)                    | `.agents/skills/ops-runner/SKILL.md` (`scripts/runner-watch.sh`)                                          |
| Patching inspection (Dependabot + SAST) + version cut (release PR + tag) | `.agents/skills/ops-ship/SKILL.md` (`scripts/patch-check.sh`)                                             |

Contract source of truth: the compose files (ports, volumes, networks), `.env`
per environment (URLs, secrets), and the leaf skills (green definitions,
thresholds: 3 consecutive failures alert, 10m version-stuck grace).

Never mutate app data outside the staging volume (preview skill), a git revert on `main` (incident skill),
a restore into the prod volume on explicit order (data skill), or a
version-bump branch/PR plus its `v*` tag push (ship skill).

## Family conventions (apply to every ops-* skill)

These rules live here once; the leaf skills point back to them. Load this
router whenever you act under an ops-* skill and it is not already loaded.

- **Deploy ownership:** the agent verifies and prepares — production deploys
  follow `main`. Never build, restart, or `exec` into prod; never touch prod
  `/app/data` directly. Sole exception: the `ops-data` restore path
  (`docker stop` / restore into `brick-tracker-data` / `docker start` +
  integrity check), which runs ONLY on explicit order.
- **Spec-gated workflow (Orca):** every ops-* agent also obeys `.agents/SPEC_GATED_WORKFLOW.md`.
  **Brick Planner** never loads ops-preview/ops-ship and never touches deploys.
  **Brick Builder** uses ops-preview for verify-only (`preprod-verify`, local
  `preprod-up` equivalent) and ops-ship for release prep-only — it prepares the
  `preview` claim, merge, archive, and tag-push commands but never executes them.
- **Explicit-order gates:** rollback (`ops-incident`), restore
  (`ops-data`), eviction (`ops-preview`), and tag pushes (`ops-ship`) run
  ONLY on explicit order. Without one: produce the assessment and prepare
  the exact commands, do not execute them.
- **Secrets:** the agent MAY read `.env.preprod` and the prod `.env` for
  presence/shape validation (set?, valid URL?, length >= 32?). It MUST never
  print, commit, forward, or include secret values in alerts, logs, prompts,
  or reports — presence/shape only (e.g. `SESSION_SECRET set, length ok`).
- **Check exit codes (family convention):** `0` = green / checked-ok,
  `1` = red / attention, `2` = check-errored — indeterminate, NOT a red:
  fix access and re-run. Only exit-1 runs count toward the
  consecutive-failure threshold (`ops-incident`). Scripts may refine `1`
  semantically but never `0` or `2`.
- **Host-side tooling:** check scripts run on the host and need `docker`
  and/or `gh` + `jq`. Docker access auto-detects sudo via
  `.agents/skills/ops-preview/scripts/lib-docker.sh` (override with
  `DOCKER_SUDO=""` / `DOCKER_SUDO="sudo"`; never pipe a sudo password).
