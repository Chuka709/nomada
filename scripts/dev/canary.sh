#!/usr/bin/env bash
# make dev-canary [ARGS=…] — канар төхөөрөмж (docs/11 «Синтетик шалгалт»): 30 сек тутам нэг бичлэг илгээж
# ACK-ийг, дараа нь нийтийн API-д (/v1/states) харагдахыг шалгана. Prometheus: http://127.0.0.1:9402/metrics
#
# 1) Tenant-ийн сүүлийн идэвхтэй unit-ийг сонгоно (анхдагч: хамгийн эхний tenant — «Демо Жижиг ХХК»).
# 2) Канарын IMEI-г (serial 990000000 — симуляторынхоос тусдаа) тэр unit-д бүртгэнэ (gateway register).
# 3) simulator canary-г ажиллуулна. Нэвтрэлт: local Keycloak, тухайн tenant-ийн dispatcher (gps-dev-cli).
# Gateway, stream, API (3100), Keycloak асаалттай байх ёстой.
#
# Хэрэглээ: ./scripts/dev/canary.sh [--tenant=<uuid>] [симуляторын canary --сонголт...]
#   жишээ: ./scripts/dev/canary.sh --interval=10s --count=5
# Анхаар: `make dev-sim-map` анхдагчаар бүх идэвхтэй unit-ийг хөдөлгөдөг тул тэр нь канарын unit-ийн төлөвийг
# дарж, `not_visible` гаргаж болно. Хамт ажиллуулбал sim-map-д --count=<идэвхтэй unit − 1> өгнө.
# Production-д: тусдаа канар tenant, confidential client (CANARY_CLIENT_SECRET), DC-ээс гадуурх байршил — Шат 1.
set -euo pipefail
. "$(dirname "$0")/lib.sh"

TENANT=""; PASS=()
for a in "$@"; do
  case "$a" in
    -h|--help) sed -n '2,12p' "$0"; exit 0;;
    --tenant=*) TENANT="${a#--tenant=}";;
    *) PASS+=("$a");;
  esac
done
UUID_RE='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
[ -z "$TENANT" ] || [[ "$TENANT" =~ $UUID_RE ]] || die "--tenant UUID биш: '$TENANT'"

require_docker
service_running postgres || die "PostgreSQL асаагүй байна (make dev-up)"
port_open 127.0.0.1 5027 || die "Gateway сонсохгүй байна (127.0.0.1:5027) — make dev-gateway"
port_open 127.0.0.1 3100 || die "API сонсохгүй байна (127.0.0.1:3100) — docs/17 «API»"
port_open 127.0.0.1 8180 || die "Keycloak сонсохгүй байна (127.0.0.1:8180) — make dev-up"

# Superuser-ээр (local): RLS-ийг тойрно — зөвхөн dev скрипт; апп хэзээ ч ингэхгүй (withTenant).
psql_q() { compose exec -T postgres psql -U "${PG_USER:-gps}" -d "${PG_DB:-gps}" -X -At -v ON_ERROR_STOP=1 "$@"; }
if [ -z "$TENANT" ]; then
  TENANT="$(psql_q -c "SELECT id FROM tenants ORDER BY id LIMIT 1")"
  [ -n "$TENANT" ] || die "Tenant алга — make dev-seed"
fi
# Tenant-ийн dispatcher (бүх unit-ийг харна) — seed-ийн хэрэглэгч, realm-д ижил.
USER_EMAIL="$(psql_q -v t="$TENANT" <<'SQL'
SELECT email FROM users WHERE tenant_id = :'t' AND email LIKE 'dispatcher@%' AND status = 'active' LIMIT 1;
SQL
)"
[ -n "$USER_EMAIL" ] || [ -n "${CANARY_USERNAME:-}" ] || die "Tenant-д dispatcher алга — CANARY_USERNAME өгнө үү"
UNIT="$(psql_q -v t="$TENANT" <<'SQL'
SELECT id FROM units WHERE tenant_id = :'t' AND status = 'active' ORDER BY name DESC, id DESC LIMIT 1;
SQL
)"
[ -n "$UNIT" ] || die "Tenant-д идэвхтэй unit алга"
ok "Канар: tenant $TENANT, unit $UNIT"

UNITS_FILE="$(mktemp -t nomada-canary.XXXXXX)"
trap 'rm -f "$UNITS_FILE"' EXIT
echo "$UNIT" > "$UNITS_FILE"

GW_DIR="$ROOT/gateway"
info "Gateway-г build хийж байна (register командад)"
(cd "$GW_DIR" && ./gradlew --quiet installDist) || die "Gateway build амжилтгүй"
"$GW_DIR/build/install/gateway/bin/gateway" register --count=1 --imei-base=990000000 \
  --tenant="$TENANT" --unit-ids="$UNITS_FILE"

SIM_DIR="$ROOT/tools/simulator"
info "Симуляторыг build хийж байна"
(cd "$SIM_DIR" && ./gradlew --quiet installDist) || die "Симуляторын build амжилтгүй"

export CANARY_USERNAME="${CANARY_USERNAME:-$USER_EMAIL}"
export CANARY_PASSWORD="${CANARY_PASSWORD:-${DEMO_PASSWORD:-demo}}"  # local realm (scripts/dev/token.sh)
exec "$SIM_DIR/build/install/simulator/bin/simulator" canary --unit-id="$UNIT" --imei-base=990000000 \
  ${PASS[@]+"${PASS[@]}"}
