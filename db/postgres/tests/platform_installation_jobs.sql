-- Дэмжлэгийн суурилуулалтын ажил (20270117000100): эрх, шалтгаан, аудит, байгууллага дамнахгүй, хязгаарууд.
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
  ('c9000000-0000-7000-8000-000000000001', 'pj-support', 'sup@pj.test', 'Дэмжлэг', 'support', 'active'),
  ('c9000000-0000-7000-8000-000000000002', 'pj-finance', 'fin@pj.test', 'Санхүү', 'finance', 'active'),
  ('c9000000-0000-7000-8000-000000000003', 'pj-installer', 'inst@pj.test', 'Суурилуулагч', 'installer', 'active'),
  ('c9000000-0000-7000-8000-000000000004', 'pj-off', 'off@pj.test', 'Гарсан', 'support', 'disabled');
INSERT INTO tenants (id, name, unit_limit, status) VALUES
  ('c9000000-0000-7000-8000-0000000000a1', 'PJ А', 10, 'active'),
  ('c9000000-0000-7000-8000-0000000000b1', 'PJ Б', 10, 'active'),
  ('c9000000-0000-7000-8000-0000000000c1', 'PJ хаалттай', 10, 'suspended');
INSERT INTO units (id, tenant_id, name, plate_number, status, deleted_at) VALUES
  ('c9000000-0000-7000-8000-0000000001a1', 'c9000000-0000-7000-8000-0000000000a1', 'PJ 6929 УАК', '6929 УАК', 'active', NULL),
  ('c9000000-0000-7000-8000-0000000002a1', 'c9000000-0000-7000-8000-0000000000a1', 'PJ 6929 устсан', NULL, 'deleted', now()),
  ('c9000000-0000-7000-8000-0000000001b1', 'c9000000-0000-7000-8000-0000000000b1', 'PJ 6929 Б', NULL, 'active', NULL);

-- Туслах: ажил үүсгэх дуудлага (анхдагч нь зөв утгууд).
CREATE FUNCTION pg_temp.mk(p_staff text DEFAULT '1', p_tenant text DEFAULT 'a1', p_unit text DEFAULT '1a1', p_days integer DEFAULT 7,
                           p_hash text DEFAULT 'h1', p_reason text DEFAULT 'утсаар хүссэн') RETURNS uuid
  LANGUAGE sql AS $$
  SELECT platform.create_installation_job(
    ('c9000000-0000-7000-8000-00000000000' || p_staff)::uuid, ('c9000000-0000-7000-8000-0000000000' || p_tenant)::uuid,
    ' Бат ', '99112233', ARRAY[('c9000000-0000-7000-8000-000000000' || p_unit)::uuid], 0, NULL,
    (now() AT TIME ZONE 'Asia/Ulaanbaatar')::date + p_days, sha256(p_hash::bytea), p_reason) $$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO gps_platform, gps_app;

SET LOCAL ROLE gps_platform;
SELECT pg_temp.expect_error($$SELECT pg_temp.mk('2')$$, '42501', 'finance үүсгэхгүй');
SELECT pg_temp.expect_error($$SELECT pg_temp.mk('3')$$, '42501', 'installer үүрэг үүсгэхгүй');
SELECT pg_temp.expect_error($$SELECT pg_temp.mk('4')$$, '42501', 'идэвхгүй ажилтан үүсгэхгүй');
SELECT pg_temp.expect_error($$SELECT pg_temp.mk(p_reason => ' ')$$, '22023', 'шалтгаангүй');
SELECT pg_temp.expect_error($$SELECT pg_temp.mk(p_tenant => 'ff')$$, 'P0002', 'байхгүй харилцагч');
SELECT pg_temp.expect_error($$SELECT pg_temp.mk(p_tenant => 'c1')$$, '55000', 'идэвхгүй харилцагч');
SELECT pg_temp.expect_error($$SELECT pg_temp.mk(p_unit => '1b1')$$, '22023', 'өөр байгууллагын машин');
SELECT pg_temp.expect_error($$SELECT pg_temp.mk(p_unit => '2a1')$$, '22023', 'устгасан машин');
SELECT pg_temp.expect_error($$SELECT pg_temp.mk(p_days => 31)$$, '22023', '30 хоногоос хол');
SELECT pg_temp.expect_error($$SELECT pg_temp.mk(p_days => -1)$$, '22023', 'өнгөрсөн өдөр');
SELECT pg_temp.expect_error($$SELECT * FROM installation_jobs$$, '42501', 'gps_platform хүснэгт шууд уншихгүй');
SELECT pg_temp.expect_error($$SELECT * FROM platform.installation_job_rows('c9000000-0000-7000-8000-0000000000a1', NULL, NULL, NULL, 1)$$,
                            '42501', 'дотоод функц шууд дуудагдахгүй');
SELECT pg_temp.mk() AS job \gset
SELECT pg_temp.expect_eq(
  (SELECT concat_ws('|', status, by_support, installer_name, finished_units, units ->> 0 IS NOT NULL, invite_expires_at > now())
     FROM platform.get_installation_job('c9000000-0000-7000-8000-000000000001', 'c9000000-0000-7000-8000-0000000000a1', :'job')),
  'open|t|Бат|0|t|t', 'үүсгэсэн ажил');
SELECT pg_temp.expect_eq(
  (SELECT count(*)::text FROM platform.get_installation_job('c9000000-0000-7000-8000-000000000001',
                                                            'c9000000-0000-7000-8000-0000000000b1', :'job')), '0', 'өөр байгууллагаас харагдахгүй');
SELECT pg_temp.expect_error(format($$SELECT platform.cancel_installation_job('c9000000-0000-7000-8000-000000000001',
  'c9000000-0000-7000-8000-0000000000b1', %L, 'андуурсан')$$, :'job'), 'P0002', 'өөр байгууллагаар цуцлахгүй');

-- Хайлт: зөвхөн тухайн байгууллага, устгагдаагүй; зай, зураасыг үл тооно.
SELECT pg_temp.expect_eq(
  (SELECT string_agg(name, ',') FROM platform.search_units('c9000000-0000-7000-8000-000000000001',
     'c9000000-0000-7000-8000-0000000000a1', '6929-уак')), 'PJ 6929 УАК', 'машин хайх');
SELECT pg_temp.expect_error($$SELECT * FROM platform.search_units('c9000000-0000-7000-8000-000000000001',
  'c9000000-0000-7000-8000-0000000000a1', ' 6 ')$$, '22023', 'хэт богино хайлт');
SELECT pg_temp.expect_error($$SELECT * FROM platform.search_units('c9000000-0000-7000-8000-000000000003',
  'c9000000-0000-7000-8000-0000000000a1', '6929')$$, '42501', 'installer үүрэг машин хайхгүй');

-- Холбоос: хуучин нь хүчингүй, PIN шинэчлэх нь хоногт 3.
SELECT platform.invite_installer('c9000000-0000-7000-8000-000000000001', 'c9000000-0000-7000-8000-0000000000a1', :'job',
                                 sha256(('r' || n)::bytea), true, 'PIN мартсан') FROM generate_series(1, 3) n;
SELECT pg_temp.expect_error(format($$SELECT platform.invite_installer('c9000000-0000-7000-8000-000000000001',
  'c9000000-0000-7000-8000-0000000000a1', %L, sha256('r4'), true, 'PIN мартсан')$$, :'job'), '54000', 'PIN шинэчлэх хязгаар');
SELECT platform.extend_installation_job('c9000000-0000-7000-8000-000000000001', 'c9000000-0000-7000-8000-0000000000a1', :'job',
                                        (now() AT TIME ZONE 'Asia/Ulaanbaatar')::date + 20, 'сэлбэг хүлээсэн');
RESET ROLE;
SELECT pg_temp.expect_eq((SELECT count(*) || '|' || count(*) FILTER (WHERE revoked_at IS NULL) FROM installation_invites WHERE job_id = :'job'),
                         '4|1', 'ганц хүчинтэй холбоос');

-- Харилцагч ажлыг харна, by_support-ийг өөрчлөхгүй, өөрөө цуцална.
SELECT set_config('app.tenant_id', 'c9000000-0000-7000-8000-0000000000a1', true);
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_eq((SELECT by_support::text FROM installation_jobs WHERE id = :'job'), 'true', 'харилцагчид харагдана');
SELECT pg_temp.expect_error($$UPDATE installation_jobs SET by_support = false$$, '42501', 'gps_app by_support өөрчлөхгүй');
RESET ROLE;

INSERT INTO app.installers (id, login) VALUES ('c9000000-0000-7000-8000-0000000000e1', '99112233'), ('c9000000-0000-7000-8000-0000000000e2', '99112234')
  ON CONFLICT (login) DO NOTHING;
DELETE FROM app.installer_login_events WHERE installer_id IN (SELECT id FROM app.installers WHERE login IN ('99112233', '99112234'));
INSERT INTO app.installer_login_events (id, installer_id, at, failure, ip)
SELECT ('c9000000-0000-7000-8000-0000000000f' || n)::uuid, i.id, now() - make_interval(mins => 10 - n), f, '203.0.113.' || n
  FROM (VALUES (1, '99112233', NULL), (2, '99112233', 'credentials'), (3, '99112234', NULL)) v(n, l, f) JOIN app.installers i ON i.login = v.l;
SET LOCAL ROLE gps_platform;
SELECT pg_temp.expect_eq(
  (SELECT string_agg(coalesce(failure, 'ok') || '|' || ip, ' ') FROM platform.installer_logins('c9000000-0000-7000-8000-000000000001',
     'c9000000-0000-7000-8000-0000000000a1', :'job')), 'credentials|203.0.113.2 ok|203.0.113.1', 'суурилуулагчийн нэвтрэлт, шинэ нь эхэндээ');
SELECT pg_temp.expect_error(format($$SELECT * FROM platform.installer_logins('c9000000-0000-7000-8000-000000000001',
  'c9000000-0000-7000-8000-0000000000b1', %L)$$, :'job'), 'P0002', 'өөр байгууллагын ажлаар харахгүй');
SELECT pg_temp.expect_error(format($$SELECT * FROM platform.installer_logins('c9000000-0000-7000-8000-000000000002',
  'c9000000-0000-7000-8000-0000000000a1', %L)$$, :'job'), '42501', 'санхүү нэвтрэлт харахгүй');
SELECT pg_temp.expect_error($$SELECT 1 FROM app.installer_login_events$$, '42501', 'gps_platform түүхийг шууд уншихгүй');
SELECT platform.cancel_installation_job('c9000000-0000-7000-8000-000000000001', 'c9000000-0000-7000-8000-0000000000a1', :'job', 'хойшилсон');
SELECT pg_temp.expect_error(format($$SELECT platform.extend_installation_job('c9000000-0000-7000-8000-000000000001',
  'c9000000-0000-7000-8000-0000000000a1', %L, current_date + 3, 'дахин')$$, :'job'), '55000', 'хаагдсан ажил сунгахгүй');
RESET ROLE;
SELECT pg_temp.expect_eq(
  (SELECT string_agg(action, ',' ORDER BY id) FROM platform.audit_log WHERE staff_id = 'c9000000-0000-7000-8000-000000000001'),
  'installation_job.create,units.search,installation_job.invite,installation_job.invite,installation_job.invite,installation_job.extend,installer.logins,installation_job.cancel',
  'үйлдэл бүр аудиттай, бүтэлгүйтсэн нь үгүй');

ROLLBACK;
