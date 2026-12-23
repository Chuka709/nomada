-- Машины архив, төлбөрийн сарын бүртгэл (20270120000100): бүтэн сар, давхардахгүй, 24 цагийн устгал, зогссон гэрээ, эрх.
-- Нэг transaction, төгсгөлд ROLLBACK. Ажиллуулах: make db-check
\set ON_ERROR_STOP 1
BEGIN;

CREATE FUNCTION pg_temp.expect_eq(actual text, expected text, label text) RETURNS void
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

-- Hovd (+7): UTC-ийн өмнөх сарын сүүлийн 7 цагт байгууллагад шинэ сар эхэлсэн байж болно.
INSERT INTO tenants (id, name, unit_limit, timezone) VALUES ('cc000000-0000-7000-8000-0000000000a1', 'BM', 10, 'Asia/Hovd'),
                                                            ('cc000000-0000-7000-8000-0000000000b1', 'BM зогссон', 10, 'Asia/Hovd');
UPDATE tenants SET status = 'suspended' WHERE id = 'cc000000-0000-7000-8000-0000000000b1';
INSERT INTO units (id, tenant_id, name, created_at) VALUES
  ('cc000000-0000-7000-8000-000000000001', 'cc000000-0000-7000-8000-0000000000a1', 'U1', now() - interval '3 days'),
  ('cc000000-0000-7000-8000-000000000002', 'cc000000-0000-7000-8000-0000000000a1', 'U2', now()),
  ('cc000000-0000-7000-8000-000000000003', 'cc000000-0000-7000-8000-0000000000b1', 'U3', now());
CREATE FUNCTION pg_temp.months(p_unit text) RETURNS text LANGUAGE sql AS $$
  SELECT count(*)::text FROM billing_unit_months WHERE unit_id = ('cc000000-0000-7000-8000-00000000000' || p_unit)::uuid $$;
SELECT pg_temp.expect_eq((SELECT month::text FROM billing_unit_months WHERE unit_id = 'cc000000-0000-7000-8000-000000000001'),
  date_trunc('month', now() AT TIME ZONE 'Asia/Hovd')::date::text, 'нэмсэн сар байгууллагын цагаар');
SELECT pg_temp.expect_eq(pg_temp.months('3'), '0', 'зогссон гэрээнд сар нээхгүй');

-- Архивласан сар бодогдсон хэвээр; сэргээхэд давхардахгүй.
UPDATE units SET status = 'deleted', deleted_at = now(), archived_at = now() WHERE id = 'cc000000-0000-7000-8000-000000000001';
SELECT pg_temp.expect_eq(pg_temp.months('1'), '1', 'архивласан сар хэвээр');
UPDATE units SET status = 'active', deleted_at = NULL, archived_at = NULL WHERE id = 'cc000000-0000-7000-8000-000000000001';
SELECT pg_temp.expect_eq(pg_temp.months('1'), '1', 'нэг сард нэг удаа');

-- Сар нээгдэхээс өмнө архивласан ч тэр сар бодогдоно.
DELETE FROM billing_unit_months WHERE unit_id = 'cc000000-0000-7000-8000-000000000001';
UPDATE units SET status = 'deleted', deleted_at = now(), archived_at = now() WHERE id = 'cc000000-0000-7000-8000-000000000001';
SELECT pg_temp.expect_eq(pg_temp.months('1'), '1', 'процессоос түрүүлж архивласан');
DELETE FROM billing_unit_months WHERE unit_id = 'cc000000-0000-7000-8000-000000000001';

-- Сар нээх: зөвхөн бүртгэлтэй, идэвхтэй гэрээ; давтахад нэмэхгүй.
DELETE FROM billing_unit_months WHERE unit_id = 'cc000000-0000-7000-8000-000000000002';
SELECT app.open_billing_month();
SELECT pg_temp.expect_eq(pg_temp.months('1') || pg_temp.months('2') || pg_temp.months('3'), '010', 'сар нээх');
SELECT pg_temp.expect_eq(app.open_billing_month()::text, '0', 'давтахад нэмэхгүй');
UPDATE tenants SET status = 'soft_blocked' WHERE id = 'cc000000-0000-7000-8000-0000000000b1';
SELECT app.open_billing_month();
SELECT pg_temp.expect_eq(pg_temp.months('3'), '1', 'хаалттай (soft_blocked) ч үргэлжилнэ');

-- Устгал: 24 цагт үнэгүй, архиваас ч; дараа нь бодогдсон хэвээр.
UPDATE units SET status = 'deleted', deleted_at = now(), archived_at = now() WHERE id = 'cc000000-0000-7000-8000-000000000002';
SELECT pg_temp.expect_eq(pg_temp.months('2'), '1', 'архив 24 цагийн хөнгөлөлтгүй');
UPDATE units SET archived_at = NULL WHERE id = 'cc000000-0000-7000-8000-000000000002';
SELECT pg_temp.expect_eq(pg_temp.months('2'), '0', '24 цагт устгасан нь үнэгүй');
UPDATE units SET status = 'active', deleted_at = NULL, archived_at = NULL WHERE id = 'cc000000-0000-7000-8000-000000000001';
UPDATE units SET status = 'deleted', deleted_at = now() WHERE id = 'cc000000-0000-7000-8000-000000000001';
SELECT pg_temp.expect_eq(pg_temp.months('1'), '1', 'хуучин машиныг устгахад сар хэвээр');
SELECT pg_temp.expect_error($$UPDATE units SET archived_at = now() WHERE id = 'cc000000-0000-7000-8000-000000000003'$$, '23514', 'идэвхтэй машин архивын огноогүй');

SELECT set_config('app.tenant_id', 'cc000000-0000-7000-8000-0000000000a1', true);
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_eq((SELECT count(DISTINCT tenant_id)::text FROM billing_unit_months), '1', 'зөвхөн өөрийн байгууллага');
SELECT pg_temp.expect_error($$DELETE FROM billing_unit_months$$, '42501', 'апп устгахгүй');
SELECT pg_temp.expect_error($$SELECT app.open_billing_month()$$, '42501', 'апп сар нээхгүй');
RESET ROLE;

DO $$ BEGIN RAISE NOTICE 'billing_unit_months: бүх шалгалт давлаа'; END $$;
ROLLBACK;
