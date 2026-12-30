#!/usr/bin/env python3
"""Production-ий ClickHouse хэрэглэгчдийг (infra/clickhouse/users.xml) түр сервер дээр шалгана. Docker хэрэгтэй.

1. Local-ийн хэрэглэгчидтэй эрх, хязгаар, квот нь ижил (API-ийн интеграцийн тест local-ийнхоор явдаг).
2. Migration, бичилт, уншилт, устгал, нөөцлөлт тус бүр өөрийн хэрэглэгчээр ажиллана.
3. Бусдын ажлыг хийж чадахгүй.
"""
import hashlib
import pathlib
import re
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
import xml.etree.ElementTree as ET

ROOT = pathlib.Path(__file__).resolve().parents[2]
PROD = ROOT / "infra/clickhouse/users.xml"
LOCAL = ROOT / "infra/local/clickhouse"
NAME = f"nomada-chusers-{uuid.uuid4().hex[:8]}"
IMAGE = re.search(r"clickhouse/clickhouse-server:\S+", (ROOT / "infra/local/compose.yaml").read_text("utf8")).group(0)
DBMATE = re.search(r"ghcr\.io/amacneil/dbmate:[^\s\"'}]+", (ROOT / "scripts/dev/db-migrate.sh").read_text("utf8")).group(0)
ROLES = ["dba", "migrate", "ingest", "api", "reports", "admin", "purge", "backup"]
TABLES = ["positions", "raw_packets", "undecoded_packets", "device_connections"]
T1, T2 = "00000000-0000-7000-8000-000000000001", "00000000-0000-7000-8000-000000000002"
# Нөөцлөлтийн S3 дискний оронд серверийн дотоод диск.
DISK = """<clickhouse><storage_configuration><disks><backup_encrypted><type>local</type><path>/var/lib/clickhouse/bk/</path>
</backup_encrypted></disks></storage_configuration><backups><allowed_disk>backup_encrypted</allowed_disk></backups></clickhouse>"""

failures = []


def check(what, ok, detail=""):
    print(("  ok   " if ok else "  АЛДАА ") + what + ("" if ok else f": {detail[:300]}"))
    if not ok:
        failures.append(what)


def docker(*args, stdin=None):
    r = subprocess.run(["docker", *args], input=stdin, capture_output=True, text=True, timeout=120, stdin=None if stdin else subprocess.DEVNULL)
    if r.returncode:
        raise RuntimeError(f"docker {args[0]}: {r.stderr.strip()[-600:]}")
    return r.stdout.strip()


def tree(el):
    """Тайлбар, зай, дараалал хамаарахгүй харьцуулалт."""
    return el.tag, (el.text or "").strip(), sorted(tree(c) for c in el)


def same_as_local():
    prod = ET.parse(PROD).getroot()
    for f in sorted((LOCAL / "users.d").glob("gps-*.xml")):
        local = ET.parse(f).getroot()
        for user in local.find("users"):
            twin = prod.find(f"users/{user.tag}")
            grants = lambda u: sorted(q.text for q in u.iter("query"))
            check(f"{user.tag}: эрх local-тай ижил", twin is not None and grants(user) == grants(twin), f.name)
            check(f"{user.tag}: квот local-тай ижил", twin is not None and user.findtext("quota") == twin.findtext("quota"))
        for kind in ("profiles", "quotas"):
            for el in local.find(kind) or []:
                twin = prod.find(f"{kind}/{el.tag}")
                check(f"{el.tag}: {kind} local-тай ижил", twin is not None and tree(el) == tree(twin), f.name)
    check("файлд ил нууц үг алга", "<password>" not in PROD.read_text("utf8"))


class Server:
    def __init__(self):
        env = [f"CH_{r.upper()}_PASSWORD_SHA256={hashlib.sha256(r.encode()).hexdigest()}" for r in ROLES]
        cid = docker(
            "create", "--name", NAME, "-m", "1500m", "-p", "127.0.0.1::8123", "-e", "CLICKHOUSE_SKIP_USER_SETUP=1", "-e", "CH_CLIENT_NETWORK=172.16.0.0/12",
            *[x for e in env for x in ("-e", e)],
            "-v", f"{PROD}:/etc/clickhouse-server/users.d/users.xml:ro",
            "-v", f"{LOCAL}/config.d/network.xml:/etc/clickhouse-server/config.d/network.xml:ro",
            "-v", f"{LOCAL}/config.d/low-memory.xml:/etc/clickhouse-server/config.d/low-memory.xml:ro",
            "--entrypoint", "bash", IMAGE, "-c", 'printf "%s" "$0" > /etc/clickhouse-server/config.d/disk.xml; exec /entrypoint.sh', DISK,
        )
        docker("start", cid)
        for _ in range(60):
            try:
                self.url = "http://" + docker("port", NAME, "8123").splitlines()[0]
                urllib.request.urlopen(self.url + "/ping", timeout=2).read()
                break
            except (OSError, RuntimeError):
                time.sleep(1)
        else:
            raise RuntimeError("ClickHouse ассангүй:\n" + docker("logs", "--tail", "20", NAME))
        self.ip = docker("inspect", "-f", "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}", NAME)

    def dba(self, sql):
        return docker("exec", "-i", NAME, "clickhouse-client", "-u", "gps_dba", "--password", "dba", "--multiquery", stdin=sql)

    def http(self, role, sql, password=None, **params):
        url = f"{self.url}/?" + urllib.parse.urlencode({"database": "gps", "wait_end_of_query": 1, **params})
        user = role if role == "default" else f"gps_{role}"
        req = urllib.request.Request(url, sql.encode(), {"X-ClickHouse-User": user, "X-ClickHouse-Key": role if password is None else password})
        try:
            return True, urllib.request.urlopen(req, timeout=30).read().decode()
        except urllib.error.HTTPError as e:
            return False, f"{e.headers.get('X-ClickHouse-Exception-Code')} {e.read().decode()}"

    def can(self, role, what, sql, expect=None, **params):
        ok, text = self.http(role, sql, **params)
        check(f"gps_{role} чадна: {what}", ok and (expect is None or text.strip() == expect), text)
        return text

    def cannot(self, role, what, sql, **params):
        ok, text = self.http(role, sql, **params)
        # 497 ACCESS_DENIED: өөр алдаагаар (бичиглэл) унасан нь эрхийн шалгалт биш.
        check(f"gps_{role} чадахгүй: {what}", not ok and text.startswith("497 "), text)


def behaviour(s):
    ok, text = s.http("default", "SELECT 1", password="")
    check("нууц үггүй default хэрэглэгч алга", not ok, text)
    ok, text = s.http("dba", "SELECT 1")
    check("gps_dba серверийн гаднаас нэвтрэхгүй", not ok, text)
    ok, text = s.http("api", "SELECT 1", password="wrong")
    check("буруу нууц үгээр нэвтрэхгүй", not ok, text)

    s.dba("CREATE DATABASE gps")
    subprocess.run(
        ["docker", "run", "--rm", "-v", f"{ROOT}/db/clickhouse/migrations:/m:ro", DBMATE, "--url", f"clickhouse://gps_migrate:migrate@{s.ip}:9000/gps",
         "--migrations-dir", "/m", "--no-dump-schema", "up"], check=True, stdin=subprocess.DEVNULL, timeout=120, stdout=subprocess.DEVNULL)
    count = str(len(list((ROOT / "db/clickhouse/migrations").glob("*.sql"))))
    check("gps_migrate чадна: бүх migration", s.dba("SELECT count() FROM gps.schema_migrations") == count)

    for t in TABLES:
        cols = s.dba(f"SELECT name FROM system.columns WHERE database = 'gps' AND table = '{t}'").split()
        row = {"tenant_id": T1, "unit_id": T1}
        body = "{" + ", ".join(f'"{k}": "{v}"' for k, v in row.items() if k in cols) + "}"
        s.can("ingest", f"{t} бичих", f"INSERT INTO {t} FORMAT JSONEachRow {body}")
        s.cannot("ingest", f"{t} унших", f"SELECT count() FROM {t}")
        for role in ("api", "reports", "admin", "purge", "backup"):
            s.cannot(role, f"{t} бичих", f"INSERT INTO {t} FORMAT JSONEachRow {body}")
            s.cannot(role, f"{t} хүснэгт устгах", f"DROP TABLE {t}")
        s.can("api", f"{t} унших", f"SELECT * FROM {t} FORMAT Null", readonly=2, quota_key=T1, max_execution_time=10)
        s.cannot("api", f"{t} мөр устгах", f"ALTER TABLE {t} DELETE WHERE 1")
        s.cannot("backup", f"{t} унших", f"SELECT count() FROM {t}")
    ok, text = s.http("api", "SELECT 1", max_memory_usage=10**12)
    check("gps_api чадахгүй: санах ойн хязгаараа өсгөх", not ok and text.startswith("452 "), text)
    check("квот байгууллага бүрд", s.dba("SELECT count() FROM system.quotas_usage WHERE quota_name = 'gps_api' AND quota_key = '%s'" % T1) != "0")

    s.can("reports", "байршил унших", "SELECT * FROM positions FORMAT Null")
    s.can("reports", "пакет тоолох", "SELECT tenant_id, unit_id, max(received_at) FROM raw_packets GROUP BY 1, 2 FORMAT Null")
    s.cannot("reports", "пакетын агуулга", "SELECT * FROM raw_packets")
    s.can("admin", "танигдаагүй пакет унших", "SELECT * FROM undecoded_packets FORMAT Null")
    s.cannot("admin", "байршил унших", "SELECT count() FROM positions")
    s.cannot("admin", "түүхий пакет унших", "SELECT count() FROM raw_packets")

    s.can("ingest", "хоёр дахь байгууллага", f'INSERT INTO positions FORMAT JSONEachRow {{"tenant_id": "{T2}", "unit_id": "{T2}"}}')
    s.can("purge", "холболтын түүх устгах", f"ALTER TABLE device_connections DELETE WHERE tenant_id = toUUID('{T1}') SETTINGS mutations_sync = 1")
    s.cannot("purge", "байршил унших", "SELECT latitude FROM positions")
    s.can("purge", "байгууллагын мөр устгах", f"ALTER TABLE positions DELETE WHERE tenant_id = toUUID('{T1}') SETTINGS mutations_sync = 1")
    s.can("purge", "үлдсэнийг тоолох", f"SELECT count() FROM positions WHERE tenant_id = toUUID('{T1}')", "0")
    s.can("purge", "нөгөө байгууллага хэвээр", f"SELECT count() FROM positions WHERE tenant_id = toUUID('{T2}')", "1")
    s.can("purge", "устгалын явц", "SELECT count(), max(latest_fail_reason) FROM system.mutations WHERE database = 'gps' AND table = 'positions' AND command LIKE '%' AND NOT is_done FORMAT Null")

    # infra/backup/clickhouse.sh-тэй ижил тушаалууд.
    def backup(name, base=""):
        s.can("backup", f"нөөцлөх ({name})", f"BACKUP DATABASE gps TO Disk('backup_encrypted', '{name}') SETTINGS {base}id = '{name}' ASYNC", max_execution_time=0)
        for _ in range(40):
            row = s.http("backup", f"SELECT status, error FROM system.backups WHERE id = '{name}' FORMAT TSV")[1]
            if not row.startswith("CREATING"):
                break
            time.sleep(0.5)
        check(f"нөөц бүтсэн ({name})", row.startswith("BACKUP_CREATED"), row)

    backup("full")
    backup("incr", "base_backup = Disk('backup_encrypted', 'full'), ")
    s.cannot("backup", "сэргээх", "RESTORE TABLE gps.positions AS gps.stolen FROM Disk('backup_encrypted', 'full')")
    s.dba("RESTORE TABLE gps.positions AS gps.restored FROM Disk('backup_encrypted', 'incr') FORMAT Null")
    check("gps_dba чадна: сэргээх", s.dba("SELECT count() FROM gps.restored") == "1")

    for role in ROLES[1:]:
        s.cannot(role, "хэрэглэгч үүсгэх", "CREATE USER intruder")
        s.cannot(role, "гадагш хандах", "SELECT * FROM url('http://127.0.0.1:1/', CSV, 'a String')")
    s.dba("SYSTEM FLUSH LOGS")
    for role in ("ingest", "api", "reports", "admin", "purge", "backup"):
        s.cannot(role, "хүснэгт үүсгэх", "CREATE TABLE gps.intruder (a UInt8) ENGINE = MergeTree ORDER BY a")
        s.cannot(role, "бусдын асуулга харах", "SELECT count() FROM system.query_log")


def main():
    same_as_local()
    try:
        behaviour(Server())
    finally:
        subprocess.run(["docker", "rm", "-f", "-v", NAME], capture_output=True, stdin=subprocess.DEVNULL, timeout=60)
    if failures:
        sys.exit(f"{len(failures)} шалгалт унав")
    print("Бүгд хэвийн")


main()
