-- app.device_models (20261217000200): апп уншина, бичиж чадахгүй; JSON-ийн төрөл, slug-ийн хэлбэр.
-- Нэг transaction, төгсгөлд ROLLBACK. Ажиллуулах: make db-check
\set ON_ERROR_STOP 1
BEGIN;

CREATE FUNCTION pg_temp.expect_eq(actual bigint, expected bigint, label text) RETURNS void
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

-- Эзэн (migration-ий role): хэлбэрийн CHECK.
SELECT pg_temp.expect_error($$INSERT INTO app.device_models (id, vendor, name, protocol, port)
  VALUES ('Bad_Id', 'X', 'Y', 'gt06', 5023)$$, '23514', 'slug том үсэг/доогуур зураас');
SELECT pg_temp.expect_error($$INSERT INTO app.device_models (id, vendor, name, protocol, port)
  VALUES ('x-y', 'X', 'Y', 'gt06', 70000)$$, '23514', 'порт хүрээнээс гадуур');
SELECT pg_temp.expect_error($$INSERT INTO app.device_models (id, vendor, name, protocol, port, commands)
  VALUES ('x-y', 'X', 'Y', 'gt06', 5023, '[]')$$, '23514', 'commands объект биш');

-- Тохируулах заавар (20270224000100): зөвхөн мэдэгдэх орлуулга, хаяг хатуу бичигдээгүй, SMS-д багтана.
SELECT pg_temp.expect_eq((SELECT count(*) FROM app.device_models WHERE config_profile <> '{}'), 7, 'профайлтай загвар');
SELECT pg_temp.expect_eq((SELECT count(*) FROM app.device_models, jsonb_array_elements(config_profile->'steps') s
  WHERE regexp_replace(s->>'command', '\{(host|ip|backup_host|port|apn)\}', '', 'g') ~ '[{}]'
     OR s->>'command' ~ '[0-9]+\.[0-9]+\.[0-9]+' OR length(s->>'command') > 100), 0, 'командын загвар зөв');

-- gps_app: tenant-гүйгээр ч уншина (нийтийн лавлах), бичих эрхгүй.
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_eq((SELECT count(*) FROM app.device_models WHERE status = 'active'), 11, 'апп уншина');
SELECT pg_temp.expect_eq((SELECT count(*) FROM app.device_models WHERE protocol = 'teltonika'), 4, 'протоколоор');
SELECT pg_temp.expect_error($$INSERT INTO app.device_models (id, vendor, name, protocol, port)
  VALUES ('x-y', 'X', 'Y', 'gt06', 5023)$$, '42501', 'апп нэмж чадахгүй');
SELECT pg_temp.expect_error($$UPDATE app.device_models SET port = 1$$, '42501', 'апп засаж чадахгүй');
SELECT pg_temp.expect_error($$DELETE FROM app.device_models$$, '42501', 'апп устгаж чадахгүй');

-- devices.model_id (20261217000300): апп сангийн загварыг заана, байхгүй загвар → FK.
RESET ROLE;
INSERT INTO tenants (id, name, unit_limit) VALUES ('a5000000-0000-7000-8000-000000000001', 'DM A', 10);
INSERT INTO units (id, tenant_id, name) VALUES
  ('a5000000-0000-7000-8000-000000000101', 'a5000000-0000-7000-8000-000000000001', 'нэг'),
  ('a5000000-0000-7000-8000-000000000102', 'a5000000-0000-7000-8000-000000000001', 'хоёр');
SELECT set_config('app.tenant_id', 'a5000000-0000-7000-8000-000000000001', true);
SET LOCAL ROLE gps_app;
INSERT INTO devices (tenant_id, unit_id, device_identifier, protocol, model_id)
  VALUES ('a5000000-0000-7000-8000-000000000001', 'a5000000-0000-7000-8000-000000000101', '865000000000001',
          'teltonika', 'teltonika-fmb920');
SELECT pg_temp.expect_eq((SELECT count(*) FROM devices WHERE model_id = 'teltonika-fmb920'), 1, 'апп загвар заана');
SELECT pg_temp.expect_error($$INSERT INTO devices (tenant_id, unit_id, device_identifier, protocol, model_id)
  VALUES ('a5000000-0000-7000-8000-000000000001', 'a5000000-0000-7000-8000-000000000102', '865000000000002',
          'gt06', 'no-such-model')$$, '23503', 'байхгүй загвар → FK');
RESET ROLE;
SELECT pg_temp.expect_error($$DELETE FROM app.device_models WHERE id = 'teltonika-fmb920'$$, '23503',
  'ашиглагдаж буй загварыг устгахгүй');

ROLLBACK;
