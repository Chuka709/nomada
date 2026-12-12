---
name: clickhouse-schema-change
description: ClickHouse хүснэгт, materialized view, TTL, partition өөрчлөх migration бичих үед ашиглана.
---
1. `docs/adr/0001-clickhouse-telemetry.md`-ийн дүрмийг шалга: ORDER BY (tenant_id, unit_id, device_time), сараар partition.
2. Migration-ыг `ON CLUSTER`-оор, буцаах (down) алхамтай бич. Том хүснэгтэд `ALTER ... UPDATE` хэрэглэхгүй.
3. Шинэ багана нь DEFAULT-тай байх; хуучин уншигч эвдрэхгүй байх.
4. Staging-д 1 сарын өгөгдөл дээр асуулгын хугацааг өмнө/дараа хэмж.
5. Нөөцлөлтийн скрипт шинэ хүснэгтийг хамарч байгааг шалга (`docs/06-backup-dr.md`).
