---
name: ops-data
description: SQLite backup/restore for "brick-tracker" (prod data on external named volume brick-tracker_brick-tracker-data since the 2026-12-20 migration). Restores run ONLY on explicit order. Use when checking backup freshness or restoring prod data after an explicit order.
---

# Brick Data Skill

> Orca guardrail: the restore sequence below is the SOLE
> exception to the router's "never restart/exec prod" rule, and runs ONLY on
> explicit order. Without one: assess + prepare the exact steps, do not
> execute. **Brick Planner** never touches this skill. See
> `.agents/SPEC_GATED_WORKFLOW.md` + router `ops` skill.

SQLite backup / restore for the prod data (external named volume
`brick-tracker_brick-tracker-data`, SQLite WAL mode, see `server/db.ts`).
The only writer to app data
outside the app itself — and it stays narrow: restores replace the prod
volume only on explicit order.

Sources of truth: `compose.yaml` (external named volume), `server/backup.ts` +
`server/app.ts` (snapshot endpoint), `server/db.ts` (schema/migrations).

## Status (verified 2026-12-20)

- **Volume migration: EXECUTED.** Prod data lives on the external named
  volume `brick-tracker_brick-tracker-data` (live since ~18:26 CET; data
  verified, `healthz` 200; the compose swap merged as `c89178b`; the old
  bind directory is quarantined in place, untouched).
- **Layer 2: APPLIED.** zerobyte mounts the prod volume READ-ONLY at
  `/brick-data`, the pre-backup webhook origin `http://brick-tracker:5000`
  is allowlisted, and repository `brick-in-pi` is initialized on the rest
  server.
- **Snapshot endpoint: RUNNING but DISABLED (fail-closed 404).** Code is
  live since the ~18:33:56 CET image rebuild (`47db2ff`), but
  `BACKUP_HOOK_TOKEN` is not yet staged in OpenBao (owner action); one
  redeploy after staging activates it.

Durable records for the migration (this skill points at them and does
not copy the steps): the migration/execution record is the app-factory
manifest `apps/brick/app.json` (`operations.backup` section) in the
`selfhosted-deployments` repo, and the rollout record is
`Backups/PROVISIONING.md` in the same repo. The former
`brick-tracker/MIGRATION.md` runbook has been deleted from
`selfhosted-deployments` main — its content is consolidated into those
two records.

## Backup

Two layers, one rule: the app itself writes the only SQLite file anyone is
allowed to copy, and restores replace prod data only on explicit order.

### Layer 1 — app-consistent snapshot endpoint (implemented)

The app writes an app-consistent, integrity-checked snapshot of its live WAL
database on demand:

- **Contract:** `POST /api/v1/backup/snapshot`, header
  `Authorization: Bearer <BACKUP_HOOK_TOKEN>`. Body: none required —
  zerobyte's default JSON backup-context body is tolerated and ignored.
- **Auth:** scoped hook secret (OpenBao `secret/brick/<env>/backup`, field
  `hook_secret` → env `BACKUP_HOOK_TOKEN` at boot; NOT the Pocket ID
  session/API-token machinery, NOT public). Unset/empty token = endpoint
  disabled (404, fail closed); in production a non-empty token shorter than
  32 chars fails the boot. Generate the secret as a single-line random
  string (32+ chars, no quotes or newlines — quoting would mangle it on the
  env-file path). Creating the KV entry is an owner action.
- **Non-2xx = fail closed:** any auth failure (401/403), concurrent snapshot
  (409), or failed snapshot (500) means the calling webhook must abort the
  volume snapshot job — no unverified state is ever captured.
- **Output:** `/app/data/brick-snapshot.db` — better-sqlite3 online backup
  (`db.backup()`) into a temp file in the same directory, fsynced,
  `PRAGMA integrity_check`ed (readonly open), then atomically renamed. A
  failed snapshot never clobbers the previous good file. Single
  self-contained file, no `-wal`/`-shm` sidecars.
- **uploads/ split:** chronicle images (IMAGE_PATH, default `uploads/`) are
  NOT part of the snapshot — the zerobyte job copies that directory directly
  from the mount. Only the SQLite file travels through the endpoint.
- **Duration:** seconds-scale for this db size; the zerobyte webhook timeout
  must be >= 60s (the endpoint is allowed to use it; it is never
  short-timed-out on the app side). Measure with
  `curl -sS -o /dev/null -w '%{time_total}' -X POST -H "Authorization: Bearer $TOKEN" http://brick-tracker:5000/api/v1/backup/snapshot`.
- **Reachability (zerobyte → app):** target the prod container on the shared
  `caddy_public` docker network — internal origin
  `http://brick-tracker:5000`, path `/api/v1/backup/snapshot` (confirmed by
  ops). The host-published `:5000` is a fallback. The Caddy sites
  (`:8090`/`:8089`) are catch-alls; the ops-side santa-style 404 block on
  the backup path is live on both public sites since 2026-12-20 ~18:20 CET
  (verified: public 404 with empty body on the hook path and its query
  variant). The endpoint is still built to assume untrusted traffic
  regardless — constant-time token compare, production strength guard,
  non-2xx fail-closed semantics.

### Layer 2 — zerobyte volume snapshot job (APPLIED — configured 2026-12-20)

**Automated zerobyte snapshots of prod are configured and live** (verified
2026-12-20): the prod volume is mounted into zerobyte READ-ONLY at
`/brick-data`, the pre-backup webhook origin `http://brick-tracker:5000` is
allowlisted, and repository `brick-in-pi` is initialized on the rest
server. Schedules, retention and credentials stay owner-managed in the
zerobyte UI — agents never create zerobyte resources, schedules or
credentials. The cold copy below remains the ad-hoc fallback.

Cold copy (simplest, always consistent) — brief prod downtime:

> 2026-12-20: prod data moved to the external named volume (see Status);
> the `./brick-tracker-data` paths below now refer to the quarantined old
> bind dir — adapt to the volume before relying on this fallback.

```bash
docker compose stop brick-tracker
cp -a ./brick-tracker-data "./brick-tracker-data.bak-$(date -u +%Y%m%dT%H%M%SZ)"
docker compose start brick-tracker
```

Freshness: newest snapshot younger than 26h
and containing `brick-snapshot.db` (+ the `uploads/` copy). If stale or
failing: state last-good backup age and fix the job before anything else.

### Restore (explicit order ONLY)

Rehearsal first: restore into a scratch directory/volume, serve it with a
scratch compose project (never the prod container, never preprod data), run
the integrity + health checks below, and only then trust the procedure.
`brick-tracker-preprod-data` is never a restore source or target for prod.

A REAL restore of the prod volume (explicit order only):

```bash
docker compose stop brick-tracker
# replace ./brick-tracker-data content from the chosen backup, then:
# 1. QUARANTINE the old database trio — move aside so an old WAL cannot
#    replay over the restored data (a stale -wal next to a fresh brick.db
#    would corrupt it):
for f in brick.db brick.db-wal brick.db-shm; do
  [ -f "./brick-tracker-data/$f" ] && \
    mv "./brick-tracker-data/$f" "./brick-tracker-data/$f.quarantined-$(date +%Y%m%d-%H%M%S)"
done
# 2. Place the restored snapshot as brick.db (the restored content contains
#    the app-written brick-snapshot.db; snapshots taken before the snapshot
#    endpoint existed have no such file — escalate instead of promoting a raw
#    live brick.db copy, which carries WAL-replay risk):
mv ./brick-tracker-data/brick-snapshot.db ./brick-tracker-data/brick.db
# 3. integrity_check BEFORE start:
docker compose exec brick-tracker node -e "const D=require('better-sqlite3');const db=D('/app/data/brick.db',{readonly:true});console.log(db.prepare('PRAGMA integrity_check').get());db.close()"
docker compose start brick-tracker
# 4. Health:
curl -sS https://<prod-domain>/api/healthz  # want 200 {"status":"ok"}
```

- Never start the app on a snapshot that has not passed `integrity_check`.
- If the restored snapshot itself fails `integrity_check`, quarantine it too
  and escalate — do not start the app on a bad file.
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
- Never mix preprod and prod data (no cross-volume restores, no prod →
  preprod copies outside documented demo seeding).
- Never claim a zerobyte schedule/snapshot exists — check the zerobyte UI
  and the rest server; Layer 2 records the status as of 2026-12-20.
- Agents never create zerobyte resources, schedules or credentials, and
  never create or store secret values (the hook token lives in OpenBao,
  owner-managed).
