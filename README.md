# Brick Master Tracker

A full-stack tracking app for two legendary Lego bricks — the **Brick of Honor** and the **Brick of Shame** — passed between three friends (Yann, Anselme, and Thomas). Each brick has a current holder, and every transfer is recorded in a public ledger. Dark-themed, with full English and French localization.

Built with React 19, Express 5, SQLite (better-sqlite3), and Tailwind CSS v4.

---

## Architecture Overview

A deliberately simple stack: Express serves both the SPA and the API from a single process, backed by SQLite (no ORM, no separate database server).

```mermaid
flowchart TB
    subgraph Client["Browser (SPA)"]
        react["React 19 + Vite"]
        tailwind["Tailwind CSS v4"]
        i18n["Custom i18n hook (EN/FR)"]
    end

    subgraph Server["Express Server (single process)"]
        api["/api/* handlers (see /api/api-docs)"]
        sqlite[("better-sqlite3 (WAL mode)")]
    end

    subgraph FileSystem["Host filesystem"]
        dbFile[("brick.db")]
    end

    Client -->|"See /api/api-docs for full API reference"| Server
    Client -->|"SPA fallback — GET /*"| Server
    Server --> sqlite --> FileSystem
```

---

## Request Flow: Dev vs Production

**Development**: Vite's dev server mounts Express as middleware. React HMR on `:5173`.

```mermaid
flowchart LR
    browser["Browser"] --> vite["Vite dev server (:5173)"]
    vite -->|"/api/*"| api["Express app.ts"]
    vite --> hmr["HMR + React Fast Refresh"]
```

**Production**: Express serves the SPA static assets and API from a single process on `:5000`.

```mermaid
flowchart LR
    browser2["Browser"] --> expressProd["Express (:5000)"]
    expressProd --> apiProd["/api/* → app.ts"]
    expressProd --> static["dist/public/*"]
    expressProd --> fallback["SPA fallback → index.html"]
```

---

## Directory Structure

```
.
├── Dockerfile                  # Multi-stage build (node:26-alpine)
├── compose.yaml                # Production app deployment
├── compose.preprod.yaml        # Preprod override (isolated instance, :5173)
├── pnpm-workspace.yaml         # onlyBuiltDependencies (better-sqlite3, esbuild)
├── tsconfig.json               # Strict TS config
├── vite.config.ts              # Vite + React + Tailwind + API dev middleware
├── build-server.mjs            # esbuild → dist/logger.js, dist/telemetry.mjs, dist/server.mjs
├── index.html                  # HTML shell
├── .env.example                # PORT, DB_PATH, OIDC, telemetry vars
├── mise.toml                   # Dev tools + preprod tasks (preprod-up/down/logs)
│
├── shared/
│   └── types.ts                 # API payload types — single source of truth
│
├── server/
│   ├── index.ts                # Production entry: Express + static + SPA fallback
│   ├── app.ts                  # Express app: handlers, validation, logging
│   ├── auth.ts                 # OIDC flow, sessions, users, dev test login
│   ├── db.ts                   # SQLite init, schema creation, migrations, seed
│   ├── env.ts                  # APP_ENV environment identity
│   ├── logger.ts               # pino structured logging (dev/prod/OTLP modes)
│   ├── telemetry.ts            # OpenTelemetry SDK bootstrap (OTLP-gated)
│   ├── express-request.d.ts    # Request.log typings (trace correlation)
│   └── session.d.ts            # express-session SessionData augmentation
│
├── public/
│   ├── favicon.svg
│   ├── red-brick.png
│   └── blue-brick.png
│
└── src/
    ├── main.tsx                # React root mount
    ├── App.tsx                 # Root component
    ├── api.ts                  # Data-fetching hook + mutation (useBricks, useTransfers, transferBrick)
    ├── index.css               # Tailwind v4 + dark theme
    ├── lib/
    │   └── utils.ts            # cn() helper (clsx + twMerge)
    ├── hooks/
    │   ├── use-toast.ts        # Lightweight toast manager
    │   └── use-translation.ts  # i18n hook (EN/FR, localStorage)
    ├── locales/
    │   ├── en.ts
    │   └── fr.ts
    ├── components/
    │   └── ui/
    │       ├── button.tsx
    │       ├── card.tsx
    │       └── toaster.tsx
    └── pages/
        ├── home.tsx            # Main page: brick cards + transfer ledger
        └── not-found.tsx       # 404 page
```

---

## Database Schema

Two tables, created automatically on first run (no migration tooling needed).

```mermaid
erDiagram
    BRICK_STATE {
        text color PK "red | blue"
        text holder "Yann | Anselme | Thomas"
        integer updated_at "unix timestamp ms"
    }

    TRANSFER_HISTORY {
        integer id PK "auto-increment"
        text color "red | blue"
        text from_holder
        text to_holder
        integer transferred_at "unix timestamp ms"
    }

    BRICK_STATE ||--o{ TRANSFER_HISTORY : "referenced by (color)"
```

Two rows are seeded automatically if the database is empty:

| color | holder (default) |
| ----- | ---------------- |
| red   | Yann             |
| blue  | Thomas           |

`transfer_history` grows unbounded with every transfer.

---

## API Documentation

All API endpoints are documented via an OpenAPI 3.0 specification, served interactively through Swagger UI.

### Development

```bash
scripts/with-brick-dev pnpm dev
# Open http://localhost:5173/api/api-docs
```

### Raw spec

The raw OpenAPI specification is available as JSON at `/api/api-docs.json`.

---

## Technology Stack

| Layer             | Technology                                                     |
| ----------------- | -------------------------------------------------------------- |
| **Runtime**       | Node.js 26                                                     |
| **Language**      | TypeScript (strict mode)                                       |
| **Frontend**      | React 19, Vite 7, Tailwind CSS 4                               |
| **Backend**       | Express 5                                                      |
| **Database**      | SQLite via better-sqlite3 (raw SQL, no ORM)                    |
| **Bundling**      | Vite (SPA), esbuild (server)                                   |
| **i18n**          | Custom hook (EN, FR)                                           |
| **Validation**    | Manual input checks                                            |
| **Logging**       | pino (structured JSON; OTLP export to the observability stack) |
| **Observability** | OpenTelemetry (traces, metrics) + Grafana LGTM stack           |
| **Container**     | Docker multi-stage (Alpine)                                    |
| **Dev env**       | mise (node, pnpm, python)                                      |

---

## Development

### Prerequisites

[mise](https://mise.jdx.dev/) manages Node.js, pnpm, Python, Neovim, opencode, and openspec.
Enable mise shims once (add to your shell rc):

```bash
mise activate bash   # or zsh/fish
mise install         # then, inside the project
```

Git plus a C compiler and make are expected from the system (only needed if
`better-sqlite3` has no prebuilt binary for your platform).

### Getting started

```bash
# Install dependencies (compiles better-sqlite3 native addon)
pnpm install

# Start dev server — Vite with HMR on http://localhost:5173
# The Express API is mounted as Vite middleware at /api/*
# Secrets come from OpenBao via the launcher (AppRole login → fetch →
# immediate token revoke); no .env.dev exists or is wanted
scripts/with-brick-dev pnpm dev        # or: mise run dev

# Type-check only (no emit)
pnpm typecheck

# Build for production (type-check → Vite SPA bundle → esbuild server bundle)
pnpm build

# Run production server on :5000
PORT=5000 pnpm start
```

The server bundle is three esbuild chunks (`build-server.mjs`): `dist/logger.js`
(the pino logger, shared so the process has exactly one instance),
`dist/telemetry.mjs` (OpenTelemetry bootstrap, injected as a banner import so it
evaluates before every other import and can patch `http`/Express), and
`dist/server.mjs` (the application entry point).

### Testing with dev users (no OIDC provider)

During development you can sign in without the OIDC provider. When dev login is enabled (dev environment only — never in staging/preprod or production), the login page shows a **"Dev test users"** picker with the two seeded accounts — **Alice** and **Bob** — plus a free-form field to sign in as any other dev name (mirroring the secret-santa dev-login pattern: identities are created on demand as `dev:<name>`, never from a hardcoded user list).

- Each sign-in establishes a real session as a knight, so you can test the full multi-user transfer flow (holders, recipient pickers, transfer authorization) by signing in as different users.
- On a freshly initialized database, the red brick is bootstrapped to **Alice** and the blue brick to **Bob**, with empty chronicles (genesis entries only), so transfers are testable immediately. This seeding runs in dev only, never in preprod or production.
- Real users get the `knight` role only when their OIDC `groups` claim includes the configured knights group (`OIDC_GROUP_KNIGHTS`, default `chovaliers`); everyone else is a `visitor`.
- Dev login is disabled automatically outside the dev environment (`APP_ENV=staging`/`production`, or `NODE_ENV=production` as a backstop). To disable it explicitly in development, set `DEV_LOGIN=false` in your environment.

```bash
# Start the dev server (secrets via the with-brick-dev launcher), then open
# http://localhost:5173 and use the test-user picker
mise run dev
# (or `PORT=5174 mise run dev` when preprod already holds :5173)

# Or disable dev test-user login
DEV_LOGIN=false scripts/with-brick-dev pnpm dev
```

### Before submitting a change

Run through this checklist every time you open a PR or push a commit:

1. **Type-check** — ensure no TypeScript errors:

   ```bash
   pnpm typecheck
   ```

2. **Build** — verify the production bundle compiles cleanly:

   ```bash
   pnpm build
   ```

3. **Dev smoke test** — start the dev server and manually test the change:

   ```bash
   scripts/with-brick-dev pnpm dev
   ```

4. **Bump version** — update the `version` field in `package.json` (semver):
   - **patch** (`0.0.x`): bug fixes, small UI tweaks
   - **minor** (`0.x.0`): new features, new routes
   - **major** (`x.0.0`): breaking API or DB schema changes

### Working with the database

The database is created automatically on first request. No migration or seed commands needed:

- `server/db.ts` runs on every startup — it creates tables if missing and seeds defaults if the database is empty.
- The DB file defaults to `/app/data/brick.db`. Override with `DB_PATH`:
  ```bash
  DB_PATH=./data/brick.db scripts/with-brick-dev pnpm dev
  ```

Uploads live in a single canonical directory: `IMAGE_PATH` if set, otherwise `$DATA_PATH/uploads`. Deployments created before this convention stored files in `.../upload` (singular) — the server moves them into the canonical directory automatically at startup (and serves from the legacy location as a fallback when the move isn't possible). No manual step needed, but if you prefer to move them yourself:

```bash
# inside the container (works for any deployment; adjust the service name)
docker compose exec brick-tracker sh -c 'mkdir -p /app/data/uploads && mv /app/data/upload/. /app/data/uploads/ && rmdir /app/data/upload'
# or, for bind-mounted volumes, move the files on the host instead
```

### Docker

```bash
# Build the image
docker build -t brick-tracker .

# Run with persistent database volume
docker run -v brick-data:/app/data -p 5000:5000 brick-tracker
```

The Dockerfile is a multi-stage build:

1. **Stage 1 (`build`)**: Install deps with `build-base` (for native compilation), run `pnpm build` (type-check + Vite + esbuild), prune devDependencies.
2. **Stage 2 (`production`)**: Copy built artifacts and runtime deps. Run as non-root `node` user. Mount a volume at `/app/data` to persist `brick.db`.

---

## Deployment: production, preprod, and observability

Two compose entry points in this repo share two Docker networks (`caddy_public` for anything behind the reverse proxy, `telemetry` for the observability backend) with the standalone LGTM stack, which lives in its own repo (`nyancol/selfhosted-deployments`, `Lgtm/compose.yaml`) and is deployed by Arcane:

| Environment       | Command                             | App URL                                     | Data                                         |
| ----------------- | ----------------------------------- | ------------------------------------------- | -------------------------------------------- |
| **Production**    | `docker compose up -d --build`      | `:5000` (via Caddy)                         | bind mount `./brick-tracker-data`            |
| **Preprod**       | `mise run preprod-up`               | `https://brique-dev.patates.club` (`:5173`) | isolated volume `brick-tracker-preprod-data` |
| **Observability** | (separate repo, deployed by Arcane) | Grafana UI via Caddy (`lgtm:3000`)          | volume `lgtm_lgtm-data`                      |

The observability stack creates the `telemetry` network every app instance joins and is expected to be already running.

### Observability (one LGTM instance for the whole host)

The stack lives in the selfhosted-deployments repo (`Lgtm/compose.yaml`): a single `grafana/otel-lgtm` container (embedded OTel collector + Prometheus + Loki + Tempo + Grafana), deployed and managed by Arcane. Every app instance — production container, preprod container, host-run dev server — exports traces, metrics, and logs to it and distinguishes itself by resource attributes:

- `OTEL_SERVICE_NAME=brick-tracker` (stable across environments)
- `OTEL_RESOURCE_ATTRIBUTES=deployment.environment.name=production|preprod|development`

In Grafana, filter or group by `deployment.environment.name`. Host-run dev instances use the loopback-published collector (`OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318`); telemetry activates only when that endpoint is set. Collector ports are never exposed beyond loopback or routed through Caddy.

### Preprod workflow

Preprod is an isolated second instance of the same image for testing, running alongside production with **no observability of its own** — it ships telemetry to the shared LGTM tagged `deployment.environment.name=preprod`.

```bash
# Start (builds if needed) — production keeps running untouched
mise run preprod-up

# Follow logs / stop
mise run preprod-logs
mise run preprod-down        # keeps the preprod data volume
```

Characteristics (see `compose.preprod.yaml`):

- Own container (`brick-tracker-preprod`) and data volume — test traffic never touches production data
- Port `5173` (the dev-mode port); production stays on `5000`
- `APP_URL=https://brique-dev.patates.club`, so OIDC redirects target the preprod domain

Prerequisites for the login round-trip:

1. The observability stack is up (deployed from `nyancol/selfhosted-deployments`, `Lgtm/compose.yaml` — normally running).
2. Pocket-ID's OIDC client allows the redirect URI `https://brique-dev.patates.club/api/auth/callback`.
3. A Caddy route:
   ```
   brique-dev.patates.club {
       reverse_proxy brick-tracker-preprod:5173
   }
   ```

Full reset of the preprod environment:

```bash
docker compose -p brick-preprod -f compose.yaml -f compose.preprod.yaml down -v
```
