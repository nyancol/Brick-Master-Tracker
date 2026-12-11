#!/usr/bin/env bash
# Fetch brick preprod secrets from OpenBao (KV v2) and assemble .env.preprod.
#
# Replaces the former `PREPROD_ENV` GitHub repo secret: the runner proves its
# identity with a GitHub Actions OIDC JWT (requires job-level `id-token: write`
# and the `preprod` GitHub environment), exchanges it at
# `POST $BAO_ADDR/v1/auth/github/login` (role `brick-preprod`, audience `openbao`),
# and reads only `secret/brick/preprod/*` (policy `brick-preprod-policy`).
#
# Secret-bearing values come from OpenBao; the structural (non-secret) block
# below is versioned here on purpose — compose files and this script are the
# authoritative env contract. OIDC_OWNER_RED/BLUE are user identifiers, not
# credentials: they stay structural (left empty here; the preprod instance
# starts with unheld bricks unless the owner sets them in this block).
#
# Local testing (no OIDC): export BAO_TOKEN=<token with brick-preprod-policy>
# and run this script; it skips the OIDC exchange entirely.
#
# Usage: .agents/skills/ops-preview/scripts/preprod-secrets.sh [.env.preprod]
set -euo pipefail

OUT="${1:-.env.preprod}"
# Preprod runs on the self-hosted runner, which shares the `openbao_default`
# docker network with the OpenBao container: reach it by container name.
# Explicit $BAO_ADDR always wins (e.g. host-local testing needs
# BAO_ADDR=http://127.0.0.1:8200 since `openbao` only resolves inside docker).
BAO_ADDR="${BAO_ADDR:-http://openbao:8200}"
ROLE="brick-preprod"

if [ -z "${BAO_TOKEN:-}" ]; then
  : "${ACTIONS_ID_TOKEN_REQUEST_TOKEN:?id-token: write not granted or not running on Actions}"
  : "${ACTIONS_ID_TOKEN_REQUEST_URL:?id-token: write not granted or not running on Actions}"
  OIDC_RESP="$(curl -fsS -H "Authorization: bearer $ACTIONS_ID_TOKEN_REQUEST_TOKEN" \
    "${ACTIONS_ID_TOKEN_REQUEST_URL}&audience=openbao")" \
    || { echo "::error::Failed to mint GitHub OIDC JWT (id-token permission / environment)." >&2; exit 1; }
  JWT="$(printf '%s' "$OIDC_RESP" | python3 -c 'import sys,json; print(json.load(sys.stdin)["value"])')"
  LOGIN_RESP="$(curl -fsS -X POST "$BAO_ADDR/v1/auth/github/login" \
    -d "{\"role\":\"$ROLE\",\"jwt\":\"$JWT\"}")" \
    || { echo "::error::Cannot reach OpenBao at $BAO_ADDR (role $ROLE). Is the runner on the openbao_default network and the openbao container up?" >&2; exit 1; }
  BAO_TOKEN="$(printf '%s' "$LOGIN_RESP" | python3 -c 'import sys,json; print(json.load(sys.stdin)["auth"]["client_token"])')"
  unset JWT OIDC_RESP LOGIN_RESP
  MINTED=1
fi

# Revoke the self-minted token on every exit path (values are already in the
# env file or the run failed). A caller-supplied BAO_TOKEN (local testing) is
# never revoked — it is not ours.
cleanup() {
  if [ "${MINTED:-0}" = "1" ] && [ -n "${BAO_TOKEN:-}" ]; then
    curl -fsS -X POST -H "X-Vault-Token: $BAO_TOKEN" "$BAO_ADDR/v1/auth/token/revoke-self" >/dev/null 2>&1 \
      || echo "::warning::OpenBao token revoke failed (token expires on its own TTL)" >&2
  fi
}
trap cleanup EXIT

# fetch <sub-secret>: its data map as "key=value" lines on stdout
fetch() {
  curl -fsS -H "X-Vault-Token: $BAO_TOKEN" \
    "$BAO_ADDR/v1/secret/data/brick/preprod/$1" \
    | python3 -c 'import sys,json
for k, v in sorted(json.load(sys.stdin)["data"]["data"].items()):
    print(f"{k}={v}")'
}

# q <value>: double-quote values containing whitespace, quotes or backslashes
q() {
  local v="$1"
  if [[ "$v" == *[[:space:]]* || "$v" == *\"* || "$v" == *\'* || "$v" == *\\* ]]; then
    printf '"%s"' "$v"
  else
    printf '%s' "$v"
  fi
}

# get <sub> <field>: single value (empty if absent)
get() {
  fetch "$1" 2>/dev/null | sed -n "s/^$2=//p" | head -1
}

{
  # --- structural block (non-secret, versioned here) ---
  cat <<'EOT'
NODE_ENV=staging
APP_ENV=staging
DEV_LOGIN=
OIDC_REDIRECT_URL=
OIDC_GROUP_KNIGHTS=chovaliers
OIDC_GROUP_SERVICE=
OIDC_API_RESOURCE=
API_RESOURCE=
API_READ_SCOPE=read:bricks
API_WRITE_SCOPE=write:bricks
SERVICE_SUB=client-631868e5-bc1f-46f2-9056-8ed7da1d3d1b
SERVICE_EMAIL=santa-bot@patates.club
SERVICE_USERNAME=santa-bot
SERVICE_DISPLAY_NAME=santa-bot
HOST_PORT=5173
# Owner subjects stay structural (user identifiers, not vault material);
# left empty so preprod starts with unheld bricks unless the owner sets
# them here.
OIDC_OWNER_RED=
OIDC_OWNER_BLUE=
# APP_URL is pinned by compose.preprod.yaml (https://brique-dev.patates.club);
# the vault app block also carries app_url and is emitted below for
# completeness. OIDC_REDIRECT_URL stays empty: APP_URL drives the redirect.
EOT
  # --- OpenBao-sourced (identity + secrets, per source system) ---
  echo "APP_URL=$(q "$(get app app_url)")"
  echo "SESSION_SECRET=$(q "$(get app session_secret)")"
  # pocketid layout mirrors dev: secret/brick/preprod/pocketid/client_u2m
  echo "OIDC_ISSUER=$(q "$(get pocketid/client_u2m issuer)")"
  echo "OIDC_CLIENT_ID=$(q "$(get pocketid/client_u2m client_id)")"
  echo "OIDC_CLIENT_SECRET=$(q "$(get pocketid/client_u2m client_secret)")"
} > "$OUT"
chmod 600 "$OUT"

# fail loudly if any required value is missing
MISSING=0
while IFS= read -r key; do
  if ! grep -qE "^$key=..*$" "$OUT"; then
    echo "::error::OpenBao did not provide $key for preprod (secret/brick/preprod/*)" >&2
    MISSING=1
  fi
done <<'EOT'
SESSION_SECRET
OIDC_ISSUER
OIDC_CLIENT_ID
OIDC_CLIENT_SECRET
EOT
[ "$MISSING" = 0 ] || exit 1

unset BAO_TOKEN
echo ".env.preprod assembled from OpenBao ($BAO_ADDR, role $ROLE)."
