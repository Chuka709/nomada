#!/usr/bin/env bash
# Байршлын хаягийн өгөгдлийг санд ачаална: засаг захиргааны хил + OSM-ийн гудамж, замын нэр.
#   MAP_DIR=/mnt/f/Projects/Map make geo-load
# Дахин ажиллуулахад бүхлээр нь солино; солигдтол хуучин хаяг ажиллана. MAP_DIR-ийг зөвхөн уншина.
# Эх сурвалж: ГЗБГЗЗГ (opendata.gov.mn, CC0), © OpenStreetMap contributors (ODbL, эх сурвалжийг дурдана).
set -euo pipefail
. "$(dirname "$0")/../dev/lib.sh"

GDAL_IMAGE="${GDAL_IMAGE:-ghcr.io/osgeo/gdal:ubuntu-small-3.12.1@sha256:398748c845f3bbdc44080818ef044b6067875c0b308cc2666acc7732b86284b9}"
NETWORK="${COMPOSE_NETWORK:-gps-local_default}"
OSM="data/osm/mongolia-latest.osm.pbf"
AREAS="data/opendata_gov_mn/geojson"

[ -n "${MAP_DIR:-}" ] || die "MAP_DIR тохируулаагүй. Жишээ: MAP_DIR=/mnt/f/Projects/Map make geo-load"
require_docker
one() { # Файлын нэрний төгсгөл татсан хувилбараас хамаарч өөр байж болно.
  local f=("$MAP_DIR/$AREAS/$1"_*.geojson)
  [ -f "${f[0]}" ] && [ "${#f[@]}" = 1 ] || die "$MAP_DIR/$AREAS/$1_*.geojson нэг файл байх ёстой"
  printf '/map/%s/%s' "$AREAS" "$(basename "${f[0]}")"
}
[ -f "$MAP_DIR/$OSM" ] || die "$MAP_DIR/$OSM олдсонгүй"
khoroo="$(one 9192)"; sum="$(one 9195)"; aimag="$(one 9197)"

sql() { compose exec -T postgres psql -U "${PG_USER:-gps}" -d "${PG_DB:-gps}" -X -q -v ON_ERROR_STOP=1 "$@"; }
trap 'sql -c "SET client_min_messages = warning; DROP SCHEMA IF EXISTS geo_raw CASCADE" </dev/null || true' EXIT
sql -c "SET client_min_messages = warning; DROP SCHEMA IF EXISTS geo_raw CASCADE; CREATE SCHEMA geo_raw" </dev/null

# Нууц үгийг командын мөрөнд биш, орчноор дамжуулна.
PGPASSWORD="$(compose exec -T postgres printenv POSTGRES_PASSWORD </dev/null)"; export PGPASSWORD
import() { # $1 = хүснэгт, $2 = файл, бусад = ogr2ogr аргумент
  local table="$1" file="$2"; shift 2
  docker run --rm --network "$NETWORK" -e PGPASSWORD -e PG_USE_COPY=YES -v "$MAP_DIR:/map:ro" "$GDAL_IMAGE" \
    ogr2ogr -f PostgreSQL "PG:host=postgres user=${PG_USER:-gps} dbname=${PG_DB:-gps} active_schema=geo_raw" "$file" \
    -nln "$table" -lco GEOMETRY_NAME=geom -dim XY -a_srs EPSG:4326 "$@" </dev/null
}
pids=()
import khoroo "$khoroo" -nlt PROMOTE_TO_MULTI & pids+=($!)
import sum "$sum" -nlt PROMOTE_TO_MULTI & pids+=($!)
import aimag "$aimag" -nlt PROMOTE_TO_MULTI & pids+=($!)
import streets "/map/$OSM" -sql "SELECT name, highway, other_tags FROM lines WHERE highway IS NOT NULL AND name IS NOT NULL" & pids+=($!)
for p in "${pids[@]}"; do wait "$p" || die "Файл уншиж чадсангүй"; done

sql < "$(dirname "$0")/transform.sql"
ok "Байршлын хаяг ачаалагдлаа"
