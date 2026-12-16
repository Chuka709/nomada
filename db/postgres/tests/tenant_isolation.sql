-- Tenant тусгаарлалтын тест (ADR 0005: CI-д заавал). gps_app role-оор, бодит RLS-ийн эсрэг.
-- Нэг transaction дотор ажиллаж, төгсгөлд ROLLBACK — сан өөрчлөгдөхгүй.
-- Ажиллуулах: make db-check   (алдаа гарвал psql ON_ERROR_STOP-оор унана)
\set ON_ERROR_STOP 1
BEGIN;

-- Тестийн өгөгдөл: эзэн (migration role) RLS-ийг тойрон оруулна.
INSERT INTO tenants (id, name, unit_limit) VALUES
  ('a0000000-0000-7000-8000-000000000001', 'Tenant A', 10),
  ('b0000000-0000-7000-8000-000000000001', 'Tenant B', 10);
INSERT INTO unit_groups (id, tenant_id, name) VALUES
  ('a0000000-0000-7000-8000-0000000000a1', 'a0000000-0000-7000-8000-000000000001', 'A бүлэг'),
  ('b0000000-0000-7000-8000-0000000000b1', 'b0000000-0000-7000-8000-000000000001', 'B бүлэг');
INSERT INTO units (id, tenant_id, name) VALUES
  ('a0000000-0000-7000-8000-0000000000a2', 'a0000000-0000-7000-8000-000000000001', 'A машин'),
  ('b0000000-0000-7000-8000-0000000000b2', 'b0000000-0000-7000-8000-000000000001', 'B машин');
INSERT INTO devices (tenant_id, unit_id, device_identifier, protocol) VALUES
  ('b0000000-0000-7000-8000-000000000001', 'b0000000-0000-7000-8000-0000000000b2', '356307042441013', 'teltonika');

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

CREATE FUNCTION pg_temp.expect_eq(actual bigint, expected bigint, label text) RETURNS void
  LANGUAGE plpgsql AS $$
BEGIN
  IF actual IS DISTINCT FROM expected THEN
    RAISE EXCEPTION 'FAIL %: хүлээсэн %, гарсан %', label, expected, actual;
  END IF;
  RAISE NOTICE 'ok   %', label;
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.expect_error(text, text, text), pg_temp.expect_eq(bigint, bigint, text)
  TO gps_app, gps_relay;

-- ===== gps_app, tenant тавиагүй: юу ч харагдахгүй (fail closed) =====
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_eq((SELECT count(*) FROM units), 0, 'tenant тавиагүй → units хоосон');
SELECT pg_temp.expect_eq((SELECT count(*) FROM tenants), 0, 'tenant тавиагүй → tenants хоосон');
SELECT pg_temp.expect_error(
  $$INSERT INTO units (tenant_id, name) VALUES ('a0000000-0000-7000-8000-000000000001', 'x')$$,
  '42501', 'tenant тавиагүй → бичиж чадахгүй');

-- ===== gps_app session-ий төлөвийг өөрчилж чадахгүй (ADR-0008) =====
SELECT pg_temp.expect_error(
  $$SELECT set_config('app.tenant_id', 'a0000000-0000-7000-8000-000000000001', true)$$,
  '42501', 'gps_app set_config дуудаж чадахгүй');
SELECT pg_temp.expect_error($$CREATE TEMP TABLE leak (x int)$$, '42501', 'gps_app TEMP хүснэгт үүсгэж чадахгүй');
SELECT pg_temp.expect_error($$DO 'BEGIN NULL; END'$$, '42501', 'gps_app DO (plpgsql) ажиллуулж чадахгүй');

-- ===== tenant A =====
-- Tenant-ийг role солихоос өмнө тавина (API-д login нь gps_session-ээр тавьдагтай адил, ADR-0008).
RESET ROLE;
SELECT set_config('app.tenant_id', 'a0000000-0000-7000-8000-000000000001', true);
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_eq((SELECT count(*) FROM units), 1, 'A зөвхөн өөрийн unit-ийг харна');
SELECT pg_temp.expect_eq((SELECT count(*) FROM tenants), 1, 'A зөвхөн өөрийн tenant мөрийг харна');
SELECT pg_temp.expect_eq(
  (SELECT count(*) FROM units WHERE id = 'b0000000-0000-7000-8000-0000000000b2'), 0,
  'A, B-ийн unit-ийг id-аар олохгүй');
SELECT pg_temp.expect_eq((SELECT count(*) FROM devices), 0, 'A, B-ийн төхөөрөмжийг харахгүй');

SELECT pg_temp.expect_error(
  $$INSERT INTO units (tenant_id, name) VALUES ('b0000000-0000-7000-8000-000000000001', 'x')$$,
  '42501', 'A, B-ийн нэрээр unit үүсгэхгүй (WITH CHECK)');
SELECT pg_temp.expect_error(
  $$UPDATE units SET tenant_id = 'b0000000-0000-7000-8000-000000000001'
     WHERE id = 'a0000000-0000-7000-8000-0000000000a2'$$,
  '42501', 'A, өөрийн unit-ийг B руу шилжүүлэхгүй');

WITH u AS (UPDATE units SET name = 'хакердсан' WHERE id = 'b0000000-0000-7000-8000-0000000000b2' RETURNING 1)
SELECT pg_temp.expect_eq((SELECT count(*) FROM u), 0, 'A, B-ийн unit-ийг засахгүй');
WITH d AS (DELETE FROM units WHERE id = 'b0000000-0000-7000-8000-0000000000b2' RETURNING 1)
SELECT pg_temp.expect_eq((SELECT count(*) FROM d), 0, 'A, B-ийн unit-ийг устгахгүй');

-- Нийлмэл FK: өөрийн бүлэгт B-ийн unit-ийг холбохгүй.
SELECT pg_temp.expect_error(
  $$INSERT INTO unit_group_members (tenant_id, group_id, unit_id) VALUES
    ('a0000000-0000-7000-8000-000000000001', 'a0000000-0000-7000-8000-0000000000a1',
     'b0000000-0000-7000-8000-0000000000b2')$$,
  '23503', 'A-ийн бүлэгт B-ийн unit холбохгүй (нийлмэл FK)');
SELECT pg_temp.expect_error(
  $$UPDATE tenants SET unit_limit = 9999$$, '42501', 'A, tenant-ийн лимитээ өөрчлөхгүй');

-- Геозоны геометрийн дүрэм.
SELECT pg_temp.expect_error(
  $$INSERT INTO geofences (tenant_id, name, kind, geometry) VALUES
    ('a0000000-0000-7000-8000-000000000001', 'тойрог', 'circle',
     ST_SetSRID(ST_MakePoint(106.9177, 47.9189), 4326))$$,
  '23514', 'circle radius_m-гүй бол татгалзана');

-- Outbox: өөрийн tenant-д л.
INSERT INTO outbox (tenant_id, topic, message_key, payload)
  VALUES ('a0000000-0000-7000-8000-000000000001', 'device.registry', '111111111111111', '\x0a');
SELECT pg_temp.expect_error(
  $$INSERT INTO outbox (tenant_id, topic, message_key) VALUES
    ('b0000000-0000-7000-8000-000000000001', 'device.registry', '222')$$,
  '42501', 'A, B-ийн outbox-д бичихгүй');

-- ===== gps_relay: outbox-ийг бүх tenant-аар, бусдыг огт үгүй =====
RESET ROLE;
INSERT INTO outbox (tenant_id, topic, message_key)
  VALUES ('b0000000-0000-7000-8000-000000000001', 'device.registry', '356307042441013');
SELECT set_config('app.tenant_id', '', true);
SET LOCAL ROLE gps_relay;
-- Зөвхөн энэ тестийн tenant-ууд: local санд өмнөх outbox мөрүүд, devices-ийн trigger-ийн мөрүүд (device.registry)
-- байж болох тул мөрийн тоо биш, хоёр tenant-ийн мөр хоёулаа харагдахыг шалгана.
SELECT pg_temp.expect_eq((SELECT count(DISTINCT tenant_id) FROM outbox
                           WHERE tenant_id IN ('a0000000-0000-7000-8000-000000000001',
                                               'b0000000-0000-7000-8000-000000000001')), 2,
  'relay бүх tenant-ийн outbox-ийг уншина');
WITH p AS (UPDATE outbox SET published_at = now()
             WHERE message_key IN ('111111111111111', '356307042441013') AND payload IS NOT DISTINCT FROM
                   CASE message_key WHEN '111111111111111' THEN '\x0a'::bytea END
             RETURNING 1)
SELECT pg_temp.expect_eq((SELECT count(*) FROM p), 2, 'relay published_at тавина');
SELECT pg_temp.expect_error($$UPDATE outbox SET topic = 'integration.events'$$, '42501',
  'relay outbox-ийн агуулгыг өөрчлөхгүй');
SELECT pg_temp.expect_error($$SELECT count(*) FROM units$$, '42501', 'relay units-ийг уншихгүй');
SELECT pg_temp.expect_error($$SELECT set_config('app.tenant_id', '', true)$$, '42501', 'relay set_config дуудаж чадахгүй');

ROLLBACK;
\echo 'tenant_isolation: бүх шалгалт давлаа'
