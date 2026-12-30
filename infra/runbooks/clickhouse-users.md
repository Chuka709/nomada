# ClickHouse хэрэглэгч: тавих, шалгах, нууц үг солих

Тохиргоо: `infra/clickhouse/users.xml`. Процесс бүр өөрийн нэрээр, зөвхөн хэрэгтэй эрхтэй холбогдоно.

| Хэрэглэгч | Хэн | Эрх | Процессын тохиргоо |
|---|---|---|---|
| `gps_ingest` | stream | зөвхөн бичнэ | `CH_USER`, `CH_PASSWORD` |
| `gps_api` | харилцагчийн API | зөвхөн уншина, байгууллага бүрд квоттой | `CLICKHOUSE_USER`, `CLICKHOUSE_PASSWORD` |
| `gps_reports` | reports, dispatch | байршил уншина, пакетын зөвхөн тоо | `REPORTS_CLICKHOUSE_USER`, `…_PASSWORD` |
| `gps_admin` | админ API | зөвхөн танигдаагүй пакет | `ADMIN_CLICKHOUSE_USER`, `…_PASSWORD` |
| `gps_purge` | purge | мөр устгана, байршил уншихгүй | `PURGE_CLICKHOUSE_USER`, `…_PASSWORD` |
| `gps_backup` | нөөцлөлт | нөөцөлнө, уншихгүй, сэргээхгүй | `CH_USER`, `CH_PASSWORD` |
| `gps_migrate` | хувилбар гаргах үед | хүснэгт өөрчилнө | dbmate-ийн хаяг |
| `gps_dba` | хүн | бүгд, зөвхөн серверийн дотроос | — |

## Шинж тэмдэг
- Шинэ ClickHouse сервер тавьж байна, эсвэл нууц үг задарсан байж болзошгүй.
- Процессын логт `AUTHENTICATION_FAILED` (516) эсвэл `ACCESS_DENIED` (497).

## Нөлөөлөл
- `gps_ingest`: шинэ байршил түүхэнд орохгүй, Kafka-д хүлээнэ. Алдагдахгүй.
- `gps_api`, `gps_reports`: түүх, тайлан гарахгүй. Газрын зургийн одоогийн байршил ажиллана.
- `gps_backup`: нөөцлөлтийн анхааруулга ирнэ.

## Шалгах команд
Сервер дээр, `gps_dba`-аар:
```bash
clickhouse-client -u gps_dba --password -q "SELECT name, storage FROM system.users"
clickhouse-client -u gps_dba --password -q "SHOW GRANTS FOR gps_api"
```
`default`, `gps` нэртэй хэрэглэгч байх ёсгүй.

## Засах алхам
**Анх тавих:**
1. Хэрэглэгч бүрд `openssl rand -hex 32`-оор нууц үг үүсгэж, нууцын санд хадгална.
2. Серверийн орчинд `CH_<DBA|MIGRATE|INGEST|API|REPORTS|ADMIN|PURGE|BACKUP>_PASSWORD_SHA256`-г өгнө:
   `printf %s "$НУУЦ_ҮГ" | sha256sum`. Нууц үгийг өөрийг нь серверт өгөхгүй.
3. `CH_CLIENT_NETWORK`: манай процессууд байрлах дотоод сүлжээ, жишээ `10.20.0.0/16`. `::/0`, `0.0.0.0/0` тавихгүй.
4. `users.xml`-ийг `/etc/clickhouse-server/users.d/`-д тавина. Docker image-ийн `CLICKHOUSE_USER`, `CLICKHOUSE_PASSWORD`-г өгөхгүй,
   `CLICKHOUSE_SKIP_USER_SETUP=1` өгнө: эс бөгөөс image өөрөө бүх эрхтэй хэрэглэгч нэмнэ.
5. Сан үүсгэнэ: `clickhouse-client -u gps_dba --password -q "CREATE DATABASE gps"`. Дараа нь migration-ийг `gps_migrate`-ээр.

**Нууц үг солих:** шинэ hash-ийг серверийн орчинд өгч серверийг дахин асаана, тэр процессын нууц үгийг сольж дахин асаана. Завсарт нь
тэр процесс холбогдохгүй; `gps_ingest`-ийн өгөгдөл Kafka-д хүлээнэ.

**497 алдаа:** шинэ код шинэ хүснэгт, багана уншиж байна. Эрхийг `users.xml` ба `infra/local/clickhouse/users.d/`-д хоёуланд нь нэмнэ.
Серверт шууд `GRANT` өгөхгүй: дараагийн асалтад алга болно.

## Баталгаажуулах
`scripts/ci/clickhouse-users.py` түр сервер дээр хэрэглэгч бүрийн чадах, чадахгүйг шалгана (CI-д ажиллана). Production-д: шинэ байршил
түүхэнд орж, нэг тайлан гарч, дараагийн нөөцлөлт амжилттай болно.

## Буцаах
Өмнөх `users.xml`, өмнөх hash-ийг буцааж тавиад серверийг дахин асаана.

## Хариуцагч
Дуудлагын инженер.
