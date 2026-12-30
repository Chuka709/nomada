#!/usr/bin/env bash
# make dev-seed — local орчныг хиймэл өгөгдлөөр дүүргэнэ. Дэлгэрэнгүй: docs/17-local-development.md («Өгөгдөл ба симулятор»).
#
# Алхмууд (docs/17):
#   1. Kafka topic        — prod-той ижил нэр, partition-оор (KAFKA_AUTO_CREATE_TOPICS_ENABLE=false)
#   2. PostgreSQL migration — db/postgres/migrations (scripts/dev/db-migrate.sh, dbmate)
#   3. ClickHouse migration — db/clickhouse/migrations
#   4. Хиймэл өгөгдөл     — 3 tenant (жижиг/дунд/логистик), tenant бүрт 20–200 машин, бүлэг, геозон,
#                           жолооч, үүрэг бүрийн хэрэглэгч (admin@demo.local …), тариф; --history=7d
# Kafka topic нь сангийн схемээс хамаарахгүй тул эхэлж үүсгэнэ.
#
# Модулийн гэрээ (модуль үүсэхэд энэ нэрээр командыг нэмнэ, скрипт автоматаар олно):
#   api/package.json  "db:seed"    — хиймэл өгөгдөл; `--history=<N>d` аргументыг хүлээн авна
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
  "telemetry.clean"      # stream: давхардалгүй, байршлын чанар тавьсан (stream/CLAUDE.md)
  "raw.undecoded"        # decode хийгдээгүй пакет — DLQ (docs/12)
  "stream.dlq"           # stream алгассан мессеж: эх байт + header-т шалтгаан (docs/12, stream/CLAUDE.md)
  "integration.events"   # outbox → webhook dispatcher (docs/16)
  "device.registry"      # IMEI → unit/tenant, compacted (docs/02, nomada.device.v1)
  "unit.groups"          # unit → бүлэг + өвөг, compacted (ADR-0011, nomada.unit.v1)
  "unit.sensors"         # мэдрэгчийн тохиргоо, compacted (ADR-0025, nomada.unit.v1)
  "alert.rules"          # идэвхтэй дүрэм, compacted (ADR-0019, nomada.alert.v1)
  "geofences"            # геозоны хэлбэр, compacted (ADR-0019, nomada.alert.v1)
  "alert.events"         # анхааруулга эхэлсэн/дууссан, retention 7 хоног (ADR-0019)
  "route.stops"          # явж буй маршрутын цэг, compacted (ADR-0021, nomada.route.v1)
  "route.events"         # цэгт ирсэн/явсан, retention 7 хоног (ADR-0021)
  "device.commands"      # API → gateway команд, retention 7 хоног (ADR-0015, nomada.device.v1)
  "device.connections"   # төхөөрөмжийн холболт: нээгдсэн, хаагдсан, retention 7 хоног (ADR-0046, nomada.device.v1)
  "device.command.results" # gateway → stream: SENT/RESPONDED/FAILED, retention 7 хоног (ADR-0015)
)
# Topic-ийн нэмэлт тохиргоо
declare -A TOPIC_CONFIG=(
  [device.registry]="--config cleanup.policy=compact"
  [unit.groups]="--config cleanup.policy=compact"
  [unit.sensors]="--config cleanup.policy=compact"
  [alert.rules]="--config cleanup.policy=compact"
  [geofences]="--config cleanup.policy=compact"
  [alert.events]="--config retention.ms=604800000"
  [route.stops]="--config cleanup.policy=compact"
  [route.events]="--config retention.ms=604800000"
  [device.commands]="--config retention.ms=604800000"   # 7 хоног — командын дээд хугацаа
  [device.command.results]="--config retention.ms=604800000"
  [device.connections]="--config retention.ms=604800000"
  [raw.undecoded]="--config retention.ms=2592000000"   # 30 хоног — decoder зассаны дараа дахин задлах (ADR-0044)
  [stream.dlq]="--config retention.ms=2592000000"   # 30 хоног — шинжилж, дахин боловсруулах хугацаа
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
  # Өмнө нь 7 хоногтой үүссэн topic: --if-not-exists тохиргоог өөрчилдөггүй (ADR-0044).
  compose exec -T kafka /opt/kafka/bin/kafka-configs.sh --bootstrap-server localhost:9092 --alter \
    --topic raw.undecoded --add-config retention.ms=2592000000 >/dev/null
  ok "Kafka topic: ${TOPICS[*]} (${KAFKA_PARTITIONS} partition, RF=1)"
else
  warn "Kafka асаагүй (telemetry профайл) — topic алгаслаа. Хэрэгтэй бол 'make dev-up-telemetry' хийгээд дахин ажиллуулна"
fi

# 2. PostgreSQL migration (db/postgres/migrations, dbmate)
"$ROOT/scripts/dev/db-migrate.sh" pg up
ok "PostgreSQL migration"

# 3. ClickHouse migration (db/clickhouse/migrations, dbmate)
if service_running clickhouse; then
  "$ROOT/scripts/dev/db-migrate.sh" ch up
  ok "ClickHouse migration"
else
  warn "ClickHouse асаагүй (telemetry профайл) — migration алгаслаа"
fi

# 4. Хиймэл өгөгдөл — api/ модуль үүсэхэд холбоно:
has_script(){ [ -f "$ROOT/$1/package.json" ] && grep -q "\"$2\"[[:space:]]*:" "$ROOT/$1/package.json"; }
if ! has_script api db:seed; then
  not_yet "Хиймэл өгөгдөл${HISTORY:+ (--history=$HISTORY)}: api/package.json-д \"db:seed\" скрипт алга" \
          "энэ файлын толгой дахь гэрээ, docs/17 («Өгөгдөл ба симулятор»)"
  exit "$EXIT_NOT_YET"
fi
info "Хиймэл өгөгдөл (api: db:seed)"
DATABASE_URL="postgresql://${PG_USER:-gps}:${PG_PASSWORD:-gps_local}@127.0.0.1:5432/${PG_DB:-gps}" \
  pnpm --dir "$ROOT/api" run db:seed ${HISTORY:+-- --history=$HISTORY}
ok "Хиймэл өгөгдөл"
