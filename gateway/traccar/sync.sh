#!/usr/bin/env bash
# Traccar-ийн decoder-уудыг upstream.txt-д бэхэлсэн commit-оос өөрчлөлтгүй хуулна (ADR-0003).
# src/upstream/ доторхыг гараар бүү засварла — энэ скрипт дарж бичнэ. Өөрчлөлт хэрэгтэй бол src/shim/.
# Хэрэглээ: gateway/traccar/sync.sh   (улиралд нэг удаа commit-ийг шинэчилж ажиллуулна)
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
list="$here/upstream.txt"
dest="$here/src/upstream/java"
repo="https://github.com/traccar/traccar.git"

commit="$(awk '$1 == "commit" { print $2 }' "$list")"
[[ "$commit" =~ ^[0-9a-f]{40}$ ]] || { echo "upstream.txt: commit олдсонгүй" >&2; exit 1; }
mapfile -t files < <(grep -E '^org/traccar/.+\.java$' "$list")

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
git -C "$work" init -q
git -C "$work" remote add origin "$repo"
git -C "$work" config core.sparseCheckout true
git -C "$work" config extensions.partialClone origin
printf 'src/main/java/%s\n' "${files[@]}" > "$work/.git/info/sparse-checkout"
echo LICENSE.txt >> "$work/.git/info/sparse-checkout"
# Гадагш дуудлага бүр timeout-той (CLAUDE.md).
timeout 300 git -C "$work" fetch -q --depth=1 --filter=blob:none origin "$commit"
timeout 300 git -C "$work" checkout -q FETCH_HEAD

rm -rf "$dest"
for f in "${files[@]}"; do
  install -D -m 0644 "$work/src/main/java/$f" "$dest/$f"
done
install -m 0644 "$work/LICENSE.txt" "$here/LICENSE.txt"
echo "Traccar@${commit:0:7}: ${#files[@]} файл → src/upstream/java"
