---
name: dev-env
description: >-
  Run Brick Master Tracker in dev mode with secrets delivered in memory by
  the with-brick-dev launcher (AppRole login, fetch, immediate token
  revoke). Use when a worktree needs to run the dev server — no .env.dev is
  needed or wanted.
---

# Brick Dev Env Skill

Secrets for dev live in OpenBao and are injected into process memory at
launch time. There is **no `.env.dev`** in worktrees — the launcher-injected
env flows through `mise run dev` untouched (the mise task only pins the
data paths and the vite port), and `vite.config.ts` loads no env file that
could shadow it.

## Where the secrets are

Read by the `brick-dev` AppRole, fetched per launch (provisioned by Bao
Operator, verified live 2026-12-12):

```
secret/brick/dev/app                  { app_url, session_secret }
secret/brick/dev/pocketid/client_u2m  { issuer, client_id, client_secret }
```

- Dev has **no** other blocks — `OIDC_OWNER_RED`/`OIDC_OWNER_BLUE` are user
  identifiers, not credentials, and stay structural (not vault-delivered).
- The launcher pins exactly two structural values (`APP_ENV=dev`,
  `NODE_ENV=development`): brick's own defaults already do the right thing
  for everything else (dev login on in dev, cookie `secure: "auto"`,
  hardcoded trust proxy, data paths pinned by the mise task).

## How to run the project

```bash
scripts/with-brick-dev mise run dev
# or any other command:
scripts/with-brick-dev pnpm typecheck
```

If `~/.local/bin/with-brick-dev` exists (a symlink onto PATH pointing at a
checkout's `scripts/with-brick-dev`), the bare `with-brick-dev mise run dev`
works from anywhere.

The launcher (repo-shipped at `scripts/with-brick-dev`):

1. logs in with the brick-dev AppRole (credentials live outside every repo
   at `~/.config/openbao/brick-dev/`),
2. fetches the values above,
3. **revokes the token immediately** — values are already in RAM, so the
   process never holds a live OpenBao token,
4. `exec`s the command with the secrets as environment.

It passes through untouched when `SESSION_SECRET`/`OIDC_CLIENT_SECRET` are
already exported, so `with-brick-dev mise run dev` (launcher → mise →
launcher) logs in once, not twice.

## Rules

- Never create `.env*` files in worktrees; never `cat` secrets into
  terminals, logs, or commits.
- Rotation in OpenBao? The next `with-brick-dev` launch picks it up — no
  files to update anywhere.
- The launcher needs the local OpenBao server reachable on
  `127.0.0.1:8200` (`docker ps` for the `openbao` container). If login
  fails with a 403 and re-running doesn't help, the AppRole SecretID may
  have been rotated — report; don't improvise.
- Ad-hoc secret reads outside the launcher (debugging) belong in an admin
  shell: `BAO_ADDR=http://127.0.0.1:8200 bao login -method=oidc`, then
  `bao kv get …` — the brick-dev identity is not for interactive poking.
