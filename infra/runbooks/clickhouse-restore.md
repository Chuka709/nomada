# ClickHouse-ийг нөөцөөс сэргээх

Хэзээ: сар (partition), хүснэгт эсвэл бүх сан устсан, эвдэрсэн. Нэг replica унасан бол энэ биш — бусдаасаа өөрөө нөхнө.
`make dr-drill ONLY=clickhouse` доорх тушаалуудыг шалгадаг.

## Шинж тэмдэг
Маршрутын түүх, тайлан хоосон эсвэл дутуу; `system.parts`-д тухайн сар алга; checksum-ийн алдаа.

## Нөлөөлөл
Өдөр бүрийн нэмэлт нөөц тул RPO ≤ 24 цаг, RTO 1–4 цаг. Сүүлийн 24 цагийг Kafka (7 хоног)-аас дахин уншуулж нөхнө.
Сүүлийн байршил (Valkey), анхааруулга, PostgreSQL-д нөлөөгүй.

## Шалгах команд
```sql
SELECT partition_id, sum(rows), max(modification_time) FROM system.parts
 WHERE database = 'gps' AND table = 'positions' AND active GROUP BY 1 ORDER BY 1;
SELECT name, status, error, end_time FROM system.backups ORDER BY end_time DESC LIMIT 5;
```

## Засах алхам
Нөөц шифртэй. Сэргээх серверт `infra/backup/clickhouse-disk.xml` (`config.d/`-д), сангийн хаяг, **сейфээс авсан
түлхүүр** (`CH_BACKUP_CIPHER_KEY`) хэрэгтэй. `<нөөц>` = `Disk('backup_encrypted', '<багц>/<full|incr-цаг>')`; жагсаалт:
`/backup/clickhouse.sh list`. Нэмэлт нөөц суурь full-ээ өөрөө олно: багцын аль нэгийг гараар бүү устга.

**A. Нэг сар:** үлдсэн мөр байвал эхлээд тэр сарыг `DROP PARTITION ID` (эс бөгөөс давхардана).
```sql
RESTORE TABLE gps.positions PARTITION ID '202612' FROM <нөөц> SETTINGS allow_non_empty_tables = true;
```
**B. Бүх сан (хоосон серверт):**
```sql
RESTORE DATABASE gps FROM <нөөц>;
```
Хэрэглэгч, эрх нь тохиргооны файлд (`users.d`) тул нөөцөд байхгүй — Git-ээс.

**C. Нөөц өөрөө устгагдсан:** Object Lock-ийн 35 хоногийн дотор, устгахын өмнөх мөчөөр (UTC) буцааж тавиад A эсвэл B:
```bash
/backup/clickhouse.sh recover 2026-12-24T03:00:00Z
```
**`DATA_ENCRYPTION_ERROR`:** түлхүүр буруу. Түлхүүр сольсон бол хуучин нь ч хэрэгтэй (доор).

**Түлхүүр солих** (алдагдсан сэжигтэй, эсвэл жил бүр): шинэ түлхүүр `openssl rand -hex 32` → сейф → `config.d/`-д
`infra/drill/clickhouse-key2.xml`-тэй ижил файл нэмж, ClickHouse-ийг дахин асаана. Хуучин түлхүүрийг **сүүлийн хуучин нөөц
хасагдтал (≥ 45 хоног: шинэ нэмэлт нөөц хуучин full-д суурилсан байж болно)** тохиргоо, сейфээс бүү хас. Алдагдсан түлхүүр хуучин нөөцийг нээсэн хэвээр.

Дараа нь `stream`-ийг сүүлийн нөөцийн цагаас Kafka-г дахин уншуулна; давхардлыг ReplacingMergeTree арилгана.

## Баталгаажуулах
`clickhouse-client < infra/backup/ch-fingerprint.sql | sort`-ыг эх/өмнөх хуулгатай diff. Merge мөрийн тоог өөрчилдөг тул
харьцуулах зуур `SYSTEM STOP MERGES` (сэргээсний **дараа**: шинэ хүснэгтэд өмнөх тушаал үйлчлэхгүй), дараа нь **заавал** `SYSTEM START MERGES`.

## Буцаах
A: сэргээсэн сарыг `DROP PARTITION ID`. B: сэргээсэн серверийг ашиглахгүй орхино; нөөц өөрчлөгдөхгүй.

## Хариуцагч
Дуудлагын инженер; ClickHouse-ийн DBA дэмжлэг нээлттэй (`docs/09`).
