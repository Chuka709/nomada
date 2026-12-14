#!/usr/bin/env bash
# Газрын зургийн tile серверийг (infra/local/tiles, nginx) асааж шалгана.
#   MAP_DIR=/mnt/f/Projects/Map ./scripts/dev/map.sh      # эсвэл: make dev-map
#   ./scripts/dev/map.sh --check                          # зөвхөн шалгах (асаалттай үед)
# MAP_DIR: tiles/*.pmtiles, style/mongolia.json, style/data/*.geojson, glyphs/<фонт>/*.pbf-тэй хавтас.
# Байнга ашиглах бол ~/.bashrc-д: export MAP_DIR=/mnt/f/Projects/Map
set -euo pipefail
. "$(dirname "$0")/lib.sh"

BASE="${MAP_BASE:-http://127.0.0.1:8082}"
ORIGIN="http://localhost:3000"
CHECK_ONLY=0
[ "${1:-}" = "--check" ] && CHECK_ONLY=1

if [ "$CHECK_ONLY" = 0 ]; then
  require_docker
  [ -n "${MAP_DIR:-}" ] || die "MAP_DIR тохируулаагүй. Жишээ: MAP_DIR=/mnt/f/Projects/Map make dev-map"
  [ -f "$MAP_DIR/style/mongolia.json" ] || die "$MAP_DIR/style/mongolia.json олдсонгүй"
  ls "$MAP_DIR"/tiles/*.pmtiles >/dev/null 2>&1 || die "$MAP_DIR/tiles/*.pmtiles олдсонгүй"
  [ -d "$MAP_DIR/glyphs" ] || die "$MAP_DIR/glyphs олдсонгүй (интернэтгүй фонт)"
  MAP_DIR="$(cd "$MAP_DIR" && pwd)" compose --profile map up -d --wait tiles
  ok "Tile сервер: $BASE/  (MAP_DIR=$MAP_DIR)"
fi

command -v curl >/dev/null || die "curl олдсонгүй"
# curl_head <url> [нэмэлт curl аргумент...] — толгойг (жижиг үсгээр) хэвлэнэ, бие хаягдана.
curl_head(){ curl -sS --max-time 10 -o /dev/null -D - "$@" | tr -d '\r' | tr 'A-Z' 'a-z'; }
status(){ sed -n '1s/^http\/[0-9.]* \([0-9]*\).*/\1/p'; }
has(){ grep -q "^$1" <<<"$2"; }
fail=0
bad(){ printf '  [АЛДАА] %s\n' "$1" >&2; fail=1; }

style="$(curl -fsS --max-time 10 -H "Origin: $ORIGIN" "$BASE/style/mongolia.json")" || die "Хэв маяг уншиж чадсангүй ($BASE)"
# Хэв маягийн эх сурвалжаас шалгах файлуудыг авна (pmtiles:// болон geojson замууд).
mapfile -t paths < <(python3 - "$style" <<'PY'
import json, sys
s = json.loads(sys.argv[1])
for src in s.get("sources", {}).values():
    u = src.get("url", "")
    if u.startswith("pmtiles://") and "://" not in u[len("pmtiles://"):]:
        print("/" + u[len("pmtiles://"):].lstrip("./"))
    d = src.get("data")
    if src.get("type") == "geojson" and isinstance(d, str) and "://" not in d:
        print("/" + d.lstrip("./"))
fonts = set()
for layer in s.get("layers", []):
    f = layer.get("layout", {}).get("text-font")
    if isinstance(f, list) and all(isinstance(x, str) for x in f):
        fonts.update(f)
for f in sorted(fonts):
    print("/glyphs/" + f.replace(" ", "%20") + "/0-255.pbf")
PY
)
[ "${#paths[@]}" -gt 0 ] || die "Хэв маягт эх сурвалж олдсонгүй"

for p in "${paths[@]}"; do
  case "$p" in
    *.pmtiles)
      h="$(curl_head -H "Origin: $ORIGIN" -H 'Range: bytes=0-126' "$BASE$p")"
      [ "$(status <<<"$h")" = 206 ] || bad "$p: Range хүсэлтэд 206 биш ($(status <<<"$h"))"
      has 'content-range: bytes 0-126/' "$h" || bad "$p: Content-Range алга"
      has "access-control-allow-origin: $ORIGIN" "$h" || bad "$p: CORS толгой алга"
      has 'access-control-expose-headers: .*content-range' "$h" || bad "$p: Content-Range нээгдээгүй (expose)"
      ;;
    *.geojson)
      h="$(curl_head -H "Origin: $ORIGIN" -H 'Accept-Encoding: gzip' "$BASE$p")"
      [ "$(status <<<"$h")" = 200 ] || bad "$p: $(status <<<"$h")"
      has 'content-encoding: gzip' "$h" || bad "$p: gzip-гүй"
      ;;
    *)
      h="$(curl_head -H "Origin: $ORIGIN" "$BASE$p")"
      [ "$(status <<<"$h")" = 200 ] || bad "$p: $(status <<<"$h")"
      ;;
  esac
done
ok "Хэв маягийн ${#paths[@]} файл (PMTiles Range, GeoJSON gzip, фонт) — CORS-тэй"

# Хэтэрхий том Range → 416; урьдчилсан (preflight) хүсэлт; зөвшөөрөгдөөгүй origin.
first_tiles="$(printf '%s\n' "${paths[@]}" | grep '\.pmtiles$' | head -1)"
[ "$(curl_head -H 'Range: bytes=999999999999-' "$BASE$first_tiles" | status)" = 416 ] || bad "Хүрээнээс гарсан Range-д 416 биш"
h="$(curl_head -X OPTIONS -H "Origin: $ORIGIN" -H 'Access-Control-Request-Method: GET' \
      -H 'Access-Control-Request-Headers: range' "$BASE$first_tiles")"
[ "$(status <<<"$h")" = 204 ] && has 'access-control-allow-headers: range' "$h" || bad "Preflight (OPTIONS) буруу"
has 'access-control-allow-origin' "$(curl_head -H 'Origin: http://evil.example' "$BASE/style/mongolia.json")" \
  && bad "Зөвшөөрөгдөөгүй origin-д CORS толгой илгээсэн"

# Зөвшөөрөгдөөгүй зам бүгд 404 (data/ — арилжаанд хориотой эх өгөгдөл, скрипт, нөөц файл, хавтсын жагсаалт).
for p in / /data/ /README.md /serve.py /style/ /style/build_style.py /style/mongolia.json.bak \
         /tiles/ /glyphs/ /index.html /../etc/passwd /tiles/..%2fREADME.md; do
  s="$(curl -sS --max-time 10 --path-as-is -o /dev/null -w '%{http_code}' "$BASE$p")"
  [ "$s" = 404 ] || [ "$s" = 400 ] || bad "$p: $s (404 байх ёстой)"
done
ok "Зөвшөөрөгдөөгүй замууд хаалттай, хүрээнээс гарсан Range 416, preflight 204"

[ "$fail" = 0 ] || exit 1
ok "Газрын зургийн tile сервер бэлэн: NEXT_PUBLIC_MAP_BASE=http://localhost:8082/"
