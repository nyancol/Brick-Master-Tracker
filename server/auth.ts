import * as client from "openid-client";
import type { Configuration, TokenEndpointResponseHelpers } from "openid-client";
import { randomBytes } from "node:crypto";
import db, { ensureGenesisRow } from "./db.js";
import logger from "./logger.js";
import type { User, SessionUser, UserRole } from "../shared/types.js";

let oidcConfig: Configuration | null = null;
let discoveryError: string | null = null;

const issuerUrl = process.env.OIDC_ISSUER;
const clientId = process.env.OIDC_CLIENT_ID;
const clientSecret = process.env.OIDC_CLIENT_SECRET;

// OIDC group names used to derive user roles. Must match the group names in
// the provider exactly (accents included). Unrecognized/missing groups → visitor.
const KNIGHT_GROUP = process.env.OIDC_GROUP_KNIGHTS ?? "Les Chevaliers de l'Amitié";
const VISITOR_GROUP = process.env.OIDC_GROUP_VISITORS ?? "Les Visiteurs";
// Optional OIDC group granting the technical/service role (machine users that
// act via API tokens with read:bricks / write:bricks scopes). Unset by default.
const SERVICE_GROUP = process.env.OIDC_GROUP_SERVICE ?? "";

// Default technical/service user, always present. It authenticates with Bearer
// API tokens (sub = Pocket ID client id) to transfer bricks from front-facing
// systems and write chronicle glosses. It never logs in interactively.
export const DEFAULT_SERVICE_SUB =
  process.env.SERVICE_SUB ?? "client-631868e5-bc1f-46f2-9056-8ed7da1d3d1b";
const DEFAULT_SERVICE_EMAIL = process.env.SERVICE_EMAIL ?? "santa-bot@patates.club";
const DEFAULT_SERVICE_USERNAME = process.env.SERVICE_USERNAME ?? "santa-bot";
const DEFAULT_SERVICE_DISPLAY_NAME = process.env.SERVICE_DISPLAY_NAME ?? "santa-bot";

function isServiceSub(sub: string): boolean {
  return sub === DEFAULT_SERVICE_SUB;
}

export function deriveRoleFromGroups(groups: string[], sub?: string): UserRole {
  if (sub && isServiceSub(sub)) return "service";
  if (SERVICE_GROUP && groups.includes(SERVICE_GROUP)) return "service";
  if (groups.includes(KNIGHT_GROUP)) return "knight";
  return "visitor";
}

export function getOidcConfig(): Configuration | null {
  return oidcConfig;
}

export function getDiscoveryError(): string | null {
  return discoveryError;
}

export async function initOidc(): Promise<void> {
  if (!issuerUrl || !clientId || !clientSecret) {
    discoveryError = "Missing OIDC configuration.";
    logger.warn(
      "OIDC not configured — set OIDC_ISSUER, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET, and either APP_URL or OIDC_REDIRECT_URL",
    );
    return;
  }

  try {
    oidcConfig = await client.discovery(
      new URL(issuerUrl),
      clientId,
      undefined,
      client.ClientSecretPost(clientSecret),
    );
    logger.info(`OIDC client initialized for issuer: ${issuerUrl}`);
  } catch (err) {
    discoveryError = `OIDC discovery failed: ${err instanceof Error ? err.message : String(err)}`;
    logger.error(discoveryError);
  }
}

interface StoredParams {
  state: string;
  nonce: string;
  codeVerifier: string;
}

const pendingStates = new Map<string, StoredParams>();

export async function generateAuthUrl(): Promise<string> {
  if (!oidcConfig) {
    throw new Error("OIDC client not initialized");
  }

  const state = client.randomState();
  const nonce = client.randomNonce();
  const codeVerifier = client.randomPKCECodeVerifier();
  const codeChallenge = await client.calculatePKCECodeChallenge(codeVerifier);

  const params: Record<string, string> = {
    scope: "openid profile email groups",
    state,
    nonce,
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
  };

  const appUrl = process.env.APP_URL;
  const redirectUri = appUrl
    ? `${appUrl.replace(/\/+$/, "")}/api/auth/callback`
    : process.env.OIDC_REDIRECT_URL;
  if (redirectUri) {
    params.redirect_uri = redirectUri;
  }

  const url = client.buildAuthorizationUrl(oidcConfig, params);

  pendingStates.set(state, { state, nonce, codeVerifier });
  return url.toString();
}

export function consumeState(state: string): StoredParams | undefined {
  const result = pendingStates.get(state);
  pendingStates.delete(state);
  return result;
}

export async function handleCallback(currentUrl: URL, stored: StoredParams): Promise<SessionUser> {
  if (!oidcConfig) {
    throw new Error("OIDC client not initialized");
  }

  const tokenSet = (await client.authorizationCodeGrant(oidcConfig, currentUrl, {
    expectedState: stored.state,
    expectedNonce: stored.nonce,
    pkceCodeVerifier: stored.codeVerifier,
  })) as TokenEndpointResponseHelpers;

  const claims = tokenSet.claims();
  if (!claims) {
    throw new Error("No claims in ID token");
  }

  const sub = claims.sub;
  if (!sub) {
    throw new Error("No sub claim in ID token");
  }

  const email = (claims.email as string) ?? `${sub}@unknown`;
  const name = (claims.name as string) ?? email.split("@")[0] ?? sub;
  const picture = (claims.picture as string) ?? null;
  const preferredUsername = (claims.preferred_username as string) ?? null;
  let username: string;
  if (preferredUsername) {
    username = preferredUsername;
  } else {
    username = name.toLowerCase().replace(/\s+/g, "-");
  }

  const rawGroups = (claims as { groups?: unknown }).groups;
  const groups = Array.isArray(rawGroups)
    ? rawGroups.filter((g): g is string => typeof g === "string")
    : [];
  const role = deriveRoleFromGroups(groups, sub);
  if (role === "visitor" && !groups.includes(VISITOR_GROUP)) {
    logger.warn(
      { email, sub, groups },
      "No recognized OIDC group for user — defaulting to visitor",
    );
  }

  const user = upsertUser(sub, email, name, username, picture, role);
  maybeBootstrapBricks(user);

  return { id: user.id, email: user.email };
}

export function upsertUser(
  sub: string,
  email: string,
  displayName: string,
  username: string,
  avatarUrl: string | null,
  role: UserRole,
): User {
  // The default service user must never lose its role (e.g. via an OIDC login
  // without the service group): its sub alone designates it as technical.
  const effectiveRole: UserRole = isServiceSub(sub) ? "service" : role;
  const existing = db
    .prepare("SELECT id, email, display_name, username, avatar_url FROM users WHERE sub = ?")
    .get(sub) as
    | {
        id: number;
        email: string;
        display_name: string;
        username: string;
        avatar_url: string | null;
      }
    | undefined;

  if (existing) {
    db.prepare(
      "UPDATE users SET email = ?, display_name = ?, username = ?, avatar_url = ?, role = ? WHERE id = ?",
    ).run(email, displayName, username, avatarUrl, effectiveRole, existing.id);
    return {
      id: existing.id,
      sub,
      email,
      displayName,
      username,
      role: effectiveRole,
      avatarUrl,
      createdAt: 0,
    };
  }

  const now = Date.now();
  const result = db
    .prepare(
      "INSERT INTO users (sub, email, display_name, username, avatar_url, role, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .run(sub, email, displayName, username, avatarUrl, effectiveRole, now);

  return {
    id: Number(result.lastInsertRowid),
    sub,
    email,
    displayName,
    username,
    role: effectiveRole,
    avatarUrl,
    createdAt: now,
  };
}

export function ensureDefaultServiceUser(): User {
  return upsertUser(
    DEFAULT_SERVICE_SUB,
    DEFAULT_SERVICE_EMAIL,
    DEFAULT_SERVICE_DISPLAY_NAME,
    DEFAULT_SERVICE_USERNAME,
    null,
    "service",
  );
}

export function maybeBootstrapBricks(user: User): void {
  const redOwner = process.env.OIDC_OWNER_RED;
  const blueOwner = process.env.OIDC_OWNER_BLUE;
  if (!redOwner && !blueOwner) return;

  const heldColors = new Set(
    (db.prepare("SELECT color FROM brick_state").all() as Array<{ color: string }>).map(
      (r) => r.color,
    ),
  );

  if (redOwner && redOwner === user.sub && !heldColors.has("red")) {
    db.prepare("INSERT INTO brick_state (color, holder_id, updated_at) VALUES (?, ?, ?)").run(
      "red",
      user.id,
      Date.now(),
    );
    ensureGenesisRow("red", user.id);
    logger.info(
      { color: "red", holder: user.displayName, sub: user.sub },
      "Bootstrapped red brick",
    );
  }

  if (blueOwner && blueOwner === user.sub && !heldColors.has("blue")) {
    db.prepare("INSERT INTO brick_state (color, holder_id, updated_at) VALUES (?, ?, ?)").run(
      "blue",
      user.id,
      Date.now(),
    );
    ensureGenesisRow("blue", user.id);
    logger.info(
      { color: "blue", holder: user.displayName, sub: user.sub },
      "Bootstrapped blue brick",
    );
  }
}

export function getSessionSecret(): string {
  const secret = process.env.SESSION_SECRET;
  if (!secret) {
    if (process.env.NODE_ENV === "production") {
      throw new Error(
        "SESSION_SECRET environment variable is required in production. Generate with: openssl rand -hex 32",
      );
    }
    logger.warn("SESSION_SECRET not set — using random dev secret");
    return randomBytes(32).toString("hex");
  }
  return secret;
}

export interface DevTestUser {
  sub: string;
  email: string;
  displayName: string;
  username: string;
  avatarUrl: string | null;
  role: UserRole;
}

export const DEV_TEST_USERS: DevTestUser[] = [
  {
    sub: "dev:yann",
    email: "yann@example.com",
    displayName: "Yann",
    username: "yann",
    avatarUrl: null,
    role: "knight",
  },
  {
    sub: "dev:anselme",
    email: "anselme@example.com",
    displayName: "Anselme",
    username: "anselme",
    avatarUrl: null,
    role: "knight",
  },
  {
    sub: "dev:thomas",
    email: "thomas@example.com",
    displayName: "Thomas",
    username: "thomas",
    avatarUrl: null,
    role: "knight",
  },
  {
    sub: "dev:salma",
    email: "salma@example.com",
    displayName: "Salma",
    username: "salma",
    avatarUrl: null,
    role: "visitor",
  },
];

export function isDevLoginEnabled(): boolean {
  if (process.env.NODE_ENV === "production") return false;
  return process.env.DEV_LOGIN !== "false";
}

export function seedDevUsers(): void {
  for (const user of DEV_TEST_USERS) {
    upsertUser(user.sub, user.email, user.displayName, user.username, user.avatarUrl, user.role);
  }
  logger.info(`Seeded ${DEV_TEST_USERS.length} dev test users`);
}

export function bootstrapDevBricks(): void {
  const count = db.prepare("SELECT COUNT(*) as count FROM brick_state").get() as { count: number };

  if (count.count > 0) return;

  const owners: Array<{ color: "red" | "blue"; username: string }> = [
    { color: "red", username: "yann" },
    { color: "blue", username: "thomas" },
  ];

  for (const owner of owners) {
    const devUser = DEV_TEST_USERS.find((u) => u.username === owner.username);
    if (!devUser) continue;
    const user = db.prepare("SELECT id FROM users WHERE sub = ?").get(devUser.sub) as
      { id: number } | undefined;
    if (!user) continue;
    db.prepare("INSERT INTO brick_state (color, holder_id, updated_at) VALUES (?, ?, ?)").run(
      owner.color,
      user.id,
      Date.now(),
    );
    ensureGenesisRow(owner.color, user.id);
    logger.info({ color: owner.color, holder: devUser.displayName }, "Bootstrapped dev brick");
  }
}

export function getDevTestUsers(): Array<{
  username: string;
  displayName: string;
  role: UserRole;
}> {
  return DEV_TEST_USERS.map((u) => ({
    username: u.username,
    displayName: u.displayName,
    role: u.role,
  }));
}

export function findDevTestUser(username: string): DevTestUser | undefined {
  return DEV_TEST_USERS.find((u) => u.username === username);
}

export interface AuthMeResponse {
  user: {
    id: number;
    email: string;
    displayName: string;
    username: string;
    avatarUrl: string | null;
    role: UserRole;
  };
  users: Array<{
    id: number;
    displayName: string;
    username: string;
    avatarUrl: string | null;
    role: UserRole;
  }>;
}

export function getAuthMe(userId: number): AuthMeResponse {
  const currentUser = db
    .prepare("SELECT id, email, display_name, username, avatar_url, role FROM users WHERE id = ?")
    .get(userId) as
    | {
        id: number;
        email: string;
        display_name: string;
        username: string;
        avatar_url: string | null;
        role: UserRole;
      }
    | undefined;

  if (!currentUser) {
    throw new Error("User not found");
  }

  const allUsers = db
    .prepare("SELECT id, display_name, username, avatar_url, role FROM users ORDER BY display_name")
    .all() as Array<{
    id: number;
    display_name: string;
    username: string;
    avatar_url: string | null;
    role: UserRole;
  }>;

  return {
    user: {
      id: currentUser.id,
      email: currentUser.email,
      displayName: currentUser.display_name,
      username: currentUser.username,
      avatarUrl: currentUser.avatar_url,
      role: currentUser.role,
    },
    users: allUsers.map((u) => ({
      id: u.id,
      displayName: u.display_name,
      username: u.username,
      avatarUrl: u.avatar_url,
      role: u.role,
    })),
  };
}
