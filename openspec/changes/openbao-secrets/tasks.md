# Tasks

## 1. Spec key matrix and shared bits

- [ ] 1.1 Write the key matrix into the `secret-delivery` spec review notes
      (or a table in `design.md`): every variable `compose.yaml`
      interpolates today (`SESSION_SECRET`, `OIDC_*`, `API_RESOURCE`,
      `OTEL_*`, `APP_URL`, …) classified secret-bearing vs structural.
- [ ] 1.2 Decide and document the `with-brique-dev` launcher location
      (`scripts/with-brique-dev.mjs` vs shell under `scripts/`) and the
      `mise` task wiring (`mise run dev` wraps the launcher when present).

## 2. Dev launcher (AppRole)

- [ ] 2.1 Implement `with-brique-dev`: `BAO_ADDR` default
      `http://127.0.0.1:8200`, AppRole login from
      `~/.config/openbao/brique-dev/{role_id,secret_id}`, fetch
      `secret/brique/dev/app` + `secret/brique/dev/pocketid/client_u2m`,
      revoke token, `exec` the command with values as env.
- [ ] 2.2 Export the same structural dev defaults the santa launcher pins
      (`NODE_ENV`, `PORT`, `COOKIE_SECURE=false`, `DEV_LOGIN=true`,
      `TRUST_PROXY`, `DATABASE_PATH`) only where brick's config differs
      from its defaults — verify against `server/env.ts` first.
- [ ] 2.3 Update the dev-env related ops/dev docs: worktrees carry no
      `.env*`; dev-test-users and local run docs point at the launcher.
- [ ] 2.4 Verify end to end on this host: `with-brique-dev mise run dev`
      boots with `SESSION_SECRET`/OIDC from OpenBao, no token alive after
      exec, no file written.

## 3. Prod entrypoint (AppRole)

- [ ] 3.1 Implement `docker/prod-entrypoint.mjs` (dependency-free Node):
      require `BAO_ROLE_ID`/`BAO_SECRET_ID` as a complete pair, login,
      fetch `secret/brique/prod/app` + `…/pocketid/client_u2m` + owner
      subjects, revoke token, exec `node dist/server.mjs`.
- [ ] 3.2 Fail-closed behaviour: unreachable OpenBao, failed login, or
      missing required key aborts with an error naming the step and key
      names only; half bootstrap pair is an error; no bootstrap pair at
      all passes env through untouched with a legacy-path warning.
- [ ] 3.3 `Dockerfile`: set `ENTRYPOINT` to the entrypoint; keep the
      existing `CMD` as the server command it execs. Confirm the
      healthcheck still works (it runs after boot, not before).
- [ ] 3.4 `compose.yaml`: add `BAO_ADDR`/`BAO_ROLE_ID`/`BAO_SECRET_ID`
      interpolations and attach the `openbao_default` external network;
      document in `.env.example` that the Arcane prod `.env` shrinks to
      structural values + bootstrap pair.
- [ ] 3.5 Verify in preprod first: build the image, deploy preprod with a
      `brique-preprod`-fetched env plus (separately) a test bootstrap
      entrypoint path in a throwaway compose project.

## 4. Preprod CI fetcher (GitHub-OIDC JWT)

- [ ] 4.1 Add `.agents/skills/ops-preview/scripts/preprod-secrets.sh`
      (adapted from santa's): mint OIDC JWT (audience `openbao`), exchange
      at `/v1/auth/github/login` with role `brique-preprod`, read
      `secret/brique/preprod/*`, assemble `.env.preprod` (secrets from
      OpenBao, structural block emitted by the script), revoke token.
- [ ] 4.2 Local-testing path: explicit `BAO_TOKEN` skips the OIDC exchange
      (documented in the script header, like santa's).
- [ ] 4.3 `preprod-preview.yml`: add `id-token: write` +
      `environment: preprod` to the deploy job, replace the
      `PREPROD_ENV`-to-file step with a call to the fetcher; keep
      `PREPROD_ENV` read as a fallback only if the fetcher fails
      (flagged loudly) — removed after cutover.
- [ ] 4.4 Verify on a real preprod deploy: job logs show the OIDC
      exchange, `.env.preprod` contains no `SESSION_SECRET=` line sourced
      from the repo, app boots and passes the preview verify checks.

## 5. OpenBao provisioning (owner actions — docs only)

- [ ] 5.1 Write `memory`-facing runbook notes (ops skills): AppRoles
      `brique-dev`/`brique-prod` (read-only policies `brique-*-policy`
      scoped to `secret/brique/{dev,prod}/*`), GitHub OIDC auth method
      with role `brique-preprod` (bound claim: `nyancol/Brick-Master-Tracker`,
      env `preprod`, audience `openbao`), KV records per environment.
- [ ] 5.2 List the exact owner steps for credential storage
      (`~/.config/openbao/brique-dev/`), Arcane prod `.env` cutover
      (bootstrap
      pair in, secrets out — last, after verification), and deletion of
      the `PREPROD_ENV` repo secret.

## 6. Ops runbooks + cutover

- [ ] 6.1 Update `ops-preview` SKILL.md: deploy step now runs the fetcher;
      verification unchanged.
- [ ] 6.2 Update `ops-incident`/`ops-data` SKILL.md: "app down at boot →
      check OpenBao reachability and AppRole SecretID freshness first";
      note backup/restore is unaffected (secrets are not in the SQLite
      data).
- [ ] 6.3 Verify the rollback path once: boot a container from the prod
      `.env` with secrets restored and no bootstrap pair — legacy warning
      logged, app healthy. Then hand the cutover checklist to the owner.
