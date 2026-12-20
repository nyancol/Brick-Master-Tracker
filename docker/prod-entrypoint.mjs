#!/usr/bin/env node
// Prod boot loader: fetch secrets from OpenBao with the brick-prod AppRole,
// then exec the app with secrets in process memory only.
//
// Same trust model as the dev launcher (scripts/with-brick-dev): AppRole
// login, fetch KV values, revoke the token immediately, exec. The token
// never outlives the fetch, and secret values are never logged (names only).
//
// Activation: runs the vault path only when AppRole bootstrap credentials
// are present (BAO_ROLE_ID + BAO_SECRET_ID — the only secret-bearing values
// the Arcane prod .env holds). Without them it execs the wrapped command
// untouched with a legacy-path warning — that is the rollback path (explicit
// env values, design D7) and the preprod path, where secrets arrive via the
// deploy-time .env.preprod. With half a credential pair it fails closed.
//
// Vault layout (brick-prod is read-only on these, provisioned by Bao
// Operator, verified live 2026-12-12):
//   secret/brick/prod/app                  { app_url, session_secret }
//   secret/brick/prod/pocketid/client_u2m  { issuer, client_id, client_secret }
//   secret/brick/prod/backup               { hook_secret }   (OPTIONAL —
//                                            BACKUP_HOOK_TOKEN; absent =
//                                            backup snapshot endpoint
//                                            disabled, boot never affected)
// OIDC_OWNER_RED/BLUE are user identifiers, not credentials — they stay
// structural (Arcane .env), never vault-delivered.
//
// Env inputs:
//   BAO_ADDR            OpenBao base URL (default http://openbao:8200 — the
//                       container name on the shared openbao_default network)
//   BAO_ROLE_ID / BAO_SECRET_ID (bootstrap pair; required together in prod)
//   VAULT_KV_MOUNT      KV mount (default secret)
//   VAULT_PREFIX        key prefix under the mount (default brick/prod)
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

export const DEFAULT_BAO_ADDR = "http://openbao:8200";
export const DEFAULT_KV_MOUNT = "secret";
export const DEFAULT_PREFIX = "brick/prod";

// [kv sub-path, vault field, target env var, optional?]
// The 4th element marks an OPTIONAL mapping: an absent/empty vault sub-path
// leaves its target env unset (never fails the boot). Omit it for required
// mappings, whose absence aborts via REQUIRED_ENVS.
export const SECRET_MAP = [
  ["app", "app_url", "APP_URL"],
  ["app", "session_secret", "SESSION_SECRET"],
  ["pocketid/client_u2m", "issuer", "OIDC_ISSUER"],
  ["pocketid/client_u2m", "client_id", "OIDC_CLIENT_ID"],
  ["pocketid/client_u2m", "client_secret", "OIDC_CLIENT_SECRET"],
  // OPTIONAL backup snapshot hook (zerobyte pre-backup webhook target). The
  // 4th element marks the mapping optional — NOT added to REQUIRED_ENVS: an
  // absent secret/brick/prod/backup entry leaves BACKUP_HOOK_TOKEN unset,
  // which disables POST /api/v1/backup/snapshot (404, fail closed) and never
  // fails the boot. The existing brick-prod policy already covers the path
  // (read on secret/data/brick/prod/*); creating the KV entry is an owner
  // action. The value is never logged — names/paths only.
  ["backup", "hook_secret", "BACKUP_HOOK_TOKEN", true],
];

// Missing/empty values for these abort the boot (fail closed). All five are
// needed for a functional production boot: OIDC login and session signing.
export const REQUIRED_ENVS = [
  "APP_URL",
  "SESSION_SECRET",
  "OIDC_ISSUER",
  "OIDC_CLIENT_ID",
  "OIDC_CLIENT_SECRET",
];

export class VaultError extends Error {}

/** True when a full bootstrap pair is present; throws when only half is. */
export function bootstrapState(env) {
  const roleId = (env.BAO_ROLE_ID ?? "").trim();
  const secretId = (env.BAO_SECRET_ID ?? "").trim();
  if (roleId && secretId) return { enabled: true, roleId, secretId };
  if (roleId || secretId) {
    throw new VaultError(
      "Invalid config: BAO_ROLE_ID and BAO_SECRET_ID must be set together (or neither, for the legacy env path).",
    );
  }
  return { enabled: false };
}

async function requestJson(addr, path, { method = "GET", token, body } = {}, fetchImpl = fetch) {
  let res;
  try {
    res = await fetchImpl(`${addr.replace(/\/+$/, "")}${path}`, {
      method,
      headers: {
        ...(token ? { "X-Vault-Token": token } : {}),
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  } catch (err) {
    throw new VaultError(`Cannot reach OpenBao at ${addr}${path}: ${err.message}`);
  }
  if (!res.ok) {
    const err = new VaultError(`OpenBao ${method} ${path} failed with status ${res.status}.`);
    // Attach the HTTP status so callers can distinguish an absent KV entry
    // (404) from auth/network failures. Never used to weaken required reads.
    err.status = res.status;
    throw err;
  }
  // 204 No Content (e.g. revoke-self) and other empty bodies are success.
  const text = await res.text();
  if (text.trim() === "") return {};
  try {
    return JSON.parse(text);
  } catch (err) {
    // A 200 with a non-JSON body (proxy error page, corrupt response) must
    // surface as a VaultError naming the path, not a raw SyntaxError —
    // failure classification in fetchKvSub relies on VaultError instances.
    throw new VaultError(`OpenBao ${method} ${path} returned a non-JSON body: ${err.message}`);
  }
}

/** AppRole login → client token. */
export async function approleLogin(addr, roleId, secretId, fetchImpl = fetch) {
  const data = await requestJson(
    addr,
    "/v1/auth/approle/login",
    { method: "POST", body: { role_id: roleId, secret_id: secretId } },
    fetchImpl,
  );
  const token = data?.auth?.client_token;
  if (!token) throw new VaultError("OpenBao AppRole login returned no client token.");
  return token;
}

/**
 * Read one KV v2 sub-path → its data map (values coerced to string).
 * With { optional: true }, an absent entry (KV 404 or empty envelope)
 * resolves to null instead of throwing — used for OPTIONAL mappings whose
 * absence must leave the target env unset, never fail the boot. A 403
 * (policy error) still throws: a silently unreadable vault must stay loud.
 */
export async function fetchKvSub(addr, token, mount, prefix, sub, fetchImpl = fetch, opts = {}) {
  let data;
  try {
    data = await requestJson(addr, `/v1/${mount}/data/${prefix}/${sub}`, { token }, fetchImpl);
  } catch (err) {
    if (opts.optional && err instanceof VaultError && err.status === 404) return null;
    throw err;
  }
  const fields = data?.data?.data;
  if (!fields || typeof fields !== "object") {
    if (opts.optional) return null;
    throw new VaultError(`OpenBao has no data at ${mount}/${prefix}/${sub}.`);
  }
  return fields;
}

/** Best-effort self-revoke (mirrors with-brick-dev: values are already in RAM). */
export async function revokeSelf(addr, token, fetchImpl = fetch) {
  try {
    await requestJson(addr, "/v1/auth/token/revoke-self", { method: "POST", token }, fetchImpl);
  } catch (err) {
    console.warn(`OpenBao token revoke failed (ignoring): ${err.message}`);
  }
}

/**
 * Fetch every mapped secret and return the env overlay (ENV name → value).
 * Throws VaultError when any required value is missing. Never includes
 * secret values in messages — names/paths only.
 */
export async function loadVaultEnv(env, fetchImpl = fetch) {
  const addr = (env.BAO_ADDR ?? "").trim() || DEFAULT_BAO_ADDR;
  const mount = (env.VAULT_KV_MOUNT ?? "").trim() || DEFAULT_KV_MOUNT;
  const prefix = (env.VAULT_PREFIX ?? "").trim() || DEFAULT_PREFIX;
  const { roleId, secretId } = bootstrapState(env);
  if (!roleId || !secretId) {
    throw new VaultError("BAO_ROLE_ID/BAO_SECRET_ID are required for the vault path.");
  }
  const token = await approleLogin(addr, roleId, secretId, fetchImpl);
  try {
    const overlay = {};
    const cache = new Map();
    // A sub-path is read as optional only when EVERY mapping pointing at it
    // is optional: an absent optional sub leaves its targets unset (endpoint
    // disabled), while an absent required sub still fails the boot.
    const requiredSubs = new Set(SECRET_MAP.filter((m) => !m[3]).map((m) => m[0]));
    for (const [sub, field, target] of SECRET_MAP) {
      if (!cache.has(sub)) {
        cache.set(
          sub,
          await fetchKvSub(addr, token, mount, prefix, sub, fetchImpl, {
            optional: !requiredSubs.has(sub),
          }),
        );
      }
      const fields = cache.get(sub);
      const raw = fields === null ? undefined : fields[field];
      const value = raw === undefined || raw === null ? "" : String(raw);
      if (value.trim() !== "") overlay[target] = value;
    }
    const missing = REQUIRED_ENVS.filter((name) => (overlay[name] ?? "").trim() === "");
    if (missing.length > 0) {
      throw new VaultError(
        `OpenBao did not provide required values (${mount}/${prefix}): ${missing.join(", ")}.`,
      );
    }
    console.info(`Loaded ${Object.keys(overlay).length} values from OpenBao (${mount}/${prefix}).`);
    return overlay;
  } finally {
    await revokeSelf(addr, token, fetchImpl);
  }
}

/** Exec the wrapped command. Forwards signals, propagates the exit code. */
export function execCommand(command, args, env) {
  const child = spawn(command, args, { stdio: "inherit", env });
  for (const signal of ["SIGTERM", "SIGINT"]) {
    process.on(signal, () => child.kill(signal));
  }
  child.on("error", (err) => {
    console.error(`Failed to start ${command}: ${err.message}`);
    process.exit(1);
  });
  child.on("exit", (code, sig) => {
    if (sig) process.kill(process.pid, sig);
    else process.exit(code ?? 1);
  });
}

export async function run(argv, env) {
  const [command, ...args] = argv;
  if (!command) {
    console.error("Usage: prod-entrypoint.mjs <command> [args...]");
    process.exit(1);
  }
  const bootstrap = bootstrapState(env);
  if (!bootstrap.enabled) {
    console.warn(
      "No OpenBao bootstrap pair (BAO_ROLE_ID/BAO_SECRET_ID) — legacy env delivery in use " +
        "(passing through to the wrapped command; set the bootstrap pair to fetch from OpenBao).",
    );
    execCommand(command, args, env);
    return;
  }
  const overlay = await loadVaultEnv(env);
  const childEnv = { ...env, ...overlay };
  // Vault mode is authoritative for mapped secrets: a target the vault did
  // not provide must not survive from the orchestrator env — a stale value
  // would silently re-enable a feature the vault says is off (e.g. an
  // optional BACKUP_HOOK_TOKEN defeating the fail-closed contract). Same
  // class of concern as the SecretID scrub below.
  const mappedTargets = new Set(SECRET_MAP.map((m) => m[2]));
  for (const target of mappedTargets) {
    if (!(target in overlay)) delete childEnv[target];
  }
  // Bootstrap single-use credentials: the token is revoked, the SecretID
  // must not linger in the app's environment (docker inspect surface).
  delete childEnv.BAO_SECRET_ID;
  delete childEnv.BAO_TOKEN;
  execCommand(command, args, childEnv);
}

const isMain = process.argv[1] === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    await run(process.argv.slice(2), process.env);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
