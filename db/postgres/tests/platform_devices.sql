-- Төхөөрөмж хайх, загварын сан (20270312000100, ADR-0045): эрх, төгсгөлөөр таарах, аудит, байршилгүй.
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



INSERT INTO platform.staff (id, idp_subject, email, display_name, role, status) VALUES
  ('ca000000-0000-7000-8000-000000000001', 'pd-support', 'sup@pd.test', 'Дэмжлэг', 'support', 'active'),
  ('ca000000-0000-7000-8000-000000000002', 'pd-finance', 'fin@pd.test', 'Санхүү', 'finance', 'active'),
  ('ca000000-0000-7000-8000-000000000003', 'pd-installer', 'inst@pd.test', 'Суурилуулагч', 'installer', 'active'),
  ('ca000000-0000-7000-8000-000000000004', 'pd-off', 'off@pd.test', 'Гарсан', 'support', 'disabled');
INSERT INTO tenants (id, name, unit_limit) VALUES
  ('ca000000-0000-7000-8000-0000000000a1', 'PD А', 100), ('ca000000-0000-7000-8000-0000000000b1', 'PD Б', 100);
INSERT INTO units (id, tenant_id, name) VALUES
  ('ca000000-0000-7000-8000-0000000001a1', 'ca000000-0000-7000-8000-0000000000a1', 'PD нэг'),
  ('ca000000-0000-7000-8000-0000000001b1', 'ca000000-0000-7000-8000-0000000000b1', 'PD хоёр');
INSERT INTO devices (tenant_id, unit_id, device_identifier, protocol, model_id, model, sim_phone, sim_iccid, installed_at, removed_at) VALUES
  ('ca000000-0000-7000-8000-0000000000a1', 'ca000000-0000-7000-8000-0000000001a1', '867000099987654', 'teltonika', 'teltonika-fmb920', NULL, NULL, NULL,
   now() - interval '9 days', now() - interval '2 days'),
  ('ca000000-0000-7000-8000-0000000000b1', 'ca000000-0000-7000-8000-0000000001b1', '867000099987654', 'teltonika', 'teltonika-fmb920', 'өөр', '+97690001234',
   '8997600000000099871F', now() - interval '2 days', NULL),
  ('ca000000-0000-7000-8000-0000000000a1', 'ca000000-0000-7000-8000-0000000001a1', 'PD-Unit_77-x9', 'wialon', NULL, 'Гар бичсэн', NULL, NULL, now() - interval '1 day', NULL);

CREATE FUNCTION pg_temp.found(q text) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(string_agg(concat_ws('/', unit_name, tenant_name, model, removed_at IS NULL), ' ' ORDER BY ord), '-')
    FROM platform.find_devices('ca000000-0000-7000-8000-000000000001', q) WITH ORDINALITY AS f(id, tenant_id, tenant_name, tenant_status, unit_id,
      unit_name, plate_number, unit_status, device_identifier, protocol, model, sim_phone, sim_iccid, sim_operator, installed_at, removed_at, ord) $$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO gps_platform, gps_app;

SET LOCAL ROLE gps_platform;
SELECT pg_temp.expect_error($$SELECT * FROM platform.find_devices('ca000000-0000-7000-8000-000000000002', '87654')$$, '42501', 'санхүү хайхгүй');
SELECT pg_temp.expect_error($$SELECT * FROM platform.find_devices('ca000000-0000-7000-8000-000000000003', '87654')$$, '42501', 'суурилуулагч хайхгүй');
SELECT pg_temp.expect_error($$SELECT * FROM platform.find_devices('ca000000-0000-7000-8000-000000000004', '87654')$$, '42501', 'гарсан ажилтан хайхгүй');
SELECT pg_temp.expect_error($$SELECT pg_temp.found('654')$$, '22023', '3 орон богино');
SELECT pg_temp.expect_error($$SELECT pg_temp.found(' - - ')$$, '22023', 'хоосон');
SELECT pg_temp.expect_error($$SELECT pg_temp.found('%%%%%')$$, '22023', 'тэмдэгт');
SELECT pg_temp.expect_error($$SELECT pg_temp.found(NULL)$$, '22023', 'NULL');
SELECT pg_temp.expect_error($$SELECT sim_phone FROM devices$$, '42501', 'хүснэгт шууд уншихгүй');
SELECT pg_temp.expect_eq(pg_temp.found('8670000 9998-7654'), 'PD хоёр/PD Б/Teltonika FMB920/t PD нэг/PD А/Teltonika FMB920/f', 'IMEI: одоогийнх эхэнд, өмнөх нь дараа');
SELECT pg_temp.expect_eq(pg_temp.found('99987654'), pg_temp.found('867000099987654'), 'сүүлийн орон');
SELECT pg_temp.expect_eq(pg_temp.found('86700009998'), '-', 'эхний оронгоор биш');
SELECT pg_temp.expect_eq(pg_temp.found('+976 9000-1234'), 'PD хоёр/PD Б/Teltonika FMB920/t', 'утас');
SELECT pg_temp.expect_eq(pg_temp.found('90001234'), 'PD хоёр/PD Б/Teltonika FMB920/t', 'улсын кодгүй утас');
SELECT pg_temp.expect_eq(pg_temp.found('99871f'), 'PD хоёр/PD Б/Teltonika FMB920/t', 'ICCID, жижиг үсэг');
SELECT pg_temp.expect_eq(pg_temp.found('pd-unit_77-X9'), 'PD нэг/PD А/Гар бичсэн/t', 'зураастай танигч');
RESET ROLE;
SELECT pg_temp.expect_eq((SELECT concat_ws('|', after ->> 'query', after ->> 'rows', jsonb_array_length(after -> 'tenants'), tenant_id IS NULL)
  FROM platform.audit_log WHERE action = 'devices.search' AND staff_id = 'ca000000-0000-7000-8000-000000000001' ORDER BY id LIMIT 1),
  '867000099987654|2|2|t', 'аудит');
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM platform.audit_log WHERE action = 'devices.search'
  AND staff_id = 'ca000000-0000-7000-8000-000000000001' AND after ->> 'rows' = '0'), '1', 'олдоогүй хайлт ч аудитад');

-- Олон таарвал 51-ээр тасална.
INSERT INTO units (id, tenant_id, name) SELECT ('ca000000-0000-7000-8000-0000000' || (10000 + i))::uuid, 'ca000000-0000-7000-8000-0000000000a1', 'PD ' || i
  FROM generate_series(1, 60) i;
INSERT INTO devices (tenant_id, unit_id, device_identifier, protocol)
  SELECT 'ca000000-0000-7000-8000-0000000000a1', ('ca000000-0000-7000-8000-0000000' || (10000 + i))::uuid, 'PD' || (100 + i) || 'zz9z', 'wialon' FROM generate_series(1, 60) i;
SET LOCAL ROLE gps_platform;
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM platform.find_devices('ca000000-0000-7000-8000-000000000001', 'zz9z')), '51', 'дээд тоо');

SELECT pg_temp.expect_error($$SELECT * FROM platform.device_models('ca000000-0000-7000-8000-000000000002')$$, '42501', 'санхүүд загвар хэрэггүй');
RESET ROLE;
SELECT count(*) AS n FROM devices WHERE model_id = 'teltonika-fmb920' AND removed_at IS NULL \gset
SET LOCAL ROLE gps_platform;
SELECT pg_temp.expect_eq((SELECT concat_ws('|', count(*), max(devices) FILTER (WHERE id = 'teltonika-fmb920'))
  FROM platform.device_models('ca000000-0000-7000-8000-000000000003')), '11|' || :'n', 'суурилуулагч санг үзнэ, салгасныг тоолохгүй');
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_error($$SELECT * FROM platform.find_devices('ca000000-0000-7000-8000-000000000001', '87654')$$, '42501', 'харилцагчийн API дуудахгүй');

ROLLBACK;
