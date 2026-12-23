#!/usr/bin/env bash
# Нөөцлөлтийн хуваарь ба төлөв (docs/06-backup-dr.md). Контейнерийн үндсэн процесс; :9406/metrics-ийг Prometheus уншина.
#
# cron-оос ялгаатай нь: сервер унтарсан үеийн ажлыг асмагцаа гүйцээнэ, амжилтгүй бол RETRY-ийн дараа давтана. Ажил бүр зэрэг
# нэг л ажиллана. Төлөв STATE-д (volume) тул дахин асахад дэмий нөөцлөхгүй.
set -euo pipefail
cd "$(dirname "$0")"
CONF="${SCHEDULE_CONF:-schedule.conf}"
export STATE="${STATE:-/state}" METRICS="${METRICS:-/metrics}"
TICK="${TICK:-60}"

secs(){ # 90s | 15m | 26h | 8d
  [[ "$1" =~ ^([0-9]+)([smhd])$ ]] || { echo "хугацаа буруу: $1" >&2; return 1; }
  case "${BASH_REMATCH[2]}" in s) echo "${BASH_REMATCH[1]}" ;; m) echo $((BASH_REMATCH[1] * 60)) ;; h) echo $((BASH_REMATCH[1] * 3600)) ;; d) echo $((BASH_REMATCH[1] * 86400)) ;; esac
}
RETRY="$(secs "${RETRY:-30m}")"

due(){ # due <хэзээ> <сүүлд эхэлсэн> <сүүлийн дүн> <одоо>
  local when="$1" start="$2" code="$3" now="$4" slot
  if [ "$code" != 0 ] && [ $((now - start)) -ge "$RETRY" ]; then return 0; fi
  case "$when" in
    every@*) [ $((now - start)) -ge "$(secs "${when#every@}")" ] ;;
    daily@*) slot="$(date -u -d "$(date -u -d "@$now" +%F) ${when#daily@}" +%s)"
             [ "$slot" -le "$now" ] || slot=$((slot - 86400))
             [ "$start" -lt "$slot" ] ;;
    *) echo "хуваарь буруу: $when" >&2; return 1 ;;
  esac
}

put(){ printf '%s\n' "$2" > "$STATE/$1.tmp" && mv "$STATE/$1.tmp" "$STATE/$1"; }

run(){ # run <ажил> <дээд хугацаа> — төлөв: "<эхэлсэн> <дүн> <үргэлжилсэн>"
  local job="$1" limit="$2" start code=0
  start="$(date +%s)"
  put "$job.running" "$start"
  echo "$(date -u +%FT%TZ) $job: эхлэв"
  timeout -k 30 "$limit" ./job.sh "$job" 2>&1 | sed -u "s/^/$job: /" || code="${PIPESTATUS[0]}"
  put "$job" "$start $code $(($(date +%s) - start))"
  rm -f "${STATE:?}/${job:?}.running"
  echo "$(date -u +%FT%TZ) $job: дүн $code"
}

if [ "${1:-}" = due ]; then shift; due "$@"; exit; fi   # тест

mkdir -p "$STATE" "$METRICS"
declare -A WHEN LIMIT PID=()
JOBS=(); : > "$STATE/max-age"
while read -r job when age limit; do
  [[ -z "$job" || "$job" == \#* ]] && continue
  JOBS+=("$job"); WHEN[$job]="$when"; LIMIT[$job]="$(secs "$limit")"
  echo "$job $(secs "$age")" >> "$STATE/max-age"
  due "$when" 0 0 "$(date +%s)" || { echo "$CONF: $job $when буруу" >&2; exit 1; }
done < "$CONF"
[ "${#JOBS[@]}" -gt 0 ] || { echo "$CONF хоосон" >&2; exit 1; }
FULL_MAX_AGE="$(secs "${FULL_MAX_AGE:-8d}")"
printf 'postgres-full %s\nclickhouse-full %s\n' "$FULL_MAX_AGE" "$FULL_MAX_AGE" >> "$STATE/max-age"

# Өмнөх процесс ажлын дундуур тасарсан бол амжилтгүйд тооцно.
for job in "${JOBS[@]}"; do
  if [ -f "$STATE/$job.running" ]; then put "$job" "$(cat "$STATE/$job.running") 137 0"; rm -f "${STATE:?}/${job:?}.running"; fi
done

rclone serve http "$METRICS" --addr ":${METRICS_PORT:-9406}" --config /dev/null --dir-cache-time 1s &
trap 'trap - TERM INT EXIT; kill 0' TERM INT EXIT

while :; do
  ./status.sh || echo "төлөв шинэчлэгдсэнгүй"
  for job in "${JOBS[@]}"; do
    if [ -n "${PID[$job]:-}" ] && kill -0 "${PID[$job]}" 2>/dev/null; then continue; fi
    start=0; code=0
    if [ -s "$STATE/$job" ]; then read -r start code _ < "$STATE/$job"; fi
    if due "${WHEN[$job]}" "$start" "$code" "$(date +%s)"; then run "$job" "${LIMIT[$job]}" & PID[$job]=$!; fi
  done
  sleep "$TICK" & wait $! || true
done
