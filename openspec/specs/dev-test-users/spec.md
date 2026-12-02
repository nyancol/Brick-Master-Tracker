# Dev Test Users

## Purpose

Development-only authentication that lets a developer sign in as a dev identity without contacting the OIDC provider, so the multi-user transfer flow can be exercised locally. Following the secret-santa pattern, there is no hardcoded user list: any valid name signs in as `dev:<name>` (created on demand). Only the dev environment seeds Alice and Bob, the initial brick holders — staging/preprod and production never seed dev users and never expose dev login.

## Requirements

### Requirement: Dev login gating

Dev-only test-user login SHALL be available only in the dev environment, and SHALL be opt-out via configuration. The system SHALL NOT expose dev login endpoints in staging/preprod or production builds.

#### Scenario: Development environment
- **WHEN** the server runs with `APP_ENV` unset or set to `dev`, and `NODE_ENV` is not `production`
- **THEN** dev login SHALL be enabled unless explicitly disabled with `DEV_LOGIN=false`

#### Scenario: Production environment
- **WHEN** the server runs with `NODE_ENV=production` or `APP_ENV=production`
- **THEN** dev login SHALL be disabled regardless of `DEV_LOGIN`

#### Scenario: Staging/preprod environment
- **WHEN** the server runs with `APP_ENV=staging` (preprod)
- **THEN** dev login SHALL be disabled regardless of `DEV_LOGIN` or `NODE_ENV`

#### Scenario: Explicit opt-out in development
- **WHEN** the server runs in the dev environment with `DEV_LOGIN=false`
- **THEN** dev login SHALL be disabled

### Requirement: Test user seeding

Only in the dev environment, the system SHALL ensure the two canonical seed users (Alice and Bob, both knights) exist in the `users` table, identified by stable synthetic subjects under a `dev:` namespace. No other users SHALL be hardcoded.

#### Scenario: Seed on startup
- **WHEN** the server starts with dev login enabled and the seed users do not yet exist
- **THEN** the system SHALL upsert Alice (`dev:alice`) and Bob (`dev:bob`) with `role = 'knight'`, each with distinct `sub`, `email`, `display_name`, and `username` values

#### Scenario: Idempotent reseed
- **WHEN** the server starts with dev login enabled and the seed users already exist
- **THEN** the system SHALL NOT create duplicate rows, and SHALL update their profile fields (including role) from the seed data

### Requirement: Dev brick bootstrap

Only in the dev environment, on a freshly initialized database, the system SHALL assign initial brick ownership to the seeded users so the transfer flow is immediately testable. Each brick's chronicle SHALL contain only its genesis entry (empty chronicles).

#### Scenario: Fresh database
- **WHEN** the server starts with dev login enabled and `brick_state` is empty
- **THEN** the red brick SHALL be assigned to Alice and the blue brick SHALL be assigned to Bob, each with its genesis row

#### Scenario: Existing bricks
- **WHEN** the server starts with dev login enabled and `brick_state` already contains rows
- **THEN** the system SHALL NOT reassign brick ownership

### Requirement: Dev login config endpoint

The system SHALL provide an unauthenticated endpoint that reports whether dev login is available and lists the dev identities present in the database (seeded holders plus any name created through dev login), with their roles, so the client can decide whether to render the picker and badge the roles.

#### Scenario: Dev login enabled
- **WHEN** a client requests `GET /api/auth/dev` and dev login is enabled
- **THEN** the system SHALL return `200` with `{ enabled: true, users: [{ username, displayName, role }] }` for the `dev:` identities in the database (including Alice and Bob after seeding)

#### Scenario: Dev login disabled
- **WHEN** a client requests `GET /api/auth/dev` and dev login is disabled
- **THEN** the system SHALL return `200` with `{ enabled: false, users: [] }`

### Requirement: Dev login endpoint

The system SHALL provide a dev-only endpoint that establishes an authenticated session for any valid dev identity name without contacting the OIDC provider, creating the identity (as a knight) on first use.

#### Scenario: Valid dev identity
- **WHEN** a client posts `POST /api/auth/dev/login` with a body identifying a dev identity by `username` (1–32 chars in `[a-zA-Z0-9_-]`, with an optional explicit `email`)
- **THEN** the system SHALL upsert that identity as `dev:<name>` with `role = 'knight'`, create a session containing the user's id and email, and return `200` with the same payload shape as `GET /api/auth/me`

#### Scenario: Invalid dev identity
- **WHEN** a client posts `POST /api/auth/dev/login` with a `username` that fails validation, or an invalid explicit `email`
- **THEN** the system SHALL return `400` with an error message

#### Scenario: Dev login disabled
- **WHEN** a client posts `POST /api/auth/dev/login` while dev login is disabled
- **THEN** the system SHALL return `404` with an error message

### Requirement: Dev test-user picker on login page

When dev login is enabled, the login page SHALL present a test-user picker that signs the user in without the OIDC provider: one button per known dev identity (role-badged) plus a free-form field to sign in as any other dev name.

#### Scenario: Picker shown in development
- **WHEN** an unauthenticated user loads the app and dev login is enabled
- **THEN** the login page SHALL display a button for each known dev identity in addition to the OIDC "Sign in" button, each labeled with a localized role badge, plus a name field to sign in as a new dev identity

#### Scenario: Picker hidden when disabled
- **WHEN** an unauthenticated user loads the app and dev login is disabled
- **THEN** the login page SHALL NOT display the test-user picker

#### Scenario: Selecting a test user
- **WHEN** a user clicks a test-user button or submits the name field on the login page
- **THEN** the client SHALL call the dev login endpoint and, on success, reload the app as the authenticated test user
