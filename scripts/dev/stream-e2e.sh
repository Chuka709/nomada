#!/usr/bin/env bash
# Stream-ийн end-to-end: симулятор → gateway → Kafka → stream → ClickHouse + Valkey + Centrifugo.
# Kafka, ClickHouse (migration хийсэн), Valkey, Centrifugo асаалттай, topic-ууд үүссэн байх ёстой
# (make dev-up-telemetry && make dev-seed; CI-д өөрөө).
#
# Хэрэглээ: ./scripts/dev/stream-e2e.sh [N] [--protocol=teltonika|...] [симуляторын --сонголт...]
#   жишээ: ./scripts/dev/stream-e2e.sh 500 --protocol=h02 --duration=20s --interval=1s
# Ажиллагаа бүр шинэ tenant UUID-аар бүртгэнэ (бусад өгөгдлөөс ялгаж тоолохын тулд); дараа нь
# 'make dev-gateway REGISTER=N' анхдагч tenant руу буцаана.
# Шалгалт: симулятор алдагдалгүй; ClickHouse-д (FINAL) tenant-ийн мөр ≤ ACK авсан бичлэг ба
# мөр + stream-ийн давхардал ≥ ACK (давхардалгүй бол яг тэнцүү; ижил секундын бичлэг устахгүй, ADR-0010);
# Valkey-д N unit бүгд сүүлийн байршилтай; Centrifugo-гийн units:<tenant> сувагт publish хийгдсэн (алдаагүй,
# history-ийн unit бүр энэ tenant-ийнх). Latency-г хэвлэнэ (local Kafka-д найдваргүй — шалгахгүй).
# Гарах код: 0 амжилттай, 1 алдаа. Тайлан, лог: $OUT_DIR (анхдагч /tmp/nomada-stream-e2e).
set -euo pipefail
. "$(dirname "$0")/lib.sh"

N=500; PROTOCOL=teltonika; PASS=()
for a in "$@"; do
  case "$a" in
    -h|--help) sed -n '2,12p' "$0"; exit 0;;
    --protocol=*) PROTOCOL="${a#--protocol=}";;
    ''|*[!0-9]*) PASS+=("$a");;
    *) N="$a";;
  esac
done
case "$PROTOCOL" in
  teltonika) PORT=5027;; gt06) PORT=5023;; wialon) PORT=5039;;
  h02) PORT=5013;; gps103) PORT=5001;; ruptela) PORT=5046;;
  meitrack|meitrack-ccc) PORT=5020;; fifotrack|fifotrack-a03) PORT=5124;;
  *) die "Протокол: teltonika|gt06|wialon|h02|gps103|ruptela|meitrack|meitrack-ccc|fifotrack|fifotrack-a03";;
esac
BASE="${PROTOCOL%%-*}" # хувилбар (meitrack-ccc г.м.) — gateway-ийн нэг порт
OUT_DIR="${OUT_DIR:-${TMPDIR:-/tmp}/nomada-stream-e2e}"
mkdir -p "$OUT_DIR"
CATCHUP_SECONDS="${CATCHUP_SECONDS:-180}"
TENANT="$(python3 -c 'import uuid; print(uuid.uuid4())')"
GW_BIN="$ROOT/gateway/build/install/gateway/bin/gateway"
ST_BIN="$ROOT/stream/build/install/stream/bin/stream"

require_docker
for s in kafka clickhouse valkey centrifugo; do
  service_running "$s" || die "$s асаагүй — 'make dev-up-telemetry && make dev-seed'"
done
ch(){ compose exec -T clickhouse clickhouse-client --user "${CH_USER:-gps}" --password "${CH_PASSWORD:-gps_local}" -d gps -q "$1"; }
vk(){ compose exec -T valkey valkey-cli "$@"; }
cf(){ # $1 = method, $2 = JSON
  curl -sf --max-time 10 -X POST "http://127.0.0.1:8000/api/$1" -H "X-API-Key: ${CENTRIFUGO_API_KEY:-local_api_key}" -d "$2"
}
ch "SELECT quality FROM positions LIMIT 0" >/dev/null 2>&1 \
  || die "ClickHouse-д positions.quality алга — './scripts/dev/db-migrate.sh ch up'"

(cd "$ROOT/gateway" && ./gradlew --quiet installDist) || die "Gateway build амжилтгүй"
(cd "$ROOT/stream" && ./gradlew --quiet installDist) || die "Stream build амжилтгүй"
"$GW_BIN" register --count="$N" --protocol="$BASE" --tenant="$TENANT" >/dev/null \
  || die "device.registry-д бүртгэж чадсангүй"
info "Tenant: $TENANT"

ulimit -n "$(ulimit -Hn)" 2>/dev/null || true
port_open 127.0.0.1 "$PORT" && die "$PORT аль хэдийн эзлэгдсэн — өөр gateway ажиллаж байна"
OTHER_PORTS=()
for p in teltonika gt06 wialon h02 gps103 ruptela meitrack fifotrack; do [ "$p" = "$BASE" ] || OTHER_PORTS+=("--$p-port=0"); done

# Тусдаа consumer group-ууд, эхлэхээс өмнө төгсгөл рүү шилжүүлнэ: өмнөх ажиллагааны (gateway-e2e г.м.)
# хуримтлалыг боловсруулахгүй, зөвхөн энэ симуляторын бичлэгийг хэмжинэ.
APP_ID="${APP_ID:-nomada-stream-e2e}"
reset_group(){ # $1 = group, $2 = topic
  compose exec -T kafka /opt/kafka/bin/kafka-consumer-groups.sh --bootstrap-server localhost:9092 \
    --group "$1" --topic "$2" --reset-offsets --to-latest --execute >/dev/null \
    || die "Consumer group $1-ийг шилжүүлж чадсангүй (өөр stream ажиллаж байна уу?)"
}
reset_group "$APP_ID" telemetry.decoded
reset_group "$APP_ID-clickhouse" telemetry.clean
reset_group "$APP_ID-valkey" telemetry.clean
reset_group "$APP_ID-centrifugo" telemetry.clean

PIDS=()
cleanup(){ for p in "${PIDS[@]}"; do kill -TERM "$p" 2>/dev/null && wait "$p" 2>/dev/null || true; done; }
trap cleanup EXIT
# shellcheck disable=SC2086
"$ST_BIN" --application-id="$APP_ID" --state-dir="$OUT_DIR/state" --stats-interval=PT5S ${STREAM_ARGS:-} \
  >"$OUT_DIR/stream.log" 2>&1 &
ST_PID=$!; PIDS+=("$ST_PID")
# Stream бэлэн (RUNNING, гурван sink partition авсан) болсны дараа л gateway — latency-д эхлэлийн хугацаа орохгүй.
for _ in $(seq 1 600); do
  grep -q '→ RUNNING' "$OUT_DIR/stream.log" && [ "$(grep -c 'partition авлаа' "$OUT_DIR/stream.log")" -ge 3 ] && break
  kill -0 "$ST_PID" 2>/dev/null || { cat "$OUT_DIR/stream.log"; die "Stream унтарлаа"; }
  sleep 0.5
done
grep -q '→ RUNNING' "$OUT_DIR/stream.log" || { tail -50 "$OUT_DIR/stream.log"; die "Stream RUNNING болсонгүй"; }
"$GW_BIN" run --stats=5s "${OTHER_PORTS[@]}" >"$OUT_DIR/gateway.log" 2>&1 &
GW_PID=$!; PIDS+=("$GW_PID")
for _ in $(seq 1 300); do port_open 127.0.0.1 "$PORT" && break; sleep 0.2; done
port_open 127.0.0.1 "$PORT" || { cat "$OUT_DIR/gateway.log"; die "Gateway асахгүй байна"; }
ok "Gateway, stream асав (лог: $OUT_DIR)"

rm -f "$OUT_DIR/report.json"
set +e
"$ROOT/scripts/dev/simulate.sh" "$N" --protocol="$PROTOCOL" --no-sink --report="$OUT_DIR/report.json" \
  ${PASS[@]+"${PASS[@]}"}
SIM_RC=$?
set -e
kill -TERM "$GW_PID" 2>/dev/null && wait "$GW_PID" 2>/dev/null || true
[ -s "$OUT_DIR/report.json" ] || die "Симулятор тайлан үүсгэсэнгүй (гарах код $SIM_RC)"

# Гүйцсэн = gateway зогссоны дараа дөрвөн consumer group-ийн lag 0 (sink нь бичсэний дараа л commit хийнэ).
lag(){ # $1 = group → нийт LAG, offset commit хийгээгүй partition байвал «-»
  compose exec -T kafka /opt/kafka/bin/kafka-consumer-groups.sh --bootstrap-server localhost:9092 \
    --describe --group "$1" 2>/dev/null \
    | awk 'NR > 1 && $2 != "" && $1 == G { if ($6 == "-") bad = 1; else s += $6 } END { print (bad ? "-" : s + 0) }' G="$1"
}
info "Stream гүйцэхийг хүлээж байна (consumer lag = 0, ≤ ${CATCHUP_SECONDS} сек)"
deadline=$((SECONDS + CATCHUP_SECONDS))
while :; do
  LAGS="$(lag "$APP_ID") $(lag "$APP_ID-clickhouse") $(lag "$APP_ID-valkey") $(lag "$APP_ID-centrifugo")"
  [ "$LAGS" = "0 0 0 0" ] && break
  [ "$SECONDS" -ge "$deadline" ] && { warn "Хугацаа дууслаа, lag: $LAGS"; break; }
  sleep 2
done
ROWS="$(ch "SELECT count() FROM positions FINAL WHERE tenant_id = '$TENANT'")"
UNITS="$(vk SCARD "tenant_units:{$TENANT}")"
RAW_ROWS="$(ch "SELECT count() FROM positions WHERE tenant_id = '$TENANT'")"
QUALITY="$(ch "SELECT arrayStringConcat(groupArray(concat(quality, '=', toString(c))), ' ') FROM (SELECT quality, count() c FROM positions FINAL WHERE tenant_id = '$TENANT' GROUP BY quality ORDER BY quality)")"
# Valkey: tenant-ийн unit бүр pos-той эсэх (нэг Lua дуудлагаар).
WITH_POS="$(vk EVAL "local n = 0
for _, u in ipairs(redis.call('SMEMBERS', KEYS[1])) do
  if redis.call('HEXISTS', ARGV[1] .. u, 'pos') == 1 then n = n + 1 end
end
return n" 1 "tenant_units:{$TENANT}" "unit_state:{$TENANT}:")"
UNITS="$(vk SCARD "tenant_units:{$TENANT}")"
# Centrifugo: сувгийн history (сүүлийн ≤ 100 publication, 5 мин) ба tenant-ийн unit-ууд.
cf history "{\"channel\":\"units:$TENANT\",\"limit\":100}" >"$OUT_DIR/centrifugo-history.json" \
  || die "Centrifugo history-г уншиж чадсангүй"
vk SMEMBERS "tenant_units:{$TENANT}" >"$OUT_DIR/units.txt"
cleanup; trap - EXIT
FINAL_LINE="$(grep -E 'dedupe:' "$OUT_DIR/stream.log" | tail -1)"
echo "$FINAL_LINE" | sed 's/.*INFO mn.nomada.stream.Main - //'
FORWARDED="$(sed -n 's/.*дамжуулсан=\([0-9]*\).*/\1/p' <<<"$FINAL_LINE")"
DUPLICATES="$(sed -n 's/.*давхардал=\([0-9]*\).*/\1/p' <<<"$FINAL_LINE")"
[ -n "$FORWARDED" ] && [ -n "$DUPLICATES" ] || die "Stream-ийн статистик олдсонгүй ($OUT_DIR/stream.log)"

RT_POSITIONS="$(sed -n 's/.*centrifugo: байршил=\([0-9]*\).*/\1/p' <<<"$FINAL_LINE")"
RT_ERRORS="$(sed -n 's/.*centrifugo:.* алдаа=\([0-9]*\).*/\1/p' <<<"$FINAL_LINE")"
RT_OLD="$(sed -n 's/.*centrifugo:.* хуучирсан=\([0-9]*\).*/\1/p' <<<"$FINAL_LINE")"
[ -n "$RT_POSITIONS" ] && [ -n "$RT_ERRORS" ] || die "Centrifugo-гийн статистик олдсонгүй ($OUT_DIR/stream.log)"

python3 - "$OUT_DIR/report.json" "$SIM_RC" "$ROWS" "$RAW_ROWS" "$UNITS" "$WITH_POS" "$N" "$FORWARDED" "$DUPLICATES" "$QUALITY" \
  "$RT_POSITIONS" "$RT_ERRORS" "$OUT_DIR/centrifugo-history.json" "$OUT_DIR/units.txt" "${RT_OLD:-0}" <<'PY'
import json, sys
r = json.load(open(sys.argv[1]))
sim_rc, rows, raw_rows, units, with_pos, n, forwarded, duplicates = (int(x) for x in sys.argv[2:10])
quality = sys.argv[10]
rt_positions, rt_errors = int(sys.argv[11]), int(sys.argv[12])
history = json.load(open(sys.argv[13])).get("result", {}).get("publications", [])
tenant_units = {l.strip() for l in open(sys.argv[14]) if l.strip()}
rt_old = int(sys.argv[15])
seen = [p for pub in history for p in pub.get("data", {}).get("positions", [])]
seen_units = {p.get("unit_id") for p in seen}
print(f"симулятор: үүссэн={r['generated']} ACK={r['acked']} алдагдалгүй={r['lossless']}")
print(f"stream: дамжуулсан={forwarded} давхардал={duplicates}")
print(f"clickhouse: мөр (FINAL)={rows} (merge-ээс өмнө={raw_rows}) чанар: {quality}")
print(f"valkey: unit={units} байршилтай={with_pos} / {n}")
print(f"centrifugo: publish хийсэн байршил={rt_positions} алдаа={rt_errors}; history: {len(history)} мессеж, {len(seen_units)} unit")
errors = []
if sim_rc != 0 or not r["lossless"]:
    errors.append(f"симулятор алдагдалтай (гарах код {sim_rc})")
# Stream-ийн тоолуур transaction-оор буцаагддаггүй (EOS abort → дахин боловсруулахад давхар тоологдоно),
# тиймээс харьцуулалтыг ClickHouse-ийн бодит мөр ба симуляторын тоогоор хийнэ. Давхардалгүй үед яг тэнцүү.
if rows > r["acked"]:
    errors.append(f"ClickHouse-ийн мөр ({rows}) > ACK авсан бичлэг ({r['acked']}) — давхардал үлдсэн")
if rows + duplicates < r["acked"]:
    errors.append(f"ClickHouse-ийн мөр ({rows}) + давхардал ({duplicates}) < ACK авсан бичлэг ({r['acked']}) — алдагдал")
if duplicates == 0 and rows != r["acked"]:
    errors.append(f"давхардалгүй ч ClickHouse-ийн мөр ({rows}) ≠ ACK авсан бичлэг ({r['acked']})")
if units != n or with_pos != n:
    errors.append(f"Valkey: {units} unit, {with_pos} байршилтай — {n} байх ёстой")
if rt_positions == 0 or rt_errors != 0:
    hint = (f" — {rt_old} цэг --realtime-max-age-ээс хуучирсан: pipeline удаан (Kafka/диск), sink зөв алгассан"
            if rt_positions == 0 and rt_old > 0 else "")
    errors.append(f"Centrifugo: байршил={rt_positions}, алдаа={rt_errors} — publish хийгдэх ёстой, алдаагүй{hint}")
if not history:
    errors.append("Centrifugo: units:<tenant> сувагт publication алга")
if not seen_units <= tenant_units:
    errors.append(f"Centrifugo: өөр tenant-ийн unit сувагт орсон ({len(seen_units - tenant_units)})")
if any(not (-90 <= p.get("lat", 999) <= 90 and -180 <= p.get("lon", 999) <= 180) for p in seen):
    errors.append("Centrifugo: координатгүй/буруу байршил")
for e in errors:
    print("  [АЛДАА]", e)
sys.exit(1 if errors else 0)
PY
ok "Stream end-to-end амжилттай"
