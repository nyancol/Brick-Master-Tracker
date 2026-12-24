---
name: ops-incident
description: Prod incident handling for "brick-tracker" — prod health/version watch and the git-revert rollback runbook. Use when prod looks down, prod version drifts from the latest release / production branch, or a rollback is explicitly ordered.
---

# Brick Incident Skill

> Orca guardrail: incident rollback is the ONLY path that pushes to `main`
> directly (`git revert` + push; a new patch release tag, human-pushed,
> then promotes the revert commit to `production`) — the spec gate does not
> apply to prod-down recovery. Still never merge a PR, never claim preprod,
> never push `v*` tags. Runs ONLY on explicit order; otherwise assess +
> prepare commands, do not execute. See `.agents/SPEC_GATED_WORKFLOW.md`.

Prod health + version watch and git-revert rollback. The agent verifies
and prepares — production follows the `production` branch, advanced only
by the release workflow; main merges do not deploy prod. Rollback runs ONLY
on explicit order.

Sources of truth: `compose.yaml` (prod service), this skill (green definition).

Secrets, deploy ownership, and the explicit-order gate follow the
family conventions in the `ops` router skill — load
`.agents/skills/ops/SKILL.md` if not already loaded.

## Shared context

- Tier ports (authoritative: `compose.yaml`): prod container `5000`
  (behind Caddy), no host publication in prod.
- Telemetry: prod `brick-tracker` exports OTLP/HTTP to `http://lgtm:4318`
  (standalone stack in the selfhosted-deployments repo, `Lgtm/compose.yaml`).
  Query LGTM per the `ops-observe` skill access section —
  never `docker exec` for reads. Every signal carries `service.name="brick-tracker"`,
  `deployment.environment.name="production"`. A signal gap with steady 200s =
  exporter break, not zero users (see `ops-observe` skill for the RED lens).
- Thresholds: alert after 3 consecutive failures, 10m
  version-stuck grace after a release promotes `production` (Arcane 5m
  sync + build time).
- **App down at boot → check OpenBao first.** The prod container boot goes
  through the OpenBao entrypoint (AppRole login → fetch → revoke → exec)
  and fails closed when OpenBao is unreachable, the login fails, or a
  required key is missing. So: OpenBao reachability (`openbao` container up
  on the `openbao_default` network) and AppRole SecretID freshness (30d
  TTL; a rotated SecretID logs a login 403) come before app-level triage.
  The `restart: unless-stopped` policy retries until OpenBao is back.
  Provisioned-state details: `ops` router skill, "OpenBao — provisioned
  state".

---

## Prod watch

### Prod green (all must hold)

- `GET <prod-health-url>` → 200 with `{"status":"ok"}` (`/api/healthz` behind the prod domain).
- Running version equals the latest release / `production` branch HEAD
  past the Arcane sync + build grace window (10m) — not `main` HEAD
  (`version-stuck` with expected-vs-running versions otherwise).
- Boot logs show OIDC discovery ok; `/api/auth/login` redirects (3xx) when
  OIDC is configured.
- No sustained 5xx on API routes (RED lens from `ops-observe`).
- OTEL signals for the running version are visible in LGTM. A signal gap
  with steady 200s = exporter break, not zero users.

### Assessment templates (evidence-backed, never secrets)

```
[PROD RED] <cause: down|version-stuck|oidc-config|5xx|exporter-break>
health: <body or unreachable>
running: <version>  expected(release/production): <sha>  since: <UTC time>
logs: <tail excerpt, secrets redacted>
next: watching; rollback only on your order (see below)
```

```
[PROD GREEN] recovered at <UTC time> (was <cause>, red for <duration>)
running: <version>  health: <health body>
```

### What NOT to do

- Never build, restart, or `exec` into prod; never touch prod `/app/data`
  directly (family deploy-ownership rule, `ops` skill).
- Never include secret values (family secrets rule, `ops` skill):
  presence/shape only, e.g. `SESSION_SECRET set, length ok`.

---

## Git-revert rollback

Rollback is `git revert` of the offending commit on `main` + push, then a
new patch release tag (cut per `ops-ship`; the human pushes the tag)
promotes the revert commit to `production` and Arcane redeploys. Never
force-push/rewrite `production`, never move a tag. Main merges do not
deploy prod. No direct prod rebuild, no image pinning — one deploy
mechanism.

### Gate

- Run ONLY on explicit order (`revert <sha>`, `roll back prod`).
  Without an order: produce the prod-watch assessment above and prepare the exact
  commands, do not execute them.

### Migration-safety pre-check (must pass before revert)

```bash
git show --stat <sha>                # what did it touch?
git show <sha> -- server/db.ts       # migration SQL, if any
```

- PASS: `server/db.ts` untouched, or the diff adds only `CREATE TABLE`,
  `ALTER TABLE ... ADD COLUMN`, `CREATE INDEX`, or `INSERT` statements.
- BLOCK: any `DROP`, `RENAME`, table rebuild (`*_new` swap pattern),
  backfill that rewrites existing rows, or any change outside additive SQL.
  On BLOCK: refuse the automatic revert and propose manual recovery instead
  (restore `/app/data` volume from backup — see `ops-data` skill — then revert,
  then redeploy).

### Execute + verify

```bash
git revert --no-edit <sha> && git push origin main
# then cut a patch release per ops-ship; the human pushes the new v* tag,
# release.yml promotes the revert commit to production, Arcane syncs and
# redeploys. Verify prod green per the definition above (version advances
# to the revert commit) past the Arcane sync + build grace window (10m).
```

Report the revert commit, the push result, the patch release tag and its
promotion result, and the post-revert green check. If green does not return
within the Arcane sync + build grace window, escalate with fresh evidence —
do not stack further reverts blindly.

### Dry run (no push)

For rehearsal or approval: run the pre-check, print the exact `git revert` command
that WOULD run, and stop.
