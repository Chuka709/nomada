-- unit_sensors (20270127000100): хэлбэр, RLS, баганын эрх, аудит. Нэг transaction, төгсгөлд ROLLBACK. Ажиллуулах: make db-check
\set ON_ERROR_STOP 1
BEGIN;

INSERT INTO tenants (id, name, unit_limit) VALUES ('a9000000-0000-7000-8000-000000000001', 'Мэдрэгч A', 10), ('a9000000-0000-7000-8000-000000000002', 'Мэдрэгч Б', 10);
INSERT INTO units (id, tenant_id, name) VALUES ('a9000000-0000-7000-8000-000000000101', 'a9000000-0000-7000-8000-000000000001', '6929 УАК'), ('a9000000-0000-7000-8000-000000000201', 'a9000000-0000-7000-8000-000000000002', 'бусдын');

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

INSERT INTO unit_sensors (tenant_id, unit_id, name, kind, sources, calibrations)
  VALUES ('a9000000-0000-7000-8000-000000000002', 'a9000000-0000-7000-8000-000000000201', 'Нууц', 'voltage', '[{}]', '[{}]');

SELECT set_config('app.tenant_id', 'a9000000-0000-7000-8000-000000000001', true);
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_ok($$INSERT INTO unit_sensors (tenant_id, unit_id, name, kind, sources, calibrations) VALUES ('a9000000-0000-7000-8000-000000000001', 'a9000000-0000-7000-8000-000000000101', 'Хүчдэл', 'voltage', '[{"param":"power","factor":1}]', '[{}]')$$, 'мэдрэгч нэмэх');
SELECT pg_temp.expect_error($$INSERT INTO unit_sensors (tenant_id, unit_id, name, kind, sources, calibrations) VALUES ('a9000000-0000-7000-8000-000000000001', 'a9000000-0000-7000-8000-000000000101', 'ХҮЧДЭЛ', 'voltage', '[{"param":"power","factor":1}]', '[{}]')$$, '23505', 'нэг машинд ижил нэр (том жижиг үсэг)');
SELECT pg_temp.expect_error($$INSERT INTO unit_sensors (tenant_id, unit_id, name, kind, sources, calibrations) VALUES ('a9000000-0000-7000-8000-000000000001', 'a9000000-0000-7000-8000-000000000101', '', 'voltage', '[{"param":"power","factor":1}]', '[{}]')$$, '23514', 'хоосон нэр');
SELECT pg_temp.expect_error($$INSERT INTO unit_sensors (tenant_id, unit_id, name, kind, sources, calibrations) VALUES ('a9000000-0000-7000-8000-000000000001', 'a9000000-0000-7000-8000-000000000101', 'x', 'gas', '[{"param":"power","factor":1}]', '[{}]')$$, '23514', 'үл мэдэгдэх төрөл');
SELECT pg_temp.expect_error($$INSERT INTO unit_sensors (tenant_id, unit_id, name, kind, sources, calibrations) VALUES ('a9000000-0000-7000-8000-000000000001', 'a9000000-0000-7000-8000-000000000101', 'x', 'voltage', '[{"param":"power","factor":1}]', '[]')$$, '23514', 'тохируулгагүй');
SELECT pg_temp.expect_error($$INSERT INTO unit_sensors (tenant_id, unit_id, name, kind, sources, calibrations) VALUES ('a9000000-0000-7000-8000-000000000001', 'a9000000-0000-7000-8000-000000000101', 'x', 'voltage', '[{"param":"power","factor":1}]', '{}')$$, '23514', 'тохируулга массив биш');
SELECT pg_temp.expect_error($$INSERT INTO unit_sensors (tenant_id, unit_id, name, kind, sources, calibrations) VALUES ('a9000000-0000-7000-8000-000000000001', 'a9000000-0000-7000-8000-000000000201', 'x', 'voltage', '[{"param":"power","factor":1}]', '[{}]')$$, '23503', 'өөр байгууллагын машин');
SELECT pg_temp.expect_error($$INSERT INTO unit_sensors (tenant_id, unit_id, name, kind, sources, calibrations) VALUES ('a9000000-0000-7000-8000-000000000002', 'a9000000-0000-7000-8000-000000000201', 'x', 'voltage', '[{"param":"power","factor":1}]', '[{}]')$$, '42501', 'өөр байгууллагад бичих (RLS)');
SELECT pg_temp.expect_true((SELECT count(*) = 1 FROM unit_sensors), 'бусдын мэдрэгч харагдахгүй');
SELECT pg_temp.expect_error($$UPDATE unit_sensors SET unit_id = 'a9000000-0000-7000-8000-000000000101'$$, '42501', 'өөр машин руу зөөхгүй');

RESET ROLE;
-- Нэг transaction доторх өөрчлөлт нэг мөр болж нэгддэг тул нэмсэн мөрийн утгад харагдана.
SELECT pg_temp.expect_true((SELECT object_name = '6929 УАК · Хүчдэл' AND action = 'create' AND changes ? 'sources'
  FROM audit_log WHERE tenant_id = 'a9000000-0000-7000-8000-000000000001' AND object_type = 'unit_sensor'), 'аудит: машин, мэдрэгчийн нэр');
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_ok($$UPDATE unit_sensors SET name = 'Тэжээл', unit = 'В'$$, 'засах');
SELECT pg_temp.expect_ok($$DELETE FROM unit_sensors$$, 'устгах');
RESET ROLE;
SELECT pg_temp.expect_true((SELECT count(*) = 1 FROM unit_sensors WHERE tenant_id = 'a9000000-0000-7000-8000-000000000002'), 'бусдынх устаагүй');
DELETE FROM units WHERE id = 'a9000000-0000-7000-8000-000000000201';
SELECT pg_temp.expect_true((SELECT count(*) = 0 FROM unit_sensors WHERE tenant_id = 'a9000000-0000-7000-8000-000000000002'), 'машинаа дагаж устана');

-- Stream руу (unit.sensors): нэмэх, засах, устгах, машиныг устгах, сэргээх.
CREATE TEMP TABLE ids (k text, v text);
GRANT ALL ON ids TO gps_app;
CREATE FUNCTION pg_temp.last(p_name text) RETURNS text LANGUAGE sql AS $$
  SELECT CASE WHEN o.payload IS NULL THEN '∅' ELSE encode(o.payload, 'escape') END FROM outbox o
   WHERE o.topic = 'unit.sensors' AND o.message_key = (SELECT v FROM ids WHERE k = p_name) ORDER BY o.id DESC LIMIT 1
$$;
SET LOCAL ROLE gps_app;
WITH x AS (INSERT INTO unit_sensors (tenant_id, unit_id, name, kind, sources, calibrations)
  VALUES ('a9000000-0000-7000-8000-000000000001', 'a9000000-0000-7000-8000-000000000101', 'Volt', 'voltage',
          '[{"param":"power","factor":2}]', '[{"table":[]}]') RETURNING id)
INSERT INTO ids SELECT 'volt', id::text FROM x;
RESET ROLE;
SELECT pg_temp.expect_true(pg_temp.last('volt') LIKE '%a9000000-0000-7000-8000-000000000101%Volt%"factor": 2%"only_ignition_on": false%', 'outbox: нэмсэн');
SET LOCAL ROLE gps_app;
UPDATE unit_sensors SET name = 'Amper';
RESET ROLE;
SELECT pg_temp.expect_true(pg_temp.last('volt') LIKE '%Amper%', 'outbox: зассан');
UPDATE units SET status = 'deleted', deleted_at = now() WHERE id = 'a9000000-0000-7000-8000-000000000101';
SELECT pg_temp.expect_true(pg_temp.last('volt') = '∅', 'outbox: устгасан машин — tombstone');
UPDATE units SET status = 'active', deleted_at = NULL WHERE id = 'a9000000-0000-7000-8000-000000000101';
SELECT pg_temp.expect_true(pg_temp.last('volt') LIKE '%Amper%', 'outbox: сэргээсэн машин');
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_true(app.resync_unit_sensors() = 1, 'resync: зөвхөн өөрийн байгууллагынх');
DELETE FROM unit_sensors;
RESET ROLE;
SELECT pg_temp.expect_true(pg_temp.last('volt') = '∅', 'outbox: устгасан — tombstone');

ROLLBACK;
