#!/usr/bin/env bash
# Local demo хэрэглэгчийн access token-ийг хэвлэнэ (Keycloak `gps` realm, зөвхөн local-ийн `gps-dev-cli` client).
#   ./scripts/dev/token.sh owner@small.demo.local
#   curl -H "Authorization: Bearer $(./scripts/dev/token.sh viewer@medium.demo.local)" localhost:3000/v1/me
# Платформын ажилтан (ADR-0016): OIDC_ISSUER=http://localhost:8180/realms/nomada-staff CLIENT_ID=gps-admin-dev-cli \
#   ./scripts/dev/token.sh support@staff.local
# Demo нууц үг: demo (infra/local/keycloak/*-realm.json). Production-д эдгээр client, хэрэглэгч байхгүй.
set -euo pipefail

user="${1:-owner@small.demo.local}"
issuer="${OIDC_ISSUER:-http://localhost:8180/realms/gps}"
case "$issuer" in
  http://localhost:*|http://127.0.0.1:*) ;;
  *) echo "token.sh зөвхөн local Keycloak-д (OIDC_ISSUER=$issuer)" >&2; exit 2 ;;
esac

# --fail-with-body нь хуучин curl-д (Ubuntu 20.04) алга: HTTP кодыг тусад нь авна.
resp="$(curl -sS --max-time 10 -w '\n%{http_code}' \
  --data-urlencode grant_type=password \
  --data-urlencode "client_id=${CLIENT_ID:-gps-dev-cli}" \
  --data-urlencode "username=$user" \
  --data-urlencode "password=${DEMO_PASSWORD:-demo}" \
  "$issuer/protocol/openid-connect/token")"
code="${resp##*$'\n'}"
body="${resp%$'\n'*}"
if [ "$code" != 200 ]; then
  echo "Token авч чадсангүй (HTTP $code): $body" >&2
  exit 1
fi
python3 -c 'import json,sys; print(json.load(sys.stdin)["access_token"])' <<<"$body"
