-- tenant_usage_days (20270227000100): өдрийн дүн, давтан бичих, нөхөх өдрүүд, эрх.
-- Нэг transaction, төгсгөлд ROLLBACK. Ажиллуулах: make db-check
\set ON_ERROR_STOP 1
BEGIN;

INSERT INTO tenants (id, name, unit_limit) VALUES
  ('5c000000-0000-7000-8000-000000000001', 'Хэрэглээ A', 1), ('5c000000-0000-7000-8000-000000000002', 'Хэрэглээ B', 1);
INSERT INTO roles (id, tenant_id, name, builtin) VALUES
  ('5c000000-0000-7000-8000-000000000011', '5c000000-0000-7000-8000-000000000001', 'Эзэн', 'owner');
INSERT INTO users (id, tenant_id, idp_subject, email, display_name, role_id) VALUES
  ('5c000000-0000-7000-8000-000000000021', '5c000000-0000-7000-8000-000000000001', 'us-a', 'a@test.local', 'А', '5c000000-0000-7000-8000-000000000011');
INSERT INTO platform.staff (id, idp_subject, email, display_name, role) VALUES
  ('5c000000-0000-7000-8000-000000000031', 'us-s', 's@staff.test', 'Дэмжлэг', 'support'),
  ('5c000000-0000-7000-8000-000000000032', 'us-i', 'i@staff.test', 'Суурилуулагч', 'installer');
DELETE FROM tenant_usage_days;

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
CREATE FUNCTION pg_temp.expect_eq(actual text, expected text, label text) RETURNS void
  LANGUAGE plpgsql AS $$
BEGIN
  IF actual IS DISTINCT FROM expected THEN
    RAISE EXCEPTION 'FAIL %: хүлээсэн %, гарсан %', label, expected, actual;
  END IF;
  RAISE NOTICE 'ok   %', label;
END $$;
CREATE FUNCTION pg_temp.today() RETURNS date LANGUAGE sql AS $$ SELECT (now() AT TIME ZONE 'Asia/Ulaanbaatar')::date $$;
CREATE FUNCTION pg_temp.row_of(p_tenant uuid, p_day date) RETURNS text LANGUAGE sql AS $$
  SELECT concat_ws('|', messages, units, reports, api_requests, alert_emails, alert_pushes)
    FROM platform.tenant_usage('5c000000-0000-7000-8000-000000000031', p_tenant, 30) WHERE day = p_day
$$;

-- Өчигдрийн 00:00 (УБ) ба өмнөх агшин: өдрийн зааг.
INSERT INTO report_runs (tenant_id, created_by, tables, unit_ids, scope_label, from_date, to_date, timezone, created_at)
SELECT '5c000000-0000-7000-8000-000000000001', '5c000000-0000-7000-8000-000000000021', ARRAY['trips'], ARRAY[gen_random_uuid()], 'x',
       current_date, current_date, 'Asia/Ulaanbaatar', x
  FROM unnest(ARRAY[(pg_temp.today() - 1)::timestamp AT TIME ZONE 'Asia/Ulaanbaatar',
                    (pg_temp.today() - 1)::timestamp AT TIME ZONE 'Asia/Ulaanbaatar' - interval '1 ms']) x;
INSERT INTO api_keys (id, tenant_id, name, key_hash, key_hint, scopes, created_by)
SELECT '5c000000-0000-7000-8000-000000000041', '5c000000-0000-7000-8000-000000000001', 'k', sha256('usage-x'), 'usgx', ARRAY['units:read'],
       '5c000000-0000-7000-8000-000000000021';
INSERT INTO api_key_usage (tenant_id, api_key_id, day, status, requests) VALUES
  ('5c000000-0000-7000-8000-000000000001', '5c000000-0000-7000-8000-000000000041', pg_temp.today() - 1, 200, 7),
  ('5c000000-0000-7000-8000-000000000001', '5c000000-0000-7000-8000-000000000041', pg_temp.today() - 1, 429, 2);
INSERT INTO alert_deliveries (tenant_id, alert_started_at, channel, event, user_id, status, expires_at, finished_at)
SELECT '5c000000-0000-7000-8000-000000000001', now(), c, 'test', '5c000000-0000-7000-8000-000000000021', s, now() + interval '1 day',
       (pg_temp.today() - 1)::timestamp AT TIME ZONE 'Asia/Ulaanbaatar' + interval '1 hour'
  FROM (VALUES ('email', 'sent'), ('email', 'failed'), ('push', 'sent')) v (c, s);

SET LOCAL ROLE gps_reports;
SELECT pg_temp.expect_eq((SELECT count(*) || '|' || (max(day) = pg_temp.today()) FROM app.usage_days()), '29|true', 'хоосон үед 28 хоног нөхнө');
-- Local санд өөр байгууллагын тайлан байж болно: тоо нь 1-ээс их байж болно.
SELECT pg_temp.expect_eq((app.save_tenant_usage(pg_temp.today() - 1,
  '[{"tenant_id": "5c000000-0000-7000-8000-000000000001", "messages": 100, "units": 3},
    {"tenant_id": "5c000000-0000-7000-8000-0000000000ff", "messages": 5, "units": 1}]') >= 1)::text, 'true', 'бүртгэлгүй байгууллагын мессежийг алгасна');
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM app.usage_days()), '3', 'дараа нь сүүлчийнхээс өмнөх өдрөөс');
SELECT pg_temp.expect_error($$SELECT 1 FROM tenant_usage_days$$, '42501', 'хүснэгтийг шууд уншихгүй');
RESET ROLE;

SET LOCAL ROLE gps_platform;
SELECT pg_temp.expect_eq(pg_temp.row_of('5c000000-0000-7000-8000-000000000001', pg_temp.today() - 1), '100|3|1|9|1|1', 'өдрийн дүн');
SELECT pg_temp.expect_eq(pg_temp.row_of('5c000000-0000-7000-8000-000000000001', pg_temp.today()), '0|0|0|0|0|0', 'хэрэглээгүй өдөр тэг');
SELECT pg_temp.expect_error($$SELECT * FROM platform.tenant_usage('5c000000-0000-7000-8000-000000000032', '5c000000-0000-7000-8000-000000000001', 30)$$,
  '42501', 'суурилуулагч харахгүй');
SELECT pg_temp.expect_error($$SELECT * FROM platform.usage_overview('5c000000-0000-7000-8000-000000000032', 30)$$, '42501', 'суурилуулагч нэгтгэлийг харахгүй');
SELECT pg_temp.expect_error($$SELECT * FROM platform.usage_overview('5c000000-0000-7000-8000-000000000031', 401)$$, '22023', 'хугацааны хязгаар');
SELECT pg_temp.expect_error($$SELECT * FROM platform.tenant_usage('5c000000-0000-7000-8000-000000000031', gen_random_uuid(), 30)$$, 'P0002', 'байхгүй байгууллага');
RESET ROLE;

-- Эх мөр устсан ч тайлан, API-ийн тоо буурахгүй; мессеж дахин бичигдэнэ.
DELETE FROM api_key_usage WHERE tenant_id = '5c000000-0000-7000-8000-000000000001';
DELETE FROM report_runs WHERE tenant_id = '5c000000-0000-7000-8000-000000000001';
INSERT INTO tenant_usage_days (tenant_id, day, messages) VALUES ('5c000000-0000-7000-8000-000000000002', pg_temp.today() - 500, 1);
SET LOCAL ROLE gps_reports;
SELECT app.save_tenant_usage(pg_temp.today() - 1, '[{"tenant_id": "5c000000-0000-7000-8000-000000000001", "messages": 90, "units": 2}]');
RESET ROLE;
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM tenant_usage_days WHERE day < pg_temp.today() - 400), '0', 'хуучныг цэвэрлэнэ');
SET LOCAL ROLE gps_platform;
SELECT pg_temp.expect_eq(pg_temp.row_of('5c000000-0000-7000-8000-000000000001', pg_temp.today() - 1), '90|2|1|9|1|1', 'давтан бичихэд нэмэхгүй');
SELECT pg_temp.expect_eq((SELECT concat_ws('|', messages, unit_days, reports, api_requests, alert_emails) FROM platform.usage_overview('5c000000-0000-7000-8000-000000000031', 7)
  WHERE tenant_id = '5c000000-0000-7000-8000-000000000001'), '90|2|1|9|1', 'нэгтгэл');
SELECT pg_temp.expect_eq((SELECT messages::text FROM platform.usage_overview('5c000000-0000-7000-8000-000000000031', 1)
  WHERE tenant_id = '5c000000-0000-7000-8000-000000000001'), '0', '1 хоног бол зөвхөн өнөөдөр');
RESET ROLE;
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_error($$SELECT 1 FROM tenant_usage_days$$, '42501', 'харилцагчийн API уншихгүй');
RESET ROLE;
ROLLBACK;
