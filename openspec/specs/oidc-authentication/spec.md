# OIDC Authentication

## Purpose

Authenticate users via a generic OIDC provider (targeting Pocket ID) using the Authorization Code flow, manage sessions with express-session backed by SQLite, store user identities, and bootstrap initial brick ownership from environment variables.

## Requirements

### Requirement: OIDC login flow

The system SHALL authenticate users via a generic OIDC provider using the Authorization Code flow. The system SHALL redirect unauthenticated users to the OIDC provider's authorization endpoint and handle the callback to establish a session. The authorization request SHALL include the `groups` scope so the provider returns the user's group memberships.

#### Scenario: User initiates login
- **WHEN** an unauthenticated user navigates to the app
- **THEN** the system SHALL display a login page with a "Sign in" button that redirects to `/api/auth/login`

#### Scenario: OIDC authorization redirect
- **WHEN** a user requests `GET /api/auth/login`
- **THEN** the system SHALL redirect the browser to the OIDC provider's authorization endpoint with the configured client_id, redirect_uri, response_type=code, scope=openid+profile+email+groups, and a random state parameter

#### Scenario: OIDC callback with valid code
- **WHEN** the OIDC provider redirects back to `GET /api/auth/callback` with a valid authorization code and matching state parameter
- **THEN** the system SHALL exchange the code for tokens at the token endpoint, validate the ID token (issuer, audience, expiry, signature via JWKS), extract the user's sub, email, name, picture, and groups claims, upsert the user in the database (deriving their role from groups per the user-groups capability), create an express-session containing the user's id and email, and redirect the browser to the SPA root

#### Scenario: OIDC callback with invalid code
- **WHEN** the OIDC provider redirects back to `GET /api/auth/callback` with an invalid or expired authorization code
- **THEN** the system SHALL return a 401 status with an error message

#### Scenario: OIDC callback with mismatched state
- **WHEN** the OIDC provider redirects back to `GET /api/auth/callback` with a state parameter that does not match the stored state
- **THEN** the system SHALL return a 401 status with an error message

### Requirement: OIDC provider configuration

The system SHALL configure the OIDC relying party from environment variables, with support for discovery via the provider's `.well-known/openid-configuration` endpoint.

#### Scenario: Provider discovery succeeds
- **WHEN** the server starts and `OIDC_ISSUER` is set to a valid OIDC provider URL
- **THEN** the system SHALL fetch the provider's OpenID configuration from `{OIDC_ISSUER}/.well-known/openid-configuration` and use it for future auth requests

#### Scenario: Provider discovery fails
- **WHEN** the server starts and the OIDC provider's discovery endpoint is unreachable or returns invalid data
- **THEN** the system SHALL log an error and continue serving — auth endpoints will fail gracefully for users

#### Scenario: Missing required env vars
- **WHEN** the server starts and any required OIDC env var (OIDC_ISSUER, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET, OIDC_REDIRECT_URL, SESSION_SECRET) is not set
- **THEN** the system SHALL log a warning for each missing var and auth endpoints will not be functional

### Requirement: Session management

The system SHALL manage user sessions using express-session backed by a SQLite session store with httpOnly cookies. The session cookie SHALL carry the `Secure` attribute whenever the app is served over HTTPS, determined from the `APP_URL` protocol (`https://`); deployments served over plain HTTP SHALL continue to work with a non-Secure cookie.

#### Scenario: Session created on login
- **WHEN** a user successfully authenticates via OIDC
- **THEN** the system SHALL create a session in the SQLite sessions table and set an httpOnly, SameSite=Lax session cookie

#### Scenario: Secure cookie behind HTTPS
- **WHEN** `APP_URL` is set to an `https://` URL and a user authenticates
- **THEN** the session cookie SHALL be set with the `Secure` attribute so browsers never transmit it over plain HTTP

#### Scenario: Non-Secure cookie over plain HTTP
- **WHEN** `APP_URL` is unset or uses `http://` and a user authenticates
- **THEN** the session cookie SHALL be set without the `Secure` attribute so login continues to work on plain-HTTP deployments

#### Scenario: Session validated on authenticated endpoints
- **WHEN** a request includes a valid session cookie
- **THEN** the system SHALL populate `req.session.user` with the user's id and email retrieved from the session store

#### Scenario: Session rejected when invalid
- **WHEN** a request includes an expired or tampered session cookie
- **THEN** the system SHALL treat the request as unauthenticated (no `req.session.user`)

#### Scenario: Logout destroys session
- **WHEN** a user requests `GET /api/auth/logout` with a valid session
- **THEN** the system SHALL destroy the session in the SQLite store, clear the session cookie, and redirect to the SPA root

### Requirement: Current user endpoint

The system SHALL provide an endpoint to retrieve the current authenticated user's information and the full users list, including each user's role.

#### Scenario: Authenticated user requests /auth/me
- **WHEN** an authenticated user requests `GET /api/auth/me`
- **THEN** the system SHALL return a JSON object with `user` (id, email, displayName, username, avatarUrl, role) and `users` (array of all users with id, displayName, username, and role)

#### Scenario: Unauthenticated user requests /auth/me
- **WHEN** an unauthenticated user requests `GET /api/auth/me`
- **THEN** the system SHALL return a 401 status

### Requirement: User identity storage

The system SHALL store OIDC user identities in a `users` table with their OIDC subject as the unique identity anchor.

#### Scenario: New user logs in first time
- **WHEN** a user completes OIDC login and their OIDC sub does not exist in the users table
- **THEN** the system SHALL create a new user row with their sub, email, display name (from OIDC name claim or email prefix), avatar URL, and current timestamp

#### Scenario: Returning user logs in
- **WHEN** a user completes OIDC login and their OIDC sub already exists in the users table
- **THEN** the system SHALL update their email, display name, and avatar URL with the latest OIDC claims without changing their internal user ID

### Requirement: Initial brick ownership bootstrap

The system SHALL assign initial brick ownership on first database creation based on environment variables mapping OIDC subjects to brick colors.

#### Scenario: Bootstrap with configured owners
- **WHEN** the database is freshly created (no users, no brick_state rows) and a user logs in whose OIDC sub matches OIDC_OWNER_RED
- **THEN** the system SHALL assign the red brick to that user after their login completes

#### Scenario: Bootstrap with unconfigured owner
- **WHEN** OIDC_OWNER_RED is empty or not set
- **THEN** the red brick SHALL remain unheld until manually assigned

#### Scenario: Bootstrap after first users exist
- **WHEN** the database already has users and brick_state rows
- **THEN** the bootstrap logic SHALL NOT reassign brick ownership

### Requirement: Default technical/service user

The system SHALL always seed a default technical/service user (`santa-bot`, email `santa-bot@patates.club`, subject `client-631868e5-bc1f-46f2-9056-8ed7da1d3d1b`) with `role = 'service'` at startup in every environment. The seed SHALL be idempotent and SHALL never downgrade the role. The subject, email, username, and display name SHALL be overridable via the `SERVICE_SUB`, `SERVICE_EMAIL`, `SERVICE_USERNAME`, and `SERVICE_DISPLAY_NAME` environment variables.

#### Scenario: Fresh database boots with santa-bot
- **WHEN** the server starts with an empty `users` table
- **THEN** a user row with the default service subject and `role = 'service'` SHALL exist afterwards

#### Scenario: Service subject never loses its role
- **WHEN** any upsert or OIDC login references the reserved service subject with a non-service role
- **THEN** the stored role SHALL remain `'service'`

### Requirement: API resource-server tokens (read service access)

The system SHALL accept Pocket ID API access tokens (RFC 8707 resource tokens issued via the client-credentials grant) as Bearer credentials on auth-required read endpoints, so service users can read the app with limited permissions and no session. Bearer tokens SHALL be validated against the Pocket ID JWKS (signature, issuer, audience, expiry) and SHALL require the read permission (`read:bricks`, or `write:bricks` which implies read).

#### Scenario: Auth-required read with valid read token
- **WHEN** a request to `GET /api/transfers/:id/comments` or `GET /api/uploads/:filename` carries `Authorization: Bearer <token>` where the token's audience is `OIDC_API_RESOURCE` and its scopes include `read:bricks` (or `write:bricks`, which implies read)
- **THEN** the system SHALL accept the request as authenticated; for comments, `huzzahedByMe` SHALL be `false` since machine tokens have no session user

#### Scenario: Auth-required read without credentials
- **WHEN** a request to an auth-required read endpoint carries no session cookie and no Bearer token
- **THEN** the system SHALL return a 401 status

#### Scenario: Token with missing scope
- **WHEN** a request carries a valid Bearer token whose scopes include neither `read:bricks` nor `write:bricks`
- **THEN** the system SHALL return a 403 status

#### Scenario: Invalid or expired token
- **WHEN** a request carries a Bearer token with an invalid signature, wrong issuer or audience, or past expiry
- **THEN** the system SHALL return a 401 status

#### Scenario: API resource unconfigured
- **WHEN** `OIDC_API_RESOURCE` (or `API_RESOURCE`) is empty or unset and a request carries a Bearer token
- **THEN** the system SHALL reject the token with a 401 status while session authentication keeps working

#### Scenario: Public reads need no token
- **WHEN** a request targets a public endpoint (`/api/bricks`, `/api/transfers`, `/api/transfers/:id/story`, `/api/environment`)
- **THEN** the system SHALL serve it with no authentication, with or without a Bearer token

### Requirement: API resource-server tokens (write service access)

The system SHALL accept Bearer tokens with the `write:bricks` scope on brick-transfer endpoints (`POST /api/bricks/:color/transfer`, `POST /api/bricks/blue/seize`) and chronicle-gloss creation (`POST /api/transfers/:id/comments`), so service users can transfer bricks between players and write messages in the chronicles without a session. All other write endpoints (story edit, image upload/delete, huzzah, blot, chisel) SHALL remain session-only. The token's `sub` SHALL map to a known user (`users.sub`); business rules (knight role, current-holder, sender-only where applicable) SHALL apply unchanged, with the mapped user as actor.

#### Scenario: Transfer with valid write token
- **WHEN** a request to `POST /api/bricks/:color/transfer` carries a valid Bearer token with `write:bricks` scope whose `sub` maps to a knight or service user who is the current holder of that brick
- **THEN** the system SHALL perform the transfer, recording the mapped user as actor, exactly as for a session transfer

#### Scenario: Seize with valid write token
- **WHEN** a request to `POST /api/bricks/blue/seize` carries a valid Bearer token with `write:bricks` scope whose `sub` maps to a knight or service user who is not the current holder
- **THEN** the system SHALL perform the seizure, recording the mapped user as actor

#### Scenario: Chronicle gloss with valid write token
- **WHEN** a request to `POST /api/transfers/:id/comments` carries a valid Bearer token with `write:bricks` scope whose `sub` maps to a known user
- **THEN** the system SHALL create the gloss with the mapped user as author

#### Scenario: Write with read-only token
- **WHEN** a request to a write endpoint carries a valid Bearer token whose scopes include `read:bricks` but not `write:bricks`
- **THEN** the system SHALL return a 403 status

#### Scenario: Write token with unknown actor
- **WHEN** a request to a write endpoint carries a valid Bearer token with `write:bricks` scope whose `sub` does not match any `users.sub`
- **THEN** the system SHALL return a 403 status

#### Scenario: Bearer token on other write endpoints
- **WHEN** a request to any other write endpoint (story edit, image upload/delete, huzzah, blot, chisel) carries only a Bearer token and no session cookie
- **THEN** the system SHALL return a 401 status, since those writes require a session
