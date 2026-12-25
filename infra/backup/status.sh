#!/usr/bin/env bash
# Нөөцийн бодит төлөв → Prometheus метрик (infra/monitoring/backup.rules.yaml).
# «Ажил амжилттай дууссан» гэдэгт биш, нөөцийн САНД юу байгаад тулгуурлана: устгасан, дутуу нөөц энд шууд харагдана.
set -euo pipefail
cd "$(dirname "$0")"
export STORE_TIMEOUT=30
. ./backup-store.sh
OUT="$METRICS/.metrics.tmp"; : > "$OUT"

m(){ echo "nomada_backup_$1 $2" >> "$OUT"; }
ok(){ m "readable{system=\"$1\"}" 1; }
bad(){ m "readable{system=\"$1\"}" 0; echo "$1: төлөв уншигдсангүй"; }
success(){ m "last_success_timestamp_seconds{backup=\"$1\"}" "$2"; }   # 0 = нэг ч нөөц алга

while read -r name age; do m "max_age_seconds{backup=\"$name\"}" "$age"; done < "$STATE/max-age"
for job in postgres clickhouse files files-recent archive; do
  [ -s "$STATE/$job" ] || continue
  read -r start code took < "$STATE/$job"
  m "task_last_start_timestamp_seconds{task=\"$job\"}" "$start"
  m "task_last_exit_code{task=\"$job\"}" "$code"
  m "task_duration_seconds{task=\"$job\"}" "$took"
done

if j="$(timeout 40 pgbackrest --stanza=nomada --output=json info)" && [ "$(jq '.[0].status.code // 99' <<<"$j")" -le 2 ]; then   # 2: нөөц алга
  ok postgres
  success postgres "$(jq '[.[0].backup[]? | select(.error | not) | .timestamp.stop] | max // 0' <<<"$j")"
  success postgres-full "$(jq '[.[0].backup[]? | select(.type == "full" and (.error | not)) | .timestamp.stop] | max // 0' <<<"$j")"
else bad postgres; fi

# WAL: хамгийн удаан хүлээсэн файл. Чөлөөтэй үед 0; өсвөл архив зогссон — PITR тасарч, диск дүүрнэ.
if w="$(PGCONNECT_TIMEOUT=5 timeout 20 psql -X -At -c "SELECT coalesce(round(extract(epoch FROM now() - min(modification))), 0)
    FROM pg_ls_archive_statusdir() WHERE name LIKE '%.ready'")" && [ -n "$w" ]; then
  ok wal; m wal_oldest_unarchived_seconds "$w"
else bad wal; fi

# Нэвтрэлтийн сан энэ серверт байх ёстой: Keycloak өөр сан руу заавал нөөцлөлт хэвийн мэт үргэлжилнэ.
if r="$(PGCONNECT_TIMEOUT=5 timeout 20 psql -d keycloak -X -At -c "SELECT count(*) FROM realm WHERE name <> 'master'")" && [ "${r:-0}" -gt 0 ]; then
  ok keycloak
else bad keycloak; fi

if c="$(./clickhouse.sh list)"; then
  ok clickhouse
  full="$(grep '/full$' <<<"$c" | tail -1 | cut -d/ -f1 || true)"
  if [ -n "$full" ]; then
    success clickhouse "$(stamp "$(sed -E 's#/full$##; s#.*/incr-##' <<<"$c" | sort | tail -1)")"
    success clickhouse-full "$(stamp "$full")"
  else success clickhouse 0; success clickhouse-full 0; fi
else bad clickhouse; fi

marker(){ local t; t="$(store cat "$STORE/files/$1")" && date -u -d "$t" +%s; }   # файл дахь цаг
if top="$(store lsf "$STORE/")"; then
  names=""; if grep -qx 'files/' <<<"$top"; then names="$(store lsf "$STORE/files/")" || names="?"; fi
  daily=0; recent=0
  if grep -qx 'complete/' <<<"$names"; then daily="$(marker "complete/$(store lsf "$STORE/files/complete/" | sort | tail -1)")" || names="?"; fi
  if grep -qx 'recent' <<<"$names"; then recent="$(marker recent)" || names="?"; fi
  if [ "$names" = "?" ]; then bad files; else ok files; success files "$daily"; success files-recent "$recent"; fi
else bad files; fi

# Урт архив: санхүү, бизнесийн өгөгдөл хоёрын хуучин нь. Сарын эхнээс тоолно.
oldest=
l="$(./archive.sh list)" || l=error
for k in finance monthly; do
  [ "$l" != error ] || break
  last="$(sed -n "s/^$k //p" <<<"$l" | tail -1)"
  at=0; [ -z "$last" ] || at="$(date -u -d "$last-01" +%s)"
  if [ -z "$oldest" ] || [ "$at" -lt "$oldest" ]; then oldest="$at"; fi
done
if [ -n "$oldest" ]; then ok archive; success archive "$oldest"; else bad archive; fi

# Object Lock: 15 минут тутам бичдэг сүүлийн файл БОДИТООР хэдэн хоног түгжигдсэн бэ. Түгжээг унтраавал нөөц хэвийн
# үргэлжилдэг тул өөр юу ч анзаарахгүй. Тохиргоог биш файлыг уншина: нөөцлөгчид тохиргоо унших эрх хэрэггүй.
if [ "${recent:-0}" -gt 0 ]; then
  if h="$(object_head files/recent)" && till="$(lock_until files/recent)"; then
    days=0
    if [ "$till" -gt 0 ]; then days=$(((till - $(date -u -d "$(sed -nE 's/^last-modified: (.*)/\1/Ip' <<<"$h")" +%s) + 3600) / 86400)); fi
    ok lock; m lock_days "$days"; m lock_required_days "${LOCK_DAYS:-35}"
  else bad lock; fi
fi

m status_timestamp_seconds "$(date +%s)"
mv "$OUT" "$METRICS/metrics"
