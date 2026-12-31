#!/usr/bin/env bash
# Урт хугацааны архив (ADR-0026): archive.sh <run|list|check|get <monthly|finance> <YYYY-MM>>
#
#   finance  нэхэмжлэл, төлбөр, үнэ: 10 жил, Object Lock-той (хэн ч устгаж чадахгүй). Энгийн SQL бичвэр: 10 жилийн дараа
#            PostgreSQL-гүйгээр ч уншигдана. Сар бүрийнх нь бүх жилийн баримттай.
#   monthly  бусад бизнесийн өгөгдөл: 12 сар. Нууц үг, нэвтрэлтийн түүх, үйлдлийн бүртгэл, чатын ӨГӨГДӨЛ орохгүй.
#   check    хүснэгтийн жагсаалтыг шалгах SQL (db-check.sh, мөн run бүрийн эхэнд)
#   get      тайлсан файлыг stdout руу (infra/runbooks/archive-restore.md)
#
# `run` өдөр бүр ажиллана, энэ сарынх аль хэдийн байвал юу ч хийхгүй: унасан сар өөрөө нөхөгдөнө.
# Орчин: PG* (superuser), BACKUP_{ENDPOINT,KEY,SECRET,BUCKET}, ARCHIVE_CIPHER_PASS (алдагдвал 10 жилийн баримт сэргэхгүй).
set -euo pipefail
cd "$(dirname "$0")"
# Зөвхөн эдгээрийн мөр орохгүй (хүснэгт нь хоосон үүснэ). Шинэ хүснэгт анхнаасаа архивт ОРНО: богино хугацаанд хадгална
# гэж амласан, эсвэл нэвтрэх эрх өгдөг өгөгдөлтэй хүснэгт нэмбэл энд бичнэ.
PRIVATE=(
  public.login_events app.installer_login_events app.login_event_cursor   # нэвтрэлтийн түүх, IP: 90 хоног гэж амласан
  public.user_sessions public.user_devices public.user_login_mails
  public.data_exports public.data_export_files public.data_export_links   # 7 хоногийн багц, татах холбоосын hash
  public.audit_log platform.audit_log public.chat_messages public.chat_threads
  public.driver_app_invites public.installation_invites public.api_keys public.api_key_groups public.api_key_usage public.api_key_reads public.webhooks
  public.user_notification_settings public.user_push_devices public.driver_push_devices public.driver_pushes
  public.device_commands                                                  # командад төхөөрөмжийн нууц үг байж болно
  public.alert_deliveries public.outbox
  public.support_tickets public.support_messages public.support_mails     # чөлөөт бичвэр, хувийн мэдээлэлтэй байж болно
  public.share_links                                                      # байршил хуваалцах холбоосын hash
  public.support_views                                                    # холбоос, session-ий hash
  platform.tenant_closing_mails                                           # илгээх хүртлээ л хаягтай
)
FINANCE=(
  app.billing_seller app.price_list app.invoice_counters platform.staff public.tenants public.tenant_billing_details
  public.tenant_prices public.tenant_modules public.billing_unit_months public.billing_module_months
  public.invoices public.invoice_lines public.invoice_charges public.invoice_payments
)

check_sql(){ # жагсаалт сантай таарч байна уу. pg_dump олдоогүй нэрийг чимээгүй алгасдаг тул нэр солигдвол нууц нь архивт орчихно
  local names; names="$(printf "'%s'," "${PRIVATE[@]}")"
  cat <<SQL
DO \$\$
DECLARE bad text;
BEGIN
  SELECT string_agg(t, ', ') INTO bad FROM unnest(ARRAY[$names$(printf "'%s'," "${FINANCE[@]}" | sed 's/,$//')]) t WHERE to_regclass(t) IS NULL;
  IF bad IS NOT NULL THEN RAISE EXCEPTION 'archive.sh: хүснэгт алга: %', bad; END IF;
  SELECT string_agg(format('%I.%I.%I', n.nspname, c.relname, a.attname), ', ') INTO bad
    FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE c.relkind IN ('r', 'p') AND NOT c.relispartition AND n.nspname IN ('app', 'platform', 'public') AND a.attnum > 0 AND NOT a.attisdropped
     AND a.attname ~ '(hash|secret|token|password|encrypted|pin)\$|^(ip|.*_ip|.*_ips|user_agent)\$'
     AND NOT format('%I.%I', n.nspname, c.relname) = ANY (ARRAY[${names%,}]);
  IF bad IS NOT NULL THEN RAISE EXCEPTION 'archive.sh: нууц байж болох багана 12 сарын архивт орно, PRIVATE-д нэмнэ: %', bad; END IF;
END \$\$;
SQL
}
if [ "${1:-}" = check ]; then check_sql; exit; fi   # scripts/dev/db-check.sh; сангийн түлхүүргүй

export STORE_TIMEOUT="${STORE_TIMEOUT:-5400}"
. ./backup-store.sh
MONTH="${MONTH:-$(date -u +%Y-%m)}"
YEARS="${FINANCE_YEARS:-10}"
RCLONE_CONFIG_VAULT_PASSWORD="$(printf %s "${ARCHIVE_CIPHER_PASS:?}" | rclone obscure -)"
export RCLONE_CONFIG_VAULT_TYPE=crypt RCLONE_CONFIG_VAULT_REMOTE="$STORE/archive" RCLONE_CONFIG_VAULT_PASSWORD \
  RCLONE_CONFIG_VAULT_FILENAME_ENCRYPTION=off RCLONE_CONFIG_VAULT_DIRECTORY_NAME_ENCRYPTION=false

file(){ case "$1" in monthly) echo "monthly/$2.dump" ;; finance) echo "finance/$2.sql.gz" ;; *) return 2 ;; esac; }
months(){ # <monthly|finance>: байгаа сарууд, хуучнаас нь. Хавтас үүсээгүй бол хоосон, сан уншигдахгүй бол алдаа.
  local out rc=0
  out="$(store lsf --files-only "$STORE/archive/$1/" 2>/dev/null)" || rc=$?
  [ "$rc" = 0 ] || [ "$rc" = 3 ] || { echo "архивыг уншиж чадсангүй" >&2; return 1; }
  sed -nE 's/^([0-9]{4}-[0-9]{2})\..*\.bin$/\1/p' <<<"$out" | sort
}

dump_monthly(){
  local t args=()
  for t in "${PRIVATE[@]}"; do args+=(--exclude-table-data-and-children="$t"); done
  pg_dump -Fc --compress=zstd "${args[@]}" -f "$1"
}
dump_finance(){ # зөвхөн хүснэгт, мөр: бусад хүснэгт рүү заасан FK, trigger-гүй тул хоосон санд шууд ачаалагдана
  local t args=()
  for t in "${FINANCE[@]}"; do args+=(-t "$t"); done
  # `-t` нь баганын enum, domain төрлийг авдаггүй: тусад нь бичнэ.
  { echo 'CREATE SCHEMA IF NOT EXISTS app; CREATE SCHEMA IF NOT EXISTS platform;'
    psql -X -q -At -v ON_ERROR_STOP=1 -v tables="$(IFS=,; echo "${FINANCE[*]}")" <<'SQL'
WITH used AS (
  SELECT DISTINCT t.oid, n.nspname, t.typname, t.typtype, t.typbasetype, t.typtypmod
    FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
   WHERE t.typtype IN ('d', 'e') AND n.nspname <> 'pg_catalog' AND EXISTS (SELECT FROM pg_attribute a WHERE a.atttypid IN (t.oid, t.typarray)
     AND NOT a.attisdropped AND a.attrelid = ANY (SELECT x::regclass FROM unnest(string_to_array(:'tables', ',')) x)))
SELECT CASE typtype
         WHEN 'e' THEN format('CREATE TYPE %I.%I AS ENUM (%s);', nspname, typname,
           (SELECT string_agg(quote_literal(enumlabel), ', ' ORDER BY enumsortorder) FROM pg_enum WHERE enumtypid = used.oid))
         ELSE format('CREATE DOMAIN %I.%I AS %s %s;', nspname, typname, format_type(typbasetype, typtypmod),
           (SELECT string_agg(pg_get_constraintdef(c.oid), ' ') FROM pg_constraint c WHERE c.contypid = used.oid)) END
  FROM used ORDER BY typname;
SQL
    pg_dump --strict-names --no-owner --no-privileges --section=pre-data --section=data "${args[@]}"; } | gzip -9 > "$1"
}

upload(){ # <төрөл> <файл>
  local to; to="$(file "$1" "$MONTH")"
  store copyto "$2" "vault:$to"
  # Буцааж уншиж, тайлж тулгана: шифр, сангийн алдааг сарын дараа биш одоо мэднэ.
  [ "$(store cat "vault:$to" | sha256sum)" = "$(sha256sum < "$2")" ] \
    || { store deletefile "vault:$to"; echo "$1: санд бичсэн файл зөрлөө"; return 1; }
  echo "$1: $MONTH, $(stat -c %s "$2") байт"
}

run(){
  local have till
  check_sql | psql -X -q -v ON_ERROR_STOP=1
  dir="${ARCHIVE_TMP:-${STATE:-/state}}"
  exec 9>"$dir/archive.lock"; flock -w 60 9 || { echo "өөр архивлалт явж байна"; return 1; }
  rm -rf "${dir:?}"/archive-tmp.*   # тасарсан ажиллалтын шифргүй үлдэгдэл
  tmp="$(mktemp -d "$dir/archive-tmp.XXXXXX")"; trap 'rm -rf "${tmp:?}"' EXIT

  have="$(months finance)"
  if ! grep -qx "$MONTH" <<<"$have"; then
    dump_finance "$tmp/f"
    till="$(date -u -d "+$YEARS years" +%Y-%m-%dT%H:%M:%SZ)"
    RCLONE_S3_OBJECT_LOCK_SUPPORTED=true RCLONE_S3_OBJECT_LOCK_MODE=COMPLIANCE RCLONE_S3_OBJECT_LOCK_RETAIN_UNTIL_DATE="$till" upload finance "$tmp/f"
  fi
  # Хадгалсан эсэхээр биш, түгжигдсэн эсэхээр: түгжээгүй 10 жилийн архив нь архив биш.
  till="$(lock_until "archive/$(file finance "$MONTH").bin")"
  [ "$till" -ge "$(date -u -d "$MONTH-01 +$YEARS years" +%s)" ] || { echo "finance: $MONTH түгжигдээгүй"; return 1; }

  have="$(months monthly)"
  if ! grep -qx "$MONTH" <<<"$have"; then dump_monthly "$tmp/m"; upload monthly "$tmp/m"; fi

  expire monthly 12; expire finance $((YEARS * 12))
}
expire(){ # <төрөл> <сар>
  local cutoff m have; cutoff="$(date -u -d "$MONTH-01 -$2 months" +%Y-%m)"; have="$(months "$1")"
  for m in $have; do
    [[ "$m" > "$cutoff" ]] || { store deletefile "vault:$(file "$1" "$m")"; echo "$1: $m хугацаа дууссан, хасав"; }
  done
}

case "${1:-}" in
  run) run ;;
  list) for k in finance monthly; do months "$k" | sed "s/^/$k /"; done ;;
  get) [[ "${3:-}" =~ ^[0-9]{4}-[0-9]{2}$ ]] || { echo "сар буруу: '${3:-}'" >&2; exit 2; }; store cat "vault:$(file "${2:-}" "$3")" ;;
  *) echo "хэрэглээ: archive.sh <run|list|check|get <monthly|finance> <YYYY-MM>>" >&2; exit 2 ;;
esac
