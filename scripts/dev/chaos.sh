#!/usr/bin/env bash
# make dev-chaos — docs/12 «Эвдрэлийн үеийн зан төлөв»: симуляцийн дундуур нэг сервисийг унагааж, сэргэсний
# дараа өгөгдөл алдагдаагүйг шалгана. Ажиллаж буй gateway (make dev-gateway) ба stream (make dev-stream)-ийн
# эсрэг; ажиллагаа бүр шинэ tenant, шинэ IMEI-ээр тусгаарлагдана.
#
# Хэрэглээ: ./scripts/dev/chaos.sh [kafka|clickhouse|valkey|centrifugo|postgres|all] [--devices=200]
#           [--outage=30s] [--after=60s] [--drain=300s] [--interval=2s] [--catchup=600]
# Явц:      симуляц эхэлснээс 20 сек-д сервисийг цэвэр зогсооно (stop -t 300), --outage хүлээгээд асаана; сервис
#           бэлэн болсноос хойш --after үргэлжлүүлээд үүсгэлтийг зогсоож хар хайрцгийг --drain хүртэл хоослоно
#           (SIGTERM) — Kafka-гийн зогсолт/асалт хэдэн минут ч симуляц түүнээс урт үргэлжилнэ.
# Шалгалт:  симулятор алдагдалгүй (бүх бичлэг эцэст нь ACK авсан — дүрэм №2);
#           ClickHouse-д tenant-ийн давхардалгүй бичлэг ≥ ACK авсан бичлэг (--catchup сек дотор; илүү нь
#           Kafka-д бичигдсэн ч ACK нь тасарсан холболтоор төхөөрөмжид хүрээгүй бичлэг);
#           valkey: сэргэсний дараа бүх машины unit_state шинэчлэгдсэн.
# Гарах код: 0 бүгд амжилттай, 1 алдаа. Тайлан: $OUT_DIR (анхдагч /tmp/nomada-chaos), Markdown хүснэгт.
set -euo pipefail
. "$(dirname "$0")/lib.sh"

SCENARIO=all; N=200; OUTAGE=30; AFTER=60; DRAIN=300s; INTERVAL=2s; CATCHUP=600; AT=20
for a in "$@"; do
  case "$a" in
    kafka|clickhouse|valkey|centrifugo|postgres|all) SCENARIO="$a";;
    --devices=*) N="${a#--devices=}";;
    --outage=*) OUTAGE="${a#--outage=}"; OUTAGE="${OUTAGE%s}";;
    --after=*) AFTER="${a#--after=}"; AFTER="${AFTER%s}";;
    --drain=*) DRAIN="${a#--drain=}";;
    --interval=*) INTERVAL="${a#--interval=}";;
    --catchup=*) CATCHUP="${a#--catchup=}";;
    -h|--help) sed -n '2,15p' "$0"; exit 0;;
    *) die "Танигдаагүй аргумент: $a (--help)";;
  esac
done
OUT_DIR="${OUT_DIR:-${TMPDIR:-/tmp}/nomada-chaos}"; mkdir -p "$OUT_DIR"
GW_BIN="$ROOT/gateway/build/install/gateway/bin/gateway"
CH_URL="${CH_URL:-http://localhost:8123/}"; CH_AUTH="${CH_USER:-gps}:${CH_PASSWORD:-gps_local}"

require_docker
for s in kafka clickhouse valkey centrifugo postgres; do service_running "$s" || die "$s асаагүй — 'make dev-up-telemetry && make dev-seed'"; done
port_open 127.0.0.1 5027 || die "Gateway (Teltonika 5027) ажиллахгүй байна — 'make dev-gateway'"
pgrep -f 'mn.nomada.stream.Main' >/dev/null || die "Stream ажиллахгүй байна — 'make dev-stream'"
[ -x "$GW_BIN" ] || (cd "$ROOT/gateway" && ./gradlew --quiet installDist) || die "Gateway build амжилтгүй"

ch(){ curl -sf --max-time 10 -u "$CH_AUTH" "$CH_URL" --data-binary "$1" 2>/dev/null || echo "-1"; }
valkey_fresh(){ # $1 tenant, $2 since_ms → seen_ms ≥ since бүхий машины тоо
  compose exec -T valkey sh -c "valkey-cli --scan --pattern 'unit_state:{$1}:*' | while read k; do valkey-cli hget \"\$k\" seen_ms; done" 2>/dev/null \
    | awk -v s="$2" '$1 >= s { c++ } END { print c + 0 }'
}

stream_lag(){ # dedupe ба ClickHouse sink-ийн group-ийн нийт lag (уншаагүй, Kafka-д байгаа бичлэг)
  local g total=0 n
  for g in nomada-stream nomada-stream-clickhouse; do
    n=$(compose exec -T kafka /opt/kafka/bin/kafka-consumer-groups.sh --bootstrap-server localhost:9092 \
          --describe --group "$g" 2>/dev/null | awk 'NR>1 && $6 ~ /^[0-9]+$/ {s+=$6} END {print s+0}')
    total=$(( total + ${n:-0} ))
  done
  echo "$total"
}

ready(){ # $1 сервис → бэлэн болтол хүлээнэ (600 сек), хүлээсэн секундийг хэвлэнэ
  local t0; t0=$(date +%s)
  while [ $(( $(date +%s) - t0 )) -lt 600 ]; do
    case "$1" in
      kafka) compose exec -T kafka /opt/kafka/bin/kafka-broker-api-versions.sh --bootstrap-server localhost:9092 >/dev/null 2>&1 && break;;
      clickhouse) [ "$(ch 'SELECT 1')" = 1 ] && break;;
      valkey) compose exec -T valkey valkey-cli ping 2>/dev/null | grep -q PONG && break;;
      centrifugo) port_open 127.0.0.1 8000 && break;;
      postgres) compose exec -T postgres pg_isready -q 2>/dev/null && break;;
    esac
    sleep 1
  done
  echo $(( $(date +%s) - t0 ))
}

ROWS=()
run(){ # $1 = унагаах сервис
  local svc="$1" tenant base rc report recovered_ms started
  tenant=$(python3 -c 'import uuid; print(uuid.uuid4())')
  base=$(( 300000000 + (RANDOM % 9000) * 10000 ))
  report="$OUT_DIR/$svc.json"; rm -f "$report"
  info "[$svc] tenant=$tenant, $N төхөөрөмж, ${AT} сек-д ${OUTAGE} сек унагаана"
  "$GW_BIN" register --count="$N" --tenant="$tenant" --imei-base="$base" >/dev/null || die "бүртгэл амжилтгүй"
  sleep 5 # gateway device.registry-г уншина
  ulimit -n "$(ulimit -Hn)" 2>/dev/null || true
  "$ROOT/scripts/dev/simulate.sh" "$N" --protocol=teltonika --no-sink --duration=0 --drain-timeout="$DRAIN" \
    --interval="$INTERVAL" --imei-base="$base" --report="$report" >"$OUT_DIR/$svc.sim.log" 2>&1 &
  local sim=$!
  sleep "$AT"
  local t0 stop; t0=$(date +%s)
  compose stop -t 300 "$svc" >/dev/null 2>&1 # цэвэр унтраана (Kafka: SIGKILL → удаан сэргэлтээс зайлсхийх)
  stop=$(( $(date +%s) - t0 ))
  info "[$svc] ${stop} сек-д унтрав"
  sleep "$OUTAGE"
  compose start "$svc" >/dev/null 2>&1
  local boot; boot=$(ready "$svc")
  recovered_ms=$(( $(date +%s%N) / 1000000 ))
  info "[$svc] асаав, ${boot} сек-д бэлэн — ${AFTER} сек үргэлжлүүлээд хар хайрцгийг хоослоно"
  sleep "$AFTER"
  # Зөвхөн энэ ажиллагааны симулятор (JVM): shutdown hook үүсгэлтийг зогсоож хар хайрцгийг хоосолно
  pkill -TERM -f "java.*--imei-base=$base" 2>/dev/null || true
  set +e; wait "$sim"; rc=$?; set -e
  [ -s "$report" ] || { tail -20 "$OUT_DIR/$svc.sim.log"; die "[$svc] симулятор тайлан үүсгэсэнгүй (код $rc)"; }
  local acked; acked=$(python3 -c "import json,sys; print(json.load(open(sys.argv[1]))['acked'])" "$report")
  local gen; gen=$(python3 -c "import json,sys; print(json.load(open(sys.argv[1]))['generated'])" "$report")
  # ClickHouse гүйцэх хүртэл (Kafka-д хадгалагдсаныг stream нөхөж бичнэ)
  started=$(date +%s); local rows=-1 catch="-"
  while [ $(( $(date +%s) - started )) -lt "$CATCHUP" ]; do
    rows=$(ch "SELECT uniqExact(unit_id, device_time) FROM gps.positions WHERE tenant_id = '$tenant'")
    [ "$rows" -ge "$acked" ] && { catch="$(( $(date +%s) - started ))с"; break; }
    sleep 5
  done
  local fresh="-" ok=1 why=()
  [ "$rc" -eq 0 ] || { ok=0; why+=("симулятор алдагдалтай (код $rc)"); }
  if [ "$rows" -lt "$acked" ]; then
    ok=0
    # Алдагдал уу, хоцрол уу: stream зогссон эсвэл lag-тай бол бичлэг Kafka-д хэвээр (дахин асаахад нөхнө).
    if ! pgrep -f 'mn.nomada.stream.Main' >/dev/null; then
      why+=("ClickHouse $rows < ACK $acked — stream зогссон (логийг шалга), бичлэг Kafka-д")
    else
      # Transaction marker-ийн улмаас гүйцсэн sink-ийн group ч partition бүрт lag 1 үзүүлнэ — дутагдлыг
      # бүхэлд нь Kafka-д байгаа lag бүрхэж байвал л «хоцорсон» гэнэ.
      local lag; lag=$(stream_lag)
      if [ "$lag" -ge $(( acked - rows )) ]; then
        why+=("ClickHouse $rows < ACK $acked — stream гацсан/хоцорсон (lag $lag), бичлэг Kafka-д")
      else
        why+=("ClickHouse $rows < ACK $acked — ACK авсан бичлэг алдагдсан")
      fi
    fi
  fi
  if [ "$svc" = valkey ]; then
    fresh=$(valkey_fresh "$tenant" "$recovered_ms")
    [ "$fresh" -eq "$N" ] || { ok=0; why+=("Valkey шинэчлэгдсэн $fresh/$N"); }
  fi
  "$GW_BIN" register --delete --count="$N" --tenant="$tenant" --imei-base="$base" >/dev/null 2>&1 || true
  local verdict; [ "$ok" -eq 1 ] && verdict="OK" || verdict="АЛДАА: ${why[*]}"
  ROWS+=("| $svc | ${stop}с | ${OUTAGE}с | ${boot}с | $gen | $acked | $rows | $catch | $fresh | $verdict |")
  [ "$ok" -eq 1 ] && ok "[$svc] $verdict" || warn "[$svc] $verdict"
}

if [ "$SCENARIO" = all ]; then for s in kafka clickhouse valkey centrifugo postgres; do run "$s"; done; else run "$SCENARIO"; fi

{
  echo "| Унагаасан | Унтрах | Зогссон | Асах | Үүссэн | ACK | ClickHouse | Гүйцсэн | Valkey шинэ | Дүгнэлт |"
  echo "|---|---|---|---|---|---|---|---|---|---|"
  printf '%s\n' "${ROWS[@]}"
} | tee "$OUT_DIR/summary.md"
printf '%s\n' "${ROWS[@]}" | grep -q 'АЛДАА' && exit 1 || exit 0
