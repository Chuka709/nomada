#!/usr/bin/env bash
# Nomada-г энэ компьютерээс дэд домэйнээр үзэх (docs/phases/phase-1-deploy.md, 0-р үе; заавар docs/17).
#
#   setup --unit=<машины id> --email=<и-мэйл> [--name=<нэр>] [--domain=nomada.example.mn]
#          Нууц түлхүүр, тусдаа нэвтрэлт, зөвхөн тэр машиныг харах хэрэглэгч. --domain-гүй бол зөвхөн localhost.
#   up     Вэб, API, нэвтрэлтийг асаах. Интернэтэд НЭЭХГҮЙ
#   check  Аюулгүй байдлын шалгалт
#   open   Шалгаад tunnel асаах: интернэтээс харагдана (асуулт асууна)
#   close  Tunnel унтраах: интернэтээс хаана, local хэвээр
#   down   Бүгдийг унтраах, local Centrifugo-г хэвийн болгох
#   status Юу ажиллаж байгаа
#   link   [--new] Нууц холбоосыг файлд бичих. --new: шинээр солих, хуучин холбоос, танигдсан бүх хөтөч хүчингүй болно
#
# Домэйн, нууц, хэрэглэгчийн мэдээлэл repo-д орохгүй: бүгд $NOMADA_HOME_DIR (анхдагч ~/.nomada-home).
set -euo pipefail
. "$(dirname "$0")/../dev/lib.sh"
umask 077

STATE="${NOMADA_HOME_DIR:-$HOME/.nomada-home}"
API_PORT="${HOME_API_PORT:-3140}"; WEB_PORT="${HOME_NEXT_PORT:-3040}"
ROUTER_WEB="${HOME_WEB_PORT:-18090}"; ROUTER_AUTH="${HOME_AUTH_PORT:-18091}"; KC_PORT="${HOME_KC_PORT:-18092}"
export HOME_STATE="$STATE" HOME_WEB_PORT="$ROUTER_WEB" HOME_AUTH_PORT="$ROUTER_AUTH" HOME_KC_PORT="$KC_PORT"
HOME_UID="$(id -u)"; export HOME_UID

load() {
  [ -f "$STATE/settings" ] || die "Эхлээд: scripts/home/home.sh setup …"
  # shellcheck disable=SC1091
  . "$STATE/settings"; . "$STATE/secrets"
  [ -n "${GATE_KEY:-}" ] || new_gate_key
  if [ -n "$DOMAIN" ]; then
    # Нэг түвшний нэр: Cloudflare-ийн үнэгүй сертификат auth.nomada.example.mn-ийг хамрахгүй.
    APP="https://$DOMAIN"; AUTH_URL="https://${DOMAIN%%.*}-auth.${DOMAIN#*.}"; RT="wss://$DOMAIN"; PUBLIC_PROTO=https
  else
    APP="http://localhost:$ROUTER_WEB"; AUTH_URL="http://localhost:$ROUTER_AUTH"; RT="ws://localhost:$ROUTER_WEB"; PUBLIC_PROTO=http
  fi
  # Docker Desktop-ийн контейнер WSL-ийн процесс руу энэ хаягаар хүрнэ (release/compose.yaml-тай ижил). Linux дээр 172.17.0.1.
  WEB_UPSTREAM="${HOME_HOST:-192.168.65.254}:$WEB_PORT"
  MAP_DIR="${MAP_DIR:-$MAP}"
  export AUTH_URL PUBLIC_PROTO WEB_UPSTREAM MAP_DIR GATE_KEY
}
new_gate_key() {
  GATE_KEY=$(openssl rand -hex 24)
  sed -i '/^GATE_KEY=/d' "$STATE/secrets"
  printf 'GATE_KEY=%s\n' "$GATE_KEY" >> "$STATE/secrets"
}
save_link() { # Холбоос дэлгэц, логт гарахгүй: зөвхөн файлд
  printf '%s/_key/%s\n' "$APP" "$GATE_KEY" > "$STATE/link.txt"
  printf 'cookie = "nomada_gate=%s"\n' "$GATE_KEY" > "$STATE/gate.curl"
}
home_compose() { docker compose -f "$ROOT/infra/home/compose.yaml" "$@"; }
sql() { compose exec -T postgres psql -U "${PG_USER:-gps}" -d "${1:-gps}" -X -q -At -v ON_ERROR_STOP=1 "${@:2}"; }
goes_to() { curl -s -o /dev/null -m 10 -w '%{redirect_url}' "$@" || true; }
code() { curl -s -o /dev/null -m 10 -w '%{http_code}' "$@" || true; }

wait_for() { # $1 = нэр, $2 = хаяг, $3 = секунд, үлдсэн = curl
  local i
  for ((i = 0; i < $3; i += 2)); do [[ "$(code "${@:4}" "$2")" =~ ^[23] ]] && { ok "$1"; return 0; }; sleep 2; done
  die "$1 $3 секундэд бэлэн болсонгүй. Лог: $STATE/log/, docker compose -p nomada-home logs"
}

kcadm() { # stdin = контейнер доторх скрипт; админы нууц үг контейнерийн орчноос, тушаалын мөрөнд ил гарахгүй
  { cat <<'IN'
set -euo pipefail
export PATH="$PATH:/opt/keycloak/bin" CFG=/tmp/kcadm-home KC_CLI_PASSWORD="$KC_BOOTSTRAP_ADMIN_PASSWORD"
trap 'rm -f "$CFG"' EXIT
kcadm.sh config credentials --config "$CFG" --server http://localhost:8180 --realm master --user "$KC_BOOTSTRAP_ADMIN_USERNAME" >/dev/null 2>&1
IN
    cat; } | home_compose exec -T home-keycloak bash -s
}

centrifugo() { # $1 = token-ий нууц, $2 = зөвшөөрөх хаяг. Бодит цагийн холболт хэдэн секунд тасарна; өгөгдөлд нөлөөгүй
  CENTRIFUGO_TOKEN_SECRET="$1" CENTRIFUGO_ORIGINS="$2" compose --profile telemetry up -d --no-deps centrifugo >/dev/null 2>&1 \
    || die "Centrifugo асаагүй"
}

stop_pid() { # $1 = нэр. pid дахин хэрэглэгдсэн байж болно: зөвхөн энэ хавтсын процесс бол зогсооно
  local f="$STATE/run/$1.pid" pid
  [ -f "$f" ] || return 0
  pid=$(cat "$f")
  if [ "$(readlink "/proc/$pid/cwd" 2>/dev/null)" = "$ROOT/$1" ]; then
    kill -- "-$pid" 2>/dev/null || kill "$pid" 2>/dev/null || true
    for _ in $(seq 20); do kill -0 "$pid" 2>/dev/null || break; sleep 0.5; done
  fi
  unlink "$f"
}
source_id() { # $1 = хавтас. Зөвхөн тэр хавтасны код өөрчлөгдөхөд солигдоно
  printf '%s %s' "$(git -C "$ROOT" rev-parse "HEAD:$1")" "$({ git -C "$ROOT" diff HEAD -- "$1"; git -C "$ROOT" status --porcelain -- "$1"; } | md5sum)"
}
alive() { local f="$STATE/run/$1.pid"; [ -f "$f" ] && [ "$(readlink "/proc/$(cat "$f")/cwd" 2>/dev/null)" = "$ROOT/$1" ]; }

cmd_setup() {
  local unit='' email='' name='' domain='' map="${MAP_DIR:-}" a
  for a in "$@"; do case "$a" in
    --unit=*) unit="${a#*=}";; --email=*) email="${a#*=}";; --name=*) name="${a#*=}";; --domain=*) domain="${a#*=}";;
    *) die "Танигдаагүй: $a";;
  esac; done
  [[ "$unit" =~ ^[0-9a-f-]{36}$ ]] || die "--unit=<машины id>"
  email="${email,,}"
  [[ "$email" =~ ^[^[:space:]\'\"@]+@[a-z0-9.-]+$ ]] || die "--email=<и-мэйл>"
  [[ -z "$domain" || "$domain" =~ ^[a-z0-9-]+(\.[a-z0-9-]+){2,}$ ]] || die "--domain нь дэд домэйн байна: nomada.example.mn"
  name="${name:-$email}"
  [ -d "$map/tiles" ] || die "MAP_DIR=<газрын зургийн хавтас> (docs/17)"
  require_docker
  service_running postgres || die "make dev-up-telemetry"
  [ -f "$ROOT/api/.env" ] || die "api/.env алга (api/.env.example-ээс)"

  mkdir -p "$STATE/run" "$STATE/log" "$STATE/keycloak"
  # Контейнерийн хэрэглэгч (uid өөр) realm файлыг уншина. Дээд хавтас нь хаалттай хэвээр.
  chmod 755 "$STATE/keycloak"
  if [ ! -f "$STATE/secrets" ]; then
    local k
    for k in SESSION_KEY RT_SECRET KC_DB_PASSWORD KC_ADMIN_PASSWORD PROVISIONER_SECRET; do printf '%s=%s\n' "$k" "$(openssl rand -hex 32)"; done > "$STATE/secrets"
    ok "Шинэ нууц түлхүүрүүд: $STATE/secrets"
  fi
  printf 'DOMAIN=%q\nUNIT=%q\nEMAIL=%q\nNAME=%q\nMAP=%q\n' "$domain" "$unit" "$email" "$name" "$map" > "$STATE/settings"
  [ -f "$STATE/tunnel-token" ] || : > "$STATE/tunnel-token"
  load
  printf 'KC_DB_PASSWORD=%s\nKC_BOOTSTRAP_ADMIN_USERNAME=home-admin\nKC_BOOTSTRAP_ADMIN_PASSWORD=%s\n' "$KC_DB_PASSWORD" "$KC_ADMIN_PASSWORD" > "$STATE/keycloak.env"
  local r
  for r in gps nomada-drivers; do
    PROVISIONER_SECRET="$PROVISIONER_SECRET" python3 "$ROOT/scripts/home/realm.py" "$ROOT/infra/local/keycloak/$r-realm.json" "$STATE/keycloak/$r-realm.json" "$APP"
    chmod 644 "$STATE/keycloak/$r-realm.json"
  done

  sql postgres <<SQL
\\set password '$KC_DB_PASSWORD'
SELECT 'CREATE ROLE keycloak_home' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'keycloak_home')
\\gexec
ALTER ROLE keycloak_home LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD :'password';
SELECT 'CREATE DATABASE keycloak_home OWNER keycloak_home' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'keycloak_home')
\\gexec
REVOKE ALL ON DATABASE keycloak_home FROM PUBLIC;
SQL
  home_compose up -d --force-recreate home-keycloak home-tiles home-router >/dev/null 2>&1 || die "Контейнер асаагүй: docker compose -p nomada-home logs"
  wait_for "Нэвтрэлт (Keycloak)" "http://127.0.0.1:$ROUTER_AUTH/realms/gps/.well-known/openid-configuration" 240
  # Realm аль хэдийн байвал импорт түүнийг өөрчилдөггүй: домэйн солиход хаягийг энд шинэчилнэ.
  kcadm <<IN
set_uri() { id=\$(kcadm.sh get clients --config "\$CFG" -r "\$1" -q "clientId=\$2" --fields id --format csv --noquotes); kcadm.sh update "clients/\$id" --config "\$CFG" -r "\$1" -s "redirectUris=[\"\$3\"]"; }
set_uri gps gps-web '$APP/*'; set_uri nomada-drivers nomada-driver-app '$APP/m/*'
IN
  session_life
  setup_user
  ok "Бэлэн. Дараа нь: scripts/home/home.sh up"
}

session_life() { # Нэвтэрсэн хэвээр байх хугацаа: импорт үүссэн realm-ийг өөрчилдөггүй
  local life; life=$(python3 -c 'import json, sys; r = json.load(open(sys.argv[1])); print(*(f"-s {k}={int(r[k])}" for k in ("ssoSessionIdleTimeout", "ssoSessionMaxLifespan")))' \
    "$ROOT/infra/local/keycloak/gps-realm.json") || die "gps-realm.json-д нэвтрэлтийн хугацаа алга"
  kcadm <<< "kcadm.sh update realms/gps --config \"\$CFG\" $life" || die "Нэвтрэлтийн хугацааг тохируулж чадсангүй"
}

setup_user() {
  local tenant subject first
  tenant=$(sql gps -v unit="$UNIT" <<< "SELECT tenant_id FROM units WHERE id = :'unit' AND status <> 'deleted'")
  [ -n "$tenant" ] || die "Ийм машин алга: $UNIT"
  # Байгаа (жишээ нь demo) хэрэглэгчийн нэвтрэлтийг булаахгүй.
  [ -z "$(sql gps -v tenant="$tenant" -v mail="$EMAIL" <<< "SELECT 1 FROM users WHERE tenant_id = :'tenant' AND email = :'mail' AND unit_access = 'all'")" ] \
    || die "$EMAIL бүх машин харах эрхтэй хэрэглэгч: өөр и-мэйл сонгоно"
  subject=$(kcadm <<< "kcadm.sh get users --config \"\$CFG\" -r gps -q exact=true -q 'username=$EMAIL' --fields id --format csv --noquotes")
  if [ -z "$subject" ]; then
    first=$(openssl rand -base64 18 | tr '+/' 'xy')
    subject=$(TENANT="$tenant" FIRST="$first" MAIL="$EMAIL" DISPLAY_NAME="$NAME" python3 - <<'PY' | { read -r body; kcadm <<< "kcadm.sh create users --config \"\$CFG\" -r gps -i -f - <<'JSON'
$body
JSON"; }
import json, os
e = os.environ
print(json.dumps({
    "username": e["MAIL"], "email": e["MAIL"], "emailVerified": True, "enabled": True, "firstName": e["DISPLAY_NAME"],
    "attributes": {"tenant_id": [e["TENANT"]]},
    "requiredActions": ["UPDATE_PASSWORD"],
    "credentials": [{"type": "password", "value": e["FIRST"], "temporary": True}],
}))
PY
)
    [[ "$subject" =~ ^[0-9a-f-]{36}$ ]] || die "Keycloak хэрэглэгч үүссэнгүй"
    printf 'Нэвтрэх нэр: %s\nТүр нууц үг: %s\nЭхний нэвтрэлтэд шинэ нууц үг тавина, дараа нь энэ файлыг устгана. Хоёр шатлалт нэвтрэлтийг Тохиргоо → «Нэвтэрсэн төхөөрөмж»-өөс асаахыг зөвлөе.\n' "$EMAIL" "$first" > "$STATE/first-login.txt"
    ok "Түр нууц үг: $STATE/first-login.txt"
  fi
  # Паркийн менежер: хэрэглэгч, төлбөр удирдах, төхөөрөмжид команд илгээх эрхгүй. Зөвхөн энэ машинтай бүлэг.
  sql gps -v tenant="$tenant" -v unit="$UNIT" -v mail="$EMAIL" -v name="$NAME" -v subject="$subject" >/dev/null <<'SQL'
BEGIN;
INSERT INTO unit_groups (tenant_id, name) SELECT :'tenant', 'Гаднаас үзэх'
 WHERE NOT EXISTS (SELECT FROM unit_groups WHERE tenant_id = :'tenant' AND name = 'Гаднаас үзэх');
CREATE TEMP TABLE g ON COMMIT DROP AS SELECT id FROM unit_groups WHERE tenant_id = :'tenant' AND name = 'Гаднаас үзэх';
DELETE FROM unit_group_members WHERE tenant_id = :'tenant' AND group_id = (SELECT id FROM g) AND unit_id <> :'unit';
INSERT INTO unit_group_members (tenant_id, group_id, unit_id) SELECT :'tenant', id, :'unit' FROM g ON CONFLICT DO NOTHING;
UPDATE users SET idp_subject = :'subject', status = 'active' WHERE tenant_id = :'tenant' AND email = :'mail' AND idp_subject IS DISTINCT FROM :'subject';
INSERT INTO users (tenant_id, idp_subject, email, display_name, role_id, unit_access)
SELECT :'tenant', :'subject', :'mail', :'name', r.id, 'groups' FROM roles r
 WHERE r.tenant_id = :'tenant' AND r.builtin = 'fleet_manager'
   AND NOT EXISTS (SELECT FROM users WHERE tenant_id = :'tenant' AND idp_subject = :'subject');
CREATE TEMP TABLE me ON COMMIT DROP AS SELECT id FROM users WHERE tenant_id = :'tenant' AND idp_subject = :'subject';
DELETE FROM user_unit_groups WHERE tenant_id = :'tenant' AND user_id = (SELECT id FROM me) AND group_id <> (SELECT id FROM g);
INSERT INTO user_unit_groups (tenant_id, user_id, group_id) SELECT :'tenant', me.id, g.id FROM me, g ON CONFLICT DO NOTHING;
COMMIT;
SQL
  ok "Хэрэглэгч $EMAIL: зөвхөн 1 машин"
}

cmd_up() {
  load; save_link; require_docker
  local free; free=$(awk '/MemAvailable/ {print int($2 / 1024)}' /proc/meminfo)
  [ "$free" -ge 2000 ] || die "Сул санах ой $free MB: дор хаяж 2000 MB хэрэгтэй"
  [ -x "$ROOT/web/node_modules/.bin/next" ] && [ -x "$ROOT/api/node_modules/.bin/tsx" ] || die "web/, api/-д pnpm install хийнэ"
  # Апп git-д ордоггүй: код солигдоход хуучин хувилбар чимээгүй үлдэхээс сэргийлж дахин гаргана.
  local app; app=$(source_id mobile)
  if [ ! -f "$ROOT/web/public/m/index.html" ] || [ "$(cat "$STATE/run/app" 2>/dev/null)" != "$app" ]; then
    [ -d "$ROOT/mobile/node_modules" ] || die "mobile/-д pnpm install хийнэ"
    info "Жолоочийн апп build…"
    ( cd "$ROOT/mobile"; nice -n 15 corepack pnpm export:web > "$STATE/log/app.log" 2>&1 < /dev/null ) || die "Build унасан: $STATE/log/app.log"
    printf '%s' "$app" > "$STATE/run/app"
  fi
  stop_pid api; stop_pid web
  home_compose up -d home-keycloak home-tiles home-router >/dev/null 2>&1 || die "Контейнер асаагүй"
  # Keycloak загвар, бичвэрээ санах ойдоо барьдаг.
  local theme; theme=$(source_id infra/keycloak/themes)
  if [ "$(cat "$STATE/run/theme" 2>/dev/null)" != "$theme" ]; then
    home_compose restart home-keycloak >/dev/null 2>&1 || die "Keycloak дахин асаагүй"
    printf '%s' "$theme" > "$STATE/run/theme"
  fi
  wait_for "Нэвтрэлт" "http://127.0.0.1:$ROUTER_AUTH/realms/gps/.well-known/openid-configuration" 240
  session_life
  centrifugo "$RT_SECRET" "$APP"

  # Сангийн хаяг, дотоод түлхүүр api/.env-ээс; гадагш хамаатай бүхнийг энд дарна.
  ( cd "$ROOT/api"; set -a; . ./.env
    PORT=$API_PORT; HOST=127.0.0.1; METRICS_PORT=0; TRUSTED_PROXIES=''
    OIDC_ISSUER="$AUTH_URL/realms/gps"; OIDC_JWKS_URL="http://localhost:$ROUTER_AUTH/realms/gps/protocol/openid-connect/certs"
    USER_IDP_CLIENT_SECRET=''; WEB_URL="$APP"
    DRIVER_OIDC_ISSUER="$AUTH_URL/realms/nomada-drivers"; DRIVER_OIDC_JWKS_URL="http://localhost:$ROUTER_AUTH/realms/nomada-drivers/protocol/openid-connect/certs"
    # Жолоочид эрх нээх /admin нь router-ээр хаалттай: энэ компьютер дотроос шууд.
    DRIVER_IDP_CLIENT_SECRET="$PROVISIONER_SECRET"; DRIVER_IDP_REALM_URL="http://localhost:$KC_PORT/realms/nomada-drivers"
    INSTALLER_OIDC_ISSUER=''; INSTALLER_IDP_CLIENT_SECRET=''
    CENTRIFUGO_TOKEN_HMAC_SECRET="$RT_SECRET"; CENTRIFUGO_WS_URL="$RT/connection/websocket"
    WEBHOOK_ALLOW_LOCAL=false; PUSH_ALLOW_LOCAL=false
    exec setsid nice -n 5 node --import tsx src/main.ts > "$STATE/log/api.log" 2>&1 < /dev/null ) &
  echo $! > "$STATE/run/api.pid"
  wait_for "API" "http://127.0.0.1:$API_PORT/v1/service-status" 90

  export NEXT_PUBLIC_MAP_BASE="$APP/_map/" APP_URL="$APP" API_URL="http://127.0.0.1:$API_PORT" API_PUBLIC_URL="$APP" REALTIME_ORIGIN="$RT" \
    OIDC_ISSUER="$AUTH_URL/realms/gps" OIDC_CLIENT_ID=gps-web OIDC_INTERNAL_ORIGIN="http://localhost:$ROUTER_AUTH" DRIVER_OIDC_ISSUER="$AUTH_URL/realms/nomada-drivers" \
    INSTALLER_OIDC_ISSUER='' STATUS_URL='' SESSION_SECRET="$SESSION_KEY"
  # Газрын зураг, бодит цагийн хаяг build-д ордог: хаяг эсвэл код өөрчлөгдвөл дахин build.
  local want; want="$APP $(source_id web)"
  if [ "$(cat "$ROOT/web/.next/nomada-home" 2>/dev/null)" != "$want" ]; then
    info "Вэб build (хэдэн минут)…"
    ( cd "$ROOT/web"; NODE_OPTIONS=--max-old-space-size=3072 nice -n 15 corepack pnpm build > "$STATE/log/build.log" 2>&1 ) || die "Build унасан: $STATE/log/build.log"
    printf '%s' "$want" > "$ROOT/web/.next/nomada-home"
  fi
  ( cd "$ROOT/web"; exec setsid nice -n 5 node node_modules/next/dist/bin/next start --hostname 127.0.0.1 --port "$WEB_PORT" > "$STATE/log/web.log" 2>&1 < /dev/null ) &
  echo $! > "$STATE/run/web.pid"
  wait_for "Вэб" "http://127.0.0.1:$ROUTER_WEB/auth/login" 60 -K "$STATE/gate.curl"
  if [ -n "$DOMAIN" ]; then ok "Бэлэн. Интернэтэд нээх: scripts/home/home.sh open"; else ok "Бэлэн: $APP"; fi
  ok "Хөтөч бүр дээр нэг удаа нээх холбоос: $STATE/link.txt"
}

rt_safe() { # `make dev-up-telemetry` Centrifugo-г repo-д бичигдсэн түлхүүртэй нь буцаадаг
  [ "$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$(compose --profile telemetry ps -q centrifugo)" | sed -n 's/^CENTRIFUGO_CLIENT_TOKEN_HMAC_SECRET_KEY=//p')" = "$RT_SECRET" ]
}

driver_admin() { # API-ийн хийдэг хоёр алхам: token, дараа нь хэрэглэгчдийн удирдлага. Нууц тушаалын мөрөнд ил гарахгүй
  local kc="http://127.0.0.1:$KC_PORT" token
  token=$(printf 'grant_type=client_credentials&client_id=nomada-provisioner&client_secret=%s' "$PROVISIONER_SECRET" \
    | curl -s -m 10 -d @- "$kc/realms/nomada-drivers/protocol/openid-connect/token" | sed -n 's/.*"access_token":"\([^"]*\)".*/\1/p')
  [ -n "$token" ] && [ "$(printf 'header = "Authorization: Bearer %s"\n' "$token" | code -K - "$kc/admin/realms/nomada-drivers/users?max=1")" = 200 ]
}

bad=0
expect() { # $1 = тайлбар, $2 = хүлээсэн код(ууд), үлдсэн = curl
  local got; got=$(code "${@:3}")
  if [[ " $2 " == *" $got "* ]]; then ok "$1"; else warn "$1: $got (хүлээсэн $2)"; bad=1; fi
}

checks() { # $1 = вэбийн хаяг, $2 = нэвтрэлтийн хаяг
  local p
  for p in / /auth/login /api/v1/units /m/ /_map/ /connection/websocket /_key/ /_key/x; do expect "Нууц холбоосгүй хүнд $p хаалттай" 404 "$1$p"; done
  expect "Буруу cookie-той хүнд хаалттай" 404 -b nomada_gate=x "$1/auth/login"
  expect "Танигдсан хөтчид нээлттэй" 302 -K "$STATE/gate.curl" "$1/auth/login"
  for p in /admin/ /admin/master/console/ /realms/master/protocol/openid-connect/token /realms/master /admin/realms/gps/users /realms/gps/account /metrics /health; do
    expect "Нэвтрэлтийн $p хаалттай" 404 --path-as-is "$2$p"
  done
  expect "Нэвтрэлтийн %2e%2e-ээр тойрох хаалттай" "400 404" --path-as-is "$2/realms/gps/protocol/openid-connect/%2e%2e/%2e%2e/%2e%2e/%2e%2e/admin/realms/gps/users"
}

cmd_check() {
  load; save_link; bad=0
  local p; local web="http://127.0.0.1:$ROUTER_WEB" auth="http://127.0.0.1:$ROUTER_AUTH" n
  p=$(goes_to -K "$STATE/gate.curl" "$web/auth/login")
  if [[ "$p" == "$AUTH_URL/realms/gps/"* ]] && [ "$(code "${p/#$AUTH_URL/$auth}")" = 200 ]; then ok "Нэвтрэх хуудас нээгдэнэ"; else warn "Нэвтрэх хуудас нээгдэхгүй байна"; bad=1; fi
  checks "$web" "$auth"
  expect "Бодит цагийн админ API хаалттай" 404 -K "$STATE/gate.curl" -X POST "$web/connection/../api/publish" --path-as-is
  expect "Нэвтрээгүй хүнд API хаалттай" 401 -K "$STATE/gate.curl" "$web/api/v1/units"
  if driver_admin; then ok "Жолоочид эрх нээх боломжтой"; else warn "Жолоочид эрх нээх нэвтрэлтийн үйлчилгээнд хүрэхгүй байна: home.sh up"; bad=1; fi
  expect "Газрын зургийн эх өгөгдөл хаалттай" 404 -K "$STATE/gate.curl" "$web/_map/data/"
  # Local Keycloak-д ийм client бий тул `invalid_grant` гэж хариулна: router буруу сервер рүү хандвал энд илэрнэ.
  if curl -s -m 10 -d grant_type=password -d client_id=gps-dev-cli -d username=x -d password=x "$auth/realms/gps/protocol/openid-connect/token" | grep -q invalid_client; then
    ok "Demo нэвтрэлтийн хаалга алга"
  else warn "Demo нэвтрэлтийн client байна, эсвэл local Keycloak руу холбогдсон"; bad=1; fi

  # Жолоочид нэвтрэлт өгөхийг менежер вэбээс хийж болно; ажилтан бол зөвхөн нэг.
  n=$(kcadm <<< 'kcadm.sh get users --config "$CFG" -r gps -q max=500 --fields username --format csv --noquotes' | sort | tr '\n' ' ')
  if [ "$n" = "$EMAIL " ]; then ok "Нэвтрэх эрхтэй хүн зөвхөн $EMAIL"; else warn "Нэвтрэх эрхтэй хүмүүс: ${n:-уншсангүй}"; bad=1; fi
  n=$(sql gps -v mail="$EMAIL" -v unit="$UNIT" <<'SQL'
SELECT u.unit_access || ' ' || count(DISTINCT m.unit_id) || ' ' || coalesce(bool_and(m.unit_id = :'unit'), false)
  FROM users u LEFT JOIN user_unit_groups g ON g.tenant_id = u.tenant_id AND g.user_id = u.id
  LEFT JOIN unit_group_members m ON m.tenant_id = g.tenant_id AND m.group_id = g.group_id
 WHERE u.email = :'mail' AND u.status = 'active' GROUP BY u.id, u.unit_access
SQL
)
  if [ "$n" = "groups 1 true" ]; then ok "Хэрэглэгч зөвхөн 1 машин харна"; else warn "Хэрэглэгчийн машины эрх: ${n:-алга}"; bad=1; fi
  if rt_safe; then ok "Бодит цагийн түлхүүр шинэ"; else warn "Бодит цагийн сервер local-ийн түлхүүртэй: home.sh up"; bad=1; fi
  p=$(find "$STATE" -maxdepth 1 -type f -perm /077 | wc -l)
  if [ "$p" = 0 ] && [ "$(stat -c %a "$STATE")" = 700 ]; then ok "Нууц файлуудыг зөвхөн та уншина"; else warn "$STATE-ийн эрх задгай"; bad=1; fi
  [ "$bad" = 0 ] || die "Шалгалт давсангүй: интернэтэд бүү нээ"
}

cmd_open() {
  load
  [ -n "$DOMAIN" ] || die "Домэйнгүй: setup --domain=…"
  [ -s "$STATE/tunnel-token" ] || die "Cloudflare tunnel-ийн түлхүүрийг $STATE/tunnel-token файлд хийнэ (docs/17)"
  cmd_check
  if [ "${1:-}" != --yes ]; then
    local a; read -r -p "  $APP интернэтэд нээгдэнэ. Үргэлжлүүлэх үү? (тийм): " a
    [ "$a" = тийм ] || die "Нээгээгүй"
  fi
  home_compose --profile tunnel up -d tunnel >/dev/null 2>&1 || die "Tunnel асаагүй"
  local i; for ((i = 0; i < 30; i++)); do [ "$(code "$AUTH_URL/realms/gps/.well-known/openid-configuration")" = 200 ] && break; sleep 2; done
  if [ "$(code "$AUTH_URL/realms/gps/.well-known/openid-configuration")" != 200 ]; then cmd_close; die "$AUTH_URL хүрэхгүй байна, буцааж хаасан: Cloudflare дээрх хоёр нэрийг шалгана"; fi
  bad=0; checks "$APP" "$AUTH_URL"
  [ "$bad" = 0 ] || { cmd_close; die "Гаднаас шалгалт давсангүй, буцааж хаасан"; }
  ok "Нээлттэй: $APP — хаах: scripts/home/home.sh close"
}

# Яаралтай хаалт: тохиргоо, compose файл эвдэрсэн ч ажиллахын тулд контейнерийг шууд нэрээр нь.
cmd_close() {
  local ids; ids=$(docker ps -aq --filter label=com.docker.compose.project=nomada-home --filter label=com.docker.compose.service=tunnel) || die "Docker хариулахгүй байна: Docker Desktop-ийг унтраавал сайт хаагдана"
  # shellcheck disable=SC2086
  [ -z "$ids" ] || docker rm -f $ids >/dev/null || die "Tunnel зогссонгүй: docker rm -f nomada-home-tunnel-1"
  ok "Интернэтээс хаагдсан"
}

cmd_down() {
  load; cmd_close; stop_pid web; stop_pid api
  home_compose --profile tunnel down >/dev/null 2>&1 || die "Контейнер зогссонгүй"
  centrifugo local_only_change_me http://localhost:3000
  ok "Унтарсан. Хэрэглэгч, тохиргоо үлдсэн"
}

cmd_link() {
  load
  if [ "${1:-}" = --new ]; then
    new_gate_key
    if [ -n "$(home_compose ps -q --status running home-router 2>/dev/null)" ]; then
      home_compose up -d --no-deps home-router >/dev/null 2>&1 || die "Router шинэчлэгдсэнгүй: хуучин холбоос хүчинтэй хэвээр"
      wait_for "Шинэ холбоос" "http://127.0.0.1:$ROUTER_WEB/_key/$GATE_KEY" 30
    fi
  fi
  save_link
  ok "Холбоос: $STATE/link.txt"
}

cmd_status() {
  load
  local s; for s in api web; do if alive "$s"; then ok "$s"; else warn "$s ажиллахгүй байна"; fi; done
  home_compose --profile tunnel ps --format '  {{.Service}}: {{.Status}}'
  if [ -n "$(home_compose --profile tunnel ps -q --status running tunnel 2>/dev/null)" ]; then
    warn "Интернэтэд НЭЭЛТТЭЙ: $APP"
    rt_safe || warn "Бодит цагийн сервер local-ийн ил түлхүүртэй болсон: шууд home.sh close, дараа нь up"
  else ok "Интернэтээс хаалттай"; fi
}

case "${1:-}" in
  setup | up | check | open | close | down | status | link) c="$1"; shift; "cmd_$c" "$@";;
  *) sed -n '2,16p' "$0"; exit 1;;
esac
