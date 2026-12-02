# User Directory

## Purpose

Allow front-facing systems (and session users) to look up a user's details by their numeric id or subject (`sub`), gated by the read scope.

## Requirements

### Requirement: User lookup by id or sub

The system SHALL provide an authenticated endpoint that returns the full user record for a numeric user id or a `sub` value. Access SHALL require a session or a Bearer API token with the read scope (`write:bricks` implies read, as elsewhere).

#### Scenario: Lookup by numeric id
- **WHEN** an authenticated client requests `GET /api/users/7`
- **THEN** the system SHALL return `200` with the `User` payload (`id`, `sub`, `email`, `displayName`, `username`, `role`, `avatarUrl`, `createdAt`) for the user with that id

#### Scenario: Lookup by sub
- **WHEN** an authenticated client requests `GET /api/users/dev:alice` (URL-encoded as needed)
- **THEN** the system SHALL return `200` with the `User` payload for the user with that `sub`

#### Scenario: Unknown identifier
- **WHEN** an authenticated client requests `GET /api/users/:identifier` with an id or `sub` that matches no user
- **THEN** the system SHALL return `404` with an error message

#### Scenario: Unauthenticated request
- **WHEN** a client requests `GET /api/users/:identifier` without a session or Bearer token
- **THEN** the system SHALL return `401` with an error message

#### Scenario: Bearer token without read scope
- **WHEN** a client presents a valid Bearer API token lacking the read scope
- **THEN** the system SHALL return `403` with an error message
