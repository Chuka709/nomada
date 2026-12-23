-- report_templates (20270103000100): tenant тусгаарлалт, нэрийн давхардал, зохиогч устах. gps_app role-оор.
-- Нэг transaction, төгсгөлд ROLLBACK. Ажиллуулах: make db-check
\set ON_ERROR_STOP 1
BEGIN;

INSERT INTO tenants (id, name, unit_limit) VALUES
  ('a9000000-0000-7000-8000-000000000001', 'Загвар A', 10), ('b9000000-0000-7000-8000-000000000001', 'Загвар B', 10);
INSERT INTO report_templates (id, tenant_id, name, period, tables, scope) VALUES
  ('b9000000-0000-7000-8000-0000000000a1', 'b9000000-0000-7000-8000-000000000001', 'Сар', 'month', '{summary}', '{}');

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
CREATE FUNCTION pg_temp.touched(sql text) RETURNS bigint
  LANGUAGE plpgsql AS $$
DECLARE n bigint;
BEGIN
  EXECUTE sql;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

SELECT set_config('app.tenant_id', 'a9000000-0000-7000-8000-000000000001', true);
SET LOCAL ROLE gps_app;

SELECT pg_temp.expect_true((SELECT count(*) = 0 FROM report_templates), 'A, B-ийн загварыг харахгүй');
SELECT pg_temp.expect_true(pg_temp.touched($$INSERT INTO report_templates (tenant_id, name, period, tables, scope, options) VALUES
  ('a9000000-0000-7000-8000-000000000001', 'Сар', 'month', '{summary}', '{}', '{}')$$) = 1, 'ижил нэр өөр tenant-д');
SELECT pg_temp.expect_error($$INSERT INTO report_templates (tenant_id, name, period, tables, scope) VALUES
  ('a9000000-0000-7000-8000-000000000001', 'САР', 'month', '{summary}', '{}')$$, '23505', 'нэр том/жижиг үсгээр давхардсан');
SELECT pg_temp.expect_error($$INSERT INTO report_templates (tenant_id, name, period, tables, scope) VALUES
  ('b9000000-0000-7000-8000-000000000001', 'x', 'month', '{summary}', '{}')$$, '42501', 'A, B-ийн нэрээр бичихгүй');
SELECT pg_temp.expect_error($$INSERT INTO report_templates (tenant_id, name, period, tables, scope) VALUES
  ('a9000000-0000-7000-8000-000000000001', 'x', 'custom', '{summary}', '{}')$$, '23514', 'тогтсон хугацаа загварт орохгүй');
SELECT pg_temp.expect_error($$UPDATE report_templates SET tenant_id = 'b9000000-0000-7000-8000-000000000001'$$, '42501',
  'загварыг өөр tenant руу шилжүүлэхгүй');
SELECT pg_temp.expect_true(pg_temp.touched($$UPDATE report_templates SET name = 'x' WHERE id = 'b9000000-0000-7000-8000-0000000000a1'$$) = 0,
  'A, B-ийн загварыг өөрчлөхгүй');
SELECT pg_temp.expect_true(pg_temp.touched($$DELETE FROM report_templates$$) = 1, 'A зөвхөн өөрийнхөө загварыг устгана');
RESET ROLE;
SELECT pg_temp.expect_true((SELECT name = 'Сар' FROM report_templates WHERE id = 'b9000000-0000-7000-8000-0000000000a1'), 'B-ийн загвар хэвээр');

ROLLBACK;
