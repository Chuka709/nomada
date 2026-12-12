---
name: tenant-isolation-review
description: Шинэ болон өөрчлөгдсөн API endpoint, SQL/ClickHouse асуулга, Centrifugo сувгийг tenant тусгаарлалтын талаас шалгах үед ашиглана.
---
Өөрчлөгдсөн файл бүрд шалга:
- PostgreSQL: RLS идэвхтэй хүснэгт, `SET app.tenant_id` хийгдсэн эсэх; RLS-ийг тойрох service role ашиглаагүй эсэх.
- ClickHouse: асуулга бүрт `tenant_id` шүүлтүүр + unit ACL нэмэгдсэн эсэх (API давхаргад).
- Unit/бүлгийн ACL: хэрэглэгчийн эрхгүй unit-ийн өгөгдөл буцахгүй эсэх.
- Centrifugo: суваг JWT-д зааснаар хязгаарлагдсан эсэх.
- Тест: өөр tenant-ийн ID-ээр дуудахад 403/404 буцаах тест бичсэн эсэх.
Олдсон асуудлыг файл:мөрөөр жагсааж, засах санал өг.


## Нэмэлт шалгалт (гүйцэтгэл + pooler)
- Policy-ийн багана индекстэй юу? Policy доторх функц `(select …)`-ээр боогдсон уу?
- Хүснэгт `FORCE ROW LEVEL SECURITY`-тэй, `USING` болон `WITH CHECK` хоёулаа байна уу?
- Код `withTenant()`-аас гадуур санд хандаж байна уу? Энгийн `SET` (LOCAL биш) байна уу?
- Endpoint-д «өөр tenant-ийн ID → 404» тест байна уу?
