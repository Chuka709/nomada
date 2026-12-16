#!/usr/bin/env bash
# make test-int — integration тест. Дэлгэрэнгүй: docs/17-local-development.md («Тест ба local орчин»), docs/11, docs/14.
#
# Integration тест compose-ийг ашиглахгүй: Testcontainers өөрийн тусгаарлагдсан контейнерийг асаана (CI-тэй адил).
# Тиймээс 'make dev-up' шаардлагагүй, зөвхөн Docker хэрэгтэй.
#
# Модулийн гэрээ (модуль үүсэхэд скрипт автоматаар олно):
#   TS  (api/, web/):     package.json "test:int"          → pnpm run test:int   (Vitest/Jest + Testcontainers, docs/14)
#   Java (gateway/, stream/): ./gradlew → test (Testcontainers-тэй `*IntegrationTest` багтана),  ./mvnw → verify
# TS модульд `test/int/` байхгүй бол (web/) алгасна. `test/int/` байгаа ч "test:int" алга эсвэл Java модульд
# build хэрэгсэл алга бол алдаа гэж үзнэ.
#
# Local дээр контейнер дахин ашиглахыг (testcontainers.reuse.enable=true) ~/.testcontainers.properties-д
# өөрөө асааж болно; CI-д хэзээ ч (docs/17).
#
# Хэрэглээ: ./scripts/dev/test-int.sh [module ...]     жишээ: ./scripts/dev/test-int.sh api stream
set -euo pipefail
. "$(dirname "$0")/lib.sh"

ALL_MODULES=(gateway stream api web)
case "${1:-}" in -h|--help) sed -n '2,18p' "$0"; exit 0;; esac
MODULES=("$@"); [ ${#MODULES[@]} -eq 0 ] && MODULES=("${ALL_MODULES[@]}")
for m in "${MODULES[@]}"; do
  [[ " ${ALL_MODULES[*]} " == *" $m "* ]] || die "Танигдаагүй модуль: $m (${ALL_MODULES[*]})"
done

echo "GPS integration тест (Testcontainers)"
require_docker
ok "Docker ажиллаж байна"
if ! grep -qs '^testcontainers.reuse.enable=true' "$HOME/.testcontainers.properties"; then
  info "Контейнер дахин ашиглах идэвхгүй (заавал биш, local-д хурдасгана — docs/17)"
fi

FOUND=0; FAILED=()
for m in "${MODULES[@]}"; do
  dir="$ROOT/$m"
  [ -d "$dir" ] || continue
  FOUND=1
  if [ -x "$dir/gradlew" ]; then
    # Gateway, stream: Testcontainers-тэй тест (`*IntegrationTest`) `test` task-д багтдаг — тусдаа task алга.
    cmd=(./gradlew test)
  elif [ -x "$dir/mvnw" ]; then
    cmd=(./mvnw -B verify)
  elif [ -f "$dir/package.json" ] && grep -q '"test:int"[[:space:]]*:' "$dir/package.json"; then
    cmd=(pnpm run test:int)
  elif [ -f "$dir/package.json" ] && [ ! -d "$dir/test/int" ]; then
    # Integration тестгүй TS модуль (web/ — зөвхөн unit тест, API-г mock-лоно) — алдаа биш.
    info "$m: integration тест алга (test/int/ байхгүй) — алгасав"
    continue
  else
    printf '  [АЛДАА] %s/: integration тестийн команд олдсонгүй (энэ файлын толгой дахь гэрээ)\n' "$m" >&2
    FAILED+=("$m"); continue
  fi
  info "$m: ${cmd[*]}"
  if (cd "$dir" && "${cmd[@]}"); then ok "$m"; else FAILED+=("$m"); fi
done

if [ "$FOUND" -eq 0 ]; then
  not_yet "Тестлэх модуль алга: ${MODULES[*]} хараахан үүсээгүй" "docs/phases/phase-0.md («Инженерийн суурь»), CLAUDE.md («Repo бүтэц»)"
  exit "$EXIT_NOT_YET"
fi
[ ${#FAILED[@]} -eq 0 ] || die "Амжилтгүй: ${FAILED[*]}"
echo "Бүх integration тест давлаа."
