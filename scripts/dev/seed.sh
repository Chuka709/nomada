#!/usr/bin/env bash
# make dev-seed — local орчныг хиймэл өгөгдлөөр дүүргэнэ. Дэлгэрэнгүй: docs/17-local-development.md («Өгөгдөл ба симулятор»).
#
# Алхмууд (docs/17):
#   1. Kafka topic        — prod-той ижил нэр, partition-оор (KAFKA_AUTO_CREATE_TOPICS_ENABLE=false)
#   2. PostgreSQL migration
#   3. ClickHouse migration
#   4. Хиймэл өгөгдөл     — 3 tenant (жижиг/дунд/логистик), tenant бүрт 20–200 машин, бүлэг, геозон,
#                           жолооч, үүрэг бүрийн хэрэглэгч (admin@demo.local …), тариф; --history=7d
# Kafka topic нь сангийн схемээс хамаарахгүй тул эхэлж үүсгэнэ — migration бичигдээгүй ч телеметрийн зам дээр ажиллаж болно.
#
# Модулийн гэрээ (модуль үүсэхэд энэ нэрээр командыг нэмнэ, скрипт автоматаар олно):
#   api/package.json  "db:migrate" — PostgreSQL migration (5432-оор шууд, PgBouncer-оор биш)
#   api/package.json  "db:seed"    — хиймэл өгөгдөл; `--history=<N>d` аргументыг хүлээн авна
#   ClickHouse migration-ийн эзэн модуль, хэрэгсэл шийдэгдээгүй — шийдсэний дараа 3-р алхамд холбоно.
#
# Хэрэглээ: ./scripts/dev/seed.sh [--history=7d]
set -euo pipefail
. "$(dirname "$0")/lib.sh"

HISTORY=""
for a in "$@"; do
  case "$a" in
    --history=*) HISTORY="${a#--history=}"
                 [[ "$HISTORY" =~ ^[1-9][0-9]*d$ ]] || die "--history буруу: '$HISTORY' (жишээ: --history=7d)";;
    -h|--help) sed -n '2,20p' "$0"; exit 0;;
    *) die "Танигдаагүй аргумент: $a (--help)";;
  esac
done

# docs/02, docs/12, docs/15, docs/16-д нэрлэсэн topic-ууд. Түлхүүр = unit_id; prod-д 64–128 partition (docs/15).
# Мессежийн схем: schemas/proto (topic бүрийн түлхүүр, message нь .proto файлын толгойд).
KAFKA_PARTITIONS="${KAFKA_PARTITIONS:-64}"
TOPICS=(
  "raw.packets"          # түүхий пакет (docs/02)
  "telemetry.decoded"    # decode хийсэн телеметр (docs/02)
  "raw.undecoded"        # decode хийгдээгүй пакет — DLQ (docs/12)
  "integration.events"   # outbox → webhook dispatcher (docs/16)
  "device.registry"      # IMEI → unit/tenant, compacted (docs/02, nomada.device.v1)
)
# Topic-ийн нэмэлт тохиргоо
declare -A TOPIC_CONFIG=(
  [device.registry]="--config cleanup.policy=compact"
)

echo "GPS local seed"
require_docker
service_running postgres || die "PostgreSQL асаагүй байна — эхлээд 'make dev-up' (эсвэл dev-up-telemetry)"
ok "PostgreSQL ажиллаж байна"

# 1. Kafka topic
if service_running kafka; then
  kt(){ compose exec -T kafka /opt/kafka/bin/kafka-topics.sh --bootstrap-server localhost:9092 "$@"; }
  for t in "${TOPICS[@]}"; do
    kt --create --if-not-exists --topic "$t" --partitions "$KAFKA_PARTITIONS" --replication-factor 1 ${TOPIC_CONFIG[$t]:-} 2>&1 \
      | grep -v "could collide" || true
  done
  # CLI хүсэлтийг хүлээн аваад буцдаг; 1 broker олон partition-ийг удаан үүсгэдэг тул бүгд харагдтал хүлээнэ.
  info "Topic бэлэн болохыг хүлээж байна (${#TOPICS[@]} × ${KAFKA_PARTITIONS} partition, ≤ ${KAFKA_TOPIC_WAIT:-300} сек)"
  deadline=$((SECONDS + ${KAFKA_TOPIC_WAIT:-300}))
  while :; do
    existing="$(kt --list 2>/dev/null || true)"
    missing=()
    for t in "${TOPICS[@]}"; do grep -qx "$t" <<<"$existing" || missing+=("$t"); done
    [ ${#missing[@]} -eq 0 ] && break
    [ "$SECONDS" -ge "$deadline" ] && die "Kafka topic үүссэнгүй: ${missing[*]} — 'make dev-logs' шалгана уу"
    sleep 5
  done
  ok "Kafka topic: ${TOPICS[*]} (${KAFKA_PARTITIONS} partition, RF=1)"
else
  warn "Kafka асаагүй (telemetry профайл) — topic алгаслаа. Хэрэгтэй бол 'make dev-up-telemetry' хийгээд дахин ажиллуулна"
fi

# 2. PostgreSQL migration
has_script(){ [ -f "$ROOT/$1/package.json" ] && grep -q "\"$2\"[[:space:]]*:" "$ROOT/$1/package.json"; }
if ! has_script api db:migrate; then
  if [ -d "$ROOT/api" ]; then
    not_yet "PostgreSQL migration: api/package.json-д \"db:migrate\" скрипт алга" "энэ файлын толгой дахь гэрээ"
  else
    not_yet "PostgreSQL migration: api/ (NestJS) модуль хараахан үүсээгүй" "docs/phases/phase-0.md («Инженерийн суурь»), CLAUDE.md («Repo бүтэц»)"
  fi
  echo "  Үлдсэн алхмууд хийгдсэнгүй: ClickHouse migration, хиймэл өгөгдөл${HISTORY:+ (--history=$HISTORY)}."
  exit "$EXIT_NOT_YET"
fi
info "PostgreSQL migration (api: db:migrate)"
DATABASE_URL="postgresql://${PG_USER:-gps}:${PG_PASSWORD:-gps_local}@127.0.0.1:5432/${PG_DB:-gps}" \
  pnpm --dir "$ROOT/api" run db:migrate
ok "PostgreSQL migration"

# 3. ClickHouse migration
not_yet "ClickHouse migration: эзэн модуль, хэрэгсэл шийдэгдээгүй" "docs/adr/0001-clickhouse-telemetry.md, .claude/skills/clickhouse-schema-change"
echo "  Үлдсэн алхам хийгдсэнгүй: хиймэл өгөгдөл${HISTORY:+ (--history=$HISTORY)}."
exit "$EXIT_NOT_YET"

# 4. Хиймэл өгөгдөл — 3-р алхам холбогдсоны дараа идэвхжинэ:
#   pnpm --dir "$ROOT/api" run db:seed ${HISTORY:+-- --history=$HISTORY}
