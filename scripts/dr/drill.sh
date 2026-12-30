#!/usr/bin/env bash
# Нөөцлөлт ба сэргээлтийн туршилт (docs/06-backup-dr.md, infra/runbooks/). `make dr-drill`
#
# Local PostgreSQL, ClickHouse, файлын санг ЗӨВХӨН УНШИЖ тусдаа `nomada-drill` орчинд хуулаад, тэнд жинхэнэ осол үүсгэж
# сэргээнэ. Сэргээсэн сан бүрийг эх сантай нь хүснэгт бүрээр (мөрийн тоо, агуулгын hash) тулгана.
#   1. Алдаатай устгал     → PITR: устгахын өмнөх секунд рүү
#   2. Үндсэн сервер алдагдах → сүүлийн архивлагдсан WAL хүртэл; алдсан хугацааг хэмжинэ
#   3. Нөөцийг хорлонтойгоор устгах → Object Lock-той хуучин хувилбараас
#   4. ClickHouse: бүтэн, нэмэлт нөөц → сар (partition), бүх сан
#   5. Зураг, гарын үсэг: файлын сан алдагдах, нөөцтэй нь хамт устгагдах, нэг зургийг санамсаргүй устгах
#
#   6. (зөвхөн `schedule`) Хуваарь ба анхааруулга: нөөцлөгч өөрөө ажиллаж байхад эвдэж, и-мэйл ирэхийг шалгана
#
# Хэрэглээ: ./scripts/dr/drill.sh [all|postgres|clickhouse|files|schedule]
# KEEP=1 — дууссаны дараа орчныг үлдээнэ (дараагийн ажиллалт эхлээд цэвэрлэнэ).
set -euo pipefail
. "$(dirname "$0")/../dev/lib.sh"

DRILL="$ROOT/infra/drill/compose.yaml"
WORK="$(mktemp -d)"; export DRILL_TLS="$WORK/tls"
BUCKET=nomada-backup
PART="${1:-all}"; [[ "$PART" =~ ^(all|postgres|clickhouse|files|schedule)$ ]] || die "Хэрэглээ: $0 [all|postgres|clickhouse|files|schedule]"
KC_ADMIN_PASSWORD=admin_local   # infra/local/compose.yaml
ARCHIVE_TIMEOUT=10   # production: 60 сек. Туршилтыг хурдан байлгах гэж багасгасан; №2-ын алдагдал үүнээс хамаарна.
RESULTS=()

drill(){ docker compose -f "$DRILL" --progress quiet "$@"; }
sch(){ drill --profile schedule "$@"; }                      # нөөцлөгч, хяналтын контейнерүүдтэй
pg(){ drill exec -T "$@"; }                                   # pg <pg|pg-restore> <команд…>
sql(){ local s="$1"; shift; pg "$s" psql -X -q -At -v ON_ERROR_STOP=1 "$@"; }
backrest(){ local s="$1"; shift; pg "$s" pgbackrest --stanza=nomada "$@"; }
aws(){ local who="$1"; shift; drill exec -T -e "AWS_ACCESS_KEY_ID=drill-$who" -e "AWS_SECRET_ACCESS_KEY=drill_${who}_local" aws aws "$@"; }
ch(){ drill exec -T clickhouse clickhouse-client --user gps --password gps_drill "$@"; }
src_ch(){ compose exec -T clickhouse clickhouse-client --user "${CH_USER:-gps}" --password "${CH_PASSWORD:-gps_local}" --max_execution_time 0; }

now_ms(){ date +%s%3N; }
since(){ awk -v a="$1" -v b="$(now_ms)" 'BEGIN{printf "%.1f", (b-a)/1000}'; }
result(){ RESULTS+=("| $1 | $2 | $3 | $4 |"); ok "$1: $2 (сэргээсэн: $3 с; алдсан: $4)"; }

cleanup(){
  local code=$?
  [ "$code" -eq 0 ] || { echo "--- pg-restore лог"; pg pg-restore tail -n 25 /tmp/pg.log 2>/dev/null || true; } >&2
  [ -n "${BEAT_PID:-}" ] && kill "$BEAT_PID" 2>/dev/null || true
  if [ -n "${KEEP:-}" ]; then warn "Орчныг үлдээв: docker compose -p nomada-drill ps (түр файл: $WORK)"
  else drill --profile '*' down -v --remove-orphans >/dev/null 2>&1 || true; rm -rf "$WORK"; fi
  exit "$code"
}
trap cleanup EXIT

pg_start(){ pg "$1" pg_ctl -s -w -t 120 -l /tmp/pg.log -o "-c listen_addresses='' -c unix_socket_directories=/var/run/postgresql" start >/dev/null; }
wait_primary(){ # сэргэлт дуусаж, бичих горимд орох хүртэл
  for _ in $(seq 240); do [ "$(sql "$1" -c 'SELECT pg_is_in_recovery()' 2>/dev/null)" = f ] && return 0; sleep 0.25; done
  die "$1: сэргэлт 60 секундэд дууссангүй"
}
fingerprint(){ # хоёр сан: бизнесийн gps, нэвтрэлтийн keycloak
  local db; : > "$2"
  for db in gps keycloak; do
    sql "$1" -d "$db" -f - < "$ROOT/infra/backup/pg-fingerprint.sql" > "$2.$db"
    [ "$(grep -c '^table ' "$2.$db")" -gt 0 ] || die "хоосон сан: $db"
    cat "$2.$db" >> "$2"
  done
}
# Сэргээсэн сан дээр Keycloak-ийг асааж нэвтэрнэ. Анхны админы тохиргоо ӨГӨХГҮЙ: нэвтэрвэл нууц үг нөөцөөс ирсэн гэсэн үг.
# Гарын үсгийн түлхүүр эх сантай ижил бол өмнө олгосон token хүчинтэй хэвээр.
kc_get(){ drill exec -T aws curl -sS --fail --max-time 20 "http://keycloak:8180$1"; }
kc_login(){ drill exec -T aws curl -sS --max-time 20 -d grant_type=password -d client_id=admin-cli -d username=admin \
  --data-urlencode "password=$1" http://keycloak:8180/realms/master/protocol/openid-connect/token; }
keycloak_up(){ kc_get /realms/master >/dev/null 2>&1; }
check_keycloak(){
  local t realm n=0; t=$(now_ms)
  pg pg-restore pg_ctl -s -w -m fast stop
  pg pg-restore pg_ctl -s -w -t 120 -l /tmp/pg.log -o "-c listen_addresses='*' -c unix_socket_directories=/var/run/postgresql" start >/dev/null
  drill --profile keycloak up -d --no-deps keycloak >/dev/null
  until_true 150 "сэргээсэн Keycloak асах" keycloak_up
  for realm in $(sql pg-restore -d keycloak -c "SELECT name FROM realm"); do   # `while read` биш: docker exec оролтыг нь иднэ
    diff <(sql pg-restore -d keycloak -c "SELECT p.value FROM component_config p JOIN component c ON c.id = p.component_id JOIN realm r ON r.id = c.realm_id
             WHERE r.name = '$realm' AND c.provider_id IN ('rsa-generated', 'rsa-enc-generated') AND p.name = 'certificate'" | sort) \
         <(kc_get "/realms/$realm/protocol/openid-connect/certs" | grep -o '"x5c":\["[^"]*' | cut -d'"' -f4 | sort) >&2 || die "Keycloak $realm: гарын үсгийн түлхүүр зөрлөө"
    n=$((n + 1))
  done
  [ "$n" -gt 1 ] || die "Keycloak: realm сэргээгүй"
  kc_login "$KC_ADMIN_PASSWORD" | grep -q '"access_token"' || die "сэргээсэн Keycloak-д хуучин нууц үгээр нэвтэрч чадсангүй"
  kc_login wrong | grep -q '"invalid_grant"' || die "сэргээсэн Keycloak буруу нууц үг хүлээж авлаа"
  users="$(sql pg-restore -d keycloak -c 'SELECT count(*) FROM user_entity WHERE service_account_client_link IS NULL')"
  drill --profile keycloak rm -sf keycloak >/dev/null
  result "Сэргээсэн сангаар нэвтрэх (Keycloak)" "$users хэрэглэгч, $n realm; хуучин нууц үгээр нэвтэрч, гарын үсгийн түлхүүр ижил" "$(since "$t")" "0"
}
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
need(){ local s; for s in "$@"; do service_running "$s" || die "$s асаагүй — 'make dev-up-telemetry dev-up-storage'"; done; }
case "$PART" in all|schedule) need postgres keycloak clickhouse s3 ;; files) need postgres s3 ;; postgres) need postgres keycloak ;; *) need "$PART" ;; esac
info "Түр орчин (nomada-drill)"
mkdir -p "$DRILL_TLS" "$WORK/rules"; export DRILL_RULES="$WORK/rules"
# Production-ийн дүрэм, зөвхөн хүлээх хугацаагүй. Жинхэнэ босгыг promtool (backup.rules.test.yaml) шалгана.
sed -E 's/^( +for:) .*/\1 0s/; s/(wal_oldest_unarchived_seconds >) 300/\1 5/' "$ROOT/infra/monitoring/backup.rules.yaml" > "$DRILL_RULES/backup.rules.yaml"
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=nomada-drill-ca" -keyout "$WORK/ca.key" -out "$DRILL_TLS/ca.crt" 2>/dev/null
openssl req -newkey rsa:2048 -nodes -subj "/CN=backup-s3" -keyout "$DRILL_TLS/s3.key" -out "$WORK/s3.csr" 2>/dev/null
openssl x509 -req -in "$WORK/s3.csr" -CA "$DRILL_TLS/ca.crt" -CAkey "$WORK/ca.key" -CAcreateserial -days 2 \
  -extfile <(echo "subjectAltName=DNS:backup-s3") -out "$DRILL_TLS/s3.crt" 2>/dev/null
chmod 755 "$WORK" "$DRILL_TLS" "$DRILL_RULES"; chmod 644 "$DRILL_TLS"/* "$DRILL_RULES"/*   # түр, өөрөө гарын үсэглэсэн түлхүүр: контейнерийн хэрэглэгч уншина
drill --profile '*' down -v --remove-orphans >/dev/null 2>&1 || true
sch build backup >/dev/null
drill up -d --build --wait >/dev/null
# Жагсаалт ажиллах нь бичихэд бэлэн гэсэн үг биш: SeaweedFS-ийн түгжээ хожуу бүртгэгддэг, түүнээс өмнөх бичилт минутаар гацна.
ready=
for _ in $(seq 40); do
  aws admin --cli-read-timeout 3 --cli-connect-timeout 2 s3api create-bucket --bucket drill-ready >/dev/null 2>&1 || true
  if aws admin --cli-read-timeout 3 --cli-connect-timeout 2 s3api put-object --bucket drill-ready --key ready --body /etc/os-release >/dev/null 2>&1; then ready=1; break; fi
  sleep 0.5
done
[ -n "$ready" ] || die "туршилтын S3 бичихэд бэлэн болсонгүй"
aws admin s3api create-bucket --bucket $BUCKET --object-lock-enabled-for-bucket >/dev/null
aws admin s3api put-object-lock-configuration --bucket $BUCKET \
  --object-lock-configuration 'ObjectLockEnabled=Enabled,Rule={DefaultRetention={Mode=COMPLIANCE,Days=1}}'

clone_pg(){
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
}

drill_postgres(){
clone_pg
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
info "1. Бүх машин, бүх нэвтрэх бүртгэлийг санамсаргүй устгав → устгахын өмнөх секунд рүү"
fingerprint pg "$WORK/before"
target="$(sql pg -c 'SELECT clock_timestamp()')"; sleep 1
sql pg -c "TRUNCATE units CASCADE" 2>/dev/null
sql pg -d keycloak -c "TRUNCATE user_entity CASCADE" 2>/dev/null
fingerprint pg "$WORK/damaged"
for db in gps keycloak; do cmp -s "$WORK/before.$db" "$WORK/damaged.$db" && die "осол үүссэнгүй: $db"; done
sql pg -c "SELECT pg_switch_wal()" >/dev/null; backrest pg check
t=$(now_ms); restore_pg --type=time --target="$target" --target-action=promote; rto=$(since "$t")
fingerprint pg-restore "$WORK/restored"; same_pg "$WORK/before" "$WORK/restored" "PITR"
# Эх сангийн дүнтэй тулгана («хоосон» гэж биш): local сан энэ branch-ийн шалгалтаас шинэ migration-тай байж болно.
sql pg-restore -f - < "$ROOT/db/postgres/checks/rls.sql" > "$WORK/rls-restored"
diff "$WORK/rls-source" "$WORK/rls-restored" >&2 || die "RLS-ийн шалгалт эх сангаас зөрлөө"
[ "$(sql pg-restore -c "SELECT has_database_privilege('gps_api', 'gps', 'TEMP') OR has_function_privilege('gps_app', 'set_config(text,text,boolean)', 'EXECUTE')")" = f ] \
  || die "session-ий хаалт (ADR-0008) сэргээгүй"
[ "$(sql pg-restore -c "SELECT has_database_privilege('gps_api', 'keycloak', 'CONNECT')")" = f ] || die "API-ийн login Keycloak-ийн санд холбогдож чадаж байна"
result "Алдаатай устгал (PITR)" "$(grep -c '^table ' "$WORK/before") хүснэгт яг ижил, эрх ба RLS мөн" "$rto" "0"
check_keycloak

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
chb(){ # infra/backup/clickhouse.sh — хуваарьтай ижил image, скрипт
  sch run --rm -T --no-deps -e FULL_EVERY=3600 --entrypoint /backup/clickhouse.sh backup "$@" 2> "$WORK/chb.err" || { cat "$WORK/chb.err" >&2; return 1; }
}
seed_ch(){ # local → түр ClickHouse: зөвхөн зөөвөр, шифргүй; дараагийн бүх нөөц шифртэй
  local seed="S3('http://backup-s3:8333/$BUCKET/seed', 'drill-backup', 'drill_backup_local')"
  ch_fp src_ch "$WORK/ch0"
  echo "BACKUP DATABASE gps TO $seed FORMAT Null" | src_ch
  ch_fp src_ch "$WORK/ch1"; cmp -s "$WORK/ch0" "$WORK/ch1" || die "хуулах зуур local ClickHouse өөрчлөгдөв — make dev-stream-ийг зогсоогоод дахина уу"
  ch -q "DROP DATABASE gps SYNC"
  echo "RESTORE DATABASE gps FROM $seed FORMAT Null" | ch
  ch_fp ch "$WORK/ch2"; diff "$WORK/ch1" "$WORK/ch2" >&2 || die "ClickHouse: хуулбар зөрлөө"
}
restore_ch(){ # <нөөц> <хүлээсэн хээ> <тайлбар>: хоосон сан руу
  ch -q "DROP DATABASE IF EXISTS gps SYNC"
  ch -q "RESTORE DATABASE gps FROM Disk('backup_encrypted', '$1') FORMAT Null"
  ch_fp ch "$WORK/chr"; diff "$2" "$WORK/chr" >&2 || die "ClickHouse: $3 зөрлөө"
}

drill_clickhouse(){
local t rto full incr part at n full_s
info "4. ClickHouse: local сангаас хуулж байна (зөвхөн уншина)"
seed_ch
t=$(now_ms); chb backup >/dev/null; full_s=$(since "$t"); full="$(chb list | tail -1)"
[[ "$full" == */full ]] || die "full нөөц бүтсэнгүй: '$full'"
# Файл бүр шифртэй эсэх: толгой нь ENC, схемийн бичвэр ил харагдахгүй.
aws backup s3 cp --quiet --recursive "s3://$BUCKET/clickhouse" /tmp/ch-stolen
n="$(drill exec -T aws sh -c 'find /tmp/ch-stolen -type f -size +0 | while read -r f; do [ "$(head -c 3 "$f")" = ENC ] || echo "$f"; done | wc -l')"
[ "$n" = 0 ] || die "$n файл шифргүй"
[ "$(drill exec -T aws sh -c 'find /tmp/ch-stolen -type f -size +0 | wc -l')" -gt 10 ] || die "шифрийн шалгалт хоосон: файл татагдсангүй"
t=$(now_ms); restore_ch "$full" "$WORK/ch2" "бүтэн сэргээлт"; rto=$(since "$t")
rows=$(awk '{s+=$3} END{print s+0}' "$WORK/ch1")
result "ClickHouse бүхэлдээ (full)" "$rows мөр яг ижил, шифртэй (нөөцлөлт $full_s с)" "$rto" "0"

info "   нэмэлт (incremental) нөөц → сар устгах → бүх сан устгах"
ch -q "INSERT INTO gps.positions (tenant_id, unit_id, device_time, latitude, longitude, valid)
       SELECT generateUUIDv4(), generateUUIDv4(), now64(3) - number, 47.9, 106.9, true FROM numbers(5000)"
ch_fp ch "$WORK/ch3"
cmp -s "$WORK/ch2" "$WORK/ch3" && die "шинэ мөр хээнд тусаагүй — шалгалт хоосон"
chb backup >/dev/null; incr="$(chb list | tail -1)"
[[ "$incr" == "${full%/full}"/incr-* ]] || die "нэмэлт нөөц бүтсэнгүй: '$incr'"
part="$(ch -q "SELECT _partition_id FROM gps.positions ORDER BY device_time DESC LIMIT 1")"
ch -q "ALTER TABLE gps.positions DROP PARTITION ID '$part'"
[ "$(ch -q "SELECT count() FROM gps.positions WHERE _partition_id = '$part'")" = 0 ] || die "осол үүссэнгүй"
t=$(now_ms); ch -q "RESTORE TABLE gps.positions PARTITION ID '$part' FROM Disk('backup_encrypted', '$incr') SETTINGS allow_non_empty_tables = true FORMAT Null"; rto=$(since "$t")
ch_fp ch "$WORK/ch4"; diff "$WORK/ch3" "$WORK/ch4" >&2 || die "ClickHouse: сарын сэргээлт зөрлөө"
result "ClickHouse-ийн нэг сар устах" "$part сар яг ижил" "$rto" "0"
t=$(now_ms); restore_ch "$incr" "$WORK/ch3" "нэмэлт нөөцийн сэргээлт"; rto=$(since "$t")
result "ClickHouse бүхэлдээ (full + нэмэлт)" "$(awk '{s+=$3} END{print s+0}' "$WORK/ch3") мөр яг ижил" "$rto" "0"

info "   нөөцлөгчийн түлхүүрийг хулгайлсан хүн ClickHouse-ийн нөөцийг устгав"
chb list > "$WORK/sets"; at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"; sleep 2
aws backup s3 rm --quiet --recursive "s3://$BUCKET/clickhouse"
[ -z "$(chb list)" ] || die "осол үүссэнгүй"
refused "BACKUP_NOT_FOUND" "устгасан нөөцөөс энгийн сэргээлт" ch -q "RESTORE DATABASE gps AS lost FROM Disk('backup_encrypted', '$incr')"
t=$(now_ms); chb recover "$at" | diff "$WORK/sets" - >&2 || die "нөөцийн жагсаалт зөрлөө"
restore_ch "$incr" "$WORK/ch3" "түгжээтэй хувилбараас сэргээлт"; rto=$(since "$t")
result "ClickHouse-ийн нөөц устгагдах" "түгжээтэй хувилбараас яг ижил" "$rto" "0 (цэвэр мөч хүртэл)"

drill --profile wrong up -d --no-deps --wait clickhouse-wrong >/dev/null
refused "DATA_ENCRYPTION_ERROR" "буруу түлхүүртэй ClickHouse" drill --profile wrong exec -T clickhouse-wrong \
  clickhouse-client --user gps --password gps_drill -q "RESTORE DATABASE gps AS stolen FROM Disk('backup_encrypted', '$incr')"
drill --profile wrong stop clickhouse-wrong >/dev/null
ok "Буруу түлхүүртэй ClickHouse нөөцийг уншиж чадахгүй"

# Түлхүүр солих (clickhouse-restore.md): шинэ түлхүүртэй сервер хуучин нөөцийг уншиж, түүнд суурилан шинээр нөөцөлнө.
rot(){ drill --profile rotate exec -T clickhouse-rotated clickhouse-client --user gps --password gps_drill "$@"; }
drill --profile rotate up -d --no-deps --wait clickhouse-rotated >/dev/null
rot -q "DROP DATABASE gps SYNC"; rot -q "RESTORE DATABASE gps FROM Disk('backup_encrypted', '$incr') FORMAT Null"
ch_fp rot "$WORK/ch5"; diff "$WORK/ch3" "$WORK/ch5" >&2 || die "түлхүүр сольсны дараа хуучин нөөц зөрлөө"
rot -q "BACKUP DATABASE gps TO Disk('backup_encrypted', 'rotated') SETTINGS base_backup = Disk('backup_encrypted', '$full') FORMAT Null"
refused "DATA_ENCRYPTION_ERROR" "хуучин түлхүүрээр шинэ нөөц" ch -q "RESTORE DATABASE gps AS old FROM Disk('backup_encrypted', 'rotated')"
rot -q "DROP DATABASE gps SYNC"; rot -q "RESTORE DATABASE gps FROM Disk('backup_encrypted', 'rotated') FORMAT Null"
ch_fp rot "$WORK/ch6"; diff "$WORK/ch3" "$WORK/ch6" >&2 || die "шинэ түлхүүрийн нөөц зөрлөө"
drill --profile rotate stop clickhouse-rotated >/dev/null
ok "Түлхүүр солив: хуучин, шинэ нөөц хоёул сэргэв"
}

# ---------- 5. Зураг, файл ----------
files(){ # files <эхэд хандах эрх: files|reader> <files.sh-ийн тушаал> [НЭР=утга…]
  local who="$1" cmd="$2" e=(); shift 2
  for v in "$@"; do e+=(-e "$v"); done
  drill exec -T -e "FILES_KEY=drill-$who" -e "FILES_SECRET=drill_${who}_local" ${e[@]+"${e[@]}"} files sh /files.sh "$cmd"
}
rc(){ # rclone: `app:` — туршилтын файлын сан, `src:` — local (зөвхөн уншина)
  drill exec -T -e RCLONE_CONFIG=/dev/null \
    -e RCLONE_CONFIG_APP_TYPE=s3 -e RCLONE_CONFIG_APP_PROVIDER=Other -e RCLONE_CONFIG_APP_ENDPOINT=http://backup-s3:8333 \
    -e RCLONE_CONFIG_APP_ACCESS_KEY_ID=drill-files -e RCLONE_CONFIG_APP_SECRET_ACCESS_KEY=drill_files_local -e RCLONE_CONFIG_APP_NO_CHECK_BUCKET=true \
    -e RCLONE_CONFIG_SRC_TYPE=s3 -e RCLONE_CONFIG_SRC_PROVIDER=Other -e RCLONE_CONFIG_SRC_ENDPOINT=http://s3:8333 \
    -e "RCLONE_CONFIG_SRC_ACCESS_KEY_ID=${S3_ACCESS_KEY_ID:-nomada}" -e "RCLONE_CONFIG_SRC_SECRET_ACCESS_KEY=${S3_SECRET_ACCESS_KEY:-nomada_s3_local}" \
    files rclone "$@"
}
files_fp(){ rc hashsum md5 --download "$1" | LC_ALL=C sort -k2 > "$2"; }   # агуулгыг татаж hash-лана (ETag-д итгэхгүй)
all_registered(){ # сангийн бүртгэлтэй зураг бүр файлын санд байх ёстой
  local lost; lost="$(LC_ALL=C comm -23 "$WORK/db-keys" <(awk '{print $2}' "$1" | LC_ALL=C sort) | wc -l)"
  [ "$lost" = 0 ] || die "$2: бүртгэлтэй $lost зураг алга"
}

drill_files(){
local app="app:nomada-files/t" t rto n one at m
info "5. Зураг, гарын үсэг: local файлын сангаас хуулж байна (зөвхөн уншина)"
aws admin s3api create-bucket --bucket nomada-files >/dev/null
rc copy "src:${S3_BUCKET:-nomada-files}/t" "$app"
compose exec -T postgres psql -X -q -At -U "${PG_USER:-gps}" -d "${PG_DB:-gps}" < "$ROOT/infra/backup/file-keys.sql" | LC_ALL=C sort > "$WORK/db-keys"
[ -s "$WORK/db-keys" ] || die "local санд зураг алга — туршилт хоосон"
files reader daily
# Бүтэн хуулбарын ДАРАА ирсэн зураг: 15 минутын нөөц барина.
head -c 50000 /dev/urandom | rc rcat "$app/drill/after-full"
files reader recent
files_fp "$app" "$WORK/f0"; all_registered "$WORK/f0" "эх"; n=$(wc -l < "$WORK/f0")
AWS_NAMES="$(aws backup s3api list-objects-v2 --bucket $BUCKET --prefix files/ --query 'Contents[].Key' --output text)"
one="$(head -1 "$WORK/db-keys")"
if grep -qF "${one%%/*}" <<<"$AWS_NAMES"; then die "нөөцөд байгууллагын дугаар ил харагдаж байна"; fi

info "   нөөцлөлтийн яг дундуур файлын сан хоосорлоо"
m="$(date -u -d "$(date -u +%Y-%m-01) +1 month" +%Y-%m)"
rc copy "$app" app:nomada-files/keep
# rclone-ийг орлох скрипт: эхийг жагсаасны ДАРАА, хуулахын өмнө санг хоослоно.
drill exec -T files sh -c 'mkdir -p /tmp/shim && cat > /tmp/shim/rclone && chmod +x /tmp/shim/rclone' <<'SHIM'
#!/bin/sh
case " $* " in *" copy files:"*)
  RCLONE_CONFIG_FILES_ACCESS_KEY_ID=drill-files RCLONE_CONFIG_FILES_SECRET_ACCESS_KEY=drill_files_local /usr/local/bin/rclone delete files:nomada-files/t ;;
esac
exec /usr/local/bin/rclone "$@"
SHIM
shim="PATH=/tmp/shim:/usr/local/bin:/usr/bin:/bin"
files reader daily "$shim" MAX_DELETE=2
[ "$(rc lsf -R --files-only "$app" | wc -l)" = 0 ] || die "осол үүссэнгүй"
[ "$(files reader list | wc -l)" = "$n" ] || die "хоосорсон санг дагаад нөөц хоосорлоо"
rc copy app:nomada-files/keep "$app"
refused "хуулбар дутуу" "дутуу хуулбарыг шинэ сарын бүтэн гэж тэмдэглэх" files reader daily "$shim" MAX_DELETE=2 "MONTH=$m"
[ "$(files reader list | wc -l)" = "$n" ] || die "дутуу хуулбарын улмаас өмнөх сарынх хасагдлаа"
rc copy app:nomada-files/keep "$app"

info "   файлын сан бүхэлдээ алга болов"
rc delete "$app"; [ "$(rc lsf -R --files-only "$app" | wc -l)" = 0 ] || die "осол үүссэнгүй"
refused "хэт олон устгал" "хоосон сангийн устгалыг нөөцөд давтах" files reader daily MAX_DELETE=2
refused "хэт олон устгал" "сар солигдох өдөр хоосон санг шинэ хуулбар болгох" files reader daily MAX_DELETE=2 "MONTH=$m"
for c in restore daily; do refused "шифрийн түлхүүр буруу" "буруу түлхүүрээр $c" files files $c FILES_CIPHER_PASS=wrong; done
t=$(now_ms); files files restore >/dev/null; rto=$(since "$t")
files_fp "$app" "$WORK/f1"; diff "$WORK/f0" "$WORK/f1" >&2 || die "файл зөрлөө"; all_registered "$WORK/f1" "сэргээсний дараа"
result "Зургийн сан алдагдах" "$n файл яг ижил, бүртгэлтэй нь бүгд байна" "$rto" "0 (нөөц хоорондын ≤ 15 мин)"

info "   зургийн сан, нөөц хоёуланг нөөцлөгчийн түлхүүрээр устгав"
at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"; sleep 2
rc delete "$app"; aws backup s3 rm --quiet --recursive "s3://$BUCKET/files"
refused "бүтэн хуулбар олдсонгүй" "устгасан нөөцөөс энгийн сэргээлт" files files restore
t=$(now_ms); files files restore "AT=$at" >/dev/null; rto=$(since "$t")
files_fp "$app" "$WORK/f2"; diff "$WORK/f0" "$WORK/f2" >&2 || die "түгжээтэй хувилбараас: файл зөрлөө"
result "Зураг, нөөц хоёул устгагдах" "$n файл түгжээтэй хувилбараас яг ижил" "$rto" "0 (цэвэр мөч хүртэл)"

info "   нэг зургийг устгав; шинэ сарын бүтэн хуулбар"
files reader daily   # осолд устсан энэ сарын хуулбарыг сэргээв; дараагийн сарынх бүтмэгц энэ нь хасагдах ёстой
files reader daily "MONTH=$m"
[ "$(aws backup s3api list-objects-v2 --bucket $BUCKET --prefix "files/$(date -u +%Y-%m)/" --query 'length(Contents || `[]`)')" = 0 ] \
  || die "өмнөх сарын хуулбар үлдэв: устгасан зураг хязгааргүй хадгалагдана"
at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"; sleep 2
rc deletefile "$app/$one"; files reader daily "MONTH=$m"
files files restore >/dev/null; files_fp "$app" "$WORK/f3"
grep -qF "$one" "$WORK/f3" && die "хэрэглэгчийн устгасан зураг энгийн сэргээлтээр буцаж ирлээ"
[ "$(wc -l < "$WORK/f3")" = $((n - 1)) ] || die "шинэ сарын хуулбар дутуу"
t=$(now_ms); files files restore "AT=$at" >/dev/null; rto=$(since "$t")
files_fp "$app" "$WORK/f4"; diff "$WORK/f0" "$WORK/f4" >&2 || die "устгасан зураг сэргээгүй"
result "Нэг зургийг санамсаргүй устгах" "35 хоногийн дотор мөчөөр нь сэргээв" "$rto" "0"
}

# ---------- 6. Хуваарь ба анхааруулга ----------
web(){ drill exec -T files wget -qO- -T 5 "$1"; }
firing(){ # «анхааруулга:шошго»
  web http://prometheus:9090/api/v1/alerts | python3 -c '
import json, sys
for a in json.load(sys.stdin)["data"]["alerts"]:
    l = a["labels"]
    if a["state"] == "firing" and l["alertname"] != "Watchdog":
        print(l["alertname"] + ":" + (l.get("task") or l.get("backup") or l.get("system") or ""))' | sort -u
}
metric(){ web http://backup:9406/metrics | awk -v k="nomada_backup_$1" '$1==k{print $2}'; }
mails(){ web 'http://drill-mailpit:8025/api/v1/messages?limit=200' | python3 -c '
import json, sys
for m in json.load(sys.stdin)["messages"]: print(m["Created"][:19] + " " + m["Subject"])'; }
until_true(){ # <секунд> <тайлбар> <команд…>
  local n="$1" what="$2" end; shift 2; end=$((SECONDS + n))
  until "$@" 2>/dev/null; do
    if [ "$SECONDS" -ge "$end" ]; then { echo "--- анхааруулга"; firing || true; echo "--- и-мэйл"; mails || true; sch logs --no-log-prefix --tail 15 alertmanager prometheus || true; sch logs --no-log-prefix --tail 60 backup || true; } >&2; die "$what: $n секундэд болсонгүй"; fi
    sleep 1
  done
}
fires(){ local f; f="$(firing)" && grep -qxF "$1" <<<"$f"; }
mailed(){ # <FIRING|RESOLVED> <анхааруулга> <цаг>: зөвхөн тэр цагаас хойших и-мэйл
  local m; m="$(mails)" && awk -v s="[$1" -v n=" $2 " -v t="$3" '$1>=t && index($2,s)==1 && index($0" ",n){ok=1} END{exit !ok}' <<<"$m"
}
quiet(){ local f; f="$(firing)" && [ -z "$f" ]; }
all_backed_up(){
  local b v
  for b in postgres postgres-full clickhouse clickhouse-full files files-recent archive; do
    v="$(metric "last_success_timestamp_seconds{backup=\"$b\"}")"; [ "${v:-0}" -gt 0 ] || return 1
  done
}
expect(){ # <анхааруулга:шошго> <тайлбар>
  local t at; t=$(now_ms); at="$(date -u +%Y-%m-%dT%H:%M:%S)"
  until_true 70 "$2" fires "$1"; until_true 20 "$2: и-мэйл" mailed FIRING "${1%%:*}" "$at"
  result "$2" "${1%%:*}, и-мэйл ирэв" "$(since "$t")" "—"
}
sets(){ sch exec -T backup /backup/clickhouse.sh list; }
newer(){ local l; l="$(sets | grep '/incr-' | sed 's#.*/incr-##' | sort | tail -1)"; [[ "$l" > "$1" ]]; }
lock_mode(){ aws admin s3api put-object-lock-configuration --bucket $BUCKET \
  --object-lock-configuration "ObjectLockEnabled=Enabled,Rule={DefaultRetention={Mode=$1,Days=1}}"; }

arc(){ sch exec -T "${@:2}" backup /backup/archive.sh $1; }   # arc "<тушаал>" [-e НЭР=утга…]
arc_fp(){ sql pg -d "$1" -f - < "$ROOT/infra/backup/pg-fingerprint.sql" | grep '^table ' | sort; }
arc_has(){ local l; l="$(arc list)" && grep -qx "$1" <<<"$l"; }
arc_hasnt(){ local l; l="$(arc list)" && ! grep -qx "$1" <<<"$l"; }
drill_archive(){ # урт хугацааны архив (ADR-0026): хуваарь өөрөө хийсэн файлаас
  local m t key ver days private finance tmp
  m="$(date -u +%Y-%m)"; key="archive/finance/$m.sql.gz.bin"
  info "   урт хугацааны архив"
  arc_has "finance $m" && arc_has "monthly $m" || die "энэ сарын архив алга"
  sql pg -c "CREATE DATABASE arc_month" -c "CREATE DATABASE arc_finance"
  arc_fp gps > "$WORK/a0"
  private="$(bash -c 'sed -n "/^PRIVATE=(/,/^)/p; /^FINANCE=(/,/^)/p" "$0" > "$1"; . "$1"; printf "%s\n" "${PRIVATE[@]}" > "$1.p"; printf "%s\n" "${FINANCE[@]}" > "$1.f"' \
    "$ROOT/infra/backup/archive.sh" "$WORK/lists"; sed 's/^public\.//' "$WORK/lists.p")"
  finance="$(sed 's/^public\.//' "$WORK/lists.f")"

  t=$(now_ms)
  arc "get monthly $m" > "$WORK/m.dump"
  pg pg pg_restore -d arc_month --exit-on-error < "$WORK/m.dump"
  arc_fp arc_month > "$WORK/a1"
  # Хасагдсан хүснэгт (хуваасан бол хэсгүүд нь ч) хоосон, бусад нь яг ижил.
  awk 'NR==FNR{p[$1]; next} {k=$2; sub(/_[0-9]{6}$/, "", k); if (k in p) {if ($3 != 0) {print > "/dev/stderr"; bad=1}} else print} END{exit bad}' \
    <(echo "$private") "$WORK/a1" > "$WORK/a1.rest" || die "нууц өгөгдөл сарын архивт орсон"
  awk 'NR==FNR{p[$1]; next} {k=$2; sub(/_[0-9]{6}$/, "", k); if (!(k in p)) print}' <(echo "$private") "$WORK/a0" | diff - "$WORK/a1.rest" >&2 || die "сарын архив зөрлөө"
  result "Сарын архиваас шинэ санд" "$(wc -l < "$WORK/a1.rest") хүснэгт яг ижил; $(wc -w <<<"$private") нууц хүснэгт хоосон" "$(since "$t")" "0"

  t=$(now_ms)
  arc "get finance $m" | gunzip | tee "$WORK/finance.sql" | sql pg -d arc_finance -f - >/dev/null
  arc_fp arc_finance > "$WORK/a2"
  awk 'NR==FNR{p[$1]; next} $2 in p' <(echo "$finance") "$WORK/a0" | diff - "$WORK/a2" >&2 || die "санхүүгийн архив зөрлөө"
  [ "$(wc -l < "$WORK/a2")" = "$(wc -w <<<"$finance")" ] || die "санхүүгийн архивт хүснэгт дутуу"
  result "Санхүүгийн архиваас хоосон санд" "$(wc -l < "$WORK/a2") хүснэгт яг ижил" "$(since "$t")" "0"
  sql pg -c "DROP DATABASE arc_month" -c "DROP DATABASE arc_finance"

  days="$(aws admin s3api head-object --bucket $BUCKET --key "$key" --query '[ObjectLockMode,ObjectLockRetainUntilDate]' --output text)"
  [[ "$days" == COMPLIANCE* ]] && [ $(($(date -d "$(awk '{print $2}' <<<"$days")" +%s) - $(date +%s))) -gt $((3650 * 86400)) ] || die "санхүүгийн архив 10 жил түгжигдээгүй: $days"
  ver="$(aws admin s3api head-object --bucket $BUCKET --key "$key" --query VersionId --output text)"
  refused "AccessDenied|WORM|locked|denied" "10 жилийн баримтыг админаар устгах" aws admin s3api delete-object --bucket $BUCKET --key "$key" --version-id "$ver"
  refused "AccessDenied|WORM|locked|denied" "10 жилийн түгжээг богиносгох" aws admin s3api put-object-retention --bucket $BUCKET --key "$key" --version-id "$ver" \
    --retention "Mode=COMPLIANCE,RetainUntilDate=$(date -u -d '+2 days' +%Y-%m-%dT%H:%M:%SZ)"
  aws admin s3 cp "s3://$BUCKET/$key" - --range bytes=0-5 2>/dev/null | grep -q RCLONE || aws admin s3 cp "s3://$BUCKET/$key" - | head -c 6 | grep -q RCLONE || die "архив шифрлэгдээгүй"
  refused "bad password|decrypt" "буруу түлхүүрээр архив унших" arc "get finance $m" -e ARCHIVE_CIPHER_PASS=wrong
  ok "Санхүүгийн архив 10 жил түгжээтэй, шифртэй: админ ч устгаж, богиносгож чадсангүй"

  # Хугацаа: 13 сарын өмнөх сарынх хасагдаж, санхүүгийнх үлдэнэ; 10 жилээс хуучин санхүү хасагдана.
  arc run -e "MONTH=$(date -u -d "$m-01 -13 months" +%Y-%m)" >/dev/null
  arc run -e "MONTH=$(date -u -d "$m-01 -120 months" +%Y-%m)" >/dev/null
  arc run >/dev/null
  arc_hasnt "monthly $(date -u -d "$m-01 -13 months" +%Y-%m)" && arc_has "finance $(date -u -d "$m-01 -13 months" +%Y-%m)" \
    && arc_hasnt "finance $(date -u -d "$m-01 -120 months" +%Y-%m)" && arc_has "finance $m" && arc_has "monthly $m" || die "архивын хугацаа буруу: $(arc list | paste -sd' ')"
  # Түгжээн дор: хуваарь архивыг 8 секунд тутам эхлүүлдэг тул ажиллаж байгаагийнх нь түр хавтас үлдэгдэл биш.
  tmp="$(sch exec -T backup flock -w 60 /state/archive.lock find /state -maxdepth 1 -name 'archive-tmp.*')" || die "архивын түгжээ суларсангүй"
  [ -z "$tmp" ] || die "шифргүй түр файл үлдсэн"
  ok "Хугацаа дууссаныг л хасав"
}
drill_schedule(){
local at t last
info "6. Хуваарь ба анхааруулга"
clone_pg; backrest pg stanza-create
aws admin s3api create-bucket --bucket nomada-files >/dev/null
rc copy "src:${S3_BUCKET:-nomada-files}/t" app:nomada-files/t
seed_ch
# --no-deps: эс бөгөөс ажиллаж буй сан, S3-ийг дахин үүсгэнэ.
sch up -d --build --no-deps --wait backup prometheus alertmanager drill-mailpit >/dev/null
until_true 90 "эхний нөөцүүд" all_backed_up
until_true 40 "эхний анхааруулгууд арилах" quiet
ok "Хуваарь өөрөө эхэлж, бүх нөөц бүтэв; анхааруулга алга"

drill_archive

sql pg -c "ALTER TABLE audit_log RENAME TO audit_log_away" >/dev/null
expect BackupFailed:archive "Нууц хүснэгтийн нэр солигдов: архивт оруулалгүй зогсов"
sql pg -c "ALTER TABLE audit_log_away RENAME TO audit_log" >/dev/null

drill stop clickhouse >/dev/null
expect BackupFailed:clickhouse "ClickHouse унав"
sql pg -c "ALTER SYSTEM SET archive_command = 'false'" -c "SELECT pg_reload_conf()" >/dev/null
sql pg -c "SELECT pg_logical_emit_message(true, 'drill', 'x')" -c "SELECT pg_switch_wal()" >/dev/null
expect WalArchiveStuck: "WAL архив зогсов"
rc copy app:nomada-files/t app:nomada-files/keep; rc delete app:nomada-files/t
expect BackupFailed:files "Файлын сан хоосорсон: нөөцөд давтаагүй"
sql pg -c "ALTER DATABASE keycloak RENAME TO keycloak_away" >/dev/null
expect BackupUnreadable:keycloak "Нэвтрэлтийн сан серверээс алга болов"
lock_mode GOVERNANCE
expect BackupLockWeak: "Нөөцийн түгжээг суллав"
expect BackupLate:clickhouse "ClickHouse-ийн нөөц хоцров"

info "   бүгдийг засав"
drill start clickhouse >/dev/null
sql pg -c "ALTER SYSTEM SET archive_command = 'pgbackrest --stanza=nomada archive-push %p'" -c "SELECT pg_reload_conf()" >/dev/null
rc copy app:nomada-files/keep app:nomada-files/t
sql pg -c "ALTER DATABASE keycloak_away RENAME TO keycloak" >/dev/null
lock_mode COMPLIANCE
at="$(date -u +%Y-%m-%dT%H:%M:%S)"; t=$(now_ms); until_true 90 "засварын дараа чимээгүй болох" quiet; until_true 20 "арилсан и-мэйл" mailed RESOLVED BackupLate "$at"
result "Бүгдийг засав" "анхааруулга өөрөө арилж, и-мэйл ирэв" "$(since "$t")" "—"

info "   хуваарийн хийсэн ClickHouse нөөцөөс сэргээлт"
ch -q "INSERT INTO gps.positions (tenant_id, unit_id, device_time, latitude, longitude, valid)
       SELECT generateUUIDv4(), generateUUIDv4(), now64(3) - number, 47.9, 106.9, true FROM numbers(1000)"
ch_fp ch "$WORK/s0"; at="$(date -u +%Y%m%dT%H%M%SZ)"
until_true 90 "шинэ нэмэлт нөөц" newer "$at"
last="$(sets | grep '/incr-' | tail -1)"
[ "$(sets | grep -c '/full$')" -le 2 ] || die "хуучин багц хасагдсангүй"
sch stop backup >/dev/null
expect BackupMonitorDown: "Нөөцлөгч өөрөө унав"
t=$(now_ms); restore_ch "$last" "$WORK/s0" "хуваарийн нөөцөөс сэргээлт"
result "Хуваарийн нөөцөөс ClickHouse" "$(awk '{s+=$3} END{print s+0}' "$WORK/s0") мөр яг ижил" "$(since "$t")" "0"
}

run(){ [[ "$PART" == all || "$PART" == "$1" ]]; }
if run postgres; then drill_postgres; fi
if run clickhouse; then drill_clickhouse; fi
if run files; then drill_files; fi
if [ "$PART" = schedule ]; then drill_schedule; fi

printf '\n| Осол | Үр дүн | Хугацаа (с) | Алдсан өгөгдөл |\n| --- | --- | --- | --- |\n'
printf '%s\n' "${RESULTS[@]}"
printf '\nPostgreSQL %s, ClickHouse %s мөр, зураг %s; нийт %s с\n' "${db_size:--}" "${rows:--}" "$([ -f "$WORK/f0" ] && wc -l < "$WORK/f0" || echo -)" "$SECONDS"
ok "Сэргээх туршилт давлаа"
