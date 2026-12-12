---
name: ops-data
description: SQLite backup/restore for "brick-tracker" (bind-mounted ./brick-tracker-data). Restores run ONLY on explicit order. Use when checking backup freshness or restoring prod data after an explicit order.
---

# Brick Data Skill

> Orca guardrail: the restore sequence below is the SOLE
> exception to the router's "never restart/exec prod" rule, and runs ONLY on
> explicit order. Without one: assess + prepare the exact steps, do not
> execute. **Brick Planner** never touches this skill. See
> `.agents/SPEC_GATED_WORKFLOW.md` + router `ops` skill.

SQLite backup / restore for the prod bind mount (`./brick-tracker-data`,
SQLite WAL mode, see `server/db.ts`). The only writer to app data
outside the app itself — and it stays narrow: restores replace the prod
volume only on explicit order.

Sources of truth: `compose.yaml` (bind mount), `server/db.ts` (schema/migrations).

## Backup

Prod SQLite lives on the host at `./brick-tracker-data/` (bind mount, not a
named volume). Snapshot it with a filesystem copy while the app is stopped,
or with the SQLite backup API while running:

```bash
# Cold copy (simplest, always consistent) — brief prod downtime:
docker compose stop brick-tracker
cp -a ./brick-tracker-data "./brick-tracker-data.bak-$(date -u +%Y%m%dT%H%M%SZ)"
docker compose start brick-tracker
```

Freshness check: newest backup younger than 26h and containing `brick.db`
(+ `-wal`/`-shm`). If stale or failing: state last-good backup age and fix
the job before anything else.

### Restore (explicit order ONLY)

```bash
docker compose stop brick-tracker
# replace ./brick-tracker-data content from the chosen backup, then:
docker compose start brick-tracker
# integrity + health:
docker compose exec brick-tracker node -e "const D=require('better-sqlite3');const db=D('/app/data/brick.db',{readonly:true});console.log(db.prepare('PRAGMA integrity_check').get());db.close()"
curl -sS https://<prod-domain>/api/healthz  # want 200 {"status":"ok"}
```

- Rehearsal first (before trusting a new backup, yearly after): restore to a
  temp directory, serve with a scratch compose project, `integrity_check` =
  `ok` + health `{"status":"ok"}`. `brick-tracker-preprod-data` is never a
  restore source or target for prod.
- Report only counts and verdicts; never dump row contents beyond what the
  API already exposes.
- **Unaffected by OpenBao secret delivery:** secrets are not in the SQLite
  data (sessions carry no secret material; `SESSION_SECRET` and the OIDC
  credentials live in OpenBao and never touch the database), so
  backup/restore needs no secret handling and a restore cannot lose
  credentials. After a restore the app boots normally via the OpenBao
  entrypoint; if boot fails, check OpenBao reachability / AppRole SecretID
  freshness first (see `ops-incident`), not the restored data.

### Migration-safety note (for `ops-incident` rollbacks)

Migrations are additive-only (`server/db.ts`): `CREATE TABLE`,
`ALTER TABLE ... ADD COLUMN`, `CREATE INDEX` replay safely.
Any `DROP`, `RENAME`, or table-rebuild migration blocks automatic revert —
restore `/app/data` from backup first, then revert, then redeploy.

### What NOT to do

- Never restore without an explicit order; without one: produce the
  assessment and prepare the exact restore steps, do not execute them.
- Never restore a backup that failed `integrity_check` without flagging
  it and proposing the previous backup instead.
- Never copy prod data into preprod outside documented demo seeding.
