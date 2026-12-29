-- Машины нэртэй загвар (20270223000100): нэр, холбоос, tenant тусгаарлалт, бүртгэл. ROLLBACK. Ажиллуулах: make db-check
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
\set A 'ed000000-0000-7000-8000-000000000001'
\set B 'ed000000-0000-7000-8000-000000000002'
INSERT INTO tenants (id, name, unit_limit) VALUES (:'A', 'Загвар A', 10), (:'B', 'Загвар B', 10);
INSERT INTO units (id, tenant_id, name) VALUES ('ed000000-0000-7000-8000-000000000101', :'A', 'А1'), ('ed000000-0000-7000-8000-000000000102', :'B', 'Б1');

SELECT set_config('app.tenant_id', :'A', true) \g /dev/null
SET LOCAL ROLE gps_app;
INSERT INTO unit_templates (tenant_id, id, name, content) VALUES (:'A', 'ed000000-0000-7000-8000-000000000201', 'Howo 25тн', '{"fields":{}}');
SELECT pg_temp.expect_error($$INSERT INTO unit_templates (tenant_id, name, content) VALUES ('ed000000-0000-7000-8000-000000000001', 'HOWO 25ТН', '{}')$$, '23505', 'нэр давхцахгүй');
SELECT pg_temp.expect_error($$INSERT INTO unit_templates (tenant_id, name, content) VALUES ('ed000000-0000-7000-8000-000000000001', 'x', '[]')$$, '23514', 'агуулга объект');
SELECT pg_temp.expect_error($$INSERT INTO unit_templates (tenant_id, name, content) VALUES ('ed000000-0000-7000-8000-000000000002', 'x', '{}')$$, '42501', 'өөр байгууллагад бичихгүй');
INSERT INTO unit_template_units (tenant_id, unit_id, template_id, version) VALUES (:'A', 'ed000000-0000-7000-8000-000000000101', 'ed000000-0000-7000-8000-000000000201', 1);
SELECT pg_temp.expect_error($$INSERT INTO unit_template_units (tenant_id, unit_id, template_id, version)
  VALUES ('ed000000-0000-7000-8000-000000000001', 'ed000000-0000-7000-8000-000000000102', 'ed000000-0000-7000-8000-000000000201', 1)$$, '23503', 'өөр байгууллагын машин холбохгүй');
UPDATE unit_templates SET content = '{"fields":{"type":"truck"}}', version = 2 WHERE name = 'Howo 25тн';
RESET ROLE;
SELECT pg_temp.expect_eq((SELECT string_agg(action || ' ' || object_name || ' ' || changes::text, '; ' ORDER BY id) FROM audit_log
  WHERE tenant_id = :'A' AND object_type = 'unit_template'), 'create Howo 25тн {"name": {"new": "Howo 25тн"}, "content": {"changed": true}}', 'үүсгэсэн, агуулга өөрчилсөн нь бүртгэлд');

SELECT set_config('app.tenant_id', :'B', true) \g /dev/null
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM unit_templates), '0', 'өөр байгууллагын загвар харагдахгүй');
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM unit_template_units), '0', 'өөр байгууллагын холбоос харагдахгүй');
RESET ROLE;
SELECT set_config('app.tenant_id', :'A', true) \g /dev/null
SET LOCAL ROLE gps_app;
DELETE FROM unit_templates WHERE name = 'Howo 25тн';
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM unit_template_units), '0', 'загвар устахад холбоос хамт, машин үлдэнэ');
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM units), '1', 'машин хэвээр');
RESET ROLE;
SELECT pg_temp.expect_eq((SELECT ('unit_template_units' = ANY (t) AND array_position(t, 'unit_template_units') < array_position(t, 'unit_templates')
  AND array_position(t, 'unit_templates') < array_position(t, 'units'))::text FROM app.tenant_purge_tables() t), 'true', 'гэрээ дуусахад устах жагсаалтад');
ROLLBACK;
