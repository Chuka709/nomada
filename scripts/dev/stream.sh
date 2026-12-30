#!/usr/bin/env bash
# make dev-stream — stream processor-ийг (stream/, Java 21 + Kafka Streams) компьютер дээр ажиллуулна.
# Kafka, ClickHouse, Valkey хэрэгтэй: make dev-up-telemetry && make dev-seed. Дэлгэрэнгүй: stream/CLAUDE.md.
#
# Хэрэглээ: ./scripts/dev/stream.sh [stream-ийн --сонголт]
#   бүх сонголт: stream/build/install/stream/bin/stream --help
# Ctrl-C: sink-ууд commit хийгээгүй багцаа орхиж (дахин уншина), Kafka Streams-ийг хаагаад гарна.
set -euo pipefail
. "$(dirname "$0")/lib.sh"

case "${1:-}" in -h|--help) sed -n '2,7p' "$0"; exit 0;; esac

require_docker
need="kafka clickhouse valkey"
[[ "${1:-}" == relay ]] && need="kafka postgres"   # outbox relay (make dev-relay)
[[ "${1:-}" == alerts ]] && need="kafka postgres"  # анхааруулгын шалгагч (make dev-alerts)
[[ "${1:-}" == routes ]] && need="kafka postgres"  # маршрутын явц (make dev-routes)
[[ "${1:-}" == dlq-replay ]] && need="kafka"       # DLQ → эх topic (make dev-dlq-replay)
for s in $need; do
  service_running "$s" || die "$s асаагүй байна — 'make dev-up-telemetry && make dev-seed'"
done
command -v java >/dev/null || die "java олдсонгүй — JDK 21 суулгана уу (make dev-doctor)"

info "Stream-ийг build хийж байна (gradle installDist)"
(cd "$ROOT/stream" && ./gradlew --quiet installDist) || die "Stream build амжилтгүй"
# /metrics (:9401, alerts :9402, routes :9405, relay :9409) — local-д зөвхөн 127.0.0.1 (docs/17 дүрэм 6). dlq-replay-д хамаарахгүй.
if [[ "${1:-}" != dlq-replay && " $* " != *" --metrics-host"* ]]; then
  set -- "$@" --metrics-host=127.0.0.1
fi
# Үгүй бол `::ffff:127.0.0.1` дээр сонсдог: WSL түүнийг Windows, Docker руу дамжуулдаггүй.
export JAVA_OPTS="${JAVA_OPTS:-} -Djava.net.preferIPv4Stack=true"
exec "$ROOT/stream/build/install/stream/bin/stream" "$@"
