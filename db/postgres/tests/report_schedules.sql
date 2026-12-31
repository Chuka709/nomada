-- report_schedules (20270104000100): дараагийн цаг, хүлээн авагч бүрийн эрхээр захиалах, алгассан хуваарь, и-мэйлийн
-- дараалал, эрх. Нэг transaction, төгсгөлд ROLLBACK. Ажиллуулах: make db-check
\set ON_ERROR_STOP 1
BEGIN;

\set T '''ea000000-0000-7000-8000-000000000001'''
\set S '''ea000000-0000-7000-8000-000000000c01'''
-- Local санд буй бусад tenant-ийн хуваарь тестэд орохгүй.
DELETE FROM report_runs;
DELETE FROM report_schedules;
INSERT INTO tenants (id, name, unit_limit, timezone) VALUES (:T, 'Хуваарь A', 10, 'Asia/Ulaanbaatar');
INSERT INTO units (id, tenant_id, name) VALUES
  ('ea000000-0000-7000-8000-000000000101', :T, 'А машин'), ('ea000000-0000-7000-8000-000000000102', :T, 'Б машин'),
  ('ea000000-0000-7000-8000-000000000103', :T, 'В машин');
INSERT INTO unit_groups (id, tenant_id, name, parent_id) VALUES
  ('ea000000-0000-7000-8000-0000000000a1', :T, 'Эцэг', NULL),
  ('ea000000-0000-7000-8000-0000000000a2', :T, 'Хүү', 'ea000000-0000-7000-8000-0000000000a1');
INSERT INTO unit_group_members (tenant_id, group_id, unit_id) VALUES
  (:T, 'ea000000-0000-7000-8000-0000000000a2', 'ea000000-0000-7000-8000-000000000101');
INSERT INTO roles (id, tenant_id, name) VALUES
  ('ea000000-0000-7000-8000-000000000201', :T, 'Бүгд'), ('ea000000-0000-7000-8000-000000000202', :T, 'Тайлан'),
  ('ea000000-0000-7000-8000-000000000203', :T, 'Эрхгүй');
INSERT INTO role_permissions VALUES
  (:T, 'ea000000-0000-7000-8000-000000000201', 'reports.view'), (:T, 'ea000000-0000-7000-8000-000000000201', 'positions.view'),
  (:T, 'ea000000-0000-7000-8000-000000000201', 'drivers.view'), (:T, 'ea000000-0000-7000-8000-000000000201', 'chat.use'),
  (:T, 'ea000000-0000-7000-8000-000000000201', 'orders.manage'), (:T, 'ea000000-0000-7000-8000-000000000202', 'reports.view');
-- 1 бүх машин; 2 эцэг бүлгээр, байршил, захиалгын эрхгүй; 3 тайлангийн эрхгүй; 4 машингүй.
INSERT INTO users (id, tenant_id, email, display_name, role_id, unit_access) VALUES
  ('ea000000-0000-7000-8000-000000000301', :T, 'a1@sch.test', 'A1', 'ea000000-0000-7000-8000-000000000201', 'all'),
  ('ea000000-0000-7000-8000-000000000302', :T, 'a2@sch.test', 'A2', 'ea000000-0000-7000-8000-000000000202', 'groups'),
  ('ea000000-0000-7000-8000-000000000303', :T, 'a3@sch.test', 'A3', 'ea000000-0000-7000-8000-000000000203', 'all'),
  ('ea000000-0000-7000-8000-000000000304', :T, 'a4@sch.test', 'A4', 'ea000000-0000-7000-8000-000000000201', 'groups');
INSERT INTO user_unit_groups (tenant_id, user_id, group_id) VALUES
  (:T, 'ea000000-0000-7000-8000-000000000302', 'ea000000-0000-7000-8000-0000000000a1');
INSERT INTO report_templates (id, tenant_id, name, period, tables, scope, options) VALUES
  ('ea000000-0000-7000-8000-000000000b01', :T, 'Өглөөний', 'yesterday', '{summary,speeding,engine_hours,last_data,sensors,routes,driver_score,driver_assignments,chat}',
   '{"all": false, "unit_ids": ["ea000000-0000-7000-8000-000000000102"], "group_ids": ["ea000000-0000-7000-8000-0000000000a1"]}',
   '{"speed_limit_kmh": 90, "idle_fuel_lph": 1.5, "fuel_price": null, "geofence_ids": []}');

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
CREATE FUNCTION pg_temp.next(f text, w integer, d integer, h integer, at timestamptz, z text DEFAULT 'Asia/Ulaanbaatar') RETURNS text
  LANGUAGE sql AS $$ SELECT to_char(app.next_report_time(f, w, d, h, z, at) AT TIME ZONE z, 'YYYY-MM-DD HH24:MI') $$;
-- Хүн бүрийн сүүлийн тайлан.
CREATE FUNCTION pg_temp.runs() RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(concat_ws(' ', right(r.created_by::text, 1), r.tables::text, r.scope_label, cardinality(r.unit_ids), r.options::text), E'\n'
                    ORDER BY r.created_by) FROM report_runs r $$;
CREATE FUNCTION pg_temp.errors() RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(right(user_id::text, 1) || ':' || coalesce(last_error, '-'), ' ' ORDER BY user_id) FROM report_schedule_recipients $$;
CREATE FUNCTION pg_temp.mails() RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(string_agg(concat_ws('/', email, attempt, schedule_name, units, done), ' ' ORDER BY email), '∅') FROM app.claim_report_mails(10) $$;

-- ---------- Дараагийн цаг ----------
SELECT pg_temp.expect_eq(pg_temp.next('daily', NULL, NULL, 8, '2026-12-22 23:59Z'), '2026-12-23 08:00', 'өнөөдөр 08:00 болоогүй');
SELECT pg_temp.expect_eq(pg_temp.next('daily', NULL, NULL, 8, '2026-12-23 00:00Z'), '2026-12-24 08:00', 'яг 08:00: маргааш');
SELECT pg_temp.expect_eq(pg_temp.next('weekly', 1, NULL, 7, '2026-12-23 00:00Z'), '2026-12-28 07:00', 'дараагийн Даваа');
SELECT pg_temp.expect_eq(pg_temp.next('weekly', 3, NULL, 7, '2026-12-23 00:00Z'), '2026-12-30 07:00', 'өнөөдрийнх өнгөрсөн');
SELECT pg_temp.expect_eq(pg_temp.next('monthly', NULL, 28, 0, '2027-01-30 00:00Z'), '2027-02-28 00:00', '2 сар');
SELECT pg_temp.expect_eq(pg_temp.next('daily', NULL, NULL, 2, '2026-03-28 12:00Z', 'Europe/Berlin'), '2026-03-29 03:00', 'зуны цагт байхгүй 02:00');

-- ---------- Захиалах: хүлээн авагч бүрийн эрхээр ----------
INSERT INTO report_schedules (id, tenant_id, template_id, frequency, hour, next_run_at)
  VALUES (:S, :T, 'ea000000-0000-7000-8000-000000000b01', 'daily', 8, now() - interval '1 second');
INSERT INTO report_schedule_recipients (tenant_id, schedule_id, user_id)
  SELECT :T, :S, ('ea000000-0000-7000-8000-00000000030' || n)::uuid FROM generate_series(1, 4) n;
SET LOCAL ROLE gps_reports;
SELECT pg_temp.expect_eq((app.report_schedule_lag() >= 1)::text, 'true', 'хоцрогдол');
SELECT pg_temp.expect_eq(app.enqueue_due_reports(10)::text, '1', 'цаг нь болсон');
SELECT pg_temp.expect_eq(app.enqueue_due_reports(10)::text, '0', 'дахин захиалахгүй');
SELECT pg_temp.expect_error($$SELECT app.enqueue_scheduled_report(NULL, NULL, NULL, NULL, NULL)$$, '42501', 'дотоод функц');
SELECT pg_temp.expect_error($$SELECT 1 FROM report_schedules$$, '42501', 'хүснэгтийг шууд үзэхгүй');
RESET ROLE;
SELECT pg_temp.expect_eq(pg_temp.runs(),
  E'1 {summary,speeding,engine_hours,last_data,sensors,routes,driver_score,driver_assignments,chat} Эцэг, Б машин 2 {"idle_fuel_lph": 1.5, "speed_limit_kmh": 90}\n2 {summary,speeding,engine_hours} Эцэг 1 {"idle_fuel_lph": 1.5, "speed_limit_kmh": 90}',
  '1: бүгд; 2: зөвхөн бүлгийн машин, байршлын хүснэгтгүй');
SELECT pg_temp.expect_eq(pg_temp.errors(), '1:- 2:- 3:no_access 4:no_units', 'захиалагдаагүй шалтгаан');
SELECT pg_temp.expect_eq((SELECT concat_ws('/', next_run_at > now(), last_run_at = now()) FROM report_schedules), 't/t', 'дараагийн цаг');

-- ---------- Алгассан хуваарь: зөвхөн сүүлийнх; хугацаа ----------
DELETE FROM report_schedule_recipients WHERE user_id <> 'ea000000-0000-7000-8000-000000000301';
CREATE FUNCTION pg_temp.period(f text, w integer, d integer, h integer, ago interval) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v text;
BEGIN
  DELETE FROM report_runs;
  UPDATE report_schedules SET frequency = f, weekday = w, month_day = d, hour = h, next_run_at = now() - ago;
  PERFORM app.enqueue_due_reports(10);
  SELECT count(*) || ' ' || min((now() AT TIME ZONE timezone)::date - from_date) || ' ' || min(to_date - from_date + 1) INTO v FROM report_runs;
  RETURN v;
END $$;
SELECT pg_temp.expect_eq(pg_temp.period('daily', NULL, NULL, 0, '5 days'), '1 1 1', '5 өдөр унтарсан: ганц, өчигдрийнх');
SELECT pg_temp.expect_eq(pg_temp.period('weekly', extract(isodow FROM now() AT TIME ZONE 'Asia/Ulaanbaatar')::integer, NULL, 0, '1 year'),
  '1 7 7', '1 жил унтарсан: сүүлийн 7 хоног');
SELECT pg_temp.period('monthly', NULL, 1, 0, '40 days');
SELECT pg_temp.expect_eq((SELECT extract(day FROM from_date) || ' ' || (to_date + 1 = (from_date + interval '1 month')::date) FROM report_runs),
  '1 true', 'бүтэн сар');

-- ---------- Гараар захиалсан нь түрүүлнэ ----------
INSERT INTO report_runs (tenant_id, created_by, tables, unit_ids, scope_label, from_date, to_date, timezone, created_at)
  SELECT tenant_id, created_by, tables, unit_ids, 'гараар', from_date, to_date, timezone, now() + interval '1 minute' FROM report_runs;
SELECT pg_temp.expect_eq((SELECT scope_label FROM app.claim_report_run()), 'гараар', 'гараар захиалсан эхэлж');
SELECT app.finish_report_run(tenant_id, id, 1, '{"tables":[]}', '{}', NULL, false) FROM report_runs WHERE status = 'running';
SELECT pg_temp.expect_eq(pg_temp.mails(), '∅', 'гараар захиалсанд и-мэйл явахгүй');

-- ---------- И-мэйл ----------
SELECT pg_temp.expect_eq((SELECT scope_label FROM app.claim_report_run()), 'Эцэг, Б машин', 'хуваарийнх');
SELECT app.finish_report_run(tenant_id, id, 1, '{"tables":[]}', '{}', NULL, false) FROM report_runs WHERE status = 'running';
SELECT id AS run FROM report_runs WHERE schedule_id IS NOT NULL \gset
SET LOCAL ROLE gps_notify;
SELECT pg_temp.expect_eq((SELECT pending::text FROM app.report_mail_backlog()), '1', 'хүлээгдэж буй');
SELECT pg_temp.expect_eq(pg_temp.mails(), 'a1@sch.test/1/Өглөөний/2/t', 'авах');
SELECT pg_temp.expect_eq(pg_temp.mails(), '∅', 'түрээстэй');
SELECT pg_temp.expect_eq(app.finish_report_mail(:T, :'run', 2, true, false, NULL), 'stale', 'өөр оролдлогынх');
SELECT pg_temp.expect_eq(app.finish_report_mail(:T, :'run', 1, false, false, 'email_service'), 'retry', 'дахин');
SELECT pg_temp.expect_error($$SELECT 1 FROM report_runs$$, '42501', 'хүснэгтийг шууд үзэхгүй');
RESET ROLE;
UPDATE report_runs SET mail_due_at = now(), mail_attempts = 5 WHERE schedule_id IS NOT NULL;
SELECT pg_temp.expect_eq(pg_temp.mails(), 'a1@sch.test/6/Өглөөний/2/t', '6 дахь');
SELECT pg_temp.expect_eq(app.finish_report_mail(:T, :'run', 6, false, false, 'email_service'), 'failed', 'сүүлийн оролдлого');
UPDATE report_runs SET mail_state = 'pending', mail_due_at = now() WHERE schedule_id IS NOT NULL;
UPDATE users SET status = 'disabled' WHERE id = 'ea000000-0000-7000-8000-000000000301';
SELECT pg_temp.expect_eq(pg_temp.mails(), '∅', 'идэвхгүй хүнд илгээхгүй');
SELECT pg_temp.expect_eq((SELECT mail_state || '/' || mail_error FROM report_runs WHERE schedule_id IS NOT NULL), 'failed/no_access', 'шалтгаан');
UPDATE users SET status = 'active' WHERE id = 'ea000000-0000-7000-8000-000000000301';
UPDATE report_runs SET mail_state = 'pending', mail_due_at = now(), finished_at = now() - interval '25 hours' WHERE schedule_id IS NOT NULL;
SELECT pg_temp.expect_eq(pg_temp.mails(), '∅', 'хоногоос хоцорсныг илгээхгүй');
SELECT pg_temp.expect_eq((SELECT mail_state || '/' || mail_error FROM report_runs WHERE schedule_id IS NOT NULL), 'failed/email_service', 'хоцорсон');

-- ---------- Унтраасан, түдгэлзсэн ----------
UPDATE report_schedules SET enabled = false, next_run_at = now();
SELECT pg_temp.expect_eq(app.enqueue_due_reports(10)::text, '0', 'унтраасан');
UPDATE report_schedules SET enabled = true;
UPDATE tenants SET status = 'suspended' WHERE id = :T;
SELECT pg_temp.expect_eq(app.enqueue_due_reports(10) || '/' || app.report_schedule_lag(), '0/0', 'түдгэлзсэн байгууллага');
UPDATE tenants SET status = 'active' WHERE id = :T;

-- ---------- gps_app ----------
SELECT set_config('app.tenant_id', 'eb000000-0000-7000-8000-000000000001', true);
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_eq((SELECT count(*) FROM report_schedules) || '/' || (SELECT count(*) FROM report_schedule_recipients), '0/0', 'өөр tenant харахгүй');
RESET ROLE;
SELECT set_config('app.tenant_id', :T, true);
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_error($$UPDATE report_schedules SET last_run_at = now()$$, '42501', 'илгээсэн цагийг API бичихгүй');
SELECT pg_temp.expect_error($$SELECT app.enqueue_due_reports(1)$$, '42501', 'API захиалахгүй');
SELECT pg_temp.expect_error($$SELECT * FROM app.claim_report_mails(1)$$, '42501', 'API и-мэйл авахгүй');
SELECT pg_temp.expect_error($$DELETE FROM report_templates$$, '23503', 'хуваарьтай загвар устахгүй');
DELETE FROM report_schedules;
SELECT pg_temp.expect_eq((SELECT count(*) || '/' || count(schedule_id) || '/' || count(schedule_name) FROM report_runs), '2/0/1',
  'хуваарь устсан ч тайлан, нэр нь үлдэнэ');
RESET ROLE;
SELECT pg_temp.expect_error($$INSERT INTO report_schedules (tenant_id, template_id, frequency, hour, next_run_at)
  VALUES ('ea000000-0000-7000-8000-000000000001', 'ea000000-0000-7000-8000-000000000b01', 'weekly', 8, now())$$, '23514', 'гараггүй 7 хоног');

DO $$ BEGIN RAISE NOTICE 'report_schedules: бүх тест давлаа'; END $$;
ROLLBACK;
