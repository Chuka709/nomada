-- alert_recomputes (20270221000100): тулгах дүрэм, мэдэгдэл явахгүй, дахин оролдлого, эрх, tenant тусгаарлалт.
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

UPDATE alert_recomputes SET status = 'cancelled', finished_at = now() WHERE status IN ('queued', 'running');
INSERT INTO tenants (id, name, unit_limit) VALUES
  ('ea000000-0000-7000-8000-000000000001', 'Дахин A', 10), ('eb000000-0000-7000-8000-000000000001', 'Дахин B', 10);
INSERT INTO units (id, tenant_id, name) SELECT ('ea000000-0000-7000-8000-00000000010' || n)::uuid, 'ea000000-0000-7000-8000-000000000001', 'М' || n
  FROM generate_series(1, 3) n;
INSERT INTO unit_groups (id, tenant_id, parent_id, name) VALUES
  ('ea000000-0000-7000-8000-0000000000a1', 'ea000000-0000-7000-8000-000000000001', NULL, 'Эцэг'),
  ('ea000000-0000-7000-8000-0000000000a2', 'ea000000-0000-7000-8000-000000000001', 'ea000000-0000-7000-8000-0000000000a1', 'Дэд');
INSERT INTO unit_group_members (tenant_id, group_id, unit_id) VALUES
  ('ea000000-0000-7000-8000-000000000001', 'ea000000-0000-7000-8000-0000000000a2', 'ea000000-0000-7000-8000-000000000102');
INSERT INTO roles (id, tenant_id, name) VALUES ('ea000000-0000-7000-8000-000000000201', 'ea000000-0000-7000-8000-000000000001', 'Р');
INSERT INTO users (id, tenant_id, email, display_name, role_id) VALUES
  ('ea000000-0000-7000-8000-000000000301', 'ea000000-0000-7000-8000-000000000001', 'r@dahin.test', 'Р', 'ea000000-0000-7000-8000-000000000201');
INSERT INTO webhooks (tenant_id, name, url, secret_encrypted, events, min_severity)
  SELECT 'ea000000-0000-7000-8000-000000000001', 'W', 'https://x.test/', decode(repeat('00', 40), 'hex'), ARRAY['alert.triggered', 'alert.resolved'], 'info';
INSERT INTO alert_rules (id, tenant_id, name, severity, match, conditions, min_duration_s, cooldown_s, all_units, version) VALUES
  ('ea000000-0000-7000-8000-000000000401', 'ea000000-0000-7000-8000-000000000001', 'Хурд', 'warning', 'all', '[{"type":"speed","over_kmh":80}]', 0, 0, false, 2);
INSERT INTO alert_rule_versions (tenant_id, rule_id, version, changed_by, rule)
  SELECT 'ea000000-0000-7000-8000-000000000001', 'ea000000-0000-7000-8000-000000000401', v, 'ea000000-0000-7000-8000-000000000301',
         jsonb_build_object('name', 'Хурд', 'severity', 'critical', 'message', '{unit} {speed}', 'match', 'all',
           'conditions', '[{"type":"speed","over_kmh":80}]'::jsonb,
           'scope', '{"all":false,"unit_ids":["ea000000-0000-7000-8000-000000000101"],"group_ids":["ea000000-0000-7000-8000-0000000000a1"]}'::jsonb)
    FROM generate_series(1, 2) v;
-- t(n): n минутын өмнөх, бүхэл минут.
CREATE FUNCTION pg_temp.t(n integer) RETURNS timestamptz LANGUAGE sql STABLE AS $$ SELECT date_trunc('minute', now()) - make_interval(mins => n) $$;
CREATE FUNCTION pg_temp.old(n integer, p_from integer, p_to integer) RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.alerts (tenant_id, id, started_at, fired_at, ended_at, rule_id, rule_version, rule_name, severity, unit_id, latitude, longitude, late)
  VALUES ('ea000000-0000-7000-8000-000000000001', ('ea000000-0000-7000-8000-00000000090' || n)::uuid, pg_temp.t(p_from), pg_temp.t(p_from),
          pg_temp.t(p_to), 'ea000000-0000-7000-8000-000000000401', 1, 'Хурд', 'warning', 'ea000000-0000-7000-8000-000000000101', 47.9, 106.9, false) $$;
SELECT pg_temp.old(1, 600, 590), pg_temp.old(2, 580, 570), pg_temp.old(3, 560, 550), pg_temp.old(4, 540, 530), pg_temp.old(5, 520, 510),
       pg_temp.old(6, 100, NULL), pg_temp.old(7, 1500, 1430) \g /dev/null
UPDATE alerts SET acknowledged_at = now(), acknowledged_by = 'ea000000-0000-7000-8000-000000000301' WHERE id = 'ea000000-0000-7000-8000-000000000903';
INSERT INTO alert_actions (tenant_id, alert_id, alert_started_at, type, user_id, comment)
  SELECT tenant_id, id, started_at, 'commented', 'ea000000-0000-7000-8000-000000000301', 'х' FROM alerts WHERE id = 'ea000000-0000-7000-8000-000000000904';
DELETE FROM alert_deliveries WHERE tenant_id = 'ea000000-0000-7000-8000-000000000001';

-- Апп: нэг дор нэг, өөр tenant-д бичихгүй.
SELECT set_config('app.tenant_id', 'ea000000-0000-7000-8000-000000000001', true) \g /dev/null
SET LOCAL ROLE gps_app;
INSERT INTO alert_recomputes (tenant_id, rule_id, rule_version, from_at, to_at, created_by)
  VALUES ('ea000000-0000-7000-8000-000000000001', 'ea000000-0000-7000-8000-000000000401', 2, pg_temp.t(1440), pg_temp.t(10), 'ea000000-0000-7000-8000-000000000301');
SELECT pg_temp.expect_error($$INSERT INTO alert_recomputes (tenant_id, rule_id, rule_version, from_at, to_at, created_by)
  VALUES ('ea000000-0000-7000-8000-000000000001', 'ea000000-0000-7000-8000-000000000401', 2, pg_temp.t(1440), pg_temp.t(10), 'ea000000-0000-7000-8000-000000000301')$$, '23505', 'байгууллагад нэг дор нэг');
SELECT pg_temp.expect_error($$INSERT INTO alert_recomputes (tenant_id, rule_id, rule_version, from_at, to_at, created_by)
  VALUES ('eb000000-0000-7000-8000-000000000001', 'ea000000-0000-7000-8000-000000000401', 2, pg_temp.t(1440), pg_temp.t(10), 'ea000000-0000-7000-8000-000000000301')$$, '42501', 'өөр tenant-д бичихгүй');
SELECT pg_temp.expect_error('UPDATE alerts SET superseded_at = now()', '42501', 'апп хасагдсан тэмдэглэгээ хийхгүй');
SELECT pg_temp.expect_error('SELECT * FROM app.claim_alert_recompute()', '42501', 'апп дарааллаас авахгүй');
RESET ROLE;
SELECT set_config('app.tenant_id', 'eb000000-0000-7000-8000-000000000001', true) \g /dev/null
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM alert_recomputes), '0', 'өөр tenant харахгүй');
RESET ROLE;

CREATE TEMP TABLE got AS SELECT * FROM app.claim_alert_recompute() WITH NO DATA;
GRANT ALL ON got TO gps_reports;
CREATE FUNCTION pg_temp.apply(p_attempt integer, p_unit integer, p_eps jsonb) RETURNS text LANGUAGE sql AS $$
  SELECT app.apply_alert_recompute('ea000000-0000-7000-8000-000000000001', (SELECT id FROM got LIMIT 1), p_attempt,
    ('ea000000-0000-7000-8000-00000000010' || p_unit)::uuid, p_eps) $$;
CREATE FUNCTION pg_temp.ep(n integer, p_from integer, p_to integer) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('id', ('ea000000-0000-7000-8000-00000000080' || n)::uuid, 'start', pg_temp.t(p_from), 'fired', pg_temp.t(p_from),
                            'end', pg_temp.t(p_to), 'lat', 47.9, 'lon', 106.9, 'max', 91.4, 'sensors', NULL) $$;
CREATE FUNCTION pg_temp.counts() RETURNS text LANGUAGE sql AS $$
  SELECT concat_ws(' ', status, added, removed, changed, kept) FROM alert_recomputes WHERE tenant_id = 'ea000000-0000-7000-8000-000000000001' ORDER BY created_at DESC LIMIT 1 $$;
SET LOCAL ROLE gps_reports;
SELECT pg_temp.expect_error('SELECT 1 FROM public.alert_recomputes', '42501', 'процесс хүснэгтэд шууд эрхгүй');
INSERT INTO got SELECT * FROM app.claim_alert_recompute();
SELECT pg_temp.expect_eq((SELECT string_agg(right(u ->> 'id', 1), ',') FROM got, jsonb_array_elements(units) u), '1,2', 'хүрээ: машин ба дэд бүлэг');
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM app.claim_alert_recompute()), '0', 'түрээстэй ажлыг дахин авахгүй');

-- 1 хэвээр; 2-ын дууссан цаг өөр; 3, 4 хариу өгсөн — давхацсан шинэ нь орохгүй; 5 таарахгүй → хасагдана; 6 үргэлжилж байна;
-- 7 цонхноос өмнө эхэлсэн, 1435 нь түүнтэй давхцана; шинэ 480; 90-ээс үргэлжилж байгаа нь орохгүй.
SELECT pg_temp.expect_eq(pg_temp.apply(1, 1, jsonb_build_array(pg_temp.ep(1, 600, 590), pg_temp.ep(2, 580, 565), pg_temp.ep(3, 558, 555),
  pg_temp.ep(4, 540, 520), pg_temp.ep(5, 480, 470), pg_temp.ep(6, 90, NULL), pg_temp.ep(7, 1435, 1432))), 'ok', 'тулгана');
SELECT pg_temp.expect_eq(pg_temp.apply(1, 1, '[]'), 'ok', 'нэг машиныг дахин илгээхэд өөрчлөхгүй');
RESET ROLE;
SELECT pg_temp.expect_eq(pg_temp.counts(), 'running 1 1 1 4', 'тоо');
SELECT pg_temp.expect_eq((SELECT string_agg(right(id::text, 3), ',' ORDER BY started_at) FROM alerts
  WHERE rule_id = 'ea000000-0000-7000-8000-000000000401' AND superseded_at IS NULL), '907,901,902,903,904,805,906', 'үлдсэн анхааруулга');
SELECT pg_temp.expect_eq((SELECT rule_version || severity || message || (ended_at = pg_temp.t(565)) FROM alerts WHERE id = 'ea000000-0000-7000-8000-000000000902'),
  '2criticalМ1 91true', 'өөрчлөгдсөн нь одоогийн дүрмээр');
SELECT pg_temp.expect_eq((SELECT late::text || (recompute_id IS NOT NULL) || message FROM alerts WHERE id = 'ea000000-0000-7000-8000-000000000805'),
  'truetrueМ1 91', 'шинэ нь тэмдэгтэй');
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM alert_deliveries WHERE tenant_id = 'ea000000-0000-7000-8000-000000000001'), '0', 'хэнд ч мэдэгдэхгүй');

-- Процесс унавал дараагийнх нь үлдсэн машинаас үргэлжлүүлнэ.
UPDATE alert_recomputes SET lease_until = now() - interval '1 second' WHERE tenant_id = 'ea000000-0000-7000-8000-000000000001';
SET LOCAL ROLE gps_reports;
DELETE FROM got; INSERT INTO got SELECT * FROM app.claim_alert_recompute();
SELECT pg_temp.expect_eq((SELECT attempt || ':' || string_agg(right(u ->> 'id', 1), ',') FROM got, jsonb_array_elements(units) u GROUP BY attempt), '2:2', 'үлдсэн машин');
SELECT pg_temp.expect_eq(pg_temp.apply(1, 2, '[]'), 'stale', 'хуучин процесс бичихгүй');
SELECT pg_temp.expect_eq(pg_temp.apply(2, 2, '[]'), 'ok', 'шинэ процесс бичнэ');
SELECT pg_temp.expect_eq((SELECT app.finish_alert_recompute(tenant_id, id, 2, NULL, false) FROM got), 'done', 'дуусна');
RESET ROLE;
SELECT pg_temp.expect_eq(pg_temp.counts(), 'done 1 1 1 4', 'давхар тоолохгүй');

-- Дахин ажиллуулахад 5 буцаж орвол шинээр биш, сэргэнэ.
INSERT INTO alert_recomputes (tenant_id, rule_id, rule_version, from_at, to_at, created_by, created_at)
  VALUES ('ea000000-0000-7000-8000-000000000001', 'ea000000-0000-7000-8000-000000000401', 2, pg_temp.t(1440), pg_temp.t(10), 'ea000000-0000-7000-8000-000000000301', now() + interval '1 second');
SET LOCAL ROLE gps_reports;
DELETE FROM got; INSERT INTO got SELECT * FROM app.claim_alert_recompute();
SELECT pg_temp.expect_eq(pg_temp.apply(1, 1, jsonb_build_array(pg_temp.ep(1, 600, 590), pg_temp.ep(2, 580, 565), pg_temp.ep(5, 480, 470),
  pg_temp.ep(8, 520, 510))), 'ok', 'дахин');
RESET ROLE;
SELECT pg_temp.expect_eq(pg_temp.counts(), 'running 1 0 0 6', 'сэргэсэн');
SELECT pg_temp.expect_eq((SELECT (superseded_at IS NULL)::text FROM alerts WHERE id = 'ea000000-0000-7000-8000-000000000905'), 'true', 'хуучин мөр нь сэргэнэ');

-- Дүрэм дунд нь өөрчлөгдвөл зогсоно.
UPDATE alert_rules SET enabled = false WHERE id = 'ea000000-0000-7000-8000-000000000401';
SET LOCAL ROLE gps_reports;
SELECT pg_temp.expect_eq(pg_temp.apply(1, 2, '[]'), 'rule_changed', 'дүрэм өөрчлөгдсөн');
SELECT pg_temp.expect_eq((SELECT app.finish_alert_recompute(tenant_id, id, 1, 'rule_changed', false) FROM got), 'failed', 'бүтэлгүйтсэн');
SELECT pg_temp.expect_eq((SELECT pending::text FROM app.alert_recompute_backlog()), '0', 'дараалал хоосон');
RESET ROLE;
ROLLBACK;
