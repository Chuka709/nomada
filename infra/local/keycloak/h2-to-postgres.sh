#!/usr/bin/env bash
# Хуучин (H2 файл дахь) local Keycloak-ийг PostgreSQL руу нэг удаа шилжүүлнэ: хэрэглэгч, нууц үг, PIN, түлхүүр хэвээр.
# `make dev-up`-аас ӨМНӨ: compose контейнерийг дахин үүсгэхэд H2 файл алга болно. Нээлттэй session шилжихгүй (дахин нэвтэрнэ).
#   ./infra/local/keycloak/h2-to-postgres.sh
set -euo pipefail
. "$(dirname "$0")/../../../scripts/dev/lib.sh"
require_docker
OLD="$(docker ps -aq --filter label=com.docker.compose.project=gps-local --filter label=com.docker.compose.service=keycloak | head -1)"
[ -n "$OLD" ] || die "local Keycloak контейнер алга: шилжүүлэх зүйлгүй"
BACKUP="${BACKUP:-$HOME/.cache/kc-h2-$(date +%Y%m%d-%H%M%S)}"; mkdir -p "$BACKUP"; chmod 700 "$BACKUP"
IMAGE="$(docker inspect -f '{{.Config.Image}}' "$OLD")"
compose run --rm -T keycloak-db </dev/null >/dev/null 2>&1 || die "keycloak сан үүссэнгүй ('make dev-up'-ийн postgres асаалттай юу)"
tables="$(compose exec -T postgres psql -U "${PG_USER:-gps}" -d keycloak -X -At -c "SELECT count(*) FROM pg_tables WHERE schemaname = 'public'" </dev/null)"
[ "$tables" = 0 ] || die "keycloak сан хоосон биш ($tables хүснэгт): дарж бичихгүй"

docker stop "$OLD" >/dev/null   # H2 файл хаагдсан байж бүрэн хуулагдана
trap 'docker start "$OLD" >/dev/null 2>&1 || true; echo "Амжилтгүй: хуучин Keycloak-ийг буцааж асаав" >&2' ERR
docker cp -q "$OLD:/opt/keycloak/data/h2" "$BACKUP/h2"
mkdir "$BACKUP/export"
kc(){ docker run --rm -u "$(id -u):0" -e JAVA_OPTS_KC_HEAP="-Xms256m -Xmx512m" -v "$BACKUP/h2:/opt/keycloak/data/h2" -v "$BACKUP/export:/export" "$@" </dev/null; }
info "H2-оос экспортолж байна"
kc "$IMAGE" export --db dev-file --dir /export --users realm_file >"$BACKUP/export.log" 2>&1
info "PostgreSQL руу импортолж байна"
kc --network gps-local_default -e KC_DB_PASSWORD="${KC_DB_PASSWORD:-keycloak_local}" "$IMAGE" import --db postgres \
  --db-url jdbc:postgresql://postgres:5432/keycloak --db-username keycloak --dir /export >"$BACKUP/import.log" 2>&1
trap - ERR
rm -rf "${BACKUP:?}/export"   # нууц үгийн hash, хувийн түлхүүр ил бичвэртэй
compose up -d --wait keycloak </dev/null
ok "Шилжлээ. Хуучин H2-ийн хуулбар: $BACKUP (шалгаад устгана уу)"
