#!/usr/bin/env bash
# Prometheus-ийн дүрэм, тест, самбарыг шалгана: promtool, мөн дүрэм/самбарт орсон хэмжүүр кодод бодитоор байгаа эсэх,
# анхааруулга бүр зааварт (infra/runbooks) бичигдсэн эсэх. CI: .github/workflows/monitoring.yml
set -euo pipefail
cd "$(dirname "$0")/../.."
image=$(sed -n 's/^ *image: \(prom\/prometheus:.*\)$/\1/p' infra/local/compose.yaml)
promtool() { docker run --rm --entrypoint promtool -v "$PWD/infra/monitoring:/r:ro" "$image" "$@" < /dev/null; }
promtool check config /r/prometheus.yaml
tests=(infra/monitoring/*.rules.test.yaml)
promtool test rules "${tests[@]/#infra\/monitoring//r}"
exec python3 scripts/ci/monitoring-names.py
