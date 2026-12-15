-- Бүлгийн гишүүнчлэл → outbox (unit.groups) trigger-ийн тест (ADR-0011). gps_app role-оор, бодит RLS-ийн эсрэг.
-- Нэг transaction, төгсгөлд ROLLBACK. Ажиллуулах: make db-check
\set ON_ERROR_STOP 1
BEGIN;

-- Tenant A: «Үндэс» → «Дэд», тусдаа «Бусад». Tenant B: нэг бүлэг. Гишүүнчлэлийг доор gps_app-аар оруулна.
INSERT INTO tenants (id, name, unit_limit) VALUES
  ('a2000000-0000-7000-8000-000000000001', 'UG A', 10),
  ('b2000000-0000-7000-8000-000000000001', 'UG B', 10);
INSERT INTO unit_groups (id, tenant_id, parent_id, name) VALUES
  ('a2000000-0000-7000-8000-0000000000a1', 'a2000000-0000-7000-8000-000000000001', NULL, 'Үндэс'),
  ('a2000000-0000-7000-8000-0000000000a2', 'a2000000-0000-7000-8000-000000000001',
   'a2000000-0000-7000-8000-0000000000a1', 'Дэд'),
  ('a2000000-0000-7000-8000-0000000000a3', 'a2000000-0000-7000-8000-000000000001', NULL, 'Бусад'),
  ('b2000000-0000-7000-8000-0000000000b1', 'b2000000-0000-7000-8000-000000000001', NULL, 'B бүлэг');
INSERT INTO units (id, tenant_id, name) VALUES
  ('a2000000-0000-7000-8000-000000000101', 'a2000000-0000-7000-8000-000000000001', 'нэг'),
  ('a2000000-0000-7000-8000-000000000102', 'a2000000-0000-7000-8000-000000000001', 'хоёр'),
  ('b2000000-0000-7000-8000-000000000101', 'b2000000-0000-7000-8000-000000000001', 'B машин');

CREATE FUNCTION pg_temp.expect_eq(actual bigint, expected bigint, label text) RETURNS void
  LANGUAGE plpgsql AS $$
BEGIN
  IF actual IS DISTINCT FROM expected THEN
    RAISE EXCEPTION 'FAIL %: хүлээсэн %, гарсан %', label, expected, actual;
  END IF;
  RAISE NOTICE 'ok   %', label;
END $$;
CREATE FUNCTION pg_temp.expect_bytes(actual bytea, expected bytea, label text) RETURNS void
  LANGUAGE plpgsql AS $$
BEGIN
  IF actual IS DISTINCT FROM expected THEN
    RAISE EXCEPTION 'FAIL %: хүлээсэн %, гарсан %', label, expected, actual;
  END IF;
  RAISE NOTICE 'ok   %', label;
END $$;
CREATE FUNCTION pg_temp.expect_error(sql text, sqlstate_expected text, label text) RETURNS void
  LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE sql;
  RAISE EXCEPTION 'FAIL %: алдаа гарах ёстой байсан (%)', label, sqlstate_expected;
EXCEPTION WHEN OTHERS THEN
  IF SQLSTATE = 'P0001' OR SQLSTATE <> sqlstate_expected THEN
    RAISE EXCEPTION 'FAIL %: хүлээсэн % , гарсан % (%)', label, sqlstate_expected, SQLSTATE, SQLERRM;
  END IF;
  RAISE NOTICE 'ok   %', label;
END $$;
-- Сүүлийн unit.groups мөрийн payload (тухайн машинд).
CREATE FUNCTION pg_temp.last_payload(p_unit uuid) RETURNS bytea
  LANGUAGE sql AS $$
  SELECT payload FROM outbox WHERE topic = 'unit.groups' AND message_key = p_unit::text ORDER BY id DESC LIMIT 1
$$;
CREATE FUNCTION pg_temp.count_for(p_unit uuid) RETURNS bigint
  LANGUAGE sql AS $$
  SELECT count(*) FROM outbox WHERE topic = 'unit.groups' AND message_key = p_unit::text
$$;
GRANT EXECUTE ON FUNCTION pg_temp.expect_eq(bigint, bigint, text), pg_temp.expect_bytes(bytea, bytea, text),
  pg_temp.expect_error(text, text, text), pg_temp.last_payload(uuid), pg_temp.count_for(uuid) TO gps_app;

-- ===== Protobuf кодлол =====
SELECT pg_temp.expect_bytes(app.pb_string(1, 'abc'), '\x0a03616263', 'pb_string: tag 0x0a, урт, байт');
SELECT pg_temp.expect_bytes(substr(app.pb_string(3, repeat('x', 200)), 1, 3), '\x1ac801',
  'pb_string: 200 байт → 2 байт varint (c8 01)');
SELECT pg_temp.expect_error($$SELECT app.pb_string(16, 'x')$$, '22023', 'pb_string: талбар > 15 → алдаа');

-- ===== gps_app, tenant A =====
SELECT set_config('app.tenant_id', 'a2000000-0000-7000-8000-000000000001', true);
SET LOCAL ROLE gps_app;

-- «Дэд»-д нэмэхэд: өвөг «Үндэс» мөн орно, эрэмбэлсэн.
INSERT INTO unit_group_members (tenant_id, group_id, unit_id) VALUES
  ('a2000000-0000-7000-8000-000000000001', 'a2000000-0000-7000-8000-0000000000a2', 'a2000000-0000-7000-8000-000000000101');
SELECT pg_temp.expect_bytes(pg_temp.last_payload('a2000000-0000-7000-8000-000000000101'),
  app.pb_string(1, 'a2000000-0000-7000-8000-000000000001')
  || app.pb_string(2, 'a2000000-0000-7000-8000-000000000101')
  || app.pb_string(3, 'a2000000-0000-7000-8000-0000000000a1')
  || app.pb_string(3, 'a2000000-0000-7000-8000-0000000000a2'),
  'гишүүн болоход: tenant, unit, [Үндэс, Дэд]');

-- Нэг statement-д олон мөр → машин бүрт нэг мөр.
INSERT INTO unit_group_members (tenant_id, group_id, unit_id) VALUES
  ('a2000000-0000-7000-8000-000000000001', 'a2000000-0000-7000-8000-0000000000a3', 'a2000000-0000-7000-8000-000000000102'),
  ('a2000000-0000-7000-8000-000000000001', 'a2000000-0000-7000-8000-0000000000a1', 'a2000000-0000-7000-8000-000000000102');
SELECT pg_temp.expect_eq(pg_temp.count_for('a2000000-0000-7000-8000-000000000102'), 1, 'нэг statement → нэг мөр');
SELECT pg_temp.expect_bytes(pg_temp.last_payload('a2000000-0000-7000-8000-000000000102'),
  app.pb_string(1, 'a2000000-0000-7000-8000-000000000001')
  || app.pb_string(2, 'a2000000-0000-7000-8000-000000000102')
  || app.pb_string(3, 'a2000000-0000-7000-8000-0000000000a1')
  || app.pb_string(3, 'a2000000-0000-7000-8000-0000000000a3'),
  'хоёр бүлэг: [Үндэс, Бусад]');

-- Бүлгийн мод өөрчлөгдөхөд (Бусад → Дэд-ийн дор): Бусдын машинд Дэд, Үндэс нэмэгдэнэ.
UPDATE unit_groups SET parent_id = 'a2000000-0000-7000-8000-0000000000a2'
 WHERE id = 'a2000000-0000-7000-8000-0000000000a3';
SELECT pg_temp.expect_bytes(pg_temp.last_payload('a2000000-0000-7000-8000-000000000102'),
  app.pb_string(1, 'a2000000-0000-7000-8000-000000000001')
  || app.pb_string(2, 'a2000000-0000-7000-8000-000000000102')
  || app.pb_string(3, 'a2000000-0000-7000-8000-0000000000a1')
  || app.pb_string(3, 'a2000000-0000-7000-8000-0000000000a2')
  || app.pb_string(3, 'a2000000-0000-7000-8000-0000000000a3'),
  'дахин эцэгжүүлэхэд дэд модны машин шинэчлэгдэнэ');
-- Нэр солиход юу ч бичихгүй.
SELECT pg_temp.expect_eq((SELECT count(*) FROM outbox WHERE topic = 'unit.groups'), 3, 'өмнө 3 мөр');
UPDATE unit_groups SET name = 'Бусад 2' WHERE id = 'a2000000-0000-7000-8000-0000000000a3';
UPDATE units SET name = 'нэг 2' WHERE id = 'a2000000-0000-7000-8000-000000000101';
SELECT pg_temp.expect_eq((SELECT count(*) FROM outbox WHERE topic = 'unit.groups'), 3,
  'нэр солиход outbox-д бичихгүй');

-- Гишүүнчлэлийг шилжүүлэх (UPDATE): шинэ олонлог.
UPDATE unit_group_members SET group_id = 'a2000000-0000-7000-8000-0000000000a1'
 WHERE unit_id = 'a2000000-0000-7000-8000-000000000101';
SELECT pg_temp.expect_bytes(pg_temp.last_payload('a2000000-0000-7000-8000-000000000101'),
  app.pb_string(1, 'a2000000-0000-7000-8000-000000000001')
  || app.pb_string(2, 'a2000000-0000-7000-8000-000000000101')
  || app.pb_string(3, 'a2000000-0000-7000-8000-0000000000a1'),
  'гишүүнчлэл шилжихэд: [Үндэс]');

-- Бүх бүлгээс гарахад tombstone.
DELETE FROM unit_group_members WHERE unit_id = 'a2000000-0000-7000-8000-000000000101';
SELECT pg_temp.expect_eq((SELECT count(*) FROM outbox WHERE topic = 'unit.groups'
                           AND message_key = 'a2000000-0000-7000-8000-000000000101' AND payload IS NULL
                           AND id = (SELECT max(id) FROM outbox WHERE message_key = 'a2000000-0000-7000-8000-000000000101')),
  1, 'бүлэггүй болоход tombstone');

-- Устгасан төлөвт шилжихэд tombstone, сэргэхэд дахин олонлог.
UPDATE units SET status = 'deleted', deleted_at = now() WHERE id = 'a2000000-0000-7000-8000-000000000102';
SELECT pg_temp.expect_eq((pg_temp.last_payload('a2000000-0000-7000-8000-000000000102') IS NULL)::int, 1,
  'устгахад tombstone');
UPDATE units SET status = 'active', deleted_at = NULL WHERE id = 'a2000000-0000-7000-8000-000000000102';
SELECT pg_temp.expect_eq((pg_temp.last_payload('a2000000-0000-7000-8000-000000000102') IS NOT NULL)::int, 1,
  'сэргэхэд дахин олонлог');

-- resync: tenant-ийн бүх машин (2), өөр tenant-ийнх биш.
SELECT pg_temp.expect_eq(app.resync_unit_groups(), 2, 'resync нь A-ийн 2 машин');

-- Өөр tenant-ийн мөр харагдахгүй, бичигдэхгүй.
SELECT pg_temp.expect_eq((SELECT count(*) FROM outbox WHERE tenant_id = 'b2000000-0000-7000-8000-000000000001'), 0,
  'B-ийн outbox харагдахгүй');
SELECT pg_temp.expect_error(
  $$SELECT app.emit_unit_groups('b2000000-0000-7000-8000-000000000001', ARRAY['b2000000-0000-7000-8000-000000000101'::uuid])$$,
  '42501', 'A-ийн context-оор B-д outbox бичихгүй');
SELECT pg_temp.expect_error(
  $$INSERT INTO unit_group_members (tenant_id, group_id, unit_id) VALUES
    ('b2000000-0000-7000-8000-000000000001', 'b2000000-0000-7000-8000-0000000000b1', 'b2000000-0000-7000-8000-000000000101')$$,
  '42501', 'A-ийн context-оор B-ийн гишүүнчлэл бичихгүй');

RESET ROLE;
ROLLBACK;
\echo 'unit_groups_outbox: бүх шалгалт давлаа'
