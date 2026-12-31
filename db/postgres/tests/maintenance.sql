-- Засвар үйлчилгээ (20270321000100): RLS, явц, сануулгын үе, нэгтгэл, машины хүрээ, тооцох өдрүүд, өглөөний мэдээ, устгал.
-- Нэг transaction, төгсгөлд ROLLBACK. Ажиллуулах: make db-check
\set ON_ERROR_STOP 1
BEGIN;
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

CREATE FUNCTION pg_temp.expect_eq(actual text, expected text, label text) RETURNS void
  LANGUAGE plpgsql AS $$
BEGIN
  IF actual IS DISTINCT FROM expected THEN
    RAISE EXCEPTION 'FAIL %: хүлээсэн %, гарсан %', label, expected, actual;
  END IF;
  RAISE NOTICE 'ok   %', label;
END $$;

-- Цагаас үл хамаарах: одоо 08:00–24:00 болж байх бүс сонгоно (UTC-ээс зөрүүгээр).
CREATE FUNCTION pg_temp.zone(p_hour integer) RETURNS text LANGUAGE sql AS $$
  SELECT z.name FROM pg_timezone_names z WHERE z.name ~ '^Etc/GMT[+-][0-9]+$'
     AND extract(hour FROM now() AT TIME ZONE z.name) = p_hour ORDER BY z.name LIMIT 1 $$;
CREATE TEMP TABLE zones AS SELECT coalesce(pg_temp.zone(12), pg_temp.zone(10), pg_temp.zone(14)) AS noon, coalesce(pg_temp.zone(5), pg_temp.zone(3), pg_temp.zone(7)) AS night;

INSERT INTO tenants (id, name, unit_limit, timezone) SELECT 'dc000000-0000-7000-8000-0000000000a1', 'Засвар A', 10, noon FROM zones;
INSERT INTO tenants (id, name, unit_limit, timezone) SELECT 'dc000000-0000-7000-8000-0000000000b1', 'Засвар B', 10, night FROM zones;
INSERT INTO roles (id, tenant_id, name) VALUES ('dc000000-0000-7000-8000-000000000011', 'dc000000-0000-7000-8000-0000000000a1', 'Менежер'), ('dc000000-0000-7000-8000-000000000012', 'dc000000-0000-7000-8000-0000000000a1', 'Харагч'), ('dc000000-0000-7000-8000-000000000013', 'dc000000-0000-7000-8000-0000000000b1', 'Менежер');
INSERT INTO role_permissions VALUES ('dc000000-0000-7000-8000-0000000000a1', 'dc000000-0000-7000-8000-000000000011', 'units.configure'), ('dc000000-0000-7000-8000-0000000000a1', 'dc000000-0000-7000-8000-000000000012', 'positions.view'), ('dc000000-0000-7000-8000-0000000000b1', 'dc000000-0000-7000-8000-000000000013', 'units.configure');
INSERT INTO users (id, tenant_id, email, display_name, role_id, unit_access, status) VALUES
  ('dc000000-0000-7000-8000-000000000021', 'dc000000-0000-7000-8000-0000000000a1', 'all@mnt.test', 'Бүгд', 'dc000000-0000-7000-8000-000000000011', 'all', 'active'),
  ('dc000000-0000-7000-8000-000000000022', 'dc000000-0000-7000-8000-0000000000a1', 'grp@mnt.test', 'Бүлэг', 'dc000000-0000-7000-8000-000000000011', 'groups', 'active'),
  ('dc000000-0000-7000-8000-000000000023', 'dc000000-0000-7000-8000-0000000000a1', 'view@mnt.test', 'Харагч', 'dc000000-0000-7000-8000-000000000012', 'all', 'active'),
  ('dc000000-0000-7000-8000-000000000024', 'dc000000-0000-7000-8000-0000000000a1', 'off@mnt.test', 'Идэвхгүй', 'dc000000-0000-7000-8000-000000000011', 'all', 'disabled'),
  ('dc000000-0000-7000-8000-000000000025', 'dc000000-0000-7000-8000-0000000000b1', 'b@mnt.test', 'Б', 'dc000000-0000-7000-8000-000000000013', 'all', 'active');
INSERT INTO units (id, tenant_id, name) VALUES ('dc000000-0000-7000-8000-000000000031', 'dc000000-0000-7000-8000-0000000000a1', 'Нэг'), ('dc000000-0000-7000-8000-000000000032', 'dc000000-0000-7000-8000-0000000000a1', 'Хоёр'), ('dc000000-0000-7000-8000-000000000033', 'dc000000-0000-7000-8000-0000000000b1', 'Гурав');
INSERT INTO unit_groups (id, tenant_id, name, parent_id) VALUES ('dc000000-0000-7000-8000-000000000041', 'dc000000-0000-7000-8000-0000000000a1', 'Эх', NULL), ('dc000000-0000-7000-8000-000000000042', 'dc000000-0000-7000-8000-0000000000a1', 'Дэд', 'dc000000-0000-7000-8000-000000000041');
INSERT INTO unit_group_members (tenant_id, group_id, unit_id) VALUES ('dc000000-0000-7000-8000-0000000000a1', 'dc000000-0000-7000-8000-000000000042', 'dc000000-0000-7000-8000-000000000032');
INSERT INTO user_unit_groups (tenant_id, user_id, group_id) VALUES ('dc000000-0000-7000-8000-0000000000a1', 'dc000000-0000-7000-8000-000000000022', 'dc000000-0000-7000-8000-000000000041');

CREATE FUNCTION pg_temp.today() RETURNS date LANGUAGE sql AS $$ SELECT (now() AT TIME ZONE timezone)::date FROM public.tenants WHERE id = 'dc000000-0000-7000-8000-0000000000a1' $$;
GRANT SELECT ON zones TO PUBLIC;

\set A '''dc000000-0000-7000-8000-0000000000a1'''
\set U1 '''dc000000-0000-7000-8000-000000000031'''
\set U2 '''dc000000-0000-7000-8000-000000000032'''
SELECT set_config('app.tenant_id', 'dc000000-0000-7000-8000-0000000000a1', true) \g /dev/null
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_error($$INSERT INTO maintenance_plans (tenant_id, unit_id, name, done_on) VALUES ('dc000000-0000-7000-8000-0000000000a1', 'dc000000-0000-7000-8000-000000000031', 'x', '2026-01-01')$$, '23514', 'давтамжгүй');
SELECT pg_temp.expect_error($$INSERT INTO maintenance_plans (tenant_id, unit_id, name, every_km, done_on) VALUES ('dc000000-0000-7000-8000-0000000000a1', 'dc000000-0000-7000-8000-000000000033', 'x', 5, '2026-01-01')$$, '23503', 'өөр байгууллагын машин');
SELECT pg_temp.expect_error($$INSERT INTO maintenance_plans (tenant_id, unit_id, name, every_km, done_on) VALUES ('dc000000-0000-7000-8000-0000000000b1', 'dc000000-0000-7000-8000-000000000033', 'x', 5, '2026-01-01')$$, '42501', 'өөр tenant-д бичих (RLS)');
SELECT pg_temp.expect_error($$SELECT 1 FROM maintenance_mails$$, '42501', 'апп дарааллыг уншихгүй');
SELECT pg_temp.expect_error($$INSERT INTO unit_usage_days VALUES ('dc000000-0000-7000-8000-0000000000a1', 'dc000000-0000-7000-8000-000000000031', '2026-01-01', 1, 1)$$, '42501', 'апп хэрэглээ бичихгүй');
SELECT pg_temp.expect_error($$SELECT app.queue_maintenance_reminders()$$, '42501', 'апп сануулга цуглуулахгүй');
INSERT INTO maintenance_plans (id, tenant_id, unit_id, name, every_km, every_months, done_on) VALUES
  ('dc000000-0000-7000-8000-000000000051', :A, :U1, 'Тос', 1000, NULL, pg_temp.today() - 10),
  ('dc000000-0000-7000-8000-000000000052', :A, :U2, 'Үзлэг', NULL, 1, pg_temp.today() - 60),
  ('dc000000-0000-7000-8000-000000000053', :A, :U2, 'Дугуй', NULL, 12, pg_temp.today());
SELECT pg_temp.expect_error($$INSERT INTO maintenance_plans (tenant_id, unit_id, name, every_km, done_on) VALUES ('dc000000-0000-7000-8000-0000000000a1', 'dc000000-0000-7000-8000-000000000031', 'ТОС', 5, '2026-01-01')$$, '23505', 'ижил нэр');
RESET ROLE;
SELECT pg_temp.expect_eq((SELECT object_name || '/' || action FROM audit_log WHERE object_id = 'dc000000-0000-7000-8000-000000000051'), 'Нэг/create', 'үйлдлийн бүртгэл машины нэртэй');

SELECT quote_literal(pg_temp.today()) || '::date' AS today \gset
SET LOCAL ROLE gps_reports;
SELECT pg_temp.expect_error($$SELECT 1 FROM maintenance_plans$$, '42501', 'reports хүснэгтэд шууд хүрэхгүй');
SELECT app.save_unit_usage(:A, :U1, :today - 9, :today - 1, (SELECT jsonb_agg(jsonb_build_object('day', :today - n, 'km', 105, 'engine_ms', NULL)) FROM generate_series(1, 9) n)) \g /dev/null
-- Залгаагүй хүрээ бичигдсэн ч «тооцсон» гэж тэмдэглэгдэхгүй.
SELECT app.save_unit_usage(:A, :U1, :today - 40, :today - 30, '[]') \g /dev/null
SELECT app.queue_maintenance_reminders() \g /dev/null
SELECT pg_temp.expect_error($$SELECT * FROM app.claim_maintenance_mails(1)$$, '42501', 'тайлангийн процесс и-мэйл авахгүй');
RESET ROLE;
SELECT pg_temp.expect_eq((SELECT (pg_temp.today() - from_day)::text FROM unit_usage_state WHERE unit_id = :U1), '9', 'завсартай хүрээг залгахгүй');
SELECT pg_temp.expect_eq((SELECT concat_ws('/', used_km, unknown_days, state, pending) FROM app.maintenance_status(:A, pg_temp.today()) WHERE plan_id::text LIKE '%51'), '945/9/soon/f', 'явц');
SELECT pg_temp.expect_eq((SELECT string_agg(right(plan_id::text, 2) || ':' || stage, ' ' ORDER BY plan_id) FROM maintenance_reminders WHERE tenant_id = :A), '51:soon 52:overdue', 'дөхсөн, хэтэрсэн; хэвийн нь орохгүй');
SELECT pg_temp.expect_eq((SELECT string_agg(right(user_id::text, 2), ' ' ORDER BY user_id) FROM maintenance_mails WHERE tenant_id = :A), '21 22', 'эрхтэй, идэвхтэй, машин нь харагддаг хүнд л');
SELECT app.queue_maintenance_reminders() \g /dev/null
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM maintenance_mails WHERE tenant_id = :A), '2', 'өдөрт нэг удаа');
SELECT pg_temp.expect_eq((SELECT app.morning_brief_content(:A, 'dc000000-0000-7000-8000-000000000021', '{}') -> 'maintenance' ->> 'total'), '1', 'өглөөний мэдээнд хэтэрсэн нь');

CREATE TEMP TABLE got AS SELECT * FROM app.claim_maintenance_mails(0);
GRANT ALL ON got TO gps_notify;
SET LOCAL ROLE gps_notify;
INSERT INTO got SELECT * FROM app.claim_maintenance_mails(1000);
RESET ROLE;
SELECT pg_temp.expect_eq((SELECT string_agg(email || '=' || total || ':' || (items -> 0 ->> 'name'), ' ' ORDER BY email) FROM got WHERE tenant_id = :A), 'all@mnt.test=2:Үзлэг grp@mnt.test=1:Үзлэг', 'нэг хүнд нэг и-мэйл, хэтэрсэн нь эхэнд');
SELECT pg_temp.expect_eq((SELECT string_agg(app.finish_maintenance_mail(tenant_id, user_id, day::date, attempt, email LIKE 'all%', false, 'x'), ' ' ORDER BY email) FROM got WHERE tenant_id = :A), 'sent retry', 'илгээсэн, дахин оролдох');

-- Дахин оролдохоос өмнө хийсэн гэж тэмдэглэв: илгээхгүй.
UPDATE maintenance_plans SET done_on = pg_temp.today() WHERE id = 'dc000000-0000-7000-8000-000000000052';
UPDATE maintenance_mails SET due_at = now() WHERE state = 'pending';
SELECT count(*) FROM app.claim_maintenance_mails(1000) \g /dev/null
SELECT pg_temp.expect_eq((SELECT state FROM maintenance_mails WHERE user_id = 'dc000000-0000-7000-8000-000000000022'), 'skipped', 'хийсэн бол илгээхгүй');

-- Маргааш: ижил үеийг давтахгүй; хэтэрвэл дахин.
UPDATE maintenance_reminders SET day = day - 1;
UPDATE maintenance_mails SET day = day - 1;
SELECT app.queue_maintenance_reminders() \g /dev/null
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM maintenance_reminders WHERE tenant_id = :A AND day = pg_temp.today()), '0', 'ижил үеийг давтахгүй');
UPDATE maintenance_plans SET extra_km = 100 WHERE id = 'dc000000-0000-7000-8000-000000000051';
SELECT app.queue_maintenance_reminders() \g /dev/null
SELECT pg_temp.expect_eq((SELECT stage FROM maintenance_reminders WHERE tenant_id = :A AND day = pg_temp.today()), 'overdue', 'хэтрэхэд дахин');

-- Өглөөний 8-аас өмнө сануулахгүй.
INSERT INTO maintenance_plans (tenant_id, unit_id, name, every_months, done_on) VALUES ('dc000000-0000-7000-8000-0000000000b1', 'dc000000-0000-7000-8000-000000000033', 'Үзлэг', 1, '2020-01-01');
SELECT app.queue_maintenance_reminders() \g /dev/null
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM maintenance_reminders WHERE tenant_id = 'dc000000-0000-7000-8000-0000000000b1'), '0', 'өглөөний 8-аас өмнө сануулахгүй');

DELETE FROM units WHERE id = :U1;
SELECT pg_temp.expect_eq((SELECT (SELECT count(*) FROM maintenance_plans WHERE unit_id = :U1) + (SELECT count(*) FROM unit_usage_days WHERE unit_id = :U1) || ''), '0', 'машинтай хамт');
ROLLBACK;
