#!/usr/bin/env bash
# make dev-sim [N=200] — төхөөрөмжийн симулятор. Дэлгэрэнгүй: docs/17-local-development.md, tools/simulator/CLAUDE.md.
#
# N хиймэл төхөөрөмжийг (бэлэн трек: Улаанбаатар, хот хоорондын зам) gateway рүү TCP-ээр холбож,
# тогтмол давтамжаар бичлэг илгээнэ; ACK-ийн хугацаа, алдагдлыг хэмжээд эцэст нь JSON тайлан хэвлэнэ.
# Gateway (make dev-gateway) сонсохгүй байвал: gateway-ийн дэмждэг протоколд (GATEWAY_PROTOCOLS) алдаа,
# бусад протоколд туршилтын sink-ийг асааж түүн рүү илгээнэ.
#
# Хэрэглээ: ./scripts/dev/simulate.sh [N] [--protocol=teltonika|gt06|wialon|h02|gps103|ruptela|meitrack|meitrack-ccc|fifotrack|fifotrack-a03] [--mode=normal] [--host=127.0.0.1]
#           [--port=протоколынх] [--sink] [симуляторын бусад --сонголт]
#   --sink: gateway/ байсан ч туршилтын sink-ийн эсрэг ажиллана (CI); --no-sink: sink хэзээ ч асаахгүй
#           (порт сонсохгүй бол алдаа — gateway-ийн эсрэг хэмжилтэд)
#   --mode: normal | blackbox (--at --outage) | storm (--at) | late (--late-by) | malformed; --share=0–1
#   жишээ: ./scripts/dev/simulate.sh 1000 --protocol=wialon --duration=2m --interval=5s
#          ./scripts/dev/simulate.sh 5000 --mode=blackbox --duration=2m --at=20s --outage=45s
#   бүх сонголт: tools/simulator/build/install/simulator/bin/simulator run --help
# Гарах код: 0 алдагдалгүй, 2 алдагдалтай, 1 алдаа, 4 gateway CRC эвдэрсэн пакетыг хүлээж авсан.
set -euo pipefail
. "$(dirname "$0")/lib.sh"

# gateway/-д хэрэгжсэн протоколууд — бусдад gateway гартал sink ашиглана.
GATEWAY_PROTOCOLS=" teltonika gt06 wialon h02 gps103 ruptela meitrack meitrack-ccc fifotrack fifotrack-a03 "
N=200; MODE=normal; HOST=127.0.0.1; PORT=""; PROTOCOL=teltonika; FORCE_SINK=0; NO_SINK=0
PASS=()
for a in "$@"; do
  case "$a" in
    --mode=*) MODE="${a#--mode=}";;
    --host=*) HOST="${a#--host=}";;
    --port=*) PORT="${a#--port=}";;
    --protocol=*) PROTOCOL="${a#--protocol=}";;
    --sink) FORCE_SINK=1;;
    --no-sink) NO_SINK=1;;
    --count|--count=*|-n) die "Төхөөрөмжийн тоог эхний аргументаар өгнө: simulate.sh $N …";;
    -h|--help) sed -n '2,16p' "$0"; exit 0;;
    --*) PASS+=("$a");;
    ''|*[!0-9]*) die "Танигдаагүй аргумент: $a (--help)";;
    *) N="$a";;
  esac
done
[ "$FORCE_SINK$NO_SINK" != 11 ] || die "--sink ба --no-sink хамт өгөх боломжгүй"
[[ "$N" =~ ^[1-9][0-9]*$ ]] && [ "$N" -le 100000 ] || die "N нь 1–100000 байх ёстой: '$N'"
case "$MODE" in
  normal|blackbox|late|malformed|storm) ;;
  *) die "Горим буруу: '$MODE' (normal|blackbox|late|malformed|storm)";;
esac
# Анхдагч порт — docs/17 портын хүснэгт (Traccar-ийн дугаарлалттай ижил)
case "$PROTOCOL" in
  teltonika) : "${PORT:=5027}";;
  gt06)      : "${PORT:=5023}";;
  wialon)    : "${PORT:=5039}";;
  h02)       : "${PORT:=5013}";;
  gps103)    : "${PORT:=5001}";;
  ruptela)   : "${PORT:=5046}";;
  meitrack|meitrack-ccc)   : "${PORT:=5020}";;
  fifotrack|fifotrack-a03) : "${PORT:=5124}";;
  *) die "Протокол буруу: '$PROTOCOL' (teltonika|gt06|wialon|h02|gps103|ruptela|meitrack|meitrack-ccc|fifotrack|fifotrack-a03)";;
esac

echo "GPS симулятор: N=$N, протокол=$PROTOCOL, горим=$MODE, gateway=$HOST:$PORT"
SIM_DIR="$ROOT/tools/simulator"
SIM_BIN="$SIM_DIR/build/install/simulator/bin/simulator"

# JDK 21 (gateway-тэй ижил)
command -v java >/dev/null || die "java олдсонгүй — JDK 21 суулгана уу (make dev-doctor)"
JAVA_MAJOR="$(java -version 2>&1 | awk -F'"' '/version/ {print $2; exit}' | cut -d. -f1)"
[ "${JAVA_MAJOR:-0}" -ge 21 ] 2>/dev/null || die "JDK 21+ хэрэгтэй (одоо: ${JAVA_MAJOR:-тодорхойгүй})"
ok "JDK $JAVA_MAJOR"

info "Симуляторыг build хийж байна (tools/simulator, анх удаа ~1 мин)..."
"$SIM_DIR/gradlew" -q -p "$SIM_DIR" installDist </dev/null
ok "Симулятор: ${SIM_BIN#"$ROOT"/}"

# fixtures/ — жинхэнэ hex пакет (хүн бодит төхөөрөмжөөс авна; agent өөрчлөхгүй)
if [ -d "$ROOT/fixtures" ] && [ -n "$(find "$ROOT/fixtures" -type f 2>/dev/null | head -1)" ]; then
  ok "fixtures/: $(find "$ROOT/fixtures" -mindepth 1 -maxdepth 1 -type d -printf '%f ' 2>/dev/null)"
else
  warn "fixtures/ хоосон — синтетик бичлэг (encoder нь Traccar-ийн бодит пакетаар тестлэгдсэн)"
fi

# Файлын тодорхойлогч: холболт бүрд 1 (sink ч мөн адил тусдаа процесс)
NEED_FD=$((N + 1024))
CUR_FD="$(ulimit -n)"
if [ "$CUR_FD" != unlimited ] && [ "$CUR_FD" -lt "$NEED_FD" ]; then
  ulimit -n "$NEED_FD" 2>/dev/null || ulimit -n "$(ulimit -Hn)" 2>/dev/null || true
  CUR_FD="$(ulimit -n)"
  [ "$CUR_FD" = unlimited ] || [ "$CUR_FD" -ge "$NEED_FD" ] \
    || die "ulimit -n = $CUR_FD < $NEED_FD. /etc/security/limits.conf-д nofile нэмэх эсвэл N-ийг багасгана уу"
fi

# Нэг эх IP-ээс нэг порт руу ~28k холболт — loopback-д олон эх хаяг (127.0.0.2…) хуваарилна
if [ "$N" -gt 25000 ] && [[ "$HOST" == 127.* || "$HOST" == localhost ]] && ! printf '%s\n' ${PASS[@]+"${PASS[@]}"} | grep -q '^--source-ips='; then
  # (bash < 4.4: хоосон массивыг set -u-д ${PASS[@]+…} хэлбэрээр задална)
  IPS=""; for i in $(seq 2 $(( (N + 24999) / 25000 + 1 ))); do IPS="${IPS:+$IPS,}127.0.0.$i"; done
  PASS+=("--source-ips=$IPS")
  info "Эх хаягууд: $IPS"
fi

SINK_PID=""; SINK_LOG=""; STATUS=1
# EXIT trap нь `set -e`-ийн дор ажилладаг — sink-ийн 143 (SIGTERM) симуляторын гарах кодыг дарахгүй байх ёстой.
# Амжилттай бол sink-ийн логийг устгана; алдаатай бол шинжлэхэд үлдээнэ.
cleanup(){
  if [ -n "$SINK_PID" ]; then kill "$SINK_PID" 2>/dev/null || true; wait "$SINK_PID" 2>/dev/null || true; fi
  if [ "$STATUS" = 0 ] && [ -n "$SINK_LOG" ]; then rm -f "$SINK_LOG"; fi
}
trap cleanup EXIT

# Gateway (Java) компьютер дээр шууд ажиллана (docs/17 «Зарчим» 1)
if port_open "$HOST" "$PORT"; then
  [ "$FORCE_SINK" = 0 ] || die "--sink: $HOST:$PORT аль хэдийн эзлэгдсэн — өөр --port өгнө үү"
  ok "Gateway $HOST:$PORT сонсож байна"
elif [ "$NO_SINK" = 1 ]; then
  die "--no-sink: $HOST:$PORT дээр gateway сонсохгүй байна"
elif [ -d "$ROOT/gateway" ] && [ "$FORCE_SINK" = 0 ] && [[ "$GATEWAY_PROTOCOLS" == *" $PROTOCOL "* ]]; then
  not_yet "Gateway $HOST:$PORT дээр сонсохгүй байна — 'make dev-gateway REGISTER=$N'-ээр асаана уу (эсвэл --sink)"
  exit "$EXIT_NOT_YET"
else
  [[ "$HOST" == 127.* || "$HOST" == localhost ]] || die "Gateway $HOST:$PORT хариу өгөхгүй байна"
  SINK_LOG="${TMPDIR:-/tmp}/nomada-sink.$$.log"
  "$SIM_BIN" sink --protocol="$PROTOCOL" --host="$HOST" --port="$PORT" >"$SINK_LOG" 2>&1 &
  SINK_PID=$!
  for _ in $(seq 1 100); do port_open "$HOST" "$PORT" && break; sleep 0.1; done
  port_open "$HOST" "$PORT" || die "Sink асахгүй байна — $SINK_LOG"
  warn "Gateway-гүй — туршилтын sink-ийг асаалаа (ACK-ийг Kafka-гүйгээр шууд өгнө; лог: $SINK_LOG)"
fi

set +e
"$SIM_BIN" run --protocol="$PROTOCOL" --mode="$MODE" --host="$HOST" --port="$PORT" --count="$N" ${PASS[@]+"${PASS[@]}"}
STATUS=$?
set -e
exit "$STATUS"
