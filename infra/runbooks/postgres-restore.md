# PostgreSQL-ийг нөөцөөс сэргээх

Хэзээ: алдаатай устгал эсвэл migration, үндсэн сервер replica-тайгаа алдагдах, нөөц устгагдах. Нэг сервер унасан бол
энэ биш — Patroni өөрөө шилжүүлнэ (`docs/06`). Доорх тушаал бүрийг `make dr-drill` сар бүр ажиллуулж шалгадаг.
Тушаалуудыг `postgres` хэрэглэгчээр, `infra/backup/pgbackrest.conf` болон шифрийн түлхүүртэй сервер дээр.

## Шинж тэмдэг
- Харилцагч «машин, захиалга алга болсон» гэнэ; үйлдлийн бүртгэлд олон устгал; migration-ы дараа тоо зөрнө.
- Эсвэл: үндсэн сан болон replica хоёул холбогдохгүй; `pgbackrest info` нөөц олохгүй.

## Нөлөөлөл
| Осол | RPO | RTO (зорилт) |
|---|---|---|
| Алдаатай устгал | Секундээр | 1–4 цаг |
| Сервер ба бүх replica алдагдах | ≤ `archive_timeout` (60 с) | 1–4 цаг |
| Нөөцийг хорлонтойгоор устгах | Сүүлийн цэвэр мөч | 4–24 цаг |

## Шалгах команд
```bash
pgbackrest --stanza=nomada info          # сүүлийн full/diff, WAL-ийн хүрээ
pgbackrest --stanza=nomada check         # архив ажиллаж байгаа эсэх
psql -c "SELECT last_archived_time, last_failed_time, last_failed_wal FROM pg_stat_archiver"
```
Ослын мөчийг олно: үйлдлийн бүртгэл (`audit_log.at`), migration-ы лог, эсвэл серверийн лог. **UTC-ээр** бичнэ.

## Засах алхам
**0. Зогсоо.** Осол үргэлжилж байвал API-г зогсооно. Ажиллаж буй сан дээр БҮҮ сэргээ: үргэлж тусдаа хоосон сервер.

**A. Алдаатай устгал — ослын өмнөх секунд рүү:**
```bash
pgbackrest --stanza=nomada --archive-mode=off \
  --type=time --target="2026-12-24 03:15:07+00" --target-action=promote restore
pg_ctl -w start
psql -Atc "SELECT pg_is_in_recovery()"    # f болтол хүлээнэ
```
Ихэнхдээ бүх санг солихгүй: ослоос хойшхи зөв бичилт алдагдана. Хохирсон хүснэгтийн мөрийг л буцаан хуулна
(`COPY (SELECT … WHERE tenant_id = '…') TO STDOUT` → үндсэн сангийн түр хүснэгт → шалгаад `INSERT … ON CONFLICT`).
Нэхэмжлэл, үйлдлийн бүртгэлийн trigger-ийг унтраах шаардлага гарвал хоёр хүн хамт хийнэ.

**B. Сервер алдагдах — архивын төгсгөл хүртэл:**
```bash
pgbackrest --stanza=nomada --archive-mode=off restore && pg_ctl -w start
```

**C. Нөөц устгагдсан — Object Lock-той хуучин хувилбараас:** устгахаас өмнөх мөчийг өгнө.
```bash
pgbackrest --stanza=nomada --archive-mode=off --repo=1 --repo-target-time="2026-12-24 03:00:00+00" restore
```
Эхлээд нөөцлөгчийн S3 түлхүүрийг хүчингүй болгоно. Lock 35 хоног: үүнээс хожуу анзаарвал сэргээхгүй.

**D. Нэвтрэлтийн сан (`keycloak`).** `gps`-тэй нэг серверт тул A–C-ийн аль ч сэргээлтэд хамт, нэг мөчид сэргэнэ. Зөвхөн Keycloak
эвдэрсэн бол A-г тусдаа серверт хийгээд түүнийг л буцаана (Keycloak-ийг эхлээд зогсооно):
```bash
export KC_DB_PASSWORD=…                                 # Vault-аас
pg_dump -h <сэргээсэн> -Fc keycloak > kc.dump          # нууц үгийн hash, хувийн түлхүүртэй: дуусмагц устгана
psql -d postgres -c 'ALTER DATABASE keycloak RENAME TO keycloak_broken'
psql -X -v ON_ERROR_STOP=1 -d postgres -f db/postgres/bootstrap/keycloak.sql
pg_restore --exit-on-error -d keycloak kc.dump
```
Хуучин мөч рүү буцсан тул **заавал**:
- Түүнээс хойш хаасан ажилтан, жолооч дахин идэвхтэй, сольсон нууц үг, PIN хуучнаараа болсон. Үйлдлийн бүртгэлээс (`audit_log`) харж дахин
  хаана. Нууц үг алдагдсан осол байсан бол realm бүрд Sessions → «Sign out all active sessions».
- Түүнээс хойш уригдсан хүн Keycloak-д алга. Олоод дахин урина:
```bash
comm -23 <(psql -d gps -Atc "SELECT idp_subject FROM users WHERE idp_subject IS NOT NULL" | sort) \
         <(psql -d keycloak -Atc "SELECT id FROM user_entity" | sort)
```

`--archive-mode=off` заавал: сэргээсэн сан эх сангийн архивт бичиж, түүхийг бохирдуулна. Үндсэн болгож шилжүүлэхдээ
шинэ full нөөц авч, дараа нь архивыг асаана.

## Баталгаажуулах
```bash
psql -X -f infra/backup/pg-fingerprint.sql      # хүснэгт бүрийн мөр, hash; эх/өмнөх хуулгатай diff
psql -X -At -f db/postgres/checks/rls.sql       # хоосон байх ёстой
```
- Sequence 0–32-оор урагш байж болно (WAL-д урьдчилж бичигддэг) — хэвийн. Ухарсан бол зогсоо.
- Keycloak асаж, ажилтан хуучин нууц үгээрээ, жолооч PIN-ээрээ нэвтрэх.
- `purge` процессыг асааж `purge_resurrected_tenants` 0 эсэх: устгасан байгууллага буцаж ирсэн бол `tenant-purge.md`.
- API асаж, `/v1/me` 200 өгөх; нэг харилцагчийн машины тоо таарах.

## Буцаах
Эх санг сэргээлт дуусаж, баталгаажтал устгахгүй. Сэргээсэн серверийг унтраахад л буцсан болно.

## Хариуцагч
Дуудлагын инженер эхлүүлж, DBA баталгаажуулна. C тохиолдолд аюулгүй байдлын хариуцагч заавал. Дүнг `restore-drills.md`-д бичнэ.
