-- alert_rules (20261228000100): нэр, холбоосын бүрэн бүтэн байдал, архив, хувилбарын түүх, tenant тусгаарлалт.
-- gps_app role-оор. Нэг transaction, төгсгөлд ROLLBACK. Ажиллуулах: make db-check
\set ON_ERROR_STOP 1
BEGIN;

INSERT INTO tenants (id, name, unit_limit) VALUES
  ('a9000000-0000-7000-8000-000000000001', 'Дүрэм A', 10), ('b9000000-0000-7000-8000-000000000001', 'Дүрэм B', 10);
INSERT INTO geofences (id, tenant_id, name, kind, geometry, radius_m) VALUES
  ('a9000000-0000-7000-8000-0000000000f1', 'a9000000-0000-7000-8000-000000000001', 'A', 'circle',
   ST_SetSRID(ST_MakePoint(106.9, 47.9), 4326), 100),
  ('b9000000-0000-7000-8000-0000000000f1', 'b9000000-0000-7000-8000-000000000001', 'B', 'circle',
   ST_SetSRID(ST_MakePoint(106.9, 47.9), 4326), 100);
INSERT INTO unit_groups (id, tenant_id, name) VALUES
  ('a9000000-0000-7000-8000-0000000000a1', 'a9000000-0000-7000-8000-000000000001', 'Бүлэг');
INSERT INTO alert_rules (id, tenant_id, name, severity, match, conditions, min_duration_s, cooldown_s, all_units) VALUES
  ('b9000000-0000-7000-8000-0000000000e1', 'b9000000-0000-7000-8000-000000000001', 'Хурд', 'warning', 'all',
   '[{"type":"speed","over_kmh":80}]', 30, 900, true);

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
CREATE FUNCTION pg_temp.expect_true(ok boolean, label text) RETURNS void
  LANGUAGE plpgsql AS $$
BEGIN
  IF ok IS NOT TRUE THEN
    RAISE EXCEPTION 'FAIL %', label;
  END IF;
  RAISE NOTICE 'ok   %', label;
END $$;
CREATE FUNCTION pg_temp.expect_ok(sql text, label text) RETURNS void
  LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE sql;
  RAISE NOTICE 'ok   %', label;
END $$;

CREATE FUNCTION pg_temp.rule(id text, name text, conditions text DEFAULT '[{"type":"speed","over_kmh":80}]',
                             tenant text DEFAULT 'a9000000-0000-7000-8000-000000000001') RETURNS text
  LANGUAGE sql AS $$ SELECT format('INSERT INTO alert_rules (id, tenant_id, name, severity, match, conditions,
    min_duration_s, cooldown_s, all_units) VALUES (%L, %L, %L, ''warning'', ''all'', %L, 30, 900, true)',
    id, tenant, name, conditions) $$;

SELECT set_config('app.tenant_id', 'a9000000-0000-7000-8000-000000000001', true);
SET LOCAL ROLE gps_app;

SELECT pg_temp.expect_true((SELECT count(*) = 0 FROM alert_rules), 'A, B-ийн дүрмийг харахгүй');
SELECT pg_temp.expect_ok(pg_temp.rule('a9000000-0000-7000-8000-0000000000e1', 'Хурд'), 'ижил нэр өөр tenant-д');
SELECT pg_temp.expect_error(pg_temp.rule('a9000000-0000-7000-8000-0000000000e2', 'ХУРД'), '23505', 'нэр давхардсан');
SELECT pg_temp.expect_error(pg_temp.rule('a9000000-0000-7000-8000-0000000000e3', 'x', '[]'), '23514', 'нөхцөлгүй дүрэм');
SELECT pg_temp.expect_error(pg_temp.rule('a9000000-0000-7000-8000-0000000000e4', 'x', '[{}]',
  'b9000000-0000-7000-8000-000000000001'), '42501', 'A, B-ийн нэрээр бичихгүй');

SELECT pg_temp.expect_ok($$INSERT INTO alert_rule_geofences VALUES ('a9000000-0000-7000-8000-000000000001',
  'a9000000-0000-7000-8000-0000000000e1', 'a9000000-0000-7000-8000-0000000000f1')$$, 'геозон холбох');
SELECT pg_temp.expect_error($$INSERT INTO alert_rule_geofences VALUES ('a9000000-0000-7000-8000-000000000001',
  'a9000000-0000-7000-8000-0000000000e1', 'b9000000-0000-7000-8000-0000000000f1')$$, '23503', 'B-ийн геозон холбохгүй');
SELECT pg_temp.expect_ok($$INSERT INTO alert_rule_unit_groups VALUES ('a9000000-0000-7000-8000-000000000001',
  'a9000000-0000-7000-8000-0000000000e1', 'a9000000-0000-7000-8000-0000000000a1')$$, 'бүлэг холбох');
SELECT pg_temp.expect_error($$DELETE FROM geofences$$, '23503', 'ашиглагдаж буй геозон устахгүй');
SELECT pg_temp.expect_error($$DELETE FROM unit_groups$$, '23503', 'ашиглагдаж буй бүлэг устахгүй');

SELECT pg_temp.expect_ok($$INSERT INTO alert_rule_versions (tenant_id, rule_id, version, changed_by, rule) VALUES
  ('a9000000-0000-7000-8000-000000000001', 'a9000000-0000-7000-8000-0000000000e1', 1, gen_random_uuid(), '{}')$$,
  'хувилбар нэмэх');
SELECT pg_temp.expect_error($$UPDATE alert_rule_versions SET rule = '{"x":1}'$$, '42501', 'түүхийг засахгүй');
SELECT pg_temp.expect_error($$DELETE FROM alert_rule_versions$$, '42501', 'түүхийг устгахгүй');
SELECT pg_temp.expect_error($$DELETE FROM alert_rules$$, '42501', 'дүрмийг устгахгүй');

SELECT pg_temp.expect_ok($$UPDATE alert_rules SET archived_at = now()$$, 'архивлах');
SELECT pg_temp.expect_ok($$DELETE FROM alert_rule_geofences$$, 'холбоос салгах');
SELECT pg_temp.expect_ok($$DELETE FROM geofences$$, 'салгасны дараа геозон устана');
SELECT pg_temp.expect_ok(pg_temp.rule('a9000000-0000-7000-8000-0000000000e5', 'Хурд'), 'архивласны нэрийг дахин ашиглах');

ROLLBACK;
\echo 'alert_rules: бүх шалгалт давлаа'
