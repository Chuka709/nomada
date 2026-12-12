# ADR-0001: Телеметрийг ClickHouse-д хадгална
- Төлөв: санал (Шат 0-д батлана)
- Огноо: 2026-11-12

## Шийдвэр
Байршил, мэдрэгч, аялал, үйл явдлыг ClickHouse ReplicatedMergeTree-д; ORDER BY (tenant_id, unit_id, device_time), сараар partition, TTL 2 жил.

## Хувилбарууд
TimescaleDB (тэрбум мөрт агрегац удаан; 30k-аас бага unit бол нөөц хувилбар), Cassandra/ScyllaDB (аналитик сул), MySQL (Navixy/Traccar-ын сул тал).

## Үр дагавар
DBA-д ClickHouse туршлага хэрэгтэй; цэгийн update/delete-ийг partition/lightweight delete-ээр.

Дэлгэрэнгүй: docs/02-architecture.md, docs/01-competitor-research.md
