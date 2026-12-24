#!/usr/bin/env bash
# ClickHouse-ийн нөөцлөлт (docs/06): clickhouse.sh <backup|list|recover <цаг>>
#
# Багц = нэг full + түүнд суурилсан нэмэлтүүд, нэг хавтаст: clickhouse/<full-ийн цаг>/{full,incr-<цаг>}. Багцыг БҮТНЭЭР нь л
# хасдаг тул нэмэлт хэзээ ч сууриа алдахгүй. `.backup` нь ClickHouse-ийн хамгийн сүүлд бичдэг файл: түүнгүй нь дутуу нөөц.
# ClickHouse өөрөө шифрлэж бичнэ: `backup_encrypted` диск (clickhouse-disk.xml), сангийн хаяг, түлхүүр нь серверийн тохиргоонд.
# recover: сангаас устгагдсан нөөцийг Object Lock-той хуучин хувилбараас буцааж тавина («2026-12-24T03:00:00Z» мөчийнхөөр).
# Орчин: CH_{URL,USER,PASSWORD,DB}, BACKUP_{ENDPOINT,KEY,SECRET,BUCKET} (жагсаах, хуучныг хасах).
set -euo pipefail
. "$(dirname "$0")/backup-store.sh"
KEEP="${CH_KEEP:-5}"

ch(){ # SQL stdin-ээс; нууц үг процессын жагсаалтад харагдахгүй
  curl -sS --fail-with-body --connect-timeout 10 --max-time 120 --data-binary @- \
    -K <(printf 'header = "X-ClickHouse-User: %s"\nheader = "X-ClickHouse-Key: %s"\n' "$CH_USER" "$CH_PASSWORD") "$CH_URL/?max_execution_time=0"   # хэрэглэгчийн хязгаар ASYNC нөөцөд ч үйлчилдэг
}
sets(){ # бүтэн дууссан нөөцүүд, хуучнаас нь; сан уншигдахгүй бол алдаа («нөөц алга» гэж андуурахгүй)
  local top all
  top="$(store lsf "$STORE/")" || return 1
  grep -qx 'clickhouse/' <<<"$top" || return 0
  all="$(store lsf -R --files-only --max-depth 3 --include '/*/*/.backup' "$STORE/clickhouse")" || return 1
  sed 's#/\.backup$##' <<<"$all" | grep -E '^[0-9]{8}T[0-9]{6}Z/(full|incr-[0-9]{8}T[0-9]{6}Z)$' | sort || true
}
disk(){ echo "Disk('backup_encrypted', '$1')"; }

backup(){
  local all chain now set base="" id row status oldest
  all="$(sets)"; now="$(date -u +%Y%m%dT%H%M%SZ)"
  chain="$(grep '/full$' <<<"$all" | tail -1 | cut -d/ -f1 || true)"
  if [ -n "$chain" ] && [ $(($(date +%s) - $(stamp "$chain"))) -lt "${FULL_EVERY:-561600}" ]; then
    set="$chain/incr-$now"; base="base_backup = $(disk "$chain/full"), "
  else set="$now/full"; fi
  echo "нөөц: $set"
  id="nomada-$now-$$"
  echo "BACKUP DATABASE ${CH_DB:-gps} TO $(disk "$set") SETTINGS ${base}id = '$id' ASYNC" | ch >/dev/null
  while :; do
    row="$(echo "SELECT status, error FROM system.backups WHERE id = '$id' FORMAT TSV" | ch)"; status="${row%%$'\t'*}"
    case "$status" in
      BACKUP_CREATED) break ;;
      CREATING_BACKUP) sleep "${CH_POLL:-5}" ;;
      *) echo "амжилтгүй: ${status:-ClickHouse дахин асав} $(head -c 500 <<<"${row#*$'\t'}")"; return 1 ;;
    esac
  done
  all="$(sets)"; grep -qxF "$set" <<<"$all" || { echo "санд $set алга"; return 1; }
  # Тохиргооны алдаагаар шифргүй бичигдвэл шууд мэдэгдэнэ: байршлын түүх ил үлдэх ёсгүй.
  [ "$(store cat --count 3 "$STORE/clickhouse/$set/.backup")" = ENC ] || { echo "нөөц шифрлэгдээгүй: $set"; return 1; }
  # Хуучин багц: шинэ бүтэн багц KEEP ширхэг байгаа үед л хасна.
  [ "$(grep -c '/full$' <<<"$all")" -gt "$KEEP" ] || return 0
  oldest="$(grep '/full$' <<<"$all" | cut -d/ -f1 | tail -n "$KEEP" | head -1)"
  store lsf --dirs-only "$STORE/clickhouse/" | sed 's#/$##' | grep -E '^[0-9]{8}T[0-9]{6}Z$' | while read -r old; do
    if [[ "$old" < "$oldest" ]]; then echo "хасав: $old"; store delete "$STORE/clickhouse/$old"; fi
  done
}

recover(){
  [[ "${1:-}" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:]{8}Z$ ]] || { echo "цаг буруу: '${1:-}'" >&2; return 2; }
  # `old:` — тэр мөчийн хувилбар, зөвхөн уншина. Байгаа файлыг дарахгүй, юу ч устгахгүй.
  STORE_TIMEOUT="${RECOVER_TIMEOUT:-86400}" RCLONE_CONFIG_OLD_TYPE=s3 RCLONE_CONFIG_OLD_PROVIDER=Other RCLONE_CONFIG_OLD_ENDPOINT="$BACKUP_ENDPOINT" \
    RCLONE_CONFIG_OLD_ACCESS_KEY_ID="$BACKUP_KEY" RCLONE_CONFIG_OLD_SECRET_ACCESS_KEY="$BACKUP_SECRET" RCLONE_CONFIG_OLD_VERSION_AT="$1" \
    store copy --ignore-existing --transfers 8 "old:${STORE#backup:}/clickhouse" "$STORE/clickhouse"
  sets
}

case "${1:-}" in
  backup) backup ;;
  list) sets ;;
  recover) recover "${2:-}" ;;
  *) echo "хэрэглээ: clickhouse.sh <backup|list|recover <цаг>>" >&2; exit 2 ;;
esac
