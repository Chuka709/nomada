#!/usr/bin/env bash
# make dev-sim [N=200] — төхөөрөмжийн симулятор. Дэлгэрэнгүй: docs/17-local-development.md, docs/phases/phase-0.md.
#
# Зорилго (docs/17): fixtures/-ийн жинхэнэ hex пакет + бэлэн трек (Улаанбаатар, хот хоорондын зам)-ээр
# N төхөөрөмжийг local gateway рүү TCP-ээр илгээнэ.
# Горим: normal | blackbox (сүлжээ тасрах → хар хайрцаг хоослох) | late (хоцорсон мессеж) | malformed (буруу пакет).
# Шат 0-ийн шаардлага: Teltonika, GT06, Wialon IPS; 100k холболт; хар хайрцаг хоослох шуурга.
#
# Энэ скрипт зөвхөн урьдчилсан нөхцөлийг шалгаж, симуляторыг ажиллуулна. Симулятор өөрөө хараахан бичигдээгүй;
# repo бүтцэд (CLAUDE.md) байршил нь тодорхойлогдоогүй — шийдсэний дараа доорх SIM_CMD-ийг холбоно.
#
# Хэрэглээ: ./scripts/dev/simulate.sh [N] [--mode=normal] [--host=127.0.0.1] [--port=5027]
set -euo pipefail
. "$(dirname "$0")/lib.sh"

N=200; MODE=normal; HOST=127.0.0.1; PORT=5027   # 5027 = Teltonika (docs/17 портын хүснэгт)
for a in "$@"; do
  case "$a" in
    --mode=*) MODE="${a#--mode=}";;
    --host=*) HOST="${a#--host=}";;
    --port=*) PORT="${a#--port=}";;
    -h|--help) sed -n '2,14p' "$0"; exit 0;;
    ''|*[!0-9]*) die "Танигдаагүй аргумент: $a (--help)";;
    *) N="$a";;
  esac
done
[[ "$N" =~ ^[1-9][0-9]*$ ]] && [ "$N" -le 100000 ] || die "N нь 1–100000 байх ёстой: '$N'"
case "$MODE" in normal|blackbox|late|malformed) ;; *) die "Горим буруу: '$MODE' (normal|blackbox|late|malformed)";; esac

echo "GPS симулятор: N=$N, горим=$MODE, gateway=$HOST:$PORT"
MISSING=0

# fixtures/<protocol>/ — жинхэнэ hex пакет (docs/phases/phase-0.md «Судалгаа»)
if [ -d "$ROOT/fixtures" ] && [ -n "$(find "$ROOT/fixtures" -type f 2>/dev/null | head -1)" ]; then
  ok "fixtures/: $(find "$ROOT/fixtures" -mindepth 1 -maxdepth 1 -type d -printf '%f ' 2>/dev/null)"
else
  not_yet "fixtures/: төхөөрөмжийн жинхэнэ hex пакет алга" "docs/phases/phase-0.md («Загвар бүрээс жинхэнэ hex пакет → fixtures/<protocol>/»)"
  MISSING=1
fi

# Gateway (Java) компьютер дээр шууд ажиллана (docs/17 «Зарчим» 1)
if port_open "$HOST" "$PORT"; then
  ok "Gateway $HOST:$PORT сонсож байна"
else
  if [ -d "$ROOT/gateway" ]; then
    not_yet "Gateway $HOST:$PORT дээр сонсохгүй байна — gateway/-ийг асаана уу"
  else
    not_yet "Gateway: gateway/ (Java + Netty) модуль хараахан үүсээгүй" "docs/adr/0003-java-gateway-traccar-decoders.md"
  fi
  MISSING=1
fi

# Симулятор
SIM_CMD=""   # симулятор бичигдсэний дараа: жишээ нь "$ROOT/<байршил>/run" --count "$N" --mode "$MODE" ...
if [ -z "$SIM_CMD" ]; then
  not_yet "Симулятор хэрэгжээгүй (Teltonika, GT06, Wialon IPS; 100k холболт; шуурга)" "docs/phases/phase-0.md («Инженерийн суурь»)"
  MISSING=1
fi

if [ "$MISSING" -ne 0 ]; then
  echo "  Дээрх дутууг гүйцээсний дараа 'make dev-sim N=$N' ажиллана."
  exit "$EXIT_NOT_YET"
fi
exec $SIM_CMD
