#!/usr/bin/env bash
# Аль хэдийн үүссэн local `nomada-staff` realm-д хоёр шатлалтыг заавал болгоно (ADR-0038): `--import-realm` түүнийг өөрчилдөггүй.
# Дахин ажиллуулж болно. Зөвхөн local: админы нууц үг нь compose.yaml-ийнх.
set -euo pipefail
docker exec "${KC_CONTAINER:-gps-local-keycloak-1}" bash -c "$(cat <<'IN'
set -euo pipefail
export PATH="$PATH:/opt/keycloak/bin"
R=nomada-staff
CFG=(--config /tmp/kcadm-staff-mfa)
trap 'rm -f /tmp/kcadm-staff-mfa' EXIT
kcadm.sh config credentials "${CFG[@]}" --server "http://localhost:$1" --realm master --user admin --password admin_local
flow_id() { kcadm.sh get authentication/flows "${CFG[@]}" -r $R --fields id,alias --format csv --noquotes | sed -n "s/,$1\$//p"; }
step() { # $1 = урсгал, $2 = алхам, $3 = шаардлага
  local id
  id=$(kcadm.sh create "authentication/flows/${1// /%20}/executions/execution" "${CFG[@]}" -r $R -s "provider=$2" -i)
  kcadm.sh update "authentication/flows/${1// /%20}/executions" "${CFG[@]}" -r $R -b "{\"id\":\"$id\",\"requirement\":\"$3\"}"
}
B='nomada staff browser'; F='nomada staff forms'; C='nomada staff dev cli'
if [ -z "$(flow_id "$B")" ]; then
  kcadm.sh create authentication/flows "${CFG[@]}" -r $R -s "alias=$B" -s providerId=basic-flow -s topLevel=true -s builtIn=false
  step "$B" auth-cookie ALTERNATIVE
  sub=$(kcadm.sh create "authentication/flows/${B// /%20}/executions/flow" "${CFG[@]}" -r $R -s "alias=$F" -s type=basic-flow -i)
  ex=$(kcadm.sh get "authentication/flows/${B// /%20}/executions" "${CFG[@]}" -r $R --fields id,flowId --format csv --noquotes | sed -n "s/,$sub\$//p")
  kcadm.sh update "authentication/flows/${B// /%20}/executions" "${CFG[@]}" -r $R -b "{\"id\":\"$ex\",\"requirement\":\"ALTERNATIVE\"}"
  step "$F" auth-username-password-form REQUIRED
  step "$F" auth-otp-form REQUIRED
fi
if [ -z "$(flow_id "$C")" ]; then
  kcadm.sh create authentication/flows "${CFG[@]}" -r $R -s "alias=$C" -s providerId=basic-flow -s topLevel=true -s builtIn=false
  step "$C" direct-grant-validate-username REQUIRED
  step "$C" direct-grant-validate-password REQUIRED
fi
cli=$(kcadm.sh get clients "${CFG[@]}" -r $R -q clientId=gps-admin-dev-cli --fields id --format csv --noquotes)
kcadm.sh update "clients/$cli" "${CFG[@]}" -r $R -s "authenticationFlowBindingOverrides.direct_grant=$(flow_id "$C")"
# Хамгийн сүүлд: дундаас нь тасарвал хуучин урсгал хэвээр.
kcadm.sh update "realms/$R" "${CFG[@]}" -s "browserFlow=$B" -s otpPolicyAlgorithm=HmacSHA1
echo "$R: хоёр шатлалт заавал"
IN
)" _ "${KC_PORT:-8180}"
