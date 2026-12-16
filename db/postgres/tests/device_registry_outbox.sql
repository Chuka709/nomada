-- Төхөөрөмжийн бүртгэл → outbox (device.registry) trigger-ийн тест (M08). gps_app role-оор, бодит RLS-ийн эсрэг.
-- Нэг transaction, төгсгөлд ROLLBACK. Ажиллуулах: make db-check
\set ON_ERROR_STOP 1
BEGIN;

INSERT INTO tenants (id, name, unit_limit) VALUES
  ('a3000000-0000-7000-8000-000000000001', 'DR A', 10),
  ('b3000000-0000-7000-8000-000000000001', 'DR B', 10);
INSERT INTO units (id, tenant_id, name) VALUES
  ('a3000000-0000-7000-8000-000000000101', 'a3000000-0000-7000-8000-000000000001', 'нэг'),
  ('a3000000-0000-7000-8000-000000000102', 'a3000000-0000-7000-8000-000000000001', 'хоёр'),
  ('b3000000-0000-7000-8000-000000000101', 'b3000000-0000-7000-8000-000000000001', 'B машин');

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
-- Танигчийн бүх device.registry мөр (outbox-ийн id дарааллаар).
CREATE FUNCTION pg_temp.rows_for(p_key text) RETURNS TABLE (id bigint, payload bytea)
  LANGUAGE sql AS $$
  SELECT id, payload FROM outbox WHERE topic = 'device.registry' AND message_key = p_key ORDER BY id
$$;
CREATE FUNCTION pg_temp.count_for(p_key text) RETURNS bigint
  LANGUAGE sql AS $$ SELECT count(*) FROM pg_temp.rows_for(p_key) $$;
CREATE FUNCTION pg_temp.last_for(p_key text) RETURNS bytea
  LANGUAGE sql AS $$ SELECT payload FROM pg_temp.rows_for(p_key) ORDER BY id DESC LIMIT 1 $$;
-- Payload-ийн эхний хэсэг (1–5 талбар): version, updated_at нь цагаас хамаарна.
CREATE FUNCTION pg_temp.head(p_ident text, p_tenant uuid, p_unit uuid, p_protocol text, p_active boolean)
  RETURNS bytea LANGUAGE sql AS $$
  SELECT app.pb_string(1, p_ident) || app.pb_string(2, p_tenant::text) || app.pb_string(3, p_unit::text)
      || CASE WHEN p_protocol <> '' THEN app.pb_string(4, p_protocol) ELSE ''::bytea END
      || CASE WHEN p_active THEN '\x2801'::bytea ELSE ''::bytea END
$$;
CREATE FUNCTION pg_temp.expect_head(p_key text, p_head bytea, label text) RETURNS void
  LANGUAGE plpgsql AS $$
DECLARE
  last bytea := pg_temp.last_for(p_key);
BEGIN
  IF last IS NULL OR substr(last, 1, length(p_head)) <> p_head
     OR get_byte(last, length(p_head)) <> 48 THEN  -- дараагийн талбар нь version (tag 0x30)
    RAISE EXCEPTION 'FAIL %: хүлээсэн толгой %, гарсан %', label, p_head, last;
  END IF;
  RAISE NOTICE 'ok   %', label;
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.expect_eq(bigint, bigint, text), pg_temp.expect_bytes(bytea, bytea, text),
  pg_temp.expect_error(text, text, text), pg_temp.rows_for(text), pg_temp.count_for(text), pg_temp.last_for(text),
  pg_temp.head(text, uuid, uuid, text, boolean), pg_temp.expect_head(text, bytea, text) TO gps_app;

-- ===== Protobuf кодлол =====
SELECT pg_temp.expect_bytes(app.pb_varint(1, 0), '\x0800', 'pb_varint: 0');
SELECT pg_temp.expect_bytes(app.pb_varint(2, 300), '\x10ac02', 'pb_varint: 300 → ac 02');
SELECT pg_temp.expect_eq(length(app.pb_varint(6, 1765843200123456)), 9,
  'pb_varint: µs хувилбар → tag + 8 байт');
SELECT pg_temp.expect_error($$SELECT app.pb_varint(1, -1)$$, '22023', 'pb_varint: сөрөг → алдаа');
SELECT pg_temp.expect_bytes(app.pb_message(7, '\x0801'), '\x3a020801', 'pb_message: tag 0x3a, урт');
-- Timestamp: секунд + нано (микросекунд × 1000); бүхэл секундэд nanos бичихгүй.
SELECT pg_temp.expect_bytes(
  substr(app.device_registry_payload('X1', 'a3000000-0000-7000-8000-000000000001', 'a3000000-0000-7000-8000-000000000101',
                                     '', false, '2025-12-16 00:00:00.5+00'), 1 + 4 + 38 + 38),
  app.pb_varint(6, 1765843200500000) || app.pb_message(7, app.pb_varint(1, 1765843200) || app.pb_varint(2, 500000000)),
  'payload: протоколгүй, идэвхгүй → version + updated_at (нано 500000000)');

-- ===== gps_app, tenant A =====
SELECT set_config('app.tenant_id', 'a3000000-0000-7000-8000-000000000001', true);
SET LOCAL ROLE gps_app;

-- Суурилуулахад бичлэг (идэвхтэй unit → active).
INSERT INTO devices (id, tenant_id, unit_id, device_identifier, protocol) VALUES
  ('a3000000-0000-7000-8000-0000000000d1', 'a3000000-0000-7000-8000-000000000001',
   'a3000000-0000-7000-8000-000000000101', '350000000000001', 'teltonika');
SELECT pg_temp.expect_eq(pg_temp.count_for('350000000000001'), 1, 'суурилуулахад нэг мөр');
SELECT pg_temp.expect_head('350000000000001',
  pg_temp.head('350000000000001', 'a3000000-0000-7000-8000-000000000001', 'a3000000-0000-7000-8000-000000000101',
               'teltonika', true),
  'бичлэг: танигч, tenant, unit, протокол, active');

-- Хамааралгүй талбар (model) өөрчлөхөд шинэ мөр бичихгүй.
UPDATE devices SET model = 'FMB920' WHERE id = 'a3000000-0000-7000-8000-0000000000d1';
SELECT pg_temp.expect_eq(pg_temp.count_for('350000000000001'), 1, 'model өөрчлөхөд бичихгүй');

-- Хувилбар монотон өснө.
UPDATE devices SET protocol = 'gps103' WHERE id = 'a3000000-0000-7000-8000-0000000000d1';
SELECT pg_temp.expect_eq(pg_temp.count_for('350000000000001'), 2, 'протокол солиход шинэ мөр');
SELECT pg_temp.expect_eq(
  (SELECT (array_agg(payload ORDER BY id))[2] <> (array_agg(payload ORDER BY id))[1]
     FROM pg_temp.rows_for('350000000000001'))::int, 1,
  'хоёр дахь мөрийн payload ялгаатай');

-- Unit-ийг түр зогсооход active = false, сэргэхэд дахин true.
UPDATE units SET status = 'suspended' WHERE id = 'a3000000-0000-7000-8000-000000000101';
SELECT pg_temp.expect_head('350000000000001',
  pg_temp.head('350000000000001', 'a3000000-0000-7000-8000-000000000001', 'a3000000-0000-7000-8000-000000000101',
               'gps103', false),
  'unit түр зогсооход active = false');
UPDATE units SET status = 'active' WHERE id = 'a3000000-0000-7000-8000-000000000101';
SELECT pg_temp.expect_head('350000000000001',
  pg_temp.head('350000000000001', 'a3000000-0000-7000-8000-000000000001', 'a3000000-0000-7000-8000-000000000101',
               'gps103', true),
  'сэргэхэд active = true');
-- Нэрийг солиход (статус биш) бичихгүй.
UPDATE units SET name = 'нэг (шинэ)' WHERE id = 'a3000000-0000-7000-8000-000000000101';
SELECT pg_temp.expect_eq(pg_temp.count_for('350000000000001'), 4, 'unit-ийн нэр солиход бичихгүй');

-- Танигч солиход: хуучинд tombstone, шинэд бичлэг.
UPDATE devices SET device_identifier = '350000000000002' WHERE id = 'a3000000-0000-7000-8000-0000000000d1';
SELECT pg_temp.expect_eq((pg_temp.last_for('350000000000001') IS NULL)::int, 1, 'хуучин танигчид tombstone');
SELECT pg_temp.expect_eq(pg_temp.count_for('350000000000002'), 1, 'шинэ танигчид бичлэг');

-- Салгахад (removed_at) tombstone; салгасан мөрийг дахин засахад юу ч бичихгүй.
UPDATE devices SET removed_at = now() WHERE id = 'a3000000-0000-7000-8000-0000000000d1';
SELECT pg_temp.expect_eq((pg_temp.last_for('350000000000002') IS NULL)::int, 1, 'салгахад tombstone');
UPDATE devices SET model = 'хуучин', protocol = 'teltonika' WHERE id = 'a3000000-0000-7000-8000-0000000000d1';
SELECT pg_temp.expect_eq(pg_temp.count_for('350000000000002'), 2, 'салгасан мөрийг засахад бичихгүй');

-- Ижил танигчийг өөр unit-д дахин суурилуулах (төхөөрөмж солих): шинэ мөр → бичлэг.
INSERT INTO devices (id, tenant_id, unit_id, device_identifier, protocol) VALUES
  ('a3000000-0000-7000-8000-0000000000d2', 'a3000000-0000-7000-8000-000000000001',
   'a3000000-0000-7000-8000-000000000102', '350000000000002', 'teltonika');
SELECT pg_temp.expect_eq((pg_temp.last_for('350000000000002') IS NOT NULL)::int, 1,
  'дахин суурилуулахад бичлэг');
-- Хуучин (салгасан) мөрийг устгахад tombstone бичихгүй — танигч одоо өөр мөрт идэвхтэй.
DELETE FROM devices WHERE id = 'a3000000-0000-7000-8000-0000000000d1';
SELECT pg_temp.expect_eq((pg_temp.last_for('350000000000002') IS NOT NULL)::int, 1,
  'салгасан мөрийг устгахад идэвхтэй бичлэг хэвээр');
-- Идэвхтэй мөрийг устгахад tombstone.
DELETE FROM devices WHERE id = 'a3000000-0000-7000-8000-0000000000d2';
SELECT pg_temp.expect_eq((pg_temp.last_for('350000000000002') IS NULL)::int, 1, 'идэвхтэй мөрийг устгахад tombstone');

-- Нэг statement-д олон төхөөрөмж → тус бүрт нэг мөр.
INSERT INTO devices (id, tenant_id, unit_id, device_identifier) VALUES
  ('a3000000-0000-7000-8000-0000000000d3', 'a3000000-0000-7000-8000-000000000001',
   'a3000000-0000-7000-8000-000000000101', '350000000000003'),
  ('a3000000-0000-7000-8000-0000000000d4', 'a3000000-0000-7000-8000-000000000001',
   'a3000000-0000-7000-8000-000000000102', '350000000000004');
SELECT pg_temp.expect_eq(pg_temp.count_for('350000000000003') + pg_temp.count_for('350000000000004'), 2,
  'олон мөрт INSERT → тус бүрт нэг');
-- Протоколгүй (аль ч порт) бол талбар 4 бичихгүй.
SELECT pg_temp.expect_head('350000000000003',
  pg_temp.head('350000000000003', 'a3000000-0000-7000-8000-000000000001', 'a3000000-0000-7000-8000-000000000101',
               '', true),
  'протоколгүй → талбар 4 алга');

-- Unit устгахад (status deleted) идэвхгүй бичлэг.
UPDATE units SET status = 'deleted', deleted_at = now() WHERE id = 'a3000000-0000-7000-8000-000000000102';
SELECT pg_temp.expect_head('350000000000004',
  pg_temp.head('350000000000004', 'a3000000-0000-7000-8000-000000000001', 'a3000000-0000-7000-8000-000000000102',
               '', false),
  'unit устгахад active = false');

-- resync: A-ийн идэвхтэй 2 суурилуулалт.
SELECT pg_temp.expect_eq(app.resync_device_registry(), 2, 'resync нь A-ийн 2 төхөөрөмж');

-- Өөр tenant-ийн мөр харагдахгүй, бичигдэхгүй.
SELECT pg_temp.expect_eq((SELECT count(*) FROM outbox WHERE tenant_id = 'b3000000-0000-7000-8000-000000000001'), 0,
  'B-ийн outbox харагдахгүй');
SELECT pg_temp.expect_error(
  $$SELECT app.emit_device_tombstones('b3000000-0000-7000-8000-000000000001',
    ARRAY['b3000000-0000-7000-8000-000000000101'::uuid], ARRAY['350000000000009'])$$,
  '42501', 'A-ийн context-оор B-д tombstone бичихгүй');
SELECT pg_temp.expect_error(
  $$INSERT INTO devices (tenant_id, unit_id, device_identifier) VALUES
    ('b3000000-0000-7000-8000-000000000001', 'b3000000-0000-7000-8000-000000000101', '350000000000009')$$,
  '42501', 'A-ийн context-оор B-д төхөөрөмж бичихгүй');

RESET ROLE;
ROLLBACK;
\echo 'device_registry_outbox: бүх шалгалт давлаа'
