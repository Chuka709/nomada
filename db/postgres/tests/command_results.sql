-- app.apply_command_result (20261219000100): төлөвийн шилжилт, давталт, цуцлалтын дараах үр дүн, эрх.
-- Sink-ийн role (gps_command_status)-оор. Нэг transaction, төгсгөлд ROLLBACK. Ажиллуулах: make db-check
\set ON_ERROR_STOP 1
BEGIN;

INSERT INTO tenants (id, name, unit_limit) VALUES
  ('a6000000-0000-7000-8000-000000000001', 'Res A', 10),
  ('b6000000-0000-7000-8000-000000000001', 'Res B', 10);
INSERT INTO units (id, tenant_id, name) VALUES
  ('a6000000-0000-7000-8000-000000000101', 'a6000000-0000-7000-8000-000000000001', 'A машин');
INSERT INTO devices (id, tenant_id, unit_id, device_identifier, protocol) VALUES
  ('a6000000-0000-7000-8000-000000000201', 'a6000000-0000-7000-8000-000000000001',
   'a6000000-0000-7000-8000-000000000101', '866000000000001', 'teltonika');
INSERT INTO roles (id, tenant_id, builtin, name) VALUES
  ('a6000000-0000-7000-8000-000000000301', 'a6000000-0000-7000-8000-000000000001', 'owner', 'Эзэн');
INSERT INTO users (id, tenant_id, email, display_name, role_id, unit_access) VALUES
  ('a6000000-0000-7000-8000-000000000401', 'a6000000-0000-7000-8000-000000000001', 'owner@res-a.test', 'A',
   'a6000000-0000-7000-8000-000000000301', 'all');
-- 501: queued → sent → responded; 502: responded (SENT-ээс өмнө); 503: cancelled → sent; 504: sent → failed.
INSERT INTO device_commands (id, tenant_id, unit_id, device_id, device_identifier, protocol, command, type, text,
                             status, created_by, expires_at)
SELECT ('a6000000-0000-7000-8000-00000000050' || n)::uuid, 'a6000000-0000-7000-8000-000000000001',
       'a6000000-0000-7000-8000-000000000101', 'a6000000-0000-7000-8000-000000000201', '866000000000001',
       'teltonika', 'location', 'custom', 'getgps', CASE n WHEN 3 THEN 'cancelled' ELSE 'queued' END,
       'a6000000-0000-7000-8000-000000000401', now() + interval '1 day'
  FROM generate_series(1, 4) n;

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
-- Шалгах мөр (эзний эрхээр уншина — sink-ийн role хүснэгтийг харахгүй).
CREATE FUNCTION pg_temp.row_of(p_id text) RETURNS text
  LANGUAGE sql AS $$
  SELECT status || '|' || coalesce(to_char(sent_at AT TIME ZONE 'UTC', 'HH24:MI:SS'), '-') || '|'
         || coalesce(to_char(responded_at AT TIME ZONE 'UTC', 'HH24:MI:SS'), '-') || '|'
         || coalesce(response, '-') || '|' || coalesce(error, '-')
    FROM device_commands WHERE id = ('a6000000-0000-7000-8000-00000000050' || p_id)::uuid
$$;
CREATE FUNCTION pg_temp.apply(p_id text, p_status text, p_at text, p_response text DEFAULT '',
                              p_error text DEFAULT '', p_tenant text DEFAULT 'a6000000-0000-7000-8000-000000000001')
  RETURNS text LANGUAGE sql AS $$
  SELECT app.apply_command_result(p_tenant::uuid, ('a6000000-0000-7000-8000-00000000050' || p_id)::uuid, p_status,
                                  ('2026-12-19 ' || p_at || '+00')::timestamptz, p_response, p_error)
$$;
GRANT EXECUTE ON FUNCTION pg_temp.apply(text, text, text, text, text, text) TO gps_command_status;

SELECT pg_temp.expect_eq((SELECT count(*)::text FROM outbox WHERE topic = 'device.commands'
                            AND message_key = '866000000000001'), '3',
                         'эхлэл: queued гурван командын мессеж');

SET LOCAL ROLE gps_command_status;
-- queued → sent → (давтагдсан sent) → responded → (оройтсон failed).
SELECT pg_temp.expect_eq(pg_temp.apply('1', 'sent', '10:00:01'), 'applied', 'queued → sent');
SELECT pg_temp.expect_eq(pg_temp.apply('1', 'sent', '10:00:09'), 'stale', 'давтагдсан sent өөрчлөхгүй');
SELECT pg_temp.expect_eq(pg_temp.apply('1', 'responded', '10:00:05', 'GPS:1 Lat:47.9'), 'applied', 'sent → responded');
SELECT pg_temp.expect_eq(pg_temp.apply('1', 'failed', '10:00:07', '', 'socket'), 'stale', 'responded эцсийнх');
SELECT pg_temp.expect_eq(pg_temp.apply('1', 'sent', '10:00:08'), 'stale', 'responded-ийн дараа sent буцахгүй');
-- RESPONDED нь SENT-ээс өмнө: sent_at-ийг хариуны цагаар нөхнө, дараа ирсэн SENT өөрчлөхгүй.
SELECT pg_temp.expect_eq(pg_temp.apply('2', 'responded', '11:00:02', 'ver 03.27'), 'applied', 'queued → responded');
SELECT pg_temp.expect_eq(pg_temp.apply('2', 'sent', '11:00:01'), 'stale', 'хариуны дараах sent');
-- Цуцалсны дараа gateway илгээсэн (цуцлалтаас өмнө авсан) → бодит байдал: sent.
SELECT pg_temp.expect_eq(pg_temp.apply('3', 'sent', '12:00:00'), 'applied', 'cancelled → sent');
-- Илгээсний дараа сокет руу бичиж чадаагүй → failed, алдааны тексттэй.
SELECT pg_temp.expect_eq(pg_temp.apply('4', 'sent', '13:00:00'), 'applied', 'queued → sent (4)');
SELECT pg_temp.expect_eq(pg_temp.apply('4', 'failed', '13:00:01', '', 'socket хаагдсан'), 'applied', 'sent → failed');
-- Алга эсвэл өөр tenant-ийн нэрээр → unknown (юу ч өөрчлөхгүй).
SELECT pg_temp.expect_eq(pg_temp.apply('9', 'sent', '14:00:00'), 'unknown', 'алга команд');
SELECT pg_temp.expect_eq(pg_temp.apply('1', 'failed', '14:00:00', '', 'x', 'b6000000-0000-7000-8000-000000000001'),
                         'unknown', 'өөр tenant-ийн нэрээр');
-- Буруу утга: төлөв, хэт урт хариу.
SELECT pg_temp.expect_error($$SELECT pg_temp.apply('4', 'queued', '15:00:00')$$, '22023', 'буруу төлөв');
SELECT pg_temp.expect_error($$SELECT pg_temp.apply('3', 'responded', '15:00:00', repeat('x', 4097))$$, '23514',
                            'хариу 4096 байтаас урт');
-- Эрх: sink хүснэгтийг шууд уншиж, засаж чадахгүй — зөвхөн функцээр.
SELECT pg_temp.expect_error($$SELECT count(*) FROM device_commands$$, '42501', 'sink хүснэгтийг уншихгүй');
SELECT pg_temp.expect_error($$UPDATE device_commands SET status = 'responded'$$, '42501', 'sink шууд засахгүй');
SELECT pg_temp.expect_error($$SELECT count(*) FROM outbox$$, '42501', 'sink outbox-д хандахгүй');
RESET ROLE;
SELECT set_config('app.tenant_id', 'a6000000-0000-7000-8000-000000000001', true);
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_error($$SELECT app.apply_command_result('a6000000-0000-7000-8000-000000000001',
    'a6000000-0000-7000-8000-000000000504', 'responded', now(), 'x', '')$$, '42501', 'апп функцийг дуудахгүй');
RESET ROLE;

SELECT pg_temp.expect_eq(pg_temp.row_of('1'), 'responded|10:00:01|10:00:05|GPS:1 Lat:47.9|-', '501 эцсийн мөр');
SELECT pg_temp.expect_eq(pg_temp.row_of('2'), 'responded|11:00:02|11:00:02|ver 03.27|-', '502 эцсийн мөр');
SELECT pg_temp.expect_eq(pg_temp.row_of('3'), 'sent|12:00:00|-|-|-', '503 эцсийн мөр');
SELECT pg_temp.expect_eq(pg_temp.row_of('4'), 'failed|13:00:00|-|-|socket хаагдсан', '504 эцсийн мөр');
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM outbox WHERE topic = 'device.commands'
                            AND message_key = '866000000000001'), '3',
                         'үр дүн outbox-д шинэ мессеж бичихгүй');

ROLLBACK;
