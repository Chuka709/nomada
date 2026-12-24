# shellcheck shell=bash
# Нөөцийн сангийн rclone тохиргоо (clickhouse.sh, status.sh).
: "${BACKUP_ENDPOINT:?}" "${BACKUP_KEY:?}" "${BACKUP_SECRET:?}"
export STORE="backup:${BACKUP_BUCKET:-nomada-backup}"
store(){
  RCLONE_CONFIG=/dev/null RCLONE_CONFIG_BACKUP_TYPE=s3 RCLONE_CONFIG_BACKUP_PROVIDER=Other RCLONE_CONFIG_BACKUP_ENDPOINT="$BACKUP_ENDPOINT" \
    RCLONE_CONFIG_BACKUP_ACCESS_KEY_ID="$BACKUP_KEY" RCLONE_CONFIG_BACKUP_SECRET_ACCESS_KEY="$BACKUP_SECRET" RCLONE_CONFIG_BACKUP_NO_CHECK_BUCKET=true \
    timeout "${STORE_TIMEOUT:-600}" rclone --contimeout 5s --timeout 30s --retries 2 --low-level-retries 2 "$@"
}
stamp(){ date -u -d "$(sed -E 's/^(....)(..)(..)T(..)(..)(..)Z$/\1-\2-\3 \4:\5:\6/' <<<"$1")" +%s; }   # 20261224T193500Z → epoch
