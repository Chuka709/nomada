#!/usr/bin/env bash
# PostgreSQL болон ClickHouse migration (dbmate, docker image). Файлууд: db/{postgres,clickhouse}/migrations/
#
# Хэрэглээ: ./scripts/dev/db-migrate.sh <pg|ch|all> <up|down|status|new NAME>
#   up      — бүх шинэ migration
#   down    — сүүлийн нэгийг буцаах (зөвхөн нэг сан заана: pg эсвэл ch)
#   status  — хэрэгжсэн/хүлээгдэж буй
#   new X   — db/<сан>/migrations/<timestamp>_X.sql загвар үүсгэнэ
#
# PostgreSQL-д 5432-оор шууд (PgBouncer-оор биш — DDL, advisory lock). Хүснэгтийн эзэн (`gps`) ажиллуулна.
set -euo pipefail
. "$(dirname "$0")/lib.sh"

DBMATE_IMAGE="${DBMATE_IMAGE:-ghcr.io/amacneil/dbmate:2.38.2@sha256:fb4fe7cabfe98cf864d63ce083867f3c303a8c1a022fcd69081439425706e909}"
NETWORK="${COMPOSE_NETWORK:-gps-local_default}"

target="${1:-}"; cmd="${2:-}"; name="${3:-}"
[[ "$target" =~ ^(pg|ch|all)$ && -n "$cmd" ]] || die "Хэрэглээ: $0 <pg|ch|all> <up|down|status|new NAME>"
[[ "$cmd" == down && "$target" == all ]] && die "down-д нэг сан заана: pg эсвэл ch"

dbmate() { # $1 = сангийн хавтас, $2 = url, бусад = dbmate аргумент
  local dir="$1" url="$2"; shift 2
  docker run --rm -u "$(id -u):$(id -g)" --network "$NETWORK" \
    -v "$ROOT/db/$dir:/db" "$DBMATE_IMAGE" \
    --url "$url" --migrations-dir /db/migrations --no-dump-schema --wait --wait-timeout 60s "$@"
}

# Local/CI-ийн API login (migration-ийн role-ууд NOLOGIN; LOGIN-ийг орчин бүр өгнө — production-д Vault).
# NOINHERIT: gps_app-ийн эрх зөвхөн withTenant()-ийн SET LOCAL ROLE-оор идэвхжинэ, RESET ROLE хийвэл эрхгүй.
# PgBouncer (compose) энэ хэрэглэгчээр холбогдоно. API эхлэхдээ үүнийг шалгана (api/src/db/login-role.ts).
ensure_local_app_login() {
  local pw="${APP_PG_PASSWORD:-gps_api_local}"
  [[ "$pw" =~ ^[A-Za-z0-9_]+$ ]] || die "APP_PG_PASSWORD: зөвхөн үсэг, тоо, _"
  compose exec -T postgres psql -U "${PG_USER:-gps}" -d "${PG_DB:-gps}" -X -q -v ON_ERROR_STOP=1 <<SQL
DO \$\$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'gps_api') THEN
    CREATE ROLE gps_api LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
END
\$\$;
ALTER ROLE gps_api LOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT PASSWORD '$pw';
-- PG16+: grant-ийн сонголтыг тодорхой (хуучин INHERIT grant-ийг ч шинэчилнэ). ADR-0008:
-- gps_app-ийн эрх зөвхөн SET LOCAL ROLE-оор; set_config-ийг gps_session-ээр (өвлөж) дуудна.
GRANT gps_app TO gps_api WITH INHERIT FALSE, SET TRUE;
GRANT gps_session TO gps_api WITH INHERIT TRUE, SET FALSE;
SQL
  ok "Local API login: gps_api (NOINHERIT, gps_app-ийн гишүүн)"
}

# Outbox relay-ийн login (stream relay): gps_relay-ийн эрхийг өвлөнө (зөвхөн outbox, бүх tenant — relay_all
# policy). Production-д DBA гараар, нууц үг Vault-аас.
ensure_local_relay_login() {
  local pw="${RELAY_PG_PASSWORD:-gps_relay_local}"
  [[ "$pw" =~ ^[A-Za-z0-9_]+$ ]] || die "RELAY_PG_PASSWORD: зөвхөн үсэг, тоо, _"
  compose exec -T postgres psql -U "${PG_USER:-gps}" -d "${PG_DB:-gps}" -X -q -v ON_ERROR_STOP=1 <<SQL
DO \$\$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'gps_outbox_relay') THEN
    CREATE ROLE gps_outbox_relay LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END
\$\$;
ALTER ROLE gps_outbox_relay LOGIN NOSUPERUSER NOBYPASSRLS INHERIT PASSWORD '$pw';
GRANT gps_relay TO gps_outbox_relay WITH INHERIT TRUE, SET FALSE;
SQL
  ok "Local outbox relay login: gps_outbox_relay (gps_relay-ийн гишүүн)"
}

# Командын үр дүнгийн sink-ийн login (stream command-status, ADR-0015): зөвхөн app.apply_command_result()-ийг
# дуудна. Production-д DBA гараар, нууц үг Vault-аас.
ensure_local_command_status_login() {
  local pw="${COMMAND_STATUS_PG_PASSWORD:-gps_command_status_local}"
  [[ "$pw" =~ ^[A-Za-z0-9_]+$ ]] || die "COMMAND_STATUS_PG_PASSWORD: зөвхөн үсэг, тоо, _"
  compose exec -T postgres psql -U "${PG_USER:-gps}" -d "${PG_DB:-gps}" -X -q -v ON_ERROR_STOP=1 <<SQL
DO \$\$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'gps_command_status_sink') THEN
    CREATE ROLE gps_command_status_sink LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END
\$\$;
ALTER ROLE gps_command_status_sink LOGIN NOSUPERUSER NOBYPASSRLS INHERIT PASSWORD '$pw';
GRANT gps_command_status TO gps_command_status_sink WITH INHERIT TRUE, SET FALSE;
SQL
  ok "Local command-status login: gps_command_status_sink (gps_command_status-ийн гишүүн)"
}

# Анхааруулгын sink-ийн login (stream alerts, ADR-0019): зөвхөн app.apply_alert_event() зэрэг функцуудыг
# дуудна. Production-д DBA гараар, нууц үг Vault-аас.
ensure_local_alert_sink_login() {
  local pw="${ALERT_SINK_PG_PASSWORD:-gps_alert_sink_local}"
  [[ "$pw" =~ ^[A-Za-z0-9_]+$ ]] || die "ALERT_SINK_PG_PASSWORD: зөвхөн үсэг, тоо, _"
  compose exec -T postgres psql -U "${PG_USER:-gps}" -d "${PG_DB:-gps}" -X -q -v ON_ERROR_STOP=1 <<SQL
DO \$\$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'gps_alerts') THEN
    CREATE ROLE gps_alerts LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END
\$\$;
ALTER ROLE gps_alerts LOGIN NOSUPERUSER NOBYPASSRLS INHERIT PASSWORD '$pw';
GRANT gps_alert_sink TO gps_alerts WITH INHERIT TRUE, SET FALSE;
SQL
  ok "Local alert sink login: gps_alerts (gps_alert_sink-ийн гишүүн)"
}

# Анхааруулга хүргэгч (api notify, ADR-0019): зөвхөн app.claim_notifications() зэрэг функцуудыг дуудна. Postgres-т
# шууд (5432). Production-д DBA гараар, нууц үг Vault-аас.
ensure_local_notify_login() {
  local pw="${NOTIFY_PG_PASSWORD:-gps_notify_local}"
  [[ "$pw" =~ ^[A-Za-z0-9_]+$ ]] || die "NOTIFY_PG_PASSWORD: зөвхөн үсэг, тоо, _"
  compose exec -T postgres psql -U "${PG_USER:-gps}" -d "${PG_DB:-gps}" -X -q -v ON_ERROR_STOP=1 <<SQL
DO \$\$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'gps_notifier') THEN
    CREATE ROLE gps_notifier LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END
\$\$;
ALTER ROLE gps_notifier LOGIN NOSUPERUSER NOBYPASSRLS INHERIT PASSWORD '$pw';
GRANT gps_notify TO gps_notifier WITH INHERIT TRUE, SET FALSE;
SQL
  ok "Local notify login: gps_notifier (gps_notify-ийн гишүүн)"
}

# Тайлан гаргагч (api reports, ADR-0020): зөвхөн app.claim_report_run() зэрэг функцуудыг дуудна.
ensure_local_reports_login() {
  local pw="${REPORTS_PG_PASSWORD:-gps_reports_local}"
  [[ "$pw" =~ ^[A-Za-z0-9_]+$ ]] || die "REPORTS_PG_PASSWORD: зөвхөн үсэг, тоо, _"
  compose exec -T postgres psql -U "${PG_USER:-gps}" -d "${PG_DB:-gps}" -X -q -v ON_ERROR_STOP=1 <<SQL
DO \$\$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'gps_reporter') THEN
    CREATE ROLE gps_reporter LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END
\$\$;
ALTER ROLE gps_reporter LOGIN NOSUPERUSER NOBYPASSRLS INHERIT PASSWORD '$pw';
GRANT gps_reports TO gps_reporter WITH INHERIT TRUE, SET FALSE;
SQL
  ok "Local reports login: gps_reporter (gps_reports-ийн гишүүн)"
}

# Гэрээ дууссан байгууллагыг устгагч (api purge, M09): зөвхөн app.claim_tenant_purge() зэрэг функцуудыг дуудна.
ensure_local_purge_login() {
  local pw="${PURGE_PG_PASSWORD:-gps_purge_local}"
  [[ "$pw" =~ ^[A-Za-z0-9_]+$ ]] || die "PURGE_PG_PASSWORD: зөвхөн үсэг, тоо, _"
  compose exec -T postgres psql -U "${PG_USER:-gps}" -d "${PG_DB:-gps}" -X -q -v ON_ERROR_STOP=1 <<SQL
DO \$\$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'gps_purger') THEN
    CREATE ROLE gps_purger LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END
\$\$;
ALTER ROLE gps_purger LOGIN NOSUPERUSER NOBYPASSRLS INHERIT PASSWORD '$pw';
GRANT gps_purge TO gps_purger WITH INHERIT TRUE, SET FALSE;
SQL
  ok "Local purge login: gps_purger (gps_purge-ийн гишүүн)"
}

# Маршрутын явцын sink (stream routes, ADR-0021): зөвхөн app.apply_route_event()-ийг дуудна.
ensure_local_route_sink_login() {
  local pw="${ROUTE_SINK_PG_PASSWORD:-gps_route_sink_local}"
  [[ "$pw" =~ ^[A-Za-z0-9_]+$ ]] || die "ROUTE_SINK_PG_PASSWORD: зөвхөн үсэг, тоо, _"
  compose exec -T postgres psql -U "${PG_USER:-gps}" -d "${PG_DB:-gps}" -X -q -v ON_ERROR_STOP=1 <<SQL
DO \$\$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'gps_routes') THEN
    CREATE ROLE gps_routes LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END
\$\$;
ALTER ROLE gps_routes LOGIN NOSUPERUSER NOBYPASSRLS INHERIT PASSWORD '$pw';
GRANT gps_route_sink TO gps_routes WITH INHERIT TRUE, SET FALSE;
SQL
  ok "Local route sink login: gps_routes (gps_route_sink-ийн гишүүн)"
}

# Ирэх цаг тооцогч (api dispatch, ADR-0021): зөвхөн app.claim_route_etas() зэрэг функцуудыг дуудна.
ensure_local_dispatch_login() {
  local pw="${DISPATCH_PG_PASSWORD:-gps_dispatch_local}"
  [[ "$pw" =~ ^[A-Za-z0-9_]+$ ]] || die "DISPATCH_PG_PASSWORD: зөвхөн үсэг, тоо, _"
  compose exec -T postgres psql -U "${PG_USER:-gps}" -d "${PG_DB:-gps}" -X -q -v ON_ERROR_STOP=1 <<SQL
DO \$\$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'gps_dispatcher') THEN
    CREATE ROLE gps_dispatcher LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END
\$\$;
ALTER ROLE gps_dispatcher LOGIN NOSUPERUSER NOBYPASSRLS INHERIT PASSWORD '$pw';
GRANT gps_dispatch TO gps_dispatcher WITH INHERIT TRUE, SET FALSE;
SQL
  ok "Local dispatch login: gps_dispatcher (gps_dispatch-ийн гишүүн)"
}

# Админ API-ийн login (ADR-0016): gps_platform-ийн эрхийг өвлөнө — зөвхөн `platform` schema-ийн зөвшөөрөгдсөн
# функцууд, хүснэгтэд шууд эрхгүй. Postgres-т шууд (5432) холбогдоно. API эхлэхдээ шалгана
# (api/src/db/platform-login.ts). Production-д DBA гараар, нууц үг Vault-аас.
ensure_local_admin_login() {
  local pw="${ADMIN_PG_PASSWORD:-gps_admin_local}"
  [[ "$pw" =~ ^[A-Za-z0-9_]+$ ]] || die "ADMIN_PG_PASSWORD: зөвхөн үсэг, тоо, _"
  compose exec -T postgres psql -U "${PG_USER:-gps}" -d "${PG_DB:-gps}" -X -q -v ON_ERROR_STOP=1 <<SQL
DO \$\$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'gps_admin_api') THEN
    CREATE ROLE gps_admin_api LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END
\$\$;
ALTER ROLE gps_admin_api LOGIN NOSUPERUSER NOBYPASSRLS INHERIT PASSWORD '$pw';
GRANT gps_platform TO gps_admin_api WITH INHERIT TRUE, SET FALSE;
SQL
  ok "Local admin login: gps_admin_api (gps_platform-ийн гишүүн)"
}

# ADR-0008: session-ий хаалт (superuser; production-д DBA гараар). Migration 20261213000500 үүнийг шалгана.
ensure_session_lockdown() {
  compose exec -T postgres psql -U "${PG_USER:-gps}" -d "${PG_DB:-gps}" -X -q -v ON_ERROR_STOP=1 \
    < "$ROOT/db/postgres/bootstrap/session_lockdown.sql"
  ok "Session-ий хаалт (ADR-0008, db/postgres/bootstrap)"
}

run() { # $1 = pg|ch
  local dir url svc
  case "$1" in
    pg) dir=postgres; svc=postgres
        # Түгжээ 5 секундэд чөлөөлөгдөхгүй бол migration зогсоно: ард нь апп-ын бүх хүсэлт дараалахгүй (ADR-0040).
        url="postgres://${PG_USER:-gps}:${PG_PASSWORD:-gps_local}@postgres:5432/${PG_DB:-gps}?sslmode=disable&lock_timeout=5000";;
    ch) dir=clickhouse; svc=clickhouse
        url="clickhouse://${CH_USER:-gps}:${CH_PASSWORD:-gps_local}@clickhouse:9000/gps";;
  esac
  if [[ "$cmd" == new ]]; then
    [[ "$name" =~ ^[a-z0-9_]+$ ]] || die "Нэр: жижиг үсэг, тоо, _ (жишээ: add_drivers)"
    dbmate "$dir" "$url" new "$name"; return
  fi
  service_running "$svc" || die "$svc асаагүй — 'make dev-up-telemetry'"
  info "$dir: dbmate $cmd"
  case "$cmd" in
    up)     if [[ "$1" == pg ]]; then ensure_session_lockdown; fi
            dbmate "$dir" "$url" up
            if [[ "$1" == pg ]]; then
              ensure_local_app_login; ensure_local_relay_login; ensure_local_command_status_login
              ensure_local_alert_sink_login
              ensure_local_notify_login
              ensure_local_reports_login
              ensure_local_purge_login
              ensure_local_route_sink_login
              ensure_local_dispatch_login
              ensure_local_admin_login
            fi ;;
    down)   dbmate "$dir" "$url" rollback ;;
    status) dbmate "$dir" "$url" status ;;
    *)      die "Танигдаагүй команд: $cmd" ;;
  esac
}

if [[ "$target" == all ]]; then run pg; run ch; else run "$target"; fi
