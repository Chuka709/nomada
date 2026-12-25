#!/usr/bin/env bash
# Нэг нөөцлөлт: job.sh <postgres|clickhouse|files|files-recent|archive>. Гараар ч ажиллуулж болно (runbook: backup-alerts.md).
# Full эсвэл нэмэлт эсэхийг сүүлийн full-ийн наснаас шийднэ: алдсан full дараагийн өдөр өөрөө нөхөгдөнө.
set -euo pipefail
cd "$(dirname "$0")"
export FULL_EVERY="${FULL_EVERY:-561600}"   # 6.5 хоног: өдөр бүрийн хуваарьт долоо хоног бүр full

postgres(){
  local info last type=diff
  info="$(pgbackrest --stanza=nomada --output=json info)"
  last="$(jq '[.[0].backup[]? | select(.type == "full" and (.error | not)) | .timestamp.stop] | max // 0' <<<"$info")"
  [ $(($(date +%s) - last)) -lt "$FULL_EVERY" ] || type=full
  echo "төрөл: $type"
  pgbackrest --stanza=nomada --type="$type" backup
  # Хуудасны checksum зөрсөн ч pgBackRest амжилттай гэж дуусдаг: сан эвдэрсэн гэсэн үг.
  pgbackrest --stanza=nomada --output=json info | jq -e '.[0].backup[-1].error | not' >/dev/null \
    || { echo "сангийн хуудас эвдэрсэн: сүүлийн нөөцөд checksum-ийн алдаа"; return 1; }
}

case "${1:-}" in
  postgres) postgres ;;
  clickhouse) ./clickhouse.sh backup ;;
  files) ./files.sh daily ;;
  files-recent) ./files.sh recent ;;
  archive) ./archive.sh run ;;
  *) echo "хэрэглээ: job.sh <postgres|clickhouse|files|files-recent|archive>" >&2; exit 2 ;;
esac
