-- Өглөөний товч мэдээ (20270319000100, ADR-0050): хэнд, хэзээ, юу; эрх, модуль; дахин оролдлого.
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


\set T '''db000000-0000-7000-8000-0000000000a1''::uuid'
-- Яг одоо 08:00–08:59, 11:00–11:59 болж байх бүс.
CREATE FUNCTION pg_temp.zone(h integer) RETURNS text LANGUAGE sql AS $$
  SELECT 'Etc/GMT' || CASE WHEN n >= 0 THEN '+' ELSE '' END || n
    FROM (SELECT CASE WHEN x > 12 THEN x - 24 WHEN x < -14 THEN x + 24 ELSE x END AS n
            FROM (SELECT extract(hour FROM now() AT TIME ZONE 'UTC')::integer - h AS x) y) z $$;
INSERT INTO tenants (id, name, unit_limit, timezone) VALUES (:T, 'Мэдээ', 10, pg_temp.zone(8));
INSERT INTO tenant_modules (tenant_id, module) VALUES (:T, 'alerts'), (:T, 'delivery') ON CONFLICT DO NOTHING;
INSERT INTO roles (id, tenant_id, name) VALUES ('db000000-0000-7000-8000-000000000011', :T, 'Бүгд'), ('db000000-0000-7000-8000-000000000012', :T, 'Харах');
INSERT INTO role_permissions (tenant_id, role_id, permission)
  SELECT :T, 'db000000-0000-7000-8000-000000000011'::uuid, p FROM unnest(ARRAY['positions.view', 'orders.manage', 'drivers.view', 'units.configure']) p
  UNION ALL SELECT :T, 'db000000-0000-7000-8000-000000000012', 'positions.view';
INSERT INTO users (id, tenant_id, email, display_name, role_id, status, unit_access, timezone, morning_brief, morning_brief_at) VALUES
  ('db000000-0000-7000-8000-000000000021', :T, 'all@brief.test', 'Бат', 'db000000-0000-7000-8000-000000000011', 'active', 'all', NULL, true, now() - interval '3 days'),
  ('db000000-0000-7000-8000-000000000022', :T, 'group@brief.test', 'Сараа', 'db000000-0000-7000-8000-000000000012', 'active', 'groups', NULL, true, now() - interval '3 days'),
  ('db000000-0000-7000-8000-000000000023', :T, 'off@brief.test', 'Унтраалттай', 'db000000-0000-7000-8000-000000000011', 'active', 'all', NULL, false, NULL),
  ('db000000-0000-7000-8000-000000000024', :T, 'noon@brief.test', 'Хожуу бүс', 'db000000-0000-7000-8000-000000000011', 'active', 'all', pg_temp.zone(11), true, now() - interval '3 days'),
  ('db000000-0000-7000-8000-000000000025', :T, 'new@brief.test', 'Сая асаасан', 'db000000-0000-7000-8000-000000000011', 'active', 'all', NULL, true, now()),
  ('db000000-0000-7000-8000-000000000026', :T, 'gone@brief.test', 'Хаасан', 'db000000-0000-7000-8000-000000000011', 'disabled', 'all', NULL, true, now() - interval '3 days'),
  ('db000000-0000-7000-8000-000000000027', :T, 'quiet@brief.test', 'Чимээгүй', 'db000000-0000-7000-8000-000000000011', 'active', 'all', NULL, true, now() - interval '3 days');
SELECT pg_temp.expect_eq((SELECT column_default FROM information_schema.columns WHERE table_name = 'users' AND column_name = 'morning_brief'), 'false', 'анхнаасаа унтраалттай');
INSERT INTO user_notification_settings (tenant_id, user_id, telegram_enabled, telegram_chat_id, quiet_from, quiet_to) VALUES
  (:T, 'db000000-0000-7000-8000-000000000021', true, 777001, '22:00', '07:00'),
  (:T, 'db000000-0000-7000-8000-000000000022', false, 777002, NULL, NULL),
  (:T, 'db000000-0000-7000-8000-000000000027', false, NULL, '22:00', '09:30');
INSERT INTO units (id, tenant_id, name) VALUES
  ('db000000-0000-7000-8000-000000000031', :T, 'A'), ('db000000-0000-7000-8000-000000000032', :T, 'B'),
  ('db000000-0000-7000-8000-000000000033', :T, 'C'), ('db000000-0000-7000-8000-000000000034', :T, 'D');
INSERT INTO unit_groups (id, tenant_id, name, parent_id) VALUES ('db000000-0000-7000-8000-000000000041', :T, 'Эх', NULL),
  ('db000000-0000-7000-8000-000000000042', :T, 'Дэд', 'db000000-0000-7000-8000-000000000041');
INSERT INTO unit_group_members (tenant_id, group_id, unit_id) VALUES (:T, 'db000000-0000-7000-8000-000000000042', 'db000000-0000-7000-8000-000000000032');
INSERT INTO user_unit_groups (tenant_id, user_id, group_id) VALUES (:T, 'db000000-0000-7000-8000-000000000022', 'db000000-0000-7000-8000-000000000041');
INSERT INTO devices (tenant_id, unit_id, device_identifier, protocol, installed_at)
  SELECT :T, ('db000000-0000-7000-8000-0000000000' || n)::uuid, 'brief-' || n, 'teltonika', now() - CASE n WHEN 34 THEN interval '1 hour' ELSE interval '9 days' END
    FROM generate_series(31, 34) n;

SELECT pg_temp.expect_eq((SELECT string_agg(right(user_id::text, 2), ' ' ORDER BY user_id) FROM app.morning_briefs_due() WHERE tenant_id = :T), '21 22',
  'зөвхөн асаасан, идэвхтэй, 07:30–10:00 болж буй хүн; сая асаасан, чимээгүй цагтай нь орохгүй');
UPDATE user_notification_settings SET quiet_to = '08:00' WHERE user_id = 'db000000-0000-7000-8000-000000000027';
SELECT pg_temp.expect_eq((SELECT (late < interval '1 hour')::text FROM app.morning_briefs_due() WHERE user_id = 'db000000-0000-7000-8000-000000000027'), 'true', 'чимээгүй цаг дуусмагц');
UPDATE user_notification_settings SET quiet_to = '09:30' WHERE user_id = 'db000000-0000-7000-8000-000000000027';

SAVEPOINT q;
UPDATE users SET timezone = pg_temp.zone(14) WHERE id = 'db000000-0000-7000-8000-000000000027';
UPDATE user_notification_settings SET quiet_from = '06:00', quiet_to = '13:30' WHERE user_id = 'db000000-0000-7000-8000-000000000027';
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM app.morning_briefs_due() WHERE user_id = 'db000000-0000-7000-8000-000000000027'), '0', 'үдээс хойш дуусдаг чимээгүй цаг');
ROLLBACK TO q;

-- ClickHouse хариугүй: 15 минут хүлээсэн (07:30-аас хойш 30+ минут болсон) тул шалгаж чадаагүйг нь хэлж явна.
SAVEPOINT s;
SELECT pg_temp.expect_eq(app.queue_morning_briefs(:T, NULL)::text, '2', 'ClickHouse-гүй');
SELECT pg_temp.expect_eq((SELECT content::text FROM app.claim_morning_briefs(1000) WHERE email = 'all@brief.test'), '{"silent": {"unknown": true}}', 'шалгаж чадаагүй');
ROLLBACK TO s;

SELECT pg_temp.expect_eq(app.queue_morning_briefs(:T, ARRAY['db000000-0000-7000-8000-000000000031']::uuid[])::text, '2', 'дараалалд');
SELECT pg_temp.expect_eq(app.queue_morning_briefs(:T, '{}')::text, '0', 'өдөрт нэг удаа');
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM app.morning_brief_tenants() WHERE tenant_id = :T), '0', 'дууссан байгууллага');

INSERT INTO alert_rules (id, tenant_id, name, severity, match, conditions, min_duration_s, cooldown_s, all_units) VALUES
  ('db000000-0000-7000-8000-000000000051', :T, 'Хурд', 'warning', 'all', '[{"type":"speed","over_kmh":80}]', 0, 0, true);
INSERT INTO alert_rule_versions (tenant_id, rule_id, version, changed_by, rule)
  SELECT tenant_id, id, 1, 'db000000-0000-7000-8000-000000000021', '{}' FROM alert_rules WHERE tenant_id = :T;
INSERT INTO alerts (tenant_id, id, started_at, fired_at, rule_id, rule_version, rule_name, severity, unit_id, assignee_id, acknowledged_at, acknowledged_by, late)
  SELECT :T, gen_random_uuid(), now() - x.age, now() - x.age, 'db000000-0000-7000-8000-000000000051'::uuid, 1, 'Хурд', x.sev,
         'db000000-0000-7000-8000-000000000031'::uuid, x.who::uuid, CASE WHEN x.done THEN now() END, CASE WHEN x.done THEN 'db000000-0000-7000-8000-000000000021'::uuid END, false
    FROM (VALUES (interval '1 hour', 'critical', 'db000000-0000-7000-8000-000000000021', false), (interval '2 hours', 'warning', 'db000000-0000-7000-8000-000000000021', false),
                 (interval '3 hours', 'warning', NULL, false), (interval '4 hours', 'critical', NULL, true), (interval '30 hours', 'critical', NULL, false)) x (age, sev, who, done);
SELECT set_config('app.tenant_id', (:T)::text, true) \g /dev/null
INSERT INTO orders (tenant_id, number, status, dropoff_address, dropoff_to) VALUES (:T, 1, 'new', 'x', now() - interval '1 hour'),
  (:T, 2, 'delivered', 'x', now() - interval '1 hour'), (:T, 3, 'new', 'x', now() + interval '1 hour');
INSERT INTO drivers (id, tenant_id, name, licence_expires_on) VALUES ('db000000-0000-7000-8000-000000000061', :T, 'Нууц Жолооч', current_date - 9),
  ('db000000-0000-7000-8000-000000000062', :T, 'Машингүй', current_date - 9);
INSERT INTO driver_assignments (tenant_id, driver_id, unit_id, started_at, source) VALUES (:T, 'db000000-0000-7000-8000-000000000061', 'db000000-0000-7000-8000-000000000031', now() - interval '2 days', 'manual');
INSERT INTO unit_documents (tenant_id, unit_id, kind, expires_on) VALUES
  (:T, 'db000000-0000-7000-8000-000000000031', 'insurance', current_date - 20), (:T, 'db000000-0000-7000-8000-000000000031', 'insurance', current_date + 300),
  (:T, 'db000000-0000-7000-8000-000000000032', 'inspection', current_date - 3);

SET LOCAL ROLE gps_notify;
SELECT pg_temp.expect_error($$SELECT 1 FROM morning_briefs$$, '42501', 'notify хүснэгтэд шууд хүрэхгүй');
SELECT pg_temp.expect_error($$SELECT app.queue_morning_briefs(gen_random_uuid(), NULL)$$, '42501', 'notify дараалалд нэмэхгүй');
SELECT pg_temp.expect_error($$SELECT app.morning_brief_content(gen_random_uuid(), gen_random_uuid(), NULL)$$, '42501', 'агуулгыг шууд уншихгүй');
RESET ROLE;
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_error($$SELECT 1 FROM morning_briefs$$, '42501', 'апп дарааллыг уншихгүй');
RESET ROLE;

CREATE TEMP TABLE got AS SELECT * FROM app.claim_morning_briefs(1000) WHERE tenant_id = :T;
SELECT pg_temp.expect_eq((SELECT string_agg(concat_ws('|', email, chat_id, attempt), ' ' ORDER BY email) FROM got), 'all@brief.test|777001|1 group@brief.test|1',
  'Telegram асаасан бол түүгээр');
SELECT pg_temp.expect_eq((SELECT jsonb_pretty(content) FROM got WHERE email = 'all@brief.test'), jsonb_pretty('{
  "alerts": {"total": 3, "critical": 1, "unassigned": 1, "owners": [{"name": "Бат", "n": 2}]},
  "orders": {"total": 1, "machines": 0, "units": []}, "silent": {"total": 2, "machines": 2, "units": ["B", "C"]},
  "licences": {"total": 1, "machines": 1, "units": ["A"]}, "documents": {"total": 1, "machines": 1, "units": ["B"]}}'::jsonb), 'бүгд');
SELECT pg_temp.expect_eq((SELECT (content::text ~ 'Жолооч|Машингүй')::text FROM got WHERE email = 'all@brief.test'), 'false', 'жолоочийн нэр гарахгүй');
SELECT pg_temp.expect_eq((SELECT content::text FROM got WHERE email = 'group@brief.test'),
  '{"silent": {"total": 1, "units": ["B"], "machines": 1}}', 'зөвхөн харах машин, эрх');
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM app.claim_morning_briefs(1000) WHERE tenant_id = :T), '0', 'түрээс дуустал дахин авахгүй');
SELECT pg_temp.expect_eq((SELECT string_agg(app.finish_morning_brief(tenant_id, user_id, day::date, attempt, email LIKE 'all%', false, 'x'), ' ' ORDER BY email) FROM got), 'sent retry', 'илгээсэн, дахин оролдох');
SELECT pg_temp.expect_eq((SELECT app.finish_morning_brief(tenant_id, user_id, day::date, attempt, true, false, NULL) FROM got WHERE email LIKE 'all%'), 'stale', 'хоёр дахь удаа');

-- Энэ хооронд цуцалсан.
UPDATE morning_briefs SET due_at = now() WHERE tenant_id = :T AND state = 'pending';
UPDATE users SET morning_brief = false WHERE id = 'db000000-0000-7000-8000-000000000022';
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM app.claim_morning_briefs(1000) WHERE tenant_id = :T), '0', 'цуцалсан хүнд явахгүй');
SELECT pg_temp.expect_eq((SELECT state FROM morning_briefs WHERE user_id = 'db000000-0000-7000-8000-000000000022'), 'skipped', 'цуцалсан төлөв');

-- Модуль унтарсан, асуудалгүй өдөр.
DELETE FROM tenant_modules WHERE tenant_id = :T;
SELECT pg_temp.expect_eq((SELECT string_agg(k, ' ' ORDER BY k) FROM jsonb_object_keys(app.morning_brief_content(:T, 'db000000-0000-7000-8000-000000000021', '{}')) k), 'documents licences', 'унтарсан модуль');
DELETE FROM unit_documents WHERE tenant_id = :T;
UPDATE driver_assignments SET ended_at = now() WHERE tenant_id = :T;
UPDATE morning_briefs SET state = 'pending', silent = '{}', due_at = now() WHERE user_id = 'db000000-0000-7000-8000-000000000021';
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM app.claim_morning_briefs(1000) WHERE tenant_id = :T), '0', 'асуудалгүй өдөр ирэхгүй');

UPDATE morning_briefs SET state = 'pending', due_at = now(), error = NULL, created_at = now() - interval '4 hours' WHERE user_id = 'db000000-0000-7000-8000-000000000021';
SELECT count(*) FROM app.claim_morning_briefs(1000) \g /dev/null
SELECT pg_temp.expect_eq((SELECT state || ':' || error FROM morning_briefs WHERE user_id = 'db000000-0000-7000-8000-000000000021'), 'failed:email_service', 'хоцорсон мэдээ явахгүй');
ROLLBACK;
