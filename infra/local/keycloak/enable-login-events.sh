#!/usr/bin/env bash
# Аль хэдийн үүссэн local realm-д нэвтрэлтийн түүх (M09) асаана: `--import-realm` тэднийг өөрчилдөггүй. Дахин ажиллуулж болно.
# Зөвхөн local: админы нууц үг, client-ийн нууц нь compose.yaml, .env.example-ийнх.
set -euo pipefail
docker exec gps-local-keycloak-1 bash -c "$(cat <<'IN'
set -euo pipefail
export PATH="$PATH:/opt/keycloak/bin"
CFG=(--config /tmp/kcadm-login-events)
trap 'rm -f /tmp/kcadm-login-events' EXIT
kcadm.sh config credentials "${CFG[@]}" --server http://localhost:8180 --realm master --user admin --password admin_local
for r in gps nomada-drivers nomada-installers; do
  kcadm.sh update "realms/$r" "${CFG[@]}" -s eventsEnabled=true -s eventsExpiration=604800 -s 'enabledEventTypes=["LOGIN","LOGIN_ERROR"]'
  id=$(kcadm.sh get clients "${CFG[@]}" -r "$r" -q clientId=nomada-login-events --fields id --format csv --noquotes)
  if [ -z "$id" ]; then
    id=$(kcadm.sh create clients "${CFG[@]}" -r "$r" -i -s clientId=nomada-login-events -s secret=nomada_login_events_local \
      -s publicClient=false -s standardFlowEnabled=false -s directAccessGrantsEnabled=false -s serviceAccountsEnabled=true \
      -s fullScopeAllowed=false -s 'defaultClientScopes=["basic","roles","kc-admin-api"]' -s 'optionalClientScopes=[]')
  fi
  kcadm.sh add-roles "${CFG[@]}" -r "$r" --uusername service-account-nomada-login-events --cclientid realm-management --rolename view-events
  rm=$(kcadm.sh get clients "${CFG[@]}" -r "$r" -q clientId=realm-management --fields id --format csv --noquotes)
  # fullScopeAllowed=false: эрх token-д орохын тулд scope-д мөн хэрэгтэй.
  kcadm.sh get "clients/$rm/roles/view-events" "${CFG[@]}" -r "$r" | sed '1s/^/[/; $s/$/]/' |
    kcadm.sh create "clients/$id/scope-mappings/clients/$rm" "${CFG[@]}" -r "$r" -f -
  echo "$r: бэлэн"
done
IN
)"
