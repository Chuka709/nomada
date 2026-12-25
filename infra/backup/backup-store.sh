# shellcheck shell=bash
# Нөөцийн сангийн rclone тохиргоо (clickhouse.sh, archive.sh, status.sh).
: "${BACKUP_ENDPOINT:?}" "${BACKUP_KEY:?}" "${BACKUP_SECRET:?}"
export STORE="backup:${BACKUP_BUCKET:-nomada-backup}"
store(){
  RCLONE_CONFIG=/dev/null RCLONE_CONFIG_BACKUP_TYPE=s3 RCLONE_CONFIG_BACKUP_PROVIDER=Other RCLONE_CONFIG_BACKUP_ENDPOINT="$BACKUP_ENDPOINT" \
    RCLONE_CONFIG_BACKUP_ACCESS_KEY_ID="$BACKUP_KEY" RCLONE_CONFIG_BACKUP_SECRET_ACCESS_KEY="$BACKUP_SECRET" RCLONE_CONFIG_BACKUP_NO_CHECK_BUCKET=true \
    timeout "${STORE_TIMEOUT:-600}" rclone --contimeout 5s --timeout 30s --retries 2 --low-level-retries 2 "$@"
}
lock_until(){ # <түлхүүр> → COMPLIANCE түгжээ дуусах epoch, түгжээгүй бол 0. Файлыг уншина: тохиргоо унших эрх хэрэггүй.
  local h till; h="$(object_head "$1")" || return 1
  till="$(sed -nE 's/^x-amz-object-lock-retain-until-date: (.*)/\1/Ip' <<<"$h")"
  if grep -qix 'x-amz-object-lock-mode: COMPLIANCE' <<<"$h" && [ -n "$till" ]; then date -u -d "$till" +%s; else echo 0; fi
}
object_head(){
  curl -sS --fail --head --connect-timeout 5 --max-time 20 --aws-sigv4 "aws:amz:${BACKUP_REGION:-us-east-1}:s3" \
    -K <(printf 'user = "%s:%s"\n' "$BACKUP_KEY" "$BACKUP_SECRET") "$BACKUP_ENDPOINT/${BACKUP_BUCKET:-nomada-backup}/$1" | tr -d '\r'
}
stamp(){ date -u -d "$(sed -E 's/^(....)(..)(..)T(..)(..)(..)Z$/\1-\2-\3 \4:\5:\6/' <<<"$1")" +%s; }   # 20261224T193500Z → epoch
