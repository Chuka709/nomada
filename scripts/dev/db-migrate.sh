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

run() { # $1 = pg|ch
  local dir url svc
  case "$1" in
    pg) dir=postgres; svc=postgres
        url="postgres://${PG_USER:-gps}:${PG_PASSWORD:-gps_local}@postgres:5432/${PG_DB:-gps}?sslmode=disable";;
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
    up)     dbmate "$dir" "$url" up ;;
    down)   dbmate "$dir" "$url" rollback ;;
    status) dbmate "$dir" "$url" status ;;
    *)      die "Танигдаагүй команд: $cmd" ;;
  esac
}

if [[ "$target" == all ]]; then run pg; run ch; else run "$target"; fi
