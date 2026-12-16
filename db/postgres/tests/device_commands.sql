-- device_commands (20261218000100): outbox (device.commands), цуцлах, аппын эрх, tenant тусгаарлалт.
-- gps_app role-оор, бодит RLS-ийн эсрэг. Нэг transaction, төгсгөлд ROLLBACK. Ажиллуулах: make db-check
\set ON_ERROR_STOP 1
BEGIN;

INSERT INTO tenants (id, name, unit_limit) VALUES
  ('a5000000-0000-7000-8000-000000000001', 'Cmd A', 10),
  ('b5000000-0000-7000-8000-000000000001', 'Cmd B', 10);
INSERT INTO units (id, tenant_id, name) VALUES
  ('a5000000-0000-7000-8000-000000000101', 'a5000000-0000-7000-8000-000000000001', 'A машин'),
  ('b5000000-0000-7000-8000-000000000101', 'b5000000-0000-7000-8000-000000000001', 'B машин');
INSERT INTO devices (id, tenant_id, unit_id, device_identifier, protocol) VALUES
  ('a5000000-0000-7000-8000-000000000201', 'a5000000-0000-7000-8000-000000000001',
   'a5000000-0000-7000-8000-000000000101', '865000000000001', 'teltonika'),
  ('b5000000-0000-7000-8000-000000000201', 'b5000000-0000-7000-8000-000000000001',
   'b5000000-0000-7000-8000-000000000101', '865000000000002', 'gt06');
INSERT INTO roles (id, tenant_id, builtin, name) VALUES
  ('a5000000-0000-7000-8000-000000000301', 'a5000000-0000-7000-8000-000000000001', 'owner', 'Эзэн'),
  ('b5000000-0000-7000-8000-000000000301', 'b5000000-0000-7000-8000-000000000001', 'owner', 'Эзэн');
INSERT INTO users (id, tenant_id, email, display_name, role_id, unit_access) VALUES
  ('a5000000-0000-7000-8000-000000000401', 'a5000000-0000-7000-8000-000000000001', 'owner@cmd-a.test', 'A',
   'a5000000-0000-7000-8000-000000000301', 'all'),
  ('b5000000-0000-7000-8000-000000000401', 'b5000000-0000-7000-8000-000000000001', 'owner@cmd-b.test', 'B',
   'b5000000-0000-7000-8000-000000000301', 'all');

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

SELECT set_config('app.tenant_id', 'a5000000-0000-7000-8000-000000000001', true);
SET LOCAL ROLE gps_app;
INSERT INTO device_commands (id, tenant_id, unit_id, device_id, device_identifier, protocol, command, type, text,
                             created_by, created_at, expires_at)
VALUES ('a5000000-0000-7000-8000-000000000501', 'a5000000-0000-7000-8000-000000000001',
        'a5000000-0000-7000-8000-000000000101', 'a5000000-0000-7000-8000-000000000201', '865000000000001', 'teltonika',
        'location', 'custom', 'getgps', 'a5000000-0000-7000-8000-000000000401',
        '2026-12-18 01:02:03.5+00', '2026-12-19 01:02:03.5+00');

SELECT pg_temp.expect_eq((SELECT count(*) FROM outbox WHERE topic = 'device.commands'
                            AND message_key = '865000000000001'), 1, 'нэмэхэд outbox-д нэг мессеж');
-- Байт: эхний талбар command_id (0x0a, урт 36), text = getgps (0x3a 06), expires_at seconds/nanos.
SELECT pg_temp.expect_eq((SELECT get_byte(payload, 0) * 256 + get_byte(payload, 1) FROM outbox
                           WHERE topic = 'device.commands'), x'0a24'::int, 'payload command_id-аар эхэлнэ');
SELECT pg_temp.expect_eq(((SELECT position('\x3a06676574677073'::bytea IN payload) FROM outbox
                            WHERE topic = 'device.commands') > 0)::int, 1, 'payload-д text = getgps');
SELECT pg_temp.expect_eq(((SELECT position(app.pb_message(8,
                                    app.pb_varint(1, extract(epoch FROM timestamptz '2026-12-19 01:02:03+00')::bigint)
                                    || app.pb_varint(2, 500000000)) IN payload)
                             FROM outbox WHERE topic = 'device.commands') > 0)::int, 1,
                         'payload-д expires_at (секунд + нано)');
SELECT pg_temp.expect_eq((SELECT position('\x4801'::bytea IN payload) FROM outbox
                           WHERE topic = 'device.commands'), 0, 'шинэ команд cancelled биш');

-- Цуцлах → хоёр дахь мессеж cancelled=true. Дахин «цуцлах» нь шинэ мессеж бичихгүй.
UPDATE device_commands SET status = 'cancelled', updated_at = now() WHERE id = 'a5000000-0000-7000-8000-000000000501';
UPDATE device_commands SET updated_at = now() WHERE id = 'a5000000-0000-7000-8000-000000000501';
SELECT pg_temp.expect_eq((SELECT count(*) FROM outbox WHERE topic = 'device.commands'), 2, 'цуцлахад нэг л мессеж');
SELECT pg_temp.expect_eq((SELECT count(*) FROM outbox WHERE topic = 'device.commands'
                            AND position('\x4801'::bytea IN payload) > 0), 1, 'цуцлах мессеж cancelled=true');

-- Аппын эрх: текст засах, устгах боломжгүй.
SELECT pg_temp.expect_error($$UPDATE device_commands SET text = 'cpureset'$$, '42501', 'апп текст засахгүй');
SELECT pg_temp.expect_error($$DELETE FROM device_commands$$, '42501', 'апп устгахгүй (аудит)');
-- Хэлбэр: хугацаа ≤ 7 хоног, төрөл.
SELECT pg_temp.expect_error($$INSERT INTO device_commands (tenant_id, unit_id, device_id, device_identifier, protocol,
    command, type, text, created_by, expires_at)
  VALUES ('a5000000-0000-7000-8000-000000000001', 'a5000000-0000-7000-8000-000000000101',
          'a5000000-0000-7000-8000-000000000201', '865000000000001', 'teltonika', 'location', 'custom', 'getgps',
          'a5000000-0000-7000-8000-000000000401', now() + interval '8 days')$$, '23514', 'хугацаа 7 хоногоос урт');
SELECT pg_temp.expect_error($$INSERT INTO device_commands (tenant_id, unit_id, device_id, device_identifier, protocol,
    command, type, text, created_by, expires_at)
  VALUES ('a5000000-0000-7000-8000-000000000001', 'a5000000-0000-7000-8000-000000000101',
          'a5000000-0000-7000-8000-000000000201', '865000000000001', 'teltonika', 'stop', 'engineStop', 'x',
          'a5000000-0000-7000-8000-000000000401', now() + interval '1 day')$$, '23514', 'P1-д зөвхөн custom төрөл');

-- Tenant B: A-ийн командыг харахгүй, A-ийн төхөөрөмж рүү команд үүсгэхгүй.
RESET ROLE;
SELECT set_config('app.tenant_id', 'b5000000-0000-7000-8000-000000000001', true);
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_eq((SELECT count(*) FROM device_commands), 0, 'B нь A-ийн командыг харахгүй');
SELECT pg_temp.expect_error($$INSERT INTO device_commands (tenant_id, unit_id, device_id, device_identifier, protocol,
    command, type, text, created_by, expires_at)
  VALUES ('a5000000-0000-7000-8000-000000000001', 'a5000000-0000-7000-8000-000000000101',
          'a5000000-0000-7000-8000-000000000201', '865000000000001', 'teltonika', 'location', 'custom', 'getgps',
          'a5000000-0000-7000-8000-000000000401', now() + interval '1 day')$$, '42501', 'B, A-ийн нэрээр (WITH CHECK)');
SELECT pg_temp.expect_error($$INSERT INTO device_commands (tenant_id, unit_id, device_id, device_identifier, protocol,
    command, type, text, created_by, expires_at)
  VALUES ('b5000000-0000-7000-8000-000000000001', 'b5000000-0000-7000-8000-000000000101',
          'a5000000-0000-7000-8000-000000000201', '865000000000001', 'teltonika', 'location', 'custom', 'getgps',
          'b5000000-0000-7000-8000-000000000401', now() + interval '1 day')$$, '23503',
  'B-ийн мөрөнд A-ийн төхөөрөмж (нийлмэл FK)');

ROLLBACK;
