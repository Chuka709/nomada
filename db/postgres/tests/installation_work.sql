-- Суурилуулалтын явц (20270116000100): байгууллагын зааг, зөвхөн нэмдэг бүртгэл, дүнгийн бүрэн бүтэн байдал.
\set ON_ERROR_STOP 1
\set A '''b8000000-0000-7000-8000-000000000001'''
\set B '''b8000000-0000-7000-8000-000000000002'''
\set U '''b8000000-0000-7000-8000-0000000000f1'''
\set J '''b8000000-0000-7000-8000-0000000000a1'''
\set D '''b8000000-0000-7000-8000-0000000000d1'''
BEGIN;
INSERT INTO tenants (id, name, unit_limit) VALUES (:A, 'Явц A', 10), (:B, 'Явц B', 10);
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

SELECT set_config('app.tenant_id', :A, true);
SET LOCAL ROLE gps_app;
INSERT INTO units (id, tenant_id, name) VALUES (:U, :A, 'Явц 1');
INSERT INTO devices (id, tenant_id, unit_id, device_identifier, protocol) VALUES (:D, :A, :U, 'work-test-1', 'wialon');
INSERT INTO devices (id, tenant_id, unit_id, device_identifier, protocol, installed_at, removed_at) VALUES
  ('b8000000-0000-7000-8000-0000000000d2', :A, :U, 'work-test-2', 'wialon', now() - interval '2 days', now() - interval '1 day');
INSERT INTO installation_jobs (id, tenant_id, installer_name, installer_login, expires_at) VALUES (:J, :A, 'Бат', '99887766', now() + interval '1 day');
INSERT INTO installation_job_units (tenant_id, job_id, unit_id) VALUES (:A, :J, :U);
INSERT INTO installation_devices (tenant_id, job_id, unit_id, device_id) VALUES (:A, :J, :U, :D);
INSERT INTO installation_photos (id, tenant_id, job_id, unit_id, kind, content_type, size_bytes) VALUES (gen_random_uuid(), :A, :J, :U, 'placement', 'image/jpeg', 10);
INSERT INTO installation_events (tenant_id, job_id, unit_id, kind, installer_login) VALUES (:A, :J, :U, 'device_installed', '99887766');

SELECT pg_temp.expect_error($$UPDATE installation_events SET kind = 'job_finished'$$, '42501', 'үйлдлийн бүртгэл засагдахгүй');
SELECT pg_temp.expect_error($$DELETE FROM installation_events$$, '42501', 'үйлдлийн бүртгэл устахгүй');
SELECT pg_temp.expect_error($$DELETE FROM installation_devices$$, '42501', 'холболтын бүртгэл устахгүй');
SELECT pg_temp.expect_error($$UPDATE installation_job_units SET added = true$$, '42501', 'аппаас нэмсэн эсэх өөрчлөгдөхгүй');
SELECT pg_temp.expect_error($$UPDATE installation_job_units SET finished_at = now()$$, '23514', 'дүнгүйгээр дуусахгүй');
SELECT pg_temp.expect_error($$INSERT INTO installation_devices (tenant_id, job_id, unit_id, device_id) VALUES ('b8000000-0000-7000-8000-000000000001', 'b8000000-0000-7000-8000-0000000000a1', gen_random_uuid(), 'b8000000-0000-7000-8000-0000000000d2')$$, '23503', 'ажилд байхгүй машинд холбохгүй');
UPDATE installation_job_units SET finished_at = now(), checks = '{}', note = 'ok';

RESET ROLE;
SELECT set_config('app.tenant_id', :B, true);
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_eq((SELECT (SELECT count(*) FROM installation_devices) || ',' || (SELECT count(*) FROM installation_photos) || ',' || (SELECT count(*) FROM installation_events)), '0,0,0', 'өөр байгууллагад харагдахгүй');
SELECT pg_temp.expect_error($$INSERT INTO installation_events (tenant_id, job_id, kind, installer_login) VALUES ('b8000000-0000-7000-8000-000000000001', 'b8000000-0000-7000-8000-0000000000a1', 'job_finished', '99887766')$$, '42501', 'өөр байгууллагад бичихгүй');
ROLLBACK;
