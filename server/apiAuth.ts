import { createRemoteJWKSet, jwtVerify } from "jose";
import type { NextFunction, Request, Response } from "express";
import logger from "./logger.js";
import db from "./db.js";

// Pocket ID resource-server (RFC 8707) configuration.
// The resource identifier is the token audience — it must match exactly what
// is configured in Pocket ID under Administration → APIs (e.g.
// `https://brique.example.com/api` or `api.brique.example.com`).
// It cannot be changed later in Pocket ID, so configure it via env.
export const API_RESOURCE = process.env.OIDC_API_RESOURCE ?? process.env.API_RESOURCE ?? "";

// Permission keys defined on the Pocket ID API.
// `read:bricks` grants read-only service access (GETs).
// `write:bricks` grants write access to brick transfers and chronicle glosses
// (comments) AND implies read access.
export const READ_SCOPE = process.env.API_READ_SCOPE ?? "read:bricks";
export const WRITE_SCOPE = process.env.API_WRITE_SCOPE ?? "write:bricks";

export interface ApiToken {
  sub: string;
  scopes: string[];
  clientId: string | null;
}

let jwks: ReturnType<typeof createRemoteJWKSet> | null = null;
let warnedNoResource = false;

function getJwksUrl(): string | null {
  const issuer = process.env.OIDC_ISSUER?.replace(/\/+$/, "");
  if (!issuer) return null;
  return `${issuer}/.well-known/jwks.json`;
}

function getJwks() {
  if (jwks) return jwks;
  const url = getJwksUrl();
  if (!url) return null;
  jwks = createRemoteJWKSet(new URL(url));
  return jwks;
}

function parseScopes(payload: Record<string, unknown>): string[] {
  const raw = payload.scope ?? payload.scp ?? payload.scopes;
  if (typeof raw === "string") return raw.split(" ").filter(Boolean);
  if (Array.isArray(raw)) return raw.filter((s): s is string => typeof s === "string");
  return [];
}

export async function verifyApiToken(token: string): Promise<ApiToken> {
  if (!API_RESOURCE) {
    throw new Error("API resource not configured — set OIDC_API_RESOURCE");
  }
  const keySet = getJwks();
  if (!keySet) {
    throw new Error("OIDC issuer not configured — cannot verify API tokens");
  }
  const issuer = process.env.OIDC_ISSUER!.replace(/\/+$/, "");
  const { payload } = await jwtVerify(token, keySet, {
    issuer,
    audience: API_RESOURCE,
  });
  const sub = typeof payload.sub === "string" ? payload.sub : "";
  if (!sub) throw new Error("Token has no sub claim");
  const scopes = parseScopes(payload as Record<string, unknown>);
  const clientId =
    (payload.client_id as string | undefined) ??
    (payload.clientId as string | undefined) ??
    (payload.azp as string | undefined) ??
    null;
  return { sub, scopes, clientId };
}

export function extractBearer(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header) return null;
  const [scheme, token] = header.split(" ");
  if (!token || scheme.toLowerCase() !== "bearer") return null;
  return token;
}

function hasReadScope(scopes: string[]): boolean {
  return scopes.includes(READ_SCOPE) || scopes.includes(WRITE_SCOPE);
}

function hasWriteScope(scopes: string[]): boolean {
  return scopes.includes(WRITE_SCOPE);
}

/**
 * Resolve the acting user id for a request authenticated via session or
 * Bearer API token. Session users resolve directly; Bearer tokens resolve by
 * matching the token `sub` against `users.sub`. Returns null when the token
 * sub does not map to a known user — callers treat this as 403 so tokens
 * cannot act as phantom authors/holders.
 */
export function getRequestActorId(req: Request): number | null {
  if (req.session.user) return req.session.user.id;
  const sub = req.apiToken?.sub;
  if (!sub) return null;
  const row = db.prepare("SELECT id FROM users WHERE sub = ?").get(sub) as
    { id: number } | undefined;
  return row?.id ?? null;
}

async function verifyBearer(req: Request, res: Response): Promise<ApiToken | null> {
  const token = extractBearer(req);
  if (!token) {
    res.status(401).json({ error: "Authentication required" });
    return null;
  }

  if (!API_RESOURCE) {
    if (!warnedNoResource) {
      warnedNoResource = true;
      logger.warn("Bearer token rejected — OIDC_API_RESOURCE is not configured");
    }
    res.status(401).json({ error: "API token authentication not configured" });
    return null;
  }

  try {
    return await verifyApiToken(token);
  } catch (err) {
    req.log.warn({ err }, "API token verification failed");
    res.status(401).json({ error: "Invalid API token" });
    return null;
  }
}

/**
 * Allow session users OR machine-to-machine Bearer tokens with read access.
 * Used for auth-required GETs (comments, images). Public GETs stay public.
 * `write:bricks` implies read.
 */
export async function requireReadApi(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  if (req.session.user) {
    next();
    return;
  }

  const apiToken = await verifyBearer(req, res);
  if (!apiToken) return;

  if (!hasReadScope(apiToken.scopes)) {
    res.status(403).json({ error: `Missing required scope: ${READ_SCOPE}` });
    return;
  }
  req.apiToken = apiToken;
  next();
}

/**
 * Allow session users OR machine-to-machine Bearer tokens with write access.
 * Used for brick transfers (transfer + seize) and chronicle glosses
 * (POST comments). All other writes stay session-only.
 * Business rules (holder, knight role, sender-only, …) still apply — the
 * Bearer token's `sub` must map to a known user via `getRequestActorId`.
 */
export async function requireWriteApi(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  if (req.session.user) {
    next();
    return;
  }

  const apiToken = await verifyBearer(req, res);
  if (!apiToken) return;

  if (!hasWriteScope(apiToken.scopes)) {
    res.status(403).json({ error: `Missing required scope: ${WRITE_SCOPE}` });
    return;
  }
  req.apiToken = apiToken;
  next();
}
