#!/usr/bin/env bash
# Нөөцлөлт ба сэргээлтийн туршилт (docs/06-backup-dr.md, infra/runbooks/). `make dr-drill`
#
# Local PostgreSQL, ClickHouse-ийг ЗӨВХӨН УНШИЖ тусдаа `nomada-drill` орчинд хуулаад, тэнд жинхэнэ осол үүсгэж
# сэргээнэ. Сэргээсэн сан бүрийг эх сантай нь хүснэгт бүрээр (мөрийн тоо, агуулгын hash) тулгана.
#   1. Алдаатай устгал     → PITR: устгахын өмнөх секунд рүү
#   2. Үндсэн сервер алдагдах → сүүлийн архивлагдсан WAL хүртэл; алдсан хугацааг хэмжинэ
#   3. Нөөцийг хорлонтойгоор устгах → Object Lock-той хуучин хувилбараас
#   4. ClickHouse: бүтэн, нэмэлт нөөц → сар (partition), бүх сан
#
# Хэрэглээ: ./scripts/dr/drill.sh [all|postgres|clickhouse]
# KEEP=1 — дууссаны дараа орчныг үлдээнэ (дараагийн ажиллалт эхлээд цэвэрлэнэ).
set -euo pipefail
. "$(dirname "$0")/../dev/lib.sh"

DRILL="$ROOT/infra/drill/compose.yaml"
WORK="$(mktemp -d)"; export DRILL_TLS="$WORK/tls"
BUCKET=nomada-backup
PART="${1:-all}"; [[ "$PART" =~ ^(all|postgres|clickhouse)$ ]] || die "Хэрэглээ: $0 [all|postgres|clickhouse]"
ARCHIVE_TIMEOUT=10   # production: 60 сек. Туршилтыг хурдан байлгах гэж багасгасан; №2-ын алдагдал үүнээс хамаарна.
RESULTS=()

drill(){ docker compose -f "$DRILL" --progress quiet "$@"; }
pg(){ drill exec -T "$@"; }                                   # pg <pg|pg-restore> <команд…>
sql(){ local s="$1"; shift; pg "$s" psql -X -q -At -v ON_ERROR_STOP=1 "$@"; }
backrest(){ local s="$1"; shift; pg "$s" pgbackrest --stanza=nomada "$@"; }
aws(){ local who="$1"; shift; drill exec -T -e "AWS_ACCESS_KEY_ID=drill-$who" -e "AWS_SECRET_ACCESS_KEY=drill_${who}_local" aws aws "$@"; }
ch(){ drill exec -T clickhouse clickhouse-client --user gps --password gps_drill "$@"; }
src_ch(){ compose exec -T clickhouse clickhouse-client --user "${CH_USER:-gps}" --password "${CH_PASSWORD:-gps_local}"; }

now_ms(){ date +%s%3N; }
since(){ awk -v a="$1" -v b="$(now_ms)" 'BEGIN{printf "%.1f", (b-a)/1000}'; }
result(){ RESULTS+=("| $1 | $2 | $3 | $4 |"); ok "$1: $2 (сэргээсэн: $3 с; алдсан: $4)"; }

cleanup(){
  local code=$?
  [ "$code" -eq 0 ] || { echo "--- pg-restore лог"; pg pg-restore tail -n 25 /tmp/pg.log 2>/dev/null || true; } >&2
  [ -n "${BEAT_PID:-}" ] && kill "$BEAT_PID" 2>/dev/null || true
  if [ -n "${KEEP:-}" ]; then warn "Орчныг үлдээв: docker compose -p nomada-drill ps (түр файл: $WORK)"
  else drill down -v --remove-orphans >/dev/null 2>&1 || true; rm -rf "$WORK"; fi
  exit "$code"
}
trap cleanup EXIT

pg_start(){ pg "$1" pg_ctl -s -w -t 120 -l /tmp/pg.log -o "-c listen_addresses='' -c unix_socket_directories=/tmp" start >/dev/null; }
wait_primary(){ # сэргэлт дуусаж, бичих горимд орох хүртэл
  for _ in $(seq 240); do [ "$(sql "$1" -c 'SELECT pg_is_in_recovery()' 2>/dev/null)" = f ] && return 0; sleep 0.25; done
  die "$1: сэргэлт 60 секундэд дууссангүй"
}
fingerprint(){ sql "$1" -f - < "$ROOT/infra/backup/pg-fingerprint.sql" > "$2"; [ "$(grep -c '^table ' "$2")" -gt 0 ] || die "хоосон сан"; }
# Sequence нь WAL-д 32-оор урьдчилж бичигддэг тул сэргээсний дараа 0..32 урагшилж болно (ухарч болохгүй). Бусад нь яг ижил.
same_pg(){ # <хүлээсэн> <сэргээсэн> <нэр>
  diff <(grep -v '^sequence ' "$1") <(grep -v '^sequence ' "$2") >&2 || die "$3: сэргээсэн сан зөрлөө"
  paste -d' ' <(grep '^sequence ' "$1") <(grep '^sequence ' "$2") |
    awk '{a=$4+0; b=$8+0; if ($2"."$3 != $6"."$7 || b < a || b > a + 32) {print; bad=1}} END{exit bad}' >&2 || die "$3: sequence зөрлөө"
}
empty_server(){ pg pg-restore bash -c 'if [ -f $PGDATA/postmaster.pid ]; then pg_ctl -s -w -m immediate stop; fi; rm -rf $PGDATA; mkdir -m 700 $PGDATA'; }
restore_pg(){ # хоосон серверт сэргээнэ; нэмэлт аргумент = pgbackrest restore-ийн сонголт
  empty_server
  # Сэргээсэн сан нөөцийн архивт бичихгүй (archive-mode=off): эх сангийн түүхийг бохирдуулна.
  backrest pg-restore --archive-mode=off "$@" restore
  pg_start pg-restore; wait_primary pg-restore
}
refused(){ # <хүлээсэн алдаа> <тайлбар> <команд…> — команд ЯГ тэр шалтгаанаар унах ёстой (өөр шалтгаан бол шалгалт хоосон)
  local want="$1" what="$2" out; shift 2
  if out="$("$@" 2>&1)"; then die "$what: амжилттай болчихлоо"; fi
  grep -qiE "$want" <<<"$out" || die "$what: өөр шалтгаанаар унав: $(head -c 400 <<<"$out")"
}
ch_fp(){ # Local ClickHouse 2 GB-ын хязгаартаа түр тулж болно (асуулга өөрөө <100 MB): завсарлаад давтана.
  local try
  for try in 1 2 3; do
    if "$1" < "$ROOT/infra/backup/ch-fingerprint.sql" > "$2.raw" 2> "$2.err"; then sort "$2.raw" > "$2"; return 0; fi
    sleep $((try * 4))
  done
  cat "$2.err" >&2; die "ClickHouse-ийн хээ тооцогдсонгүй"
}

# ---------- Бэлтгэл ----------
require_docker
for s in postgres clickhouse; do [[ "$PART" == all || "$PART" == "$s" ]] || continue; service_running "$s" || die "$s асаагүй — 'make dev-up-telemetry'"; done
info "Түр орчин (nomada-drill)"
mkdir -p "$DRILL_TLS"
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=nomada-drill-ca" -keyout "$WORK/ca.key" -out "$DRILL_TLS/ca.crt" 2>/dev/null
openssl req -newkey rsa:2048 -nodes -subj "/CN=backup-s3" -keyout "$DRILL_TLS/s3.key" -out "$WORK/s3.csr" 2>/dev/null
openssl x509 -req -in "$WORK/s3.csr" -CA "$DRILL_TLS/ca.crt" -CAkey "$WORK/ca.key" -CAcreateserial -days 2 \
  -extfile <(echo "subjectAltName=DNS:backup-s3") -out "$DRILL_TLS/s3.crt" 2>/dev/null
chmod 755 "$WORK" "$DRILL_TLS"; chmod 644 "$DRILL_TLS"/*   # түр, өөрөө гарын үсэглэсэн түлхүүр: контейнерийн хэрэглэгч уншина
drill down -v --remove-orphans >/dev/null 2>&1 || true
drill up -d --build --wait >/dev/null
for _ in $(seq 40); do aws admin s3api list-buckets >/dev/null 2>&1 && break; sleep 0.5; done
aws admin s3api create-bucket --bucket $BUCKET --object-lock-enabled-for-bucket >/dev/null
aws admin s3api put-object-lock-configuration --bucket $BUCKET \
  --object-lock-configuration 'ObjectLockEnabled=Enabled,Rule={DefaultRetention={Mode=COMPLIANCE,Days=1}}'

drill_postgres(){
info "PostgreSQL-ийг local сангаас хуулж байна (зөвхөн уншина)"
pg pg bash -c 'mkdir -p -m 700 $PGDATA'
# `docker compose exec -T`-ийн урсгал 64 MB орчимд гацдаг тул контейнерүүдийг шууд холбоно.
docker exec "$(compose ps -q postgres)" pg_basebackup -U "${PG_USER:-gps}" -D - -Ft -X fetch -c fast |
  docker exec -i "$(drill ps -q pg)" bash -c 'tar -x -C $PGDATA'
pg pg bash -c "cat >> \$PGDATA/postgresql.auto.conf <<CONF
shared_buffers = '128MB'
archive_mode = on
archive_timeout = $ARCHIVE_TIMEOUT
archive_command = 'pgbackrest --stanza=nomada archive-push %p'
CONF"
# Физик хуулбарыг нэг удаа асааж, цэвэр унтраасны дараа л checksum асаана: pgBackRest нөөцлөх бүрдээ хуудас шалгана.
pg_start pg; wait_primary pg; pg pg pg_ctl -s -m fast stop; pg pg pg_checksums --enable -P >/dev/null 2>&1
pg_start pg

sql pg -f - < "$ROOT/db/postgres/checks/rls.sql" > "$WORK/rls-source"

# ---------- Нөөцлөлт ----------
info "pgBackRest: full нөөц"
backrest pg stanza-create; backrest pg check
t=$(now_ms); backrest pg --type=full backup; full_s=$(since "$t")
# Нөөцийн ДАРАА жинхэнэ өөрчлөлт: сэргээхэд WAL-аас давтагдаж байж таарна.
sql pg -c "CREATE SCHEMA drill; CREATE TABLE drill.beat (at timestamptz PRIMARY KEY); UPDATE tenants SET name = name || ' ·';"
t=$(now_ms); backrest pg --type=diff backup; diff_s=$(since "$t")
sql pg -c "UPDATE units SET name = name || ' ·';"
db_size="$(sql pg -c 'SELECT pg_size_pretty(pg_database_size(current_database()))')"
ok "Нөөц: full $full_s с, diff $diff_s с"

# ---------- 1. Алдаатай устгал ----------
info "1. Бүх машиныг санамсаргүй устгав → устгахын өмнөх секунд рүү"
fingerprint pg "$WORK/before"
target="$(sql pg -c 'SELECT clock_timestamp()')"; sleep 1
sql pg -c "TRUNCATE units CASCADE" 2>/dev/null
fingerprint pg "$WORK/damaged"
cmp -s "$WORK/before" "$WORK/damaged" && die "осол үүссэнгүй"
sql pg -c "SELECT pg_switch_wal()" >/dev/null; backrest pg check
t=$(now_ms); restore_pg --type=time --target="$target" --target-action=promote; rto=$(since "$t")
fingerprint pg-restore "$WORK/restored"; same_pg "$WORK/before" "$WORK/restored" "PITR"
# Эх сангийн дүнтэй тулгана («хоосон» гэж биш): local сан энэ branch-ийн шалгалтаас шинэ migration-тай байж болно.
sql pg-restore -f - < "$ROOT/db/postgres/checks/rls.sql" > "$WORK/rls-restored"
diff "$WORK/rls-source" "$WORK/rls-restored" >&2 || die "RLS-ийн шалгалт эх сангаас зөрлөө"
[ "$(sql pg-restore -c "SELECT has_database_privilege('gps_api', 'gps', 'TEMP') OR has_function_privilege('gps_app', 'set_config(text,text,boolean)', 'EXECUTE')")" = f ] \
  || die "session-ий хаалт (ADR-0008) сэргээгүй"
result "Алдаатай устгал (PITR)" "$(grep -c '^table ' "$WORK/before") хүснэгт яг ижил, эрх ба RLS мөн" "$rto" "0"

# ---------- 2. Үндсэн сервер алдагдах ----------
info "2. Бичилтийн дундуур үндсэн сервер дисктэйгээ алга болов (replica-гүй хамгийн муу тохиолдол)"
( while sql pg -c "INSERT INTO drill.beat VALUES (clock_timestamp()) RETURNING at" >> "$WORK/beats" 2>/dev/null; do sleep 0.1; done ) & BEAT_PID=$!
sleep $((ARCHIVE_TIMEOUT * 2 + 3))
pg pg bash -c 'pg_ctl -s -m immediate stop; rm -rf $PGDATA'
wait "$BEAT_PID" || true; BEAT_PID=
t=$(now_ms); restore_pg --type=default; rto=$(since "$t")
fingerprint pg-restore "$WORK/restored"; same_pg "$WORK/damaged" "$WORK/restored" "Сервер алдагдах"
last="$(sort "$WORK/beats" | tail -1)"
lost="$(sql pg-restore -c "SELECT round(extract(epoch FROM '$last'::timestamptz - max(at)), 1) FROM drill.beat")"
[ -n "$lost" ] || die "нөөцийн дараах бичилтээс нэг ч сэргээгүй"
awk -v l="$lost" -v m="$ARCHIVE_TIMEOUT" 'BEGIN{exit !(l <= m + 5)}' || die "алдсан хугацаа $lost с > archive_timeout"
result "Үндсэн сервер алдагдах" "сүүлийн архив хүртэл бүрэн" "$rto" "$lost с (archive_timeout=$ARCHIVE_TIMEOUT с)"

# ---------- 3. Нөөцийг устгах ----------
info "3. Нөөцлөгчийн түлхүүрийг хулгайлсан хүн нөөцийг устгав"
clean="$(date -u '+%Y-%m-%d %H:%M:%S+00')"; sleep 2
aws backup s3 rm --quiet --recursive "s3://$BUCKET/postgres"
[ "$(aws backup s3api list-objects-v2 --bucket $BUCKET --prefix postgres/ --query 'length(Contents || `[]`)')" = 0 ] || die "осол үүссэнгүй"
aws backup s3api list-object-versions --bucket $BUCKET --prefix postgres/ --query 'Versions[].[Key,VersionId]' --output text > "$WORK/versions"
n=$(wc -l < "$WORK/versions"); [ "$n" -gt 0 ] || die "хуучин хувилбар үлдээгүй"
for who in backup admin; do
  read -r key ver < <(grep backup.info "$WORK/versions" | head -1)
  refused AccessDenied "Object Lock: $who түгжсэн хувилбар устгах" aws $who s3api delete-object --bucket $BUCKET --key "$key" --version-id "$ver"
done
empty_server
refused "backup.info|FileMissing" "устгасан нөөцөөс энгийн сэргээлт" backrest pg-restore --archive-mode=off restore
t=$(now_ms); restore_pg --type=default --repo=1 --repo-target-time="$clean"; rto=$(since "$t")
fingerprint pg-restore "$WORK/restored"; same_pg "$WORK/damaged" "$WORK/restored" "Устгасан нөөц"
result "Нөөцийг хорлонтойгоор устгах" "түгжээтэй $n хувилбараас бүрэн; админ ч устгаж чадаагүй" "$rto" "0 (цэвэр мөч хүртэл)"

# Буруу түлхүүр: нөөц үнэхээр шифртэй эсэх.
empty_server
refused "CryptoError|FormatError" "буруу шифрийн түлхүүр" \
  pg pg-restore env PGBACKREST_REPO1_CIPHER_PASS=wrong pgbackrest --stanza=nomada --repo=1 --repo-target-time="$clean" --archive-mode=off restore
ok "Буруу шифрийн түлхүүрээр сэргээгдэхгүй"

}

# ---------- 4. ClickHouse ----------
drill_clickhouse(){
info "4. ClickHouse: бүтэн нөөц (local сангаас, зөвхөн уншина)"
s3="'drill-backup', 'drill_backup_local'"; base="S3('http://backup-s3:8333/$BUCKET/clickhouse/full', $s3)"; incr="S3('http://backup-s3:8333/$BUCKET/clickhouse/incr', $s3)"
ch_fp src_ch "$WORK/ch0"
t=$(now_ms); echo "BACKUP DATABASE gps TO $base FORMAT Null" | src_ch; full_s=$(since "$t")
ch_fp src_ch "$WORK/ch1"; cmp -s "$WORK/ch0" "$WORK/ch1" || die "нөөцлөх зуур local ClickHouse өөрчлөгдөв — make dev-stream-ийг зогсоогоод дахина уу"
ch -q "SYSTEM STOP MERGES"; ch -q "DROP DATABASE gps SYNC"
t=$(now_ms); echo "RESTORE DATABASE gps FROM $base FORMAT Null" | ch; rto=$(since "$t")
ch_fp ch "$WORK/ch2"; diff "$WORK/ch1" "$WORK/ch2" >&2 || die "ClickHouse: бүтэн сэргээлт зөрлөө"
rows=$(awk '{s+=$3} END{print s+0}' "$WORK/ch1")
result "ClickHouse бүхэлдээ (full)" "$rows мөр яг ижил (нөөцлөлт $full_s с)" "$rto" "0"

info "   нэмэлт (incremental) нөөц → сар устгах → бүх сан устгах"
ch -q "INSERT INTO gps.positions (tenant_id, unit_id, device_time, latitude, longitude, valid)
       SELECT generateUUIDv4(), generateUUIDv4(), now64(3) - number, 47.9, 106.9, true FROM numbers(5000)"
ch_fp ch "$WORK/ch3"
cmp -s "$WORK/ch2" "$WORK/ch3" && die "шинэ мөр хээнд тусаагүй — шалгалт хоосон"
echo "BACKUP DATABASE gps TO $incr SETTINGS base_backup = $base FORMAT Null" | ch
part="$(ch -q "SELECT _partition_id FROM gps.positions ORDER BY device_time DESC LIMIT 1")"
ch -q "ALTER TABLE gps.positions DROP PARTITION ID '$part'"
[ "$(ch -q "SELECT count() FROM gps.positions WHERE _partition_id = '$part'")" = 0 ] || die "осол үүссэнгүй"
t=$(now_ms); echo "RESTORE TABLE gps.positions PARTITION ID '$part' FROM $incr SETTINGS allow_non_empty_tables = true FORMAT Null" | ch; rto=$(since "$t")
ch_fp ch "$WORK/ch4"; diff "$WORK/ch3" "$WORK/ch4" >&2 || die "ClickHouse: сарын сэргээлт зөрлөө"
result "ClickHouse-ийн нэг сар устах" "$part сар яг ижил" "$rto" "0"
ch -q "DROP DATABASE gps SYNC"
t=$(now_ms); echo "RESTORE DATABASE gps FROM $incr FORMAT Null" | ch; rto=$(since "$t")
ch_fp ch "$WORK/ch5"; diff "$WORK/ch3" "$WORK/ch5" >&2 || die "ClickHouse: нэмэлт нөөцийн сэргээлт зөрлөө"
result "ClickHouse бүхэлдээ (full + нэмэлт)" "$(awk '{s+=$3} END{print s+0}' "$WORK/ch3") мөр яг ижил" "$rto" "0"

}

[ "$PART" = clickhouse ] || drill_postgres
[ "$PART" = postgres ] || drill_clickhouse

printf '\n| Осол | Үр дүн | Сэргээсэн (с) | Алдсан өгөгдөл |\n| --- | --- | --- | --- |\n'
printf '%s\n' "${RESULTS[@]}"
printf '\nPostgreSQL %s, ClickHouse %s мөр; нийт %s с\n' "${db_size:--}" "${rows:--}" "$SECONDS"
ok "Сэргээх туршилт давлаа"
