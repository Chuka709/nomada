#!/usr/bin/env bash
# Сангийн шалгалт: RLS-ийн бүтэц (db/postgres/checks/rls.sql) + tenant тусгаарлалтын тест
# (db/postgres/tests/*.sql). Migration хэрэгжсэн local сан дээр ажиллана; өгөгдөл өөрчлөхгүй.
set -euo pipefail
. "$(dirname "$0")/lib.sh"

service_running postgres || die "PostgreSQL асаагүй — 'make dev-up'"
psql_q() { compose exec -T postgres psql -U "${PG_USER:-gps}" -d "${PG_DB:-gps}" -X -v ON_ERROR_STOP=1 "$@"; }

info "RLS бүтэц (checks/rls.sql)"
violations="$(psql_q -At -F ' | ' < "$ROOT/db/postgres/checks/rls.sql")"
if [ -n "$violations" ]; then
  echo "$violations" | sed 's/^/  ✗ /'
  die "RLS-ийн зөрчил олдлоо (docs/14 «SQL ба migration»)"
fi
ok "RLS бүтэц: зөрчилгүй"

info "Урт хугацааны архив: нууц өгөгдөлтэй хүснэгт орхигдоогүй (infra/backup/archive.sh)"
"$ROOT/infra/backup/archive.sh" check | psql_q -q || die "archive.sh-ийн PRIVATE, FINANCE жагсаалтыг засна"

for f in "$ROOT"/db/postgres/tests/*.sql; do
  info "Тест: ${f#"$ROOT"/}"
  psql_q -q < "$f" 2>&1 | sed -n 's/^.*NOTICE:  /  /p; /FAIL\|ERROR/p; /давлаа/p'
  [ "${PIPESTATUS[0]}" -eq 0 ] || die "Тест унав: ${f#"$ROOT"/}"
done
ok "Сангийн шалгалт давлаа"
