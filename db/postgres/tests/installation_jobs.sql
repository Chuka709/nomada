-- Суурилуулалтын ажил (20270115000100): холбоос, PIN тавих, шинэчлэхэд бусад байгууллагаас салах, эрхийн зааг.
\set ON_ERROR_STOP 1
\set A '''b7000000-0000-7000-8000-000000000001'''
\set B '''b7000000-0000-7000-8000-000000000002'''
\set J1 '''b7000000-0000-7000-8000-0000000000a1'''
\set J2 '''b7000000-0000-7000-8000-0000000000a2'''
\set J3 '''b7000000-0000-7000-8000-0000000000b1'''
\set C1 '''b7000000-0000-7000-8000-0000000000c1'''
\set C2 '''b7000000-0000-7000-8000-0000000000c2'''
BEGIN;
INSERT INTO tenants (id, name, unit_limit) VALUES (:A, 'Суулгах A', 10), (:B, 'Суулгах B', 10);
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
  IF actual IS DISTINCT FROM expected THEN RAISE EXCEPTION 'FAIL %: хүлээсэн %, гарсан %', label, expected, actual; END IF;
  RAISE NOTICE 'ok   %', label;
END $$;

-- ===== A байгууллага: ажил, холбоос =====
SELECT set_config('app.tenant_id', :A, true);
SET LOCAL ROLE gps_app;
INSERT INTO installation_jobs (id, tenant_id, installer_name, installer_login, expires_at) VALUES
  (:J1, :A, 'Бат', '99887766', now() + interval '7 days'), (:J2, :A, 'Бат', '99887766', now() + interval '7 days');
INSERT INTO installation_invites (tenant_id, job_id, token_hash, expires_at) VALUES
  (:A, :J1, sha256('a1'), now() + interval '1 day'), (:A, :J2, sha256('a2'), now() + interval '1 day');
SELECT pg_temp.expect_error($$INSERT INTO installation_invites (tenant_id, job_id, token_hash, expires_at) VALUES ('b7000000-0000-7000-8000-000000000001', 'b7000000-0000-7000-8000-0000000000a1', sha256('x'), now())$$, '23505', 'ажилд нэг л хүчинтэй холбоос');
SELECT pg_temp.expect_error($$SELECT 1 FROM app.installers$$, '42501', 'апп суурилуулагчийн бүртгэлийг шууд уншихгүй');
SELECT pg_temp.expect_error($$UPDATE installation_jobs SET installer_id = NULL$$, '42501', 'апп ажлыг хүнд шууд холбохгүй');
SELECT pg_temp.expect_error($$UPDATE installation_invites SET used_at = NULL$$, '42501', 'апп холбоосыг сэргээхгүй');
SELECT pg_temp.expect_error($$SELECT * FROM app.lock_installation_invite(sha256('a1'))$$, '42501', 'дотоод функц хаалттай');

-- ===== анхны PIN =====
SELECT pg_temp.expect_eq(app.installation_invite_mode(sha256('a1')), 'set_pin', 'шинэ утас PIN тавина');
SELECT pg_temp.expect_eq(app.installation_invite_mode(sha256('zz')), NULL, 'буруу холбоос');
SELECT pg_temp.expect_eq(app.begin_installer(sha256('a1'), :C1), 'ok', 'PIN эхэлнэ');
SELECT pg_temp.expect_eq(app.begin_installer(sha256('a1'), :C2), 'gone', 'нэг холбоос нэг удаа');
SELECT pg_temp.expect_eq(app.begin_installer(sha256('a2'), :C2), 'busy', 'өөр холбоосоор зэрэг тавихгүй');
SELECT pg_temp.expect_eq(app.finish_installer(sha256('a1'), :C2, 'sub-x')::text, 'false', 'өөр хүсэлт дуусгахгүй');
SELECT pg_temp.expect_eq(app.finish_installer(sha256('a1'), :C1, NULL)::text, 'false', 'Keycloak бүтэлгүйтсэн');
SELECT pg_temp.expect_eq(app.begin_installer(sha256('a1'), :C1), 'ok', 'холбоос дахин ажиллана');
SELECT pg_temp.expect_eq(app.finish_installer(sha256('a1'), :C1, 'sub-1')::text, 'true', 'PIN дууслаа');
SELECT pg_temp.expect_eq((SELECT string_agg(job_id::text, ',') FROM app.installer_jobs((SELECT id FROM app.installer_by_subject('sub-1')))), :J1, 'хүлээн авсан ажил л харагдана');

-- ===== хоёр дахь ажлыг нэвтэрч авна =====
SELECT pg_temp.expect_eq(app.begin_installer(sha256('a2'), :C2), 'sign_in', 'бүртгэлтэй бол PIN солихгүй');
SELECT pg_temp.expect_eq(app.accept_installation(sha256('a2'), gen_random_uuid()), 'other_phone', 'өөр хүн авахгүй');
SELECT pg_temp.expect_eq(app.accept_installation(sha256('a2'), (SELECT id FROM app.installer_by_subject('sub-1'))), 'ok', 'өөрөө авна');
SELECT pg_temp.expect_eq(app.accept_installation(sha256('a2'), (SELECT id FROM app.installer_by_subject('sub-1'))), 'gone', 'дахин авахгүй');

-- ===== B байгууллага PIN шинэчилнэ =====
RESET ROLE;
SELECT set_config('app.tenant_id', :B, true);
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM installation_jobs), '0', 'өөр байгууллагын ажил харагдахгүй');
SELECT pg_temp.expect_eq(app.begin_installer(sha256('a2'), :C1), 'gone', 'өөр байгууллагын холбоос ажиллахгүй');
INSERT INTO installation_jobs (id, tenant_id, installer_name, installer_login, expires_at) VALUES (:J3, :B, 'Бат', '99887766', now() + interval '7 days');
INSERT INTO installation_invites (tenant_id, job_id, token_hash, expires_at, reset_pin) VALUES (:B, :J3, sha256('b1'), now() + interval '1 day', true);
SELECT pg_temp.expect_eq(app.installation_invite_mode(sha256('b1')), 'set_pin', 'шинэчлэх холбоос PIN тавиулна');
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM app.installer_by_subject('sub-1')), '1', 'холбоос гаргах нь өөрөө юуг ч салгахгүй');
SELECT pg_temp.expect_eq(app.begin_installer(sha256('b1'), :C2), 'ok', 'шинэчилж эхэлнэ');
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM app.installer_by_subject('sub-1')), '0', 'хуучин token тэр мөчид хүчингүй');
SELECT pg_temp.expect_eq(app.finish_installer(sha256('b1'), :C2, 'sub-2')::text, 'true', 'шинэ PIN');
SELECT pg_temp.expect_eq((SELECT string_agg(job_id::text, ',') FROM app.installer_jobs((SELECT id FROM app.installer_by_subject('sub-2')))), :J3, 'зөвхөн B-ийн ажил үлдэнэ');
RESET ROLE;
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM installation_jobs WHERE tenant_id = :A AND installer_id IS NULL AND detached_at IS NOT NULL), '2', 'A-гийн ажлууд салсан');

-- ===== эрх хаагдана =====
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM app.installers WHERE claim IS NOT NULL), '0', 'түгжээ үлдээгүй');
UPDATE installation_jobs SET expires_at = now() WHERE id = :J3;
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM app.installer_jobs((SELECT id FROM app.installers WHERE login = '99887766'))), '0', 'хугацаа дуусахад харагдахгүй');
UPDATE installation_jobs SET expires_at = now() + interval '1 day' WHERE id = :J3;
UPDATE tenants SET status = 'suspended' WHERE id = :B;
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM app.installer_jobs((SELECT id FROM app.installers WHERE login = '99887766'))), '0', 'түдгэлзсэн байгууллагын ажил харагдахгүй');
UPDATE tenants SET status = 'active' WHERE id = :B;
UPDATE installation_jobs SET status = 'cancelled', closed_at = now() WHERE id = :J3;
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM app.installer_jobs((SELECT id FROM app.installers WHERE login = '99887766'))), '0', 'цуцлахад харагдахгүй');
ROLLBACK;
