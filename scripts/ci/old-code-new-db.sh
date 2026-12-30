#!/usr/bin/env bash
# Хуучин хувилбарын код шинэ сан дээр ажиллах эсэх (ADR-0040): base-ийн integration тестийг энэ branch-ийн
# db/-тэй ажиллуулна. Deploy хийхэд migration эхэлж орж, хуучин код хэсэг хугацаанд шинэ сантай ажилладаг.
#
# Хэрэглээ: ./scripts/ci/old-code-new-db.sh <api|stream> [base ref] [api тестийн файл …]   (base: origin/main)
# Docker хэрэгтэй (Testcontainers). Ажлын хавтас, branch-д хүрэхгүй.
#
# Хуучин тест зөвхөн нэмэлт өөрчлөлтөөс болж унавал (жишээ нь эрхийн жагсаалтыг яг тоолдог) шинэ migration-д
# бичиж алгасна:  -- compat-test: test/int/<файл>.int.test.ts <шалтгаан>
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
PART="${1:-}"; [[ "$PART" =~ ^(api|stream)$ ]] || { sed -n '2,10p' "$0"; exit 2; }
BASE="$(git -C "$ROOT" merge-base "${2:-origin/main}" HEAD)"; shift; shift || true

mapfile -t NEW < <(cd "$ROOT" && { git diff --name-only --diff-filter=d "$BASE" -- db; git ls-files -o --exclude-standard -- db; } | grep '/migrations/.*\.sql$')
if [ "${#NEW[@]}" -eq 0 ]; then echo "Шинэ migration алга — шалгах зүйлгүй"; exit 0; fi

TMP="$(mktemp -d "${TMPDIR:-/tmp}/nomada-old-code.XXXXXX")"
cleanup(){ git -C "$ROOT" worktree remove --force "${TMP:?}/repo" || true; rmdir "${TMP:?}" || true; }
trap cleanup EXIT
git -C "$ROOT" worktree add --quiet --detach "$TMP/repo" "$BASE"
# Base-д байгаагүй файл нэмэгдэж, өөрчлөгдсөн нь дарагдана.
cp -R "$ROOT/db/." "$TMP/repo/db/"
echo "Код: $(git -C "$ROOT" log -1 --format='%h %s' "$BASE")"
printf 'Шинэ migration: %s\n' "${NEW[@]}"
cd "$TMP/repo/$PART"

if [ "$PART" = stream ]; then
  ./gradlew --no-daemon test --tests '*IntegrationTest'
  exit
fi
SKIP=()
while read -r file; do echo "Алгасав: $file"; SKIP+=("--exclude=$file"); done \
  < <(cd "$ROOT" && sed -nE 's/^-- compat-test:[ \t]+(test\/int\/[A-Za-z0-9._-]+)[ \t]+\S.{9,}$/\1/p' "${NEW[@]}" | sort -u)
pnpm install --frozen-lockfile --prefer-offline --silent
pnpm exec vitest run --project int ${SKIP[@]+"${SKIP[@]}"} "$@"
