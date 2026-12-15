#!/usr/bin/env bash
# Local орчныг шалгана. Алдаа гарвал засах зааврыг docs/17-local-development.md-ээс үз.
set -u
ok(){ printf '  [OK]   %s\n' "$1"; }; warn(){ printf '  [АНХААР] %s\n' "$1"; }; fail(){ printf '  [АЛДАА] %s\n' "$1"; FAILED=1; }
FAILED=0
echo "GPS local орчны шалгалт"

command -v docker >/dev/null && ok "docker байна" || fail "docker олдсонгүй"
docker compose version >/dev/null 2>&1 && ok "docker compose байна" || fail "docker compose олдсонгүй"

if grep -qi microsoft /proc/version 2>/dev/null; then
  ok "WSL2 дотор ажиллаж байна"
  case "$(pwd)" in
    /mnt/*) fail "Код Windows дискэн дээр (/mnt/...) байна — WSL-ийн ~/ дотор clone хийнэ үү (I/O хэд дахин удаан)";;
    *) ok "Код Linux файлын системд байна";;
  esac
fi

MEM_GB=$(awk '/MemTotal/ {printf "%d", $2/1024/1024}' /proc/meminfo 2>/dev/null || echo 0)
if [ "$MEM_GB" -ge 14 ]; then ok "Санах ой ${MEM_GB} GB"; elif [ "$MEM_GB" -ge 8 ]; then warn "Санах ой ${MEM_GB} GB — зөвхөн 'make dev-up' (суурь) хангалттай"; else fail "Санах ой ${MEM_GB} GB — хэт бага"; fi

for p in 5432 6432 6379 8180 9092 8123 8000 8082 8333 3000; do
  if (exec 3<>/dev/tcp/127.0.0.1/$p) 2>/dev/null; then exec 3>&-; warn "Порт $p ашиглагдаж байна (манай контейнер биш бол зөрчилдөнө)"; fi
done

# Ачаалал: санах ой дутвал swap → диск I/O дүүрч Kafka/ClickHouse хэдэн арван секунд хариу өгөхгүй болно.
AVAIL_MB=$(awk '/MemAvailable/ {printf "%d", $2/1024}' /proc/meminfo 2>/dev/null || echo 0)
if [ "$AVAIL_MB" -ge 3072 ]; then ok "Чөлөөт санах ой ${AVAIL_MB} MB"; else warn "Чөлөөт санах ой ${AVAIL_MB} MB — доорх Gradle процесс эсвэл 'make dev-down'-оор чөлөөлнө үү"; fi
if [ -r /proc/pressure/io ]; then
  IO_FULL=$(awk '/^full/ {split($3,a,"="); printf "%d", a[2]}' /proc/pressure/io)
  if [ "${IO_FULL:-0}" -lt 20 ]; then ok "Диск I/O дарамт ${IO_FULL}% (60 сек)"; else warn "Диск I/O дарамт ${IO_FULL}% (60 сек) — Kafka/ClickHouse удааширна (swap, ClickHouse merge шалгана уу)"; fi
fi
# Error Prone-ийн javac (fork) worker-ууд Gradle daemon-ий дор хуримтлагдаж, тус бүр 200–400 MB эзэлдэг.
GW=$(pgrep -fc 'GradleWorkerMain|jdk.compiler/com.sun.tools.javac.api' 2>/dev/null || true)
if [ "${GW:-0}" -le 6 ]; then ok "Gradle worker: ${GW:-0}"; else warn "Gradle worker: ${GW} — '(cd stream && ./gradlew --stop)'; зогсохгүй бол: pkill -f GradleDaemon"; fi

for t in java node pnpm; do command -v $t >/dev/null && ok "$t: $($t --version 2>&1 | head -1)" || warn "$t олдсонгүй"; done
[ "$FAILED" -eq 0 ] && echo "Бэлэн." || { echo "Дээрх алдааг засна уу."; exit 1; }
