#!/bin/sh
# Зураг, гарын үсгийн нөөцлөлт (docs/06-backup-dr.md). rclone image дотор ажиллана: files.sh <daily|recent|restore|list>
#
#   daily    өдөр бүр: файлын сан → энэ сарын хуулбар. Эхэд устсаныг хуулбараас ч хасна (хуучин хувилбар нь Object
#            Lock-ийн 35 хоног үлдэнэ — хувийн мэдээлэл түүнээс удаан хадгалагдахгүй). Шинэ сарын хуулбар бүтмэгц
#            өмнөх саруудынхыг мөн адил хасна.
#   recent   15 минут тутам: сүүлийн 2 цагийн шинэ файл → сүүлийн бүтэн хуулбар руу. Юу ч устгахгүй.
#   restore  сүүлийн бүтэн хуулбар → файлын сан. Зөвхөн байхгүйг нөхнө: юу ч устгахгүй, дарж бичихгүй.
#            AT="2026-12-24T03:00:00Z" — тэр мөчийн хувилбараас (нөөц эсвэл файл устгагдсаны дараа).
#   list     сүүлийн бүтэн хуулбарын файлууд (хэмжээ, түлхүүр)
#
# Сар бүр ШИНЭ бүтэн хуулбар: Object Lock файл бичигдсэнээс хойш 35 хоног л хамгаална, нэг удаа хуулсан хуучин зураг
# дараа нь хамгаалалтгүй болно. Тайлан (`reports/`) орохгүй: өгөгдлөөс дахин гаргана, өөрөө хугацаатай.
# Түлхүүр бүр шинэ UUID, файл хэзээ ч өөрчлөгддөггүй тул --size-only хангалттай.
#
# Орчин: FILES_{ENDPOINT,KEY,SECRET,BUCKET}, BACKUP_{ENDPOINT,KEY,SECRET,BUCKET}, FILES_CIPHER_PASS (алдагдвал сэргээхгүй).
set -eu

fail(){ echo "files.sh: $1" >&2; exit 1; }
: "${FILES_ENDPOINT:?}" "${FILES_KEY:?}" "${FILES_SECRET:?}" "${BACKUP_ENDPOINT:?}" "${BACKUP_KEY:?}" "${BACKUP_SECRET:?}" "${FILES_CIPHER_PASS:?}"
FILES="files:${FILES_BUCKET:-nomada-files}/t"
ROOT="backup:${BACKUP_BUCKET:-nomada-backup}/files"
MONTH="${MONTH:-$(date -u +%Y-%m)}"

export RCLONE_CONFIG=/dev/null
export RCLONE_CONFIG_FILES_TYPE=s3 RCLONE_CONFIG_FILES_PROVIDER=Other RCLONE_CONFIG_FILES_ENDPOINT="$FILES_ENDPOINT" \
  RCLONE_CONFIG_FILES_ACCESS_KEY_ID="$FILES_KEY" RCLONE_CONFIG_FILES_SECRET_ACCESS_KEY="$FILES_SECRET" RCLONE_CONFIG_FILES_NO_CHECK_BUCKET=true
export RCLONE_CONFIG_BACKUP_TYPE=s3 RCLONE_CONFIG_BACKUP_PROVIDER=Other RCLONE_CONFIG_BACKUP_ENDPOINT="$BACKUP_ENDPOINT" \
  RCLONE_CONFIG_BACKUP_ACCESS_KEY_ID="$BACKUP_KEY" RCLONE_CONFIG_BACKUP_SECRET_ACCESS_KEY="$BACKUP_SECRET" RCLONE_CONFIG_BACKUP_NO_CHECK_BUCKET=true
[ -z "${AT:-}" ] || export RCLONE_CONFIG_BACKUP_VERSION_AT="$AT"
RCLONE_CONFIG_VAULT_PASSWORD="$(printf %s "$FILES_CIPHER_PASS" | rclone obscure -)"
export RCLONE_CONFIG_VAULT_TYPE=crypt RCLONE_CONFIG_VAULT_PASSWORD

copy(){ rclone --use-server-modtime --size-only --transfers 8 --checkers 16 --retries 3 --contimeout 10s --timeout 60s --stats-one-line --stats 5m "$@"; }
vault(){ export RCLONE_CONFIG_VAULT_REMOTE="$ROOT/$1"; }
latest(){ # бүтнээр дууссан сүүлийн сар: дутуу хуулбараас хэзээ ч сэргээхгүй
  m="$(rclone lsf "$ROOT/complete/" | sort | tail -n 1)"
  [ -n "$m" ] || fail "бүтэн хуулбар олдсонгүй"
  echo "$m"
}

keys(){ # файлын жагсаалт; хавтас хараахан байхгүй (rclone 3) бол хоосон, өөр алдаа бол зогсоно
  rc=0; rclone lsf -R --files-only "$1" 2>/tmp/keys.err || rc=$?
  [ "$rc" -eq 0 ] || [ "$rc" -eq 3 ] || { cat /tmp/keys.err >&2; return 1; }
}
readable(){ # crypt нь тайлагдахгүй нэрийг чимээгүй алгасдаг: буруу түлхүүрээр «0 файл, амжилттай» болохоос хамгаална
  keys "$ROOT/$1" > /tmp/raw || fail "нөөцийг уншиж чадсангүй"; keys vault: > /tmp/plain || fail "нөөцийг уншиж чадсангүй"
  raw="$(wc -l < /tmp/raw)"; plain="$(wc -l < /tmp/plain)"
  [ "$raw" -eq "$plain" ] || fail "шифрийн түлхүүр буруу: $raw файлаас $plain нь тайлагдав"
}
gone(){ # хуулбарт байгаа (/tmp/plain) боловч эхийн жагсаалтад (/tmp/src) алга файлууд → /tmp/gone; хэт олон бол зогсоно
  sort /tmp/plain > /tmp/plain.s; comm -13 /tmp/src /tmp/plain.s > /tmp/gone
  n="$(wc -l < /tmp/gone)"
  [ "$n" -le "$MAX_DELETE" ] || fail "хэт олон устгал: $n файл эхэд алга (MAX_DELETE=$MAX_DELETE)"
}
drop_older(){ # зөвхөн YYYY-MM нэртэй, энэ сараас өмнөх хуулбар
  rclone lsf --dirs-only "$ROOT/" | sed 's#/$##' | grep -E '^[0-9]{4}-[0-9]{2}$' | while read -r old; do
    if [ "$(printf '%s\n%s\n' "$old" "$MONTH" | sort | head -n 1)" = "$old" ] && [ "$old" != "$MONTH" ]; then
      rclone deletefile "$ROOT/complete/$old" || true
      rclone delete "$ROOT/$old"
    fi
  done
}

case "${1:-}" in
  daily)
    # Файлын сан гэнэт хоосорсон бол устгалыг хуулбарт давтахгүй: зогсоож, хүн шийднэ. Эхийг НЭГ удаа жагсааж, зөвхөн тэр
    # жагсаалтаар шалгасан файлыг хасна: `sync` бол шалгалтаас хойш хоосорсон санг дагаад хуулбарыг хоослоно.
    MAX_DELETE="${MAX_DELETE:-1000}"
    rclone lsf -R --files-only "$FILES" > /tmp/src.raw || fail "файлын санг уншиж чадсангүй"
    sort /tmp/src.raw > /tmp/src
    # Эхлээд сүүлийн БҮТЭН хуулбартай: сарын 1-нд энэ сарынх хоосон, түүнтэй харьцуулбал хоосон санг «бүтэн» гэж тэмдэглэнэ.
    keys "$ROOT/complete" > /tmp/marks || fail "нөөцийг уншиж чадсангүй"
    if [ -s /tmp/marks ]; then m="$(latest)"; vault "$m"; readable "$m"; gone; fi
    vault "$MONTH"; readable "$MONTH"; gone
    copy copy "$FILES" vault:
    if [ -s /tmp/gone ]; then rclone delete --files-from-raw /tmp/gone vault:; fi
    # Хуулах зуур эх хоосорсон бол дутуу хуулбарыг «бүтэн» гэж тэмдэглэхгүй.
    keys vault: > /tmp/plain || fail "нөөцийг уншиж чадсангүй"; sort /tmp/plain > /tmp/plain.s
    n="$(comm -23 /tmp/src /tmp/plain.s | wc -l)"
    [ "$n" -le "$MAX_DELETE" ] || fail "хуулбар дутуу: хуулах зуур $n файл эхээс алга болов"
    date -u +%Y-%m-%dT%H:%M:%SZ | rclone rcat "$ROOT/complete/$MONTH"
    drop_older
    ;;
  recent) m="$(latest)"; vault "$m"; copy --max-age 2h copy "$FILES" vault:; date -u +%Y-%m-%dT%H:%M:%SZ | rclone rcat "$ROOT/recent" ;;
  restore) m="$(latest)"; vault "$m"; readable "$m"; [ "$plain" -gt 0 ] || fail "хуулбар хоосон"; echo "хуулбар: $m${AT:+ ($AT)}, $plain файл"; copy --ignore-existing copy vault: "$FILES" ;;
  list) m="$(latest)"; vault "$m"; readable "$m"; rclone lsf -R --files-only --format sp --separator ' ' vault: ;;
  *) fail "хэрэглээ: files.sh <daily|recent|restore|list>" ;;
esac
