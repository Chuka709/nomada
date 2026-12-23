# scripts/dev/*.sh-ийн нийтлэг функцууд. Шууд ажиллуулахгүй — `. "$(dirname "$0")/lib.sh"`.
# Гарах код: 0 = амжилттай, 1 = алдаа, 3 = энэ алхмын код хараахан бичигдээгүй (Шат 0).

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
COMPOSE_FILE="$ROOT/infra/local/compose.yaml"
EXIT_NOT_YET=3

info(){ printf '  [..]   %s\n' "$1"; }
ok(){   printf '  [OK]   %s\n' "$1"; }
warn(){ printf '  [АНХААР] %s\n' "$1"; }
die(){  printf '  [АЛДАА] %s\n' "$1" >&2; exit 1; }

# not_yet <юу дутуу> <аль баримтад заасан>
not_yet(){
  printf '  [ХИЙГДЭЭГҮЙ] %s\n' "$1"
  [ -n "${2:-}" ] && printf '               Үзэх: %s\n' "$2"
}

compose(){ docker compose -f "$COMPOSE_FILE" "$@"; }

require_docker(){
  command -v docker >/dev/null || die "docker олдсонгүй — make dev-doctor"
  # `docker info` биш: Docker Desktop-ийн plugin бүрийг ачаалдаг, нэг нь гацвал хугацаагүй хүлээнэ.
  docker version --format '{{.Server.Version}}' >/dev/null 2>&1 || die "Docker ажиллахгүй байна — Docker Desktop-ийг асаана уу (WSL integration: Ubuntu-20.04)"
}

# service_running <нэр> — compose-ийн сервис ажиллаж байгаа эсэх
service_running(){ compose ps --status running --services 2>/dev/null | grep -qx "$1"; }

# port_open <host> <port>
port_open(){ (exec 3<>"/dev/tcp/$1/$2") 2>/dev/null && { exec 3>&-; return 0; }; return 1; }
