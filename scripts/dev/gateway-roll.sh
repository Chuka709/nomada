#!/usr/bin/env bash
# Ажиллаж буй gateway-г ачаалалтай үед шинээр солино (ADR-0039): шинэ нь бэлэн болсны дараа хуучин нь
# холболтоо аажмаар чөлөөлнө. Алдагдал, татгалзсан холболт байвал алдаа.
# Kafka асаалттай, topic-ууд үүссэн байна (make dev-up-telemetry && make dev-seed).
#
# Хэрэглээ: ./scripts/dev/gateway-roll.sh [N] [--rate=100] [--port=15127] [--duration=45s]
#   KAFKA=localhost:9092 — өөр Kafka-гаар шалгах
# Гарах код: 0 амжилттай. Лог, тайлан: $OUT_DIR (анхдагч /tmp/nomada-gateway-roll)
set -euo pipefail
. "$(dirname "$0")/lib.sh"

N=500; RATE=100; PORT=15127; DURATION=45s; KAFKA="${KAFKA:-localhost:9092}"
for a in "$@"; do
  case "$a" in
    -h|--help) sed -n '2,10p' "$0"; exit 0;;
    --rate=*) RATE="${a#*=}";;
    --port=*) PORT="${a#*=}";;
    --duration=*) DURATION="${a#*=}";;
    ''|*[!0-9]*) die "Танигдахгүй сонголт: $a";;
    *) N="$a";;
  esac
done
OUT_DIR="${OUT_DIR:-${TMPDIR:-/tmp}/nomada-gateway-roll}"
mkdir -p "$OUT_DIR"
export JAVA_OPTS="${JAVA_OPTS:--Xms128m -Xmx512m}" # хоёр gateway, симулятор зэрэг ажиллана
: >"$OUT_DIR/report.json" # өмнөх ажиллагааны тайланг уншихгүй
GW="$ROOT/gateway/build/install/gateway/bin/gateway"
SIM="$ROOT/tools/simulator/build/install/simulator/bin/simulator"
(cd "$ROOT/gateway" && ./gradlew --quiet installDist) || die "Gateway build амжилтгүй"
"$ROOT/tools/simulator/gradlew" -q -p "$ROOT/tools/simulator" installDist </dev/null || die "Симулятор build амжилтгүй"
port_open 127.0.0.1 "$PORT" && die "$PORT аль хэдийн эзлэгдсэн"
ulimit -n "$(ulimit -Hn)" 2>/dev/null || true
"$GW" register --kafka="$KAFKA" --count="$N" >"$OUT_DIR/register.log" 2>&1 || die "Бүртгэж чадсангүй"

PIDS=()
cleanup(){ for p in ${PIDS[@]+"${PIDS[@]}"}; do kill -TERM "$p" 2>/dev/null || true; done; wait 2>/dev/null || true; }
trap cleanup EXIT
start(){ # $1 = нэр, $2 = /metrics порт
  "$GW" run --kafka="$KAFKA" --host=127.0.0.1 --teltonika-port="$PORT" --reuse-port --instance="$1" --drain-rate="$RATE" \
    --metrics-host=127.0.0.1 --metrics-port="$2" --stats=1s --gt06-port=0 --wialon-port=0 --h02-port=0 \
    --gps103-port=0 --ruptela-port=0 --meitrack-port=0 --fifotrack-port=0 >"$OUT_DIR/$1.log" 2>&1 &
  LAST=$!; PIDS+=("$LAST")
  for _ in $(seq 1 600); do
    [ "$(curl -s -m 2 -o /dev/null -w '%{http_code}' "http://127.0.0.1:$2/ready" || true)" = 200 ] && return
    kill -0 "$LAST" 2>/dev/null || { cat "$OUT_DIR/$1.log"; die "$1 асахгүй байна"; }
    sleep 0.2
  done
  die "$1 бэлэн болсонгүй"
}
start old $((PORT + 1)); OLD=$LAST
ok "Хуучин gateway бэлэн"
"$SIM" run --port="$PORT" --count="$N" --interval=1s --duration="$DURATION" --drain-timeout=60s \
  --report="$OUT_DIR/report.json" >"$OUT_DIR/sim.log" 2>&1 &
SIM_PID=$!; PIDS+=("$SIM_PID")
sleep 12
T0=$(date +%s%3N); start new $((PORT + 2)); T1=$(date +%s%3N)
ok "Шинэ gateway $((T1 - T0)) мс-д бэлэн болов"
kill -0 "$SIM_PID" 2>/dev/null || die "Симулятор солихоос өмнө дууссан — --duration-г уртасгана"
kill -TERM "$OLD"; wait "$OLD" || true # JVM SIGTERM-ээр 143
ok "Хуучин нь $(($(date +%s%3N) - T1)) мс-д гарав"
RC=0; wait "$SIM_PID" || RC=$?
python3 - "$OUT_DIR" "$RC" <<'PY'
import json, sys
out, rc = sys.argv[1], int(sys.argv[2])
r = json.load(open(f"{out}/report.json"))
print(f"үүссэн={r['generated']} ACK={r['acked']} алдагдалгүй={r['lossless']} татгалзсан холболт={r['connect_failures']} "
      f"ACK p99={r['ack_p99_us'] / 1000:.0f}мс max={r['ack_max_us'] / 1000:.0f}мс")
errors = []
if rc or not r["lossless"]:
    errors.append(f"алдагдалтай (гарах код {rc})")
if r["connect_failures"]:
    errors.append(f"{r['connect_failures']} холболт татгалзагдсан")
if "ACK хүлээлгүй хаалаа" in open(f"{out}/old.log").read():
    errors.append("ACK-ийг дуусгалгүй унтарсан")
for e in errors:
    print("  [АЛДАА]", e)
sys.exit(1 if errors else 0)
PY
ok "Солилт алдагдалгүй"
