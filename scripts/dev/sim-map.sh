#!/usr/bin/env bash
# make dev-sim-map [TENANT=<uuid>] [N=…] — seed-ийн tenant-ийн машинуудыг симулятороор хөдөлгөж
# вэбийн /map дээр харуулна: симулятор → gateway → Kafka → stream → Valkey + Centrifugo → вэб.
#
# 1) Tenant-ийн идэвхтэй (inactive биш) unit-уудыг PostgreSQL-ээс уншина (анхдагч: хамгийн эхний tenant —
#    seed-ийн «Демо Жижиг ХХК»).
# 2) Симуляторын эхний N IMEI-г device.registry-д тэдгээр unit-д холбож бүртгэнэ (gateway register --unit-ids).
#    Ажиллаж буй gateway бүртгэлийг шууд уншдаг тул дахин асаах шаардлагагүй.
# 3) simulate.sh-ийг gateway-ийн эсрэг (--no-sink) ажиллуулна.
# Gateway (make dev-gateway) ба stream (make dev-stream) асаалттай байх ёстой; seed хийгдсэн байх (make dev-seed).
#
# Хэрэглээ: ./scripts/dev/sim-map.sh [--tenant=<uuid>] [--count=N] [симуляторын --сонголт...]
#   жишээ: ./scripts/dev/sim-map.sh --duration=10m --interval=2s
#          ./scripts/dev/sim-map.sh --tenant=019b76f9-2c80-770c-af2b-08bf1473d029 --count=50
# Буцаах (симуляторын бүртгэлийг анхдагч tenant руу): make dev-gateway REGISTER=N
set -euo pipefail
. "$(dirname "$0")/lib.sh"

TENANT=""; COUNT=""; IMEI_BASE=""; PASS=()
for a in "$@"; do
  case "$a" in
    -h|--help) sed -n '2,15p' "$0"; exit 0;;
    --tenant=*) TENANT="${a#--tenant=}";;
    --count=*) COUNT="${a#--count=}";;
    --imei-base=*) IMEI_BASE="${a#--imei-base=}"; PASS+=("$a");;  # бүртгэл ба симулятор ижил IMEI
    *) PASS+=("$a");;
  esac
done
UUID_RE='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
[ -z "$TENANT" ] || [[ "$TENANT" =~ $UUID_RE ]] || die "--tenant UUID биш: '$TENANT'"
[ -z "$COUNT" ] || [[ "$COUNT" =~ ^[1-9][0-9]*$ ]] || die "--count буруу: '$COUNT'"

require_docker
service_running postgres || die "PostgreSQL асаагүй байна (make dev-up)"
port_open 127.0.0.1 5027 || die "Gateway сонсохгүй байна (127.0.0.1:5027) — make dev-gateway"

# Superuser-ээр (local): RLS-ийг тойрно — зөвхөн dev скрипт; апп хэзээ ч ингэхгүй (withTenant).
psql_q() { compose exec -T postgres psql -U "${PG_USER:-gps}" -d "${PG_DB:-gps}" -X -At -v ON_ERROR_STOP=1 "$@"; }
if [ -z "$TENANT" ]; then
  TENANT="$(psql_q -c "SELECT id FROM tenants ORDER BY id LIMIT 1")"
  [ -n "$TENANT" ] || die "Tenant алга — make dev-seed"
fi
NAME="$(psql_q -v t="$TENANT" <<'SQL'
SELECT name FROM tenants WHERE id = :'t';
SQL
)"
[ -n "$NAME" ] || die "Tenant олдсонгүй: $TENANT"

UNITS_FILE="$(mktemp -t nomada-sim-map.XXXXXX)"
trap 'rm -f "$UNITS_FILE"' EXIT
psql_q -v t="$TENANT" > "$UNITS_FILE" <<'SQL'
SELECT id FROM units WHERE tenant_id = :'t' AND status <> 'inactive' ORDER BY name, id;
SQL
AVAILABLE="$(grep -c . "$UNITS_FILE" || true)"
[ "$AVAILABLE" -gt 0 ] || die "$NAME: идэвхтэй unit алга"
N="${COUNT:-$AVAILABLE}"
[ "$N" -le "$AVAILABLE" ] || die "$NAME: $AVAILABLE идэвхтэй unit байна, --count=$N"
ok "$NAME ($TENANT): $N unit"

GW_DIR="$ROOT/gateway"
GW_BIN="$GW_DIR/build/install/gateway/bin/gateway"
info "Gateway-г build хийж байна (register командад)"
(cd "$GW_DIR" && ./gradlew --quiet installDist) || die "Gateway build амжилтгүй"
"$GW_BIN" register --count="$N" --tenant="$TENANT" --unit-ids="$UNITS_FILE" ${IMEI_BASE:+--imei-base="$IMEI_BASE"}
rm -f "$UNITS_FILE"; trap - EXIT  # exec-ийн дараа trap ажиллахгүй

echo "Вэб: http://localhost:3000/map — tenant-ийн хэрэглэгчээр нэвтэрнэ (docs/17)."
exec "$(dirname "$0")/simulate.sh" "$N" --no-sink ${PASS[@]+"${PASS[@]}"}
