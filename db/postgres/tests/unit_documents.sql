-- Машины баримт (20270124000100): хязгаар, RLS, сануулгын үе, нэгтгэл, машины хүрээ, сунгалт, дахин оролдлого.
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

INSERT INTO tenants (id, name, unit_limit, timezone) SELECT 'da000000-0000-7000-8000-0000000000a1', 'Баримт A', 10, noon FROM zones;
INSERT INTO tenants (id, name, unit_limit, timezone) SELECT 'da000000-0000-7000-8000-0000000000b1', 'Баримт B', 10, night FROM zones;
INSERT INTO roles (id, tenant_id, name) VALUES ('da000000-0000-7000-8000-000000000011', 'da000000-0000-7000-8000-0000000000a1', 'Менежер'), ('da000000-0000-7000-8000-000000000012', 'da000000-0000-7000-8000-0000000000a1', 'Харагч'), ('da000000-0000-7000-8000-000000000013', 'da000000-0000-7000-8000-0000000000b1', 'Менежер');
INSERT INTO role_permissions VALUES ('da000000-0000-7000-8000-0000000000a1', 'da000000-0000-7000-8000-000000000011', 'units.configure'), ('da000000-0000-7000-8000-0000000000a1', 'da000000-0000-7000-8000-000000000012', 'positions.view'), ('da000000-0000-7000-8000-0000000000b1', 'da000000-0000-7000-8000-000000000013', 'units.configure');
INSERT INTO users (id, tenant_id, email, display_name, role_id, unit_access, status) VALUES
  ('da000000-0000-7000-8000-000000000021', 'da000000-0000-7000-8000-0000000000a1', 'all@doc.test', 'Бүгд', 'da000000-0000-7000-8000-000000000011', 'all', 'active'),
  ('da000000-0000-7000-8000-000000000022', 'da000000-0000-7000-8000-0000000000a1', 'grp@doc.test', 'Бүлэг', 'da000000-0000-7000-8000-000000000011', 'groups', 'active'),
  ('da000000-0000-7000-8000-000000000023', 'da000000-0000-7000-8000-0000000000a1', 'view@doc.test', 'Харагч', 'da000000-0000-7000-8000-000000000012', 'all', 'active'),
  ('da000000-0000-7000-8000-000000000024', 'da000000-0000-7000-8000-0000000000a1', 'off@doc.test', 'Идэвхгүй', 'da000000-0000-7000-8000-000000000011', 'all', 'disabled'),
  ('da000000-0000-7000-8000-000000000025', 'da000000-0000-7000-8000-0000000000b1', 'b@doc.test', 'Б', 'da000000-0000-7000-8000-000000000013', 'all', 'active');
INSERT INTO units (id, tenant_id, name) VALUES ('da000000-0000-7000-8000-000000000031', 'da000000-0000-7000-8000-0000000000a1', 'Нэг'), ('da000000-0000-7000-8000-000000000032', 'da000000-0000-7000-8000-0000000000a1', 'Хоёр'), ('da000000-0000-7000-8000-000000000033', 'da000000-0000-7000-8000-0000000000b1', 'Гурав');
INSERT INTO unit_groups (id, tenant_id, name, parent_id) VALUES ('da000000-0000-7000-8000-000000000041', 'da000000-0000-7000-8000-0000000000a1', 'Эх', NULL), ('da000000-0000-7000-8000-000000000042', 'da000000-0000-7000-8000-0000000000a1', 'Дэд', 'da000000-0000-7000-8000-000000000041');
INSERT INTO unit_group_members (tenant_id, group_id, unit_id) VALUES ('da000000-0000-7000-8000-0000000000a1', 'da000000-0000-7000-8000-000000000042', 'da000000-0000-7000-8000-000000000032');
INSERT INTO user_unit_groups (tenant_id, user_id, group_id) VALUES ('da000000-0000-7000-8000-0000000000a1', 'da000000-0000-7000-8000-000000000022', 'da000000-0000-7000-8000-000000000041');

CREATE FUNCTION pg_temp.today() RETURNS date LANGUAGE sql AS $$ SELECT (now() AT TIME ZONE timezone)::date FROM public.tenants WHERE id = 'da000000-0000-7000-8000-0000000000a1' $$;
GRANT SELECT ON zones TO PUBLIC;

SELECT set_config('app.tenant_id', 'da000000-0000-7000-8000-0000000000a1', true) \g /dev/null
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_error($$INSERT INTO unit_documents (tenant_id, unit_id, kind) VALUES ('da000000-0000-7000-8000-0000000000a1', 'da000000-0000-7000-8000-000000000031', 'other')$$, '23514', '«Бусад» нэргүй');
SELECT pg_temp.expect_error($$INSERT INTO unit_documents (tenant_id, unit_id, kind, issued_on, expires_on) VALUES ('da000000-0000-7000-8000-0000000000a1', 'da000000-0000-7000-8000-000000000031', 'permit', '2026-02-01', '2026-01-01')$$, '23514', 'дуусах нь олгосноос өмнө');
SELECT pg_temp.expect_error($$INSERT INTO unit_documents (tenant_id, unit_id, kind) VALUES ('da000000-0000-7000-8000-0000000000a1', 'da000000-0000-7000-8000-000000000033', 'permit')$$, '23503', 'өөр байгууллагын машин');
SELECT pg_temp.expect_error($$INSERT INTO unit_documents (tenant_id, unit_id, kind) VALUES ('da000000-0000-7000-8000-0000000000b1', 'da000000-0000-7000-8000-000000000033', 'permit')$$, '42501', 'өөр tenant-д бичих (RLS)');
SELECT pg_temp.expect_error($$SELECT 1 FROM unit_document_mails$$, '42501', 'апп дарааллыг уншихгүй');
SELECT pg_temp.expect_error($$SELECT * FROM app.document_digest('da000000-0000-7000-8000-0000000000a1', 'da000000-0000-7000-8000-000000000021', now()::date)$$, '42501', 'апп нэгтгэлийн функц дуудахгүй');
INSERT INTO unit_documents (id, tenant_id, unit_id, kind, title, expires_on) VALUES
  ('da000000-0000-7000-8000-000000000051', 'da000000-0000-7000-8000-0000000000a1', 'da000000-0000-7000-8000-000000000031', 'insurance', NULL, pg_temp.today() + 30),
  ('da000000-0000-7000-8000-000000000052', 'da000000-0000-7000-8000-0000000000a1', 'da000000-0000-7000-8000-000000000031', 'inspection', NULL, pg_temp.today() - 200),
  ('da000000-0000-7000-8000-000000000053', 'da000000-0000-7000-8000-0000000000a1', 'da000000-0000-7000-8000-000000000031', 'inspection', NULL, pg_temp.today() + 200),   -- 52-ыг сольсон
  ('da000000-0000-7000-8000-000000000054', 'da000000-0000-7000-8000-0000000000a1', 'da000000-0000-7000-8000-000000000032', 'permit', 'Аюултай ачаа', pg_temp.today()),
  ('da000000-0000-7000-8000-000000000055', 'da000000-0000-7000-8000-0000000000a1', 'da000000-0000-7000-8000-000000000032', 'permit', 'Хот хооронд', pg_temp.today() - 1),
  ('da000000-0000-7000-8000-000000000056', 'da000000-0000-7000-8000-0000000000a1', 'da000000-0000-7000-8000-000000000032', 'insurance', NULL, pg_temp.today() + 31),
  ('da000000-0000-7000-8000-000000000057', 'da000000-0000-7000-8000-0000000000a1', 'da000000-0000-7000-8000-000000000032', 'registration', NULL, NULL);
SELECT pg_temp.expect_error($$INSERT INTO unit_document_files (id, tenant_id, document_id, content_type, size_bytes) VALUES (gen_random_uuid(), 'da000000-0000-7000-8000-0000000000a1', 'da000000-0000-7000-8000-000000000051', 'text/html', 5)$$, '23514', 'html хориотой');
SELECT pg_temp.expect_error($$UPDATE unit_documents SET unit_id = 'da000000-0000-7000-8000-000000000032'$$, '42501', 'баримтыг өөр машин руу шилжүүлэхгүй');
RESET ROLE;
SELECT pg_temp.expect_eq((SELECT object_name || '/' || action FROM audit_log WHERE object_id = 'da000000-0000-7000-8000-000000000051'), 'Нэг/create', 'үйлдлийн бүртгэл машины нэртэй');
SELECT set_config('app.tenant_id', 'da000000-0000-7000-8000-0000000000b1', true) \g /dev/null
INSERT INTO unit_documents (tenant_id, unit_id, kind, expires_on) VALUES ('da000000-0000-7000-8000-0000000000b1', 'da000000-0000-7000-8000-000000000033', 'insurance', now()::date - 9);

SET LOCAL ROLE gps_reports;
SELECT app.queue_document_reminders() \g /dev/null
SELECT pg_temp.expect_error($$SELECT * FROM app.claim_document_mails(1)$$, '42501', 'тайлангийн процесс и-мэйл авахгүй');
RESET ROLE;
SELECT pg_temp.expect_eq((SELECT string_agg(right(document_id::text, 2) || ':' || stage, ' ' ORDER BY document_id) FROM unit_document_reminders WHERE tenant_id = 'da000000-0000-7000-8000-0000000000a1'),
  '51:days_30 54:days_7 55:expired', '30 хоног, өнөөдөр дуусах, хэтэрсэн; солигдсон, 31 хоног, хугацаагүй орохгүй');
SELECT pg_temp.expect_eq((SELECT string_agg(right(user_id::text, 2), ' ' ORDER BY user_id) FROM unit_document_mails WHERE tenant_id = 'da000000-0000-7000-8000-0000000000a1'), '21 22',
  'эрхтэй, идэвхтэй, машин нь харагддаг хүнд л');
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM unit_document_reminders WHERE tenant_id = 'da000000-0000-7000-8000-0000000000b1'), '0', 'өглөөний 8-аас өмнө сануулахгүй');
SELECT app.queue_document_reminders() \g /dev/null
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM unit_document_mails WHERE tenant_id = 'da000000-0000-7000-8000-0000000000a1'), '2', 'өдөрт нэг удаа');

CREATE TEMP TABLE got AS SELECT * FROM app.claim_document_mails(0);
GRANT ALL ON got TO gps_notify;
SET LOCAL ROLE gps_notify;
INSERT INTO got SELECT * FROM app.claim_document_mails(1000);
RESET ROLE;
SELECT pg_temp.expect_eq((SELECT string_agg(email || '=' || total || ':' || (items -> 0 ->> 'title'), ' ' ORDER BY email) FROM got WHERE tenant_id = 'da000000-0000-7000-8000-0000000000a1'),
  'all@doc.test=3:Хот хооронд grp@doc.test=2:Хот хооронд', 'нэг хүнд нэг и-мэйл; дэд бүлгийн машин орсон, бусад нь үгүй');
SELECT pg_temp.expect_eq((SELECT string_agg(app.finish_document_mail(tenant_id, user_id, day::date, attempt, email LIKE 'all%', false, 'x'), ' ' ORDER BY email)
  FROM got WHERE tenant_id = 'da000000-0000-7000-8000-0000000000a1'), 'sent retry', 'илгээсэн, дахин оролдох');
SELECT pg_temp.expect_eq((SELECT app.finish_document_mail(tenant_id, user_id, day::date, attempt, true, false, NULL) FROM got WHERE email = 'all@doc.test'), 'stale', 'хоёр дахь удаа');

-- Дахин оролдохоос өмнө бүгдийг сунгав: илгээхгүй.
INSERT INTO unit_documents (tenant_id, unit_id, kind, title, expires_on) VALUES
  ('da000000-0000-7000-8000-0000000000a1', 'da000000-0000-7000-8000-000000000032', 'permit', 'аюултай ачаа', pg_temp.today() + 400), ('da000000-0000-7000-8000-0000000000a1', 'da000000-0000-7000-8000-000000000032', 'permit', 'Хот хооронд', pg_temp.today() + 400);
UPDATE unit_document_mails SET due_at = now() WHERE state = 'pending';
SELECT count(*) FROM app.claim_document_mails(1000) \g /dev/null
SELECT pg_temp.expect_eq((SELECT state FROM unit_document_mails WHERE user_id = 'da000000-0000-7000-8000-000000000022'), 'skipped', 'сунгасан бол илгээхгүй');

-- Маргааш: үлдсэн баримтын дараагийн үе ирэхээс нааш давтахгүй; хугацааг нь засвал дахин.
UPDATE unit_document_reminders SET day = day - 1;
UPDATE unit_document_mails SET day = day - 1;
SELECT app.queue_document_reminders() \g /dev/null
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM unit_document_reminders WHERE tenant_id = 'da000000-0000-7000-8000-0000000000a1' AND day = pg_temp.today()), '0', 'ижил үеийг давтахгүй');
UPDATE unit_documents SET expires_on = pg_temp.today() + 7 WHERE id = 'da000000-0000-7000-8000-000000000051';
SELECT app.queue_document_reminders() \g /dev/null
SELECT pg_temp.expect_eq((SELECT stage FROM unit_document_reminders WHERE tenant_id = 'da000000-0000-7000-8000-0000000000a1' AND day = pg_temp.today()), 'days_7', 'хугацаа өөрчлөгдвөл дахин');

-- Тухайн өдрийн и-мэйл гарсны дараа сануулсан баримтыг устгаж, шинийг нэмэв: маргааш сануулна, чимээгүй алдахгүй.
DELETE FROM unit_documents WHERE id = 'da000000-0000-7000-8000-000000000051';
INSERT INTO unit_documents (tenant_id, unit_id, kind, expires_on) VALUES
  ('da000000-0000-7000-8000-0000000000a1', 'da000000-0000-7000-8000-000000000031', 'permit', pg_temp.today() + 5);
SELECT app.queue_document_reminders() \g /dev/null
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM unit_document_reminders WHERE tenant_id = 'da000000-0000-7000-8000-0000000000a1' AND day = pg_temp.today()), '0', 'и-мэйл гарсан өдөр шинэ сануулга бүртгэхгүй');

DELETE FROM units WHERE id = 'da000000-0000-7000-8000-000000000031';
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM unit_documents WHERE unit_id = 'da000000-0000-7000-8000-000000000031'), '0', 'машинтай хамт');
ROLLBACK;
