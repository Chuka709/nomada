#!/usr/bin/env bash
# make dev-gateway [REGISTER=N] — gateway-г (gateway/, Java 21 + Netty) компьютер дээр ажиллуулна.
# Kafka хэрэгтэй: make dev-up-telemetry && make dev-seed (topic-ууд). Дэлгэрэнгүй: gateway/CLAUDE.md.
#
# Хэрэглээ: ./scripts/dev/gateway.sh [--register=N] [--imei-base=100000000] [gateway run-ийн --сонголт]
#           ./scripts/dev/gateway.sh reprocess [--execute …]   (make dev-reprocess)
#   --register=N: симуляторын эхний N IMEI-г device.registry-д бүртгэнэ (simulate.sh-ийн --imei-base-тэй ижил).
#                 Бүртгэлгүй төхөөрөмжийг gateway татгалзаж raw.undecoded руу бичнэ.
#   бүх сонголт: gateway/build/install/gateway/bin/gateway run --help
# Ctrl-C: шинэ холболт хүлээхгүй, Kafka-гийн баталгааг хүлээж буй ACK-ийг дуусгаад гарна.
set -euo pipefail
. "$(dirname "$0")/lib.sh"

# reprocess: задраагүй пакетыг дахин задална (сервер асаахгүй), ADR-0044.
if [ "${1:-}" = reprocess ]; then
  command -v java >/dev/null || die "java олдсонгүй — JDK 21 суулгана уу (make dev-doctor)"
  (cd "$ROOT/gateway" && ./gradlew --quiet installDist) || die "Gateway build амжилтгүй"
  exec "$ROOT/gateway/build/install/gateway/bin/gateway" "$@"
fi

REGISTER=0; IMEI_BASE=""; PASS=()
for a in "$@"; do
  case "$a" in
    --register=*) REGISTER="${a#--register=}";;
    --imei-base=*) IMEI_BASE="${a#--imei-base=}";;
    -h|--help) sed -n '2,10p' "$0"; exit 0;;
    *) PASS+=("$a");;
  esac
done
[[ "$REGISTER" =~ ^[0-9]+$ ]] || die "--register буруу: '$REGISTER'"

require_docker
service_running kafka || die "Kafka асаагүй байна — 'make dev-up-telemetry && make dev-seed'"
command -v java >/dev/null || die "java олдсонгүй — JDK 21 суулгана уу (make dev-doctor)"

GW_DIR="$ROOT/gateway"
GW_BIN="$GW_DIR/build/install/gateway/bin/gateway"
info "Gateway-г build хийж байна (gradle installDist)"
(cd "$GW_DIR" && ./gradlew --quiet installDist) || die "Gateway build амжилтгүй"

# Холболт бүрд нэг файлын тодорхойлогч — зөөлөн хязгаарыг хатуу хүртэл өсгөнө.
ulimit -n "$(ulimit -Hn)" 2>/dev/null || true
if [ "$REGISTER" -gt 0 ]; then
  "$GW_BIN" register --count="$REGISTER" ${IMEI_BASE:+--imei-base="$IMEI_BASE"}
fi
# /metrics (:9400) — local-д зөвхөн 127.0.0.1 (docs/17 дүрэм 6); k8s-д анхдагч 0.0.0.0.
[[ " ${PASS[*]-} " == *" --metrics-host"* ]] || PASS+=(--metrics-host=127.0.0.1)
exec "$GW_BIN" run ${PASS[@]+"${PASS[@]}"}
