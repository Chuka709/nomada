#!/usr/bin/env bash
# Гэрээний эвдрэлийг суурь салбартай харьцуулж шалгана (docs/11, docs/12).
#   Protobuf: buf breaking (FILE) — талбар устгах, дугаар/төрөл солихыг хориглоно.
#   OpenAPI:  oasdiff breaking — endpoint, талбар, required өөрчлөлтийг хориглоно.
#             Хариунд шинэ enum утга, oneOf-д шинэ төрөл нэмэх нь зөвхөн анхааруулга (README дүрэм 1): openapi/oasdiff-levels.txt.
# Хэрэглээ: check-breaking.sh [base-ref]   (анхдагч: origin/main)
set -euo pipefail
cd "$(dirname "$0")/.."

BASE="${1:-origin/main}"
BUF_IMAGE="${BUF_IMAGE:?BUF_IMAGE тохируулаагүй (Makefile-аас ажиллуулна уу)}"
OASDIFF_IMAGE="${OASDIFF_IMAGE:?OASDIFF_IMAGE тохируулаагүй}"

if ! git cat-file -e "$BASE:schemas/buf.yaml" 2>/dev/null; then
  echo "• $BASE-д schemas/ байхгүй — харьцуулах зүйлгүй, алгаслаа"
  exit 0
fi

against="$(mktemp -d)"
trap 'rm -rf "$against"' EXIT
git -C "$(git rev-parse --show-toplevel)" archive "$BASE" schemas | tar -x -C "$against"

run() { docker run --rm -u "$(id -u):$(id -g)" -e XDG_CACHE_HOME=/tmp/.cache \
  -v "$PWD:/workspace" -v "$against/schemas:/against:ro" -w /workspace "$@"; }

fail=0
echo "• Protobuf: buf breaking ($BASE-тэй)"
run "$BUF_IMAGE" breaking --against /against || fail=1

if [ -f "$against/schemas/openapi/v1/openapi.yaml" ]; then
  echo "• OpenAPI: oasdiff breaking ($BASE-тэй)"
  run "$OASDIFF_IMAGE" breaking --fail-on ERR --severity-levels /workspace/openapi/oasdiff-levels.txt \
    /against/openapi/v1/openapi.yaml /workspace/openapi/v1/openapi.yaml || fail=1
fi

[ "$fail" -eq 0 ] && echo "✓ Эвдэх өөрчлөлт алга"
exit $fail
