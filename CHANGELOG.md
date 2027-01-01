# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/).

## [0.7.0] - 2027-01-01

### Added

- Chronicle photo attachments now open in an in-app dialog instead of a new
  browser tab; the dialog closes via the window button, backdrop click, or
  Escape and locks background scrolling while open.

### Fixed

- Overrode transitive `js-yaml` to 4.3.3 (GHSA-2xrw-5p2q-h55j) to clear the
  high-severity audit gate.

## [0.4.0] - 2026-12-02

### Added

- `write:bricks` resource scope: bearer tokens with `write:bricks` can now
  transfer/seize bricks and post chronicle comments; all other writes
  remain session-only.

### Fixed

- Failing SAST gate on main: pinned `opencode.yml` actions to SHAs and
  added `min-release-age` to `.npmrc`.

## [0.5.0] - 2026-12-12

### Added

- Secret delivery via OpenBao (new `secret-delivery` capability): dev
  worktrees use the `with-brick-dev` AppRole launcher (fetch into memory,
  token revoked, no env files); preprod CI authenticates with a
  GitHub-OIDC JWT (role `brick-preprod`) instead of the `PREPROD_ENV`
  repository secret; prod fetches `secret/brick/prod/*` at container
  start via the `brick-prod` AppRole (bootstrap-only `.env`,
  fail-closed boot, legacy env delivery kept as rollback).
- Service role auth: default `santa-bot` technical user; service users
  can transfer any brick (either color, any holder incl. unheld) to any
  existing user on `POST /bricks/:color/transfer`. Knight paths
  unchanged.
- `GET /api/users/:identifier` user lookup (session callers or Bearer
  tokens with `read:bricks`), documented in the OpenAPI spec under a new
  Users tag; built deployments now render route docs.
- Dev environment: `mise run dev` task serving frontend + API from
  `.env.dev` with a Vite SSR logger fallback; on-demand dev login users
  (`dev:<name>` identities as knights) with Alice (red brick) and Bob
  (blue brick) seeded in dev and preprod; knight role now requires the
  chovaliers OIDC group.

### Changed

- Removed the feature flag infrastructure (#12).

### Fixed

- Dev login and seeding are gated on `APP_ENV=dev` — staging/preprod
  and production never expose them; `NODE_ENV=production` pinned in
  compose so the Dockerfile default survives interpolation.
- Session cookie uses `secure: auto` so direct-HTTP logins (e.g.
  preprod via `http://localhost:5173`) persist.
- Preprod preview: all container env passed via compose interpolation
  (no service-level `env_file`, which hard-failed on fresh checkouts);
  deploy tolerates missing `HOST_PORT`/`APP_URL` in `.env.preprod`;
  `.env.preprod` gitignored.

## [0.6.0] - 2026-12-12

### Added

- Footer colophon: the running app version (frozen from `package.json`
  at build time) next to a link to the repository, with a localized
  "Source"/"Code source" label (en/fr) — medieval-theme: Version and
  Source Colophon.

## [Unreleased]

## [0.3.0] - 2026-12-01

### Added

- DevOps framework port: betterleaks pre-commit secret scan, Semgrep SAST,
  Conventional Commits hooks, Dependabot, PR/issue templates, CI/SAST/
  release-SBOM/preprod-preview workflows, spec-gated Orca workflow with
  ops runbooks (observe/preview/incident/data/runner/ship).
