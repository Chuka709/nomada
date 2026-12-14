#!/usr/bin/env bash
# make dev-sim-load — симуляторын ачааллын шат: протокол бүрд N-ийг өсгөж, sink-ийн эсрэг
# ажиллуулаад Markdown хүснэгт хэвлэнэ. Дэлгэрэнгүй: tools/simulator/CLAUDE.md («Ачааллын хэмжилт»).
#
# Хэрэглээ: ./scripts/dev/sim-load.sh [--steps="1000 5000 10000"] [--protocols="teltonika gt06 wialon h02 gps103 ruptela meitrack fifotrack"]
#           [--duration=60s] [--interval=10s] [--out=build/sim-load.md]
#   Sink нь gateway биш: энэ хүснэгт симулятор, сүлжээ, OS-ийн хязгаарыг харуулна, gateway-ийн
#   багтаамжийг биш. Gateway гарсны дараа нэг протоколоор түүний эсрэг ажиллуулна:
#   --no-sink --protocols=teltonika --port=5027
# Гарах код: 0 бүх шат алдагдалгүй, 2 аль нэг шат алдагдалтай (эсвэл 4), 1 алдаа (тайлан алга гэх мэт).
set -euo pipefail
. "$(dirname "$0")/lib.sh"

STEPS="1000 5000 10000"; PROTOCOLS="teltonika gt06 wialon"; DURATION=60s; INTERVAL=10s
OUT="$ROOT/tools/simulator/build/sim-load.md"; PORT=15027; SINK=--sink
for a in "$@"; do
  case "$a" in
    --steps=*) STEPS="${a#--steps=}";;
    --protocols=*) PROTOCOLS="${a#--protocols=}";;
    --duration=*) DURATION="${a#--duration=}";;
    --interval=*) INTERVAL="${a#--interval=}";;
    --out=*) OUT="${a#--out=}";;
    --port=*) PORT="${a#--port=}";;
    --no-sink) SINK=--no-sink;;
    -h|--help) sed -n '2,10p' "$0"; exit 0;;
    *) die "Танигдаагүй аргумент: $a (--help)";;
  esac
done
# Gateway-ийн эсрэг: нэг --port тул нэг протокол (протокол бүр өөр порттой)
if [ "$SINK" = --no-sink ] && [ "$(wc -w <<<"$PROTOCOLS")" -ne 1 ]; then
  die "--no-sink-д нэг протокол өгнө: --protocols=teltonika --port=5027"
fi
for n in $STEPS; do [[ "$n" =~ ^[1-9][0-9]*$ ]] || die "--steps: тоо байх ёстой: '$n'"; done
command -v python3 >/dev/null || die "python3 хэрэгтэй (тайланг задлахад)"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
# Ctrl-C: ар талд ажиллаж буй simulate.sh, түүний JVM, sink-ийг (бүгд --report=$TMP/… аргументтай)
# --duration дуустал орхихгүй.
trap 'pkill -TERM -f -- "--report=$TMP/" 2>/dev/null || true; exit 130' INT TERM
mkdir -p "$(dirname "$OUT")"
{
  echo "# Симуляторын ачаалал ($(date -u +%Y-%m-%dT%H:%MZ), $(uname -sr), $(nproc) CPU)"
  echo
  if [ "$SINK" = --sink ]; then TARGET="sink-ийн эсрэг (gateway биш)"; else TARGET="gateway :$PORT-ийн эсрэг"; fi
  echo "Давтамж $INTERVAL, хугацаа $DURATION, $TARGET."
  echo
  echo "| Протокол | N | Үүссэн | Баталгаажсан | Алдагдал | ACK p50 | ACK p99 | ACK max | Тасралт | Холбогдож чадаагүй | Симуляторын RSS |"
  echo "|---|---:|---:|---:|---|---:|---:|---:|---:|---:|---:|"
} >"$OUT"

FAILED=0; ERROR=0
for p in $PROTOCOLS; do
  for n in $STEPS; do
    info "$p × $n ..."
    REPORT="$TMP/$p-$n.json"
    # Симуляторын JVM-ийн хамгийн их RSS-ийг /proc-оос 1 секунд тутам уншина.
    "$ROOT/scripts/dev/simulate.sh" "$n" --protocol="$p" $SINK --port="$PORT" --duration="$DURATION" \
      --interval="$INTERVAL" --report-every=30s --report="$REPORT" >"$TMP/$p-$n.log" 2>&1 &
    PID=$!
    PEAK=0
    while kill -0 "$PID" 2>/dev/null; do
      for jp in $(pgrep -f -- "--count=$n .*--report=$REPORT" || true); do
        kb="$(awk '/VmRSS/ {print $2}' "/proc/$jp/status" 2>/dev/null || echo 0)"
        [ "${kb:-0}" -gt "$PEAK" ] && PEAK="$kb"
      done
      sleep 1
    done
    set +e; wait "$PID"; STATUS=$?; set -e
    if [ ! -s "$REPORT" ]; then
      warn "$p × $n: тайлан алга (exit $STATUS)"; tail -5 "$TMP/$p-$n.log" >&2
      ERROR=1; continue
    fi
    case "$STATUS" in 0) ;; 2|4) FAILED=1;; *) ERROR=1;; esac
    python3 -I - "$REPORT" "$PEAK" >>"$OUT" <<'PY'
import json, sys
r = json.load(open(sys.argv[1])); peak_mb = int(sys.argv[2]) // 1024
ms = lambda us: f"{us / 1000:.1f} мс" if r["server_ack"] else "—"
loss = "алдагдалгүй" if r["lossless"] else f"**{r['dropped']} хаягдсан, {r['buffered']} үлдсэн**"
print(f"| {r['protocol']} | {r['devices']} | {r['generated']} | {r['acked']} | {loss} | {ms(r['ack_p50_us'])}"
      f" | {ms(r['ack_p99_us'])} | {ms(r['ack_max_us'])} | {r['disconnects']} | {r['connect_failures']}"
      f" | {peak_mb} MB |")
PY
    ok "$p × $n: exit $STATUS"
  done
done
{
  echo
  echo "GT06, H02, GPS103 сервер баталгаа өгдөггүй тул ACK хугацаа «—»; «баталгаажсан» = TCP-д бичигдсэн."
} >>"$OUT"
echo
cat "$OUT"
echo
ok "Хүснэгт: ${OUT#"$ROOT"/}"
[ "$ERROR" = 0 ] || exit 1
[ "$FAILED" = 0 ] || exit 2
