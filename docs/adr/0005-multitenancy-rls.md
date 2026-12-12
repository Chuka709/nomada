# ADR-0005: Нэг сан, tenant_id + Row-Level Security
- Төлөв: санал (Шат 0-д батлана)
- Огноо: 2026-11-12

## Шийдвэр
Бүх хүснэгт tenant_id-тэй, PostgreSQL RLS, ClickHouse-д API давхаргын шүүлтүүр + row policy; tenants.parent_id-ыг одооноос бэлдэнэ (дилер ирээдүйд).

## Хувилбарууд
Tenant бүрт тусдаа сан (20k unit-д олон жижиг tenant тул удирдахад хүнд).

## Үр дагавар
Tenant тусгаарлалтын тест CI-д заавал.

Дэлгэрэнгүй: docs/07-tenancy-billing-admin.md
