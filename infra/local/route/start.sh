#!/usr/bin/env bash
# Valhalla (ADR-0018): OSM өгөгдлөөс маршрутын санг бэлдээд үйлчилгээг асаана.
# Санг тусдаа хавтаст бэлдэж, бэлэн болсны дараа солино: бэлдэлт амжилтгүй бол өмнөх нь ажилласаар байна.
set -euo pipefail
PBF=/osm/mongolia-latest.osm.pbf
DATA=/data
stamp="$(stat -c '%s-%Y' "$PBF")"
if [ "$(cat "$DATA/current/stamp" 2>/dev/null || true)" != "$stamp" ]; then
  echo "Маршрутын санг бэлдэж байна ($stamp)…"
  rm -rf "$DATA/next" && mkdir -p "$DATA/next/tiles"
  valhalla_build_config --mjolnir-tile-dir "$DATA/next/tiles" --mjolnir-concurrency 4 > "$DATA/next/build.json"
  if valhalla_build_tiles -c "$DATA/next/build.json" "$PBF" > "$DATA/next/build.log" 2>&1 \
    && [ -n "$(find "$DATA/next/tiles" -name '*.gph' -print -quit)" ]; then
    echo "$stamp" > "$DATA/next/stamp"
    rm -rf "$DATA/previous"
    if [ -d "$DATA/current" ]; then mv "$DATA/current" "$DATA/previous"; fi
    mv "$DATA/next" "$DATA/current"
  else
    tail -20 "$DATA/next/build.log" >&2
    [ -d "$DATA/current" ] || exit 1
    echo "Бэлдэлт амжилтгүй: өмнөх сангаар үргэлжлүүлнэ" >&2
  fi
fi
# breakage_distance: анхдагч 2 км нь сийрэг (2 мин) цэгийг тааруулдаггүй (ADR-0018-ийн хэмжилт).
valhalla_build_config --mjolnir-tile-dir "$DATA/current/tiles" --meili-default-breakage-distance 10000 \
  --service-limits-trace-max-distance 2000000 > /tmp/valhalla.json
exec valhalla_service /tmp/valhalla.json 4
