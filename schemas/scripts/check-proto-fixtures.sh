#!/usr/bin/env bash
# fixtures/proto/*.json-ийг Protobuf схемийн эсрэг шалгана.
# `buf convert` танигдаагүй талбарыг чимээгүй хаядаг тул JSON → binary → JSON
# хувиргаад эх файлтай харьцуулна: ялгаа = буруу талбар эсвэл төрөл.
# Файлын нэр: <message>.<тайлбар>.json, <message> нь snake_case.
set -euo pipefail
cd "$(dirname "$0")/.."

BUF_IMAGE="${BUF_IMAGE:?BUF_IMAGE тохируулаагүй (Makefile-аас ажиллуулна уу)}"
buf() { docker run --rm -u "$(id -u):$(id -g)" -e XDG_CACHE_HOME=/tmp/.cache \
  -v "$PWD:/workspace" -w /workspace "$BUF_IMAGE" "$@"; }

declare -A TYPES=(
  [raw_packet]=nomada.telemetry.v1.RawPacket
  [telemetry_record]=nomada.telemetry.v1.TelemetryRecord
  [undecoded_packet]=nomada.telemetry.v1.UndecodedPacket
  [device_registry_entry]=nomada.device.v1.DeviceRegistryEntry
)

fail=0
for f in fixtures/proto/*.json; do
  key="$(basename "$f" | cut -d. -f1)"
  type="${TYPES[$key]:-}"
  if [ -z "$type" ]; then echo "✗ $f: '$key' гэсэн message бүртгэлгүй"; fail=1; continue; fi
  out="$(buf convert --type "$type" --from "$f" --to -#format=json)" || { echo "✗ $f: хөрвүүлж чадсангүй"; fail=1; continue; }
  if python3 - "$f" "$out" <<'PY'
import json, sys
src = json.load(open(sys.argv[1]))
out = json.loads(sys.argv[2])
def norm(v):
    # proto JSON нь бүхэл тоон double-ийг 1350, 1350.0 гэж ялгахгүй.
    if isinstance(v, dict): return {k: norm(x) for k, x in v.items()}
    if isinstance(v, list): return [norm(x) for x in v]
    if isinstance(v, float) and v.is_integer(): return int(v)
    return v
def drop_defaults(v):
    # proto3 анхдагч утга (0, false, "") JSON-д гарахгүй.
    if isinstance(v, dict):
        return {k: drop_defaults(x) for k, x in v.items() if x not in (0, False, "", None)}
    return v
a, b = drop_defaults(norm(src)), drop_defaults(norm(out))
if a != b:
    print(json.dumps({"expected": a, "got": b}, ensure_ascii=False, indent=1)[:2000])
    sys.exit(1)
PY
  then echo "✓ $f ($type)"; else echo "✗ $f: схемтэй таарахгүй талбар байна"; fail=1; fi
done
exit $fail
