#!/usr/bin/env bash
# Gateway-ийн end-to-end: симулятор → gateway → Kafka. Алдагдал ба Kafka-д бичигдсэнийг шалгана.
# Kafka асаалттай, topic-ууд үүссэн байх ёстой (make dev-up-telemetry && make dev-seed; CI-д өөрөө).
#
# Хэрэглээ: ./scripts/dev/gateway-e2e.sh [N] [--protocol=teltonika|gt06|wialon|h02|gps103|ruptela|meitrack|meitrack-ccc|fifotrack|fifotrack-a03] [симуляторын --сонголт...]
#   жишээ: ./scripts/dev/gateway-e2e.sh 1000 --duration=30s --interval=1s
#          ./scripts/dev/gateway-e2e.sh 1000 --mode=malformed --share=0.05 --duration=15s
# Шалгалт: симулятор алдагдалгүй (бүх бичлэг ACK авсан); telemetry.decoded-д нэмэгдсэн ≥ ACK авсан
# бичлэг (дүрэм №2: ACK нь Kafka-д бичигдсэний дараа); malformed: хүлээн авсан 0, бүгд raw.undecoded-д.
# Гарах код: 0 амжилттай, 1 алдаа/зөрчил. Тайлан: $OUT_DIR (анхдагч /tmp/nomada-gateway-e2e).
set -euo pipefail
. "$(dirname "$0")/lib.sh"

N=1000; PROTOCOL=teltonika; PASS=()
for a in "$@"; do
  case "$a" in
    -h|--help) sed -n '2,10p' "$0"; exit 0;;
    --protocol=*) PROTOCOL="${a#--protocol=}";;
    ''|*[!0-9]*) PASS+=("$a");;
    *) N="$a";;
  esac
done
# Порт — docs/17-ийн хүснэгт (gateway-ийн анхдагч)
case "$PROTOCOL" in
  teltonika) PORT=5027;;
  gt06)      PORT=5023;;
  wialon)    PORT=5039;;
  h02)       PORT=5013;;
  gps103)    PORT=5001;;
  ruptela)   PORT=5046;;
  meitrack|meitrack-ccc)   PORT=5020;;
  fifotrack|fifotrack-a03) PORT=5124;;
  *) die "Gateway энэ протоколыг дэмждэггүй: '$PROTOCOL' (teltonika|gt06|wialon|h02|gps103|ruptela|meitrack|meitrack-ccc|fifotrack|fifotrack-a03)";;
esac
BASE="${PROTOCOL%%-*}" # хувилбар (meitrack-ccc г.м.) — gateway-ийн нэг порт
case "$PROTOCOL ${PASS[*]-}" in
  h02\ *--mode=malformed*|gps103\ *--mode=malformed*)
    die "$PROTOCOL-д checksum байхгүй — эвдэрсэн пакетыг ялгах боломжгүй (malformed-ийг алгасна)";;
esac
OUT_DIR="${OUT_DIR:-${TMPDIR:-/tmp}/nomada-gateway-e2e}"
mkdir -p "$OUT_DIR"
GW_BIN="$ROOT/gateway/build/install/gateway/bin/gateway"

require_docker
service_running kafka || die "Kafka асаагүй байна — 'make dev-up-telemetry && make dev-seed'"
offsets(){
  compose exec -T kafka /opt/kafka/bin/kafka-get-offsets.sh --bootstrap-server localhost:9092 \
    --topic "$1" --time -1 2>/dev/null | awk -F: '{ s += $3 } END { print s + 0 }'
}

(cd "$ROOT/gateway" && ./gradlew --quiet installDist) || die "Gateway build амжилтгүй"
"$GW_BIN" register --count="$N" --protocol="$BASE" >/dev/null || die "device.registry-д бүртгэж чадсангүй"

declare -A BEFORE
for t in raw.packets telemetry.decoded raw.undecoded; do BEFORE[$t]=$(offsets "$t"); done

# Холболт бүрд нэг файлын тодорхойлогч — зөөлөн хязгаарыг хатуу хүртэл өсгөнө.
ulimit -n "$(ulimit -Hn)" 2>/dev/null || true
port_open 127.0.0.1 "$PORT" && die "$PORT аль хэдийн эзлэгдсэн — өөр gateway/sink ажиллаж байна"
# Зөвхөн туршиж буй протоколын порт (бусад нь эзлэгдсэн байж болно).
OTHER_PORTS=()
for p in teltonika gt06 wialon h02 gps103 ruptela meitrack fifotrack; do [ "$p" = "$BASE" ] || OTHER_PORTS+=("--$p-port=0"); done
"$GW_BIN" run --stats=5s "${OTHER_PORTS[@]}" >"$OUT_DIR/gateway.log" 2>&1 &
GW_PID=$!
stop_gateway(){ kill -TERM "$GW_PID" 2>/dev/null && wait "$GW_PID" 2>/dev/null || true; }
trap stop_gateway EXIT
for _ in $(seq 1 300); do port_open 127.0.0.1 "$PORT" && break; sleep 0.2; done
port_open 127.0.0.1 "$PORT" || { cat "$OUT_DIR/gateway.log"; die "Gateway асахгүй байна"; }
ok "Gateway асав (лог: $OUT_DIR/gateway.log)"

rm -f "$OUT_DIR/report.json" # өмнөх ажиллагааны тайланг уншихгүй
set +e
"$ROOT/scripts/dev/simulate.sh" "$N" --protocol="$PROTOCOL" --no-sink --report="$OUT_DIR/report.json" \
  ${PASS[@]+"${PASS[@]}"}
SIM_RC=$?
set -e
stop_gateway
trap - EXIT
grep -E 'холболт=' "$OUT_DIR/gateway.log" | tail -1 || true

declare -A ADDED
for t in raw.packets telemetry.decoded raw.undecoded; do ADDED[$t]=$(( $(offsets "$t") - BEFORE[$t] )); done
echo "Kafka-д нэмэгдсэн: raw.packets=${ADDED[raw.packets]} telemetry.decoded=${ADDED[telemetry.decoded]} raw.undecoded=${ADDED[raw.undecoded]}"

[ -s "$OUT_DIR/report.json" ] || die "Симулятор тайлан үүсгэсэнгүй (гарах код $SIM_RC)"
python3 - "$OUT_DIR/report.json" "$SIM_RC" "${ADDED[telemetry.decoded]}" "${ADDED[raw.undecoded]}" <<'PY'
import json, sys
r = json.load(open(sys.argv[1]))
sim_rc, decoded, undecoded = int(sys.argv[2]), int(sys.argv[3]), int(sys.argv[4])
print(f"симулятор: үүссэн={r['generated']} ACK={r['acked']} алдагдалгүй={r['lossless']} "
      f"ACK p50={r['ack_p50_us'] / 1000:.1f}мс p99={r['ack_p99_us'] / 1000:.1f}мс max={r['ack_max_us'] / 1000:.1f}мс")
errors = []
if sim_rc != 0 or not r["lossless"]:
    errors.append(f"симулятор алдагдалтай (гарах код {sim_rc})")
if decoded < r["acked"]:
    errors.append(f"telemetry.decoded ({decoded}) < ACK авсан ({r['acked']}) — Kafka-гүй ACK")
if r["malformed_sent"]:
    print(f"malformed: илгээсэн={r['malformed_sent']} хүлээн авсан={r['malformed_accepted']} "
          f"татгалзсан={r['malformed_rejected']} хариугүй={r['malformed_unanswered']}")
    if r["malformed_accepted"]:
        errors.append("gateway CRC эвдэрсэн пакетыг баталгаажуулсан")
    if undecoded < r["malformed_sent"]:
        errors.append(f"raw.undecoded ({undecoded}) < эвдэрсэн пакет ({r['malformed_sent']})")
for e in errors:
    print("  [АЛДАА]", e)
sys.exit(1 if errors else 0)
PY
ok "Gateway end-to-end амжилттай"
