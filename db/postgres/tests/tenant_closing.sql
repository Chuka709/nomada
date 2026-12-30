-- Гэрээ дууссан байгууллагыг устгах (20270215000100): хугацаа, баталгаа, дараалал, үлдэх баримт, тусгаарлалт.
-- Нэг transaction, төгсгөлд ROLLBACK. Ажиллуулах: make db-check
\set ON_ERROR_STOP 1
BEGIN;
CREATE FUNCTION pg_temp.expect_error(sql text, sqlstate_expected text, label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE sql;
  RAISE EXCEPTION 'FAIL %: алдаа гарах ёстой байсан (%)', label, sqlstate_expected;
EXCEPTION WHEN OTHERS THEN
  IF SQLSTATE = 'P0001' OR SQLSTATE <> sqlstate_expected THEN
    RAISE EXCEPTION 'FAIL %: хүлээсэн % , гарсан % (%)', label, sqlstate_expected, SQLSTATE, SQLERRM;
  END IF;
  RAISE NOTICE 'ok   %', label;
END $$;
CREATE FUNCTION pg_temp.expect_eq(actual text, expected text, label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF actual IS DISTINCT FROM expected THEN RAISE EXCEPTION 'FAIL %: хүлээсэн %, гарсан %', label, expected, actual; END IF;
  RAISE NOTICE 'ok   %', label;
END $$;

-- ---------- Жагсаалт бүрэн, зөв дараалалтай ----------
SELECT pg_temp.expect_eq((SELECT string_agg(c.relname, ', ' ORDER BY c.relname)
  FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped
 WHERE c.relnamespace IN ('public'::regnamespace, 'app'::regnamespace) AND c.relkind IN ('r', 'p') AND NOT c.relispartition
   AND c.relname <> ALL (app.tenant_purge_tables() || app.tenant_kept_tables())), NULL,
  'tenant_id-тай хүснэгт бүр устгах эсвэл үлдээх жагсаалтад бий');
SELECT pg_temp.expect_eq((SELECT string_agg(f.conrelid::regclass || ' → ' || f.confrelid::regclass, ', ')
  FROM pg_constraint f JOIN pg_class c ON c.oid = f.conrelid JOIN pg_class p ON p.oid = f.confrelid
 WHERE f.contype = 'f' AND f.conparentid = 0 AND f.conrelid <> f.confrelid
   AND array_position(app.tenant_purge_tables(), c.relname::text) >= array_position(app.tenant_purge_tables(), p.relname::text)), NULL,
  'хүүхэд хүснэгт бүр эцгээсээ өмнө');
SELECT pg_temp.expect_eq((SELECT string_agg(t, ', ') FROM unnest(app.tenant_kept_tables()) t
  WHERE t <> 'outbox' AND has_table_privilege('gps_purge_writer', 'public.' || t, 'DELETE')), NULL, 'санхүүгийн хүснэгтэд DELETE эрхгүй');
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM pg_class c, aclexplode(c.relacl) x WHERE x.grantee = 'gps_purge'::regrole), '0',
  'gps_purge хүснэгтэд шууд эрхгүй');

-- ---------- Өгөгдөл ----------
\set A '''dd000000-0000-7000-8000-0000000000a1'''
\set B '''dd000000-0000-7000-8000-0000000000b1'''
\set SUPER '''dd000000-0000-7000-8000-000000000301'''
INSERT INTO platform.staff (id, idp_subject, email, display_name, role) VALUES
  (:SUPER, 'cl-super', 'super@closing.test', 'Ерөнхий', 'super_admin'),
  ('dd000000-0000-7000-8000-000000000302', 'cl-sup', 'sup@closing.test', 'x', 'support'),
  ('dd000000-0000-7000-8000-000000000303', 'cl-fin', 'fin@closing.test', 'x', 'finance');
INSERT INTO tenants (id, name, unit_limit) VALUES (:A, 'Хаагдах ХХК', 10), (:B, 'Үлдэх ХХК', 10);
INSERT INTO roles (id, tenant_id, builtin, name)
  SELECT ('dd000000-0000-7000-8000-0000000' || x.n || '0011')::uuid, x.t, 'owner', 'Эзэн' FROM (VALUES ('0', :A::uuid), ('1', :B::uuid)) x (n, t);
INSERT INTO users (id, tenant_id, email, display_name, role_id, idp_subject)
  SELECT ('dd000000-0000-7000-8000-0000000' || x.n || '0021')::uuid, x.t, 'boss' || x.n || '@closing.test', 'Эзэн', ('dd000000-0000-7000-8000-0000000' || x.n || '0011')::uuid, 'cl-boss' || x.n
    FROM (VALUES ('0', :A::uuid), ('1', :B::uuid)) x (n, t);
INSERT INTO units (id, tenant_id, name)
  SELECT ('dd000000-0000-7000-8000-0000000' || x.n || '010' || i)::uuid, x.t, 'Машин ' || i FROM (VALUES ('0', :A::uuid), ('1', :B::uuid)) x (n, t), generate_series(1, 3) i;
INSERT INTO devices (tenant_id, unit_id, device_identifier, protocol)
  SELECT x.t, ('dd000000-0000-7000-8000-0000000' || x.n || '0101')::uuid, '35000000007770' || x.n, 'teltonika' FROM (VALUES ('0', :A::uuid), ('1', :B::uuid)) x (n, t);
INSERT INTO unit_groups (id, tenant_id, name, parent_id) VALUES
  ('dd000000-0000-7000-8000-000000000501', :A, 'Эцэг', NULL), ('dd000000-0000-7000-8000-000000000502', :A, 'Хүүхэд', 'dd000000-0000-7000-8000-000000000501');
INSERT INTO unit_group_members (tenant_id, group_id, unit_id) VALUES (:A, 'dd000000-0000-7000-8000-000000000502', 'dd000000-0000-7000-8000-000000000101');
INSERT INTO tenant_flags (tenant_id, flag, enabled_by) VALUES (:A, 'languages', :SUPER);
UPDATE users SET language = 'en' WHERE tenant_id = :A;
INSERT INTO invoices (id, tenant_id, kind) VALUES ('dd000000-0000-7000-8000-000000000601', :A, 'manual');

SET LOCAL ROLE gps_platform;
SELECT pg_temp.expect_error($$SELECT platform.confirm_tenant_purge('dd000000-0000-7000-8000-000000000301', 'dd000000-0000-7000-8000-0000000000a1', 'Хаагдах ХХК', 'гэрээ')$$,
  'P0002', 'идэвхтэй байгууллагыг устгахыг батлахгүй');
SELECT platform.update_tenant(:SUPER, :A, NULL, NULL, 'suspended', 'гэрээ дууссан');
SELECT pg_temp.expect_eq((SELECT state || ' ' || (purge_after - closed_at)::text FROM platform.tenant_closings(:SUPER) WHERE tenant_id = :A), 'waiting 30 days', 'зогсмогц 30 хоногийн хугацаа');
SELECT pg_temp.expect_error($$SELECT platform.confirm_tenant_purge('dd000000-0000-7000-8000-000000000301', 'dd000000-0000-7000-8000-0000000000a1', 'Хаагдах ХХК', 'гэрээ')$$,
  '55000', 'өдөр нь болоогүй бол батлахгүй');
-- Буцаж ирвэл цуцлагдана, дахин зогсвол шинэ хугацаа.
SELECT platform.update_tenant(:SUPER, :A, NULL, NULL, 'active', 'буцаж ирсэн');
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM platform.tenant_closings(:SUPER) WHERE tenant_id = :A), '0', 'нээвэл устгал цуцлагдана');
RESET ROLE;
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM platform.tenant_closing_mails m JOIN platform.tenant_closings c ON c.id = m.closing_id WHERE c.tenant_id = :A), '0', 'илгээгээгүй и-мэйл цуцлагдана');
SET LOCAL ROLE gps_platform;
SELECT platform.update_tenant(:SUPER, :A, NULL, NULL, 'soft_blocked', 'төлбөр');
SELECT platform.update_tenant(:SUPER, :A, NULL, NULL, 'suspended', 'гэрээ дууссан');
RESET ROLE;

-- ---------- И-мэйл ----------
SET LOCAL ROLE gps_notify;
SELECT pg_temp.expect_eq((SELECT string_agg(kind || ' ' || email, ',') FROM app.claim_closing_mails(10) WHERE organization = 'Хаагдах ХХК'), 'closed boss0@closing.test', 'хаасан и-мэйл эзэнд');
RESET ROLE;
UPDATE platform.tenant_closings SET purge_after = now() + interval '6 days' WHERE tenant_id = :A AND state = 'waiting';
SET LOCAL ROLE gps_notify;
SELECT pg_temp.expect_eq((SELECT string_agg(kind, ',') FROM app.claim_closing_mails(10) WHERE organization = 'Хаагдах ХХК'), 'reminder', '7 хоногийн өмнө сануулга');
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM app.claim_closing_mails(10) WHERE organization = 'Хаагдах ХХК'), '0', 'сануулга нэг л удаа');
RESET ROLE;
SELECT pg_temp.expect_eq(app.finish_closing_mail(m.id, 1, true, false, NULL), 'sent', 'и-мэйл илгээгдсэн')
  FROM platform.tenant_closing_mails m JOIN platform.tenant_closings c ON c.id = m.closing_id WHERE c.tenant_id = :A AND m.kind = 'reminder';
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM platform.tenant_closing_mails WHERE state = 'sent' AND email IS NOT NULL), '0', 'илгээмэгц хаяг арилна');

-- ---------- Баталгаа ----------
UPDATE platform.tenant_closings SET purge_after = now() WHERE tenant_id = :A AND state = 'waiting';
SET LOCAL ROLE gps_platform;
SELECT pg_temp.expect_error($$SELECT platform.confirm_tenant_purge('dd000000-0000-7000-8000-000000000302', 'dd000000-0000-7000-8000-0000000000a1', 'Хаагдах ХХК', 'гэрээ')$$, '42501', 'дэмжлэг батлахгүй');
SELECT pg_temp.expect_error($$SELECT platform.confirm_tenant_purge('dd000000-0000-7000-8000-000000000303', 'dd000000-0000-7000-8000-0000000000a1', 'Хаагдах ХХК', 'гэрээ')$$, '42501', 'санхүү батлахгүй');
SELECT pg_temp.expect_error($$SELECT platform.confirm_tenant_purge('dd000000-0000-7000-8000-000000000301', 'dd000000-0000-7000-8000-0000000000a1', 'Үлдэх ХХК', 'гэрээ')$$, '22023', 'нэр таарах ёстой');
SELECT pg_temp.expect_error($$SELECT platform.confirm_tenant_purge('dd000000-0000-7000-8000-000000000301', 'dd000000-0000-7000-8000-0000000000a1', 'Хаагдах ХХК', 'гэрээ')$$, '55000', 'ноорог нэхэмжлэлтэй бол батлахгүй');
SELECT pg_temp.expect_eq((SELECT draft_invoices::text FROM platform.tenant_closings(:SUPER) WHERE tenant_id = :A), '1', 'ноорог нэхэмжлэл харагдана');
RESET ROLE;
UPDATE invoices SET status = 'skipped' WHERE tenant_id = :A;
SET LOCAL ROLE gps_purge;
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM app.claim_tenant_purge() WHERE tenant_id = :A), '0', 'батлаагүйг устгагч авахгүй');
RESET ROLE;
SET LOCAL ROLE gps_platform;
SELECT platform.confirm_tenant_purge(:SUPER, :A, ' Хаагдах ХХК ', 'гэрээ дууссан');
SELECT pg_temp.expect_error($$SELECT platform.update_tenant('dd000000-0000-7000-8000-000000000301', 'dd000000-0000-7000-8000-0000000000a1', NULL, NULL, 'active', 'болих')$$, '55000', 'баталсны дараа нээхгүй');
RESET ROLE;
SELECT pg_temp.expect_error($$INSERT INTO units (tenant_id, name) VALUES ('dd000000-0000-7000-8000-0000000000a1', 'Шинэ')$$, '55000', 'баталсны дараа шинэ машин нэмэгдэхгүй');

-- ---------- Устгал ----------
-- Өөр ажил дараалалд байвал тестэд саад болохгүй.
UPDATE platform.tenant_closings SET leased_until = now() + interval '1 hour', state = 'running' WHERE state IN ('confirmed', 'running') AND tenant_id <> :A;
CREATE FUNCTION pg_temp.drain(p_id uuid, p_attempt integer) RETURNS integer LANGUAGE plpgsql AS $$
DECLARE n integer := 0;
BEGIN
  WHILE app.purge_tenant_rows(p_id, p_attempt, 2) IS NOT NULL LOOP n := n + 1; IF n > 500 THEN RAISE EXCEPTION 'FAIL дуусахгүй'; END IF; END LOOP;
  RETURN n;
END $$;
SET LOCAL ROLE gps_purge;
SELECT id AS job FROM app.claim_tenant_purge() \gset
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM app.claim_tenant_purge()), '0', 'нэг ажлыг хоёр процесс авахгүй');
SELECT pg_temp.expect_eq((SELECT string_agg(kind || ' ' || subject, ',') FROM app.tenant_purge_accounts(:'job', 1)), 'staff cl-boss0', 'Keycloak-аас устгах бүртгэл');
SELECT pg_temp.expect_error(format('SELECT app.purge_tenant_rows(%L, 2, 10)', :'job'), '55P03', 'түрээсгүй процесс мөр устгахгүй');
SELECT pg_temp.expect_error(format('SELECT app.finish_tenant_purge(%L, 1, NULL)', :'job'), '55000', 'мөр үлдсэн бол дуусахгүй');
SELECT pg_temp.expect_eq((pg_temp.drain(:'job', 1) > 5)::text, 'true', 'багцаар устгана');
RESET ROLE;
SELECT pg_temp.expect_eq((SELECT string_agg(topic || ':' || message_key, ',' ORDER BY topic, message_key) FROM (
    SELECT DISTINCT ON (topic, message_key) topic, message_key, payload FROM outbox WHERE tenant_id = :A ORDER BY topic, message_key, id DESC) o
  WHERE payload IS NOT NULL), NULL, 'түлхүүр бүрийн сүүлийн Kafka мэдэгдэл нь устгал');
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM outbox WHERE tenant_id = :A AND topic = 'device.registry' AND message_key = '350000000077700' AND payload IS NULL), '1', 'gateway төхөөрөмжийг мартана');
SET LOCAL ROLE gps_purge;
SELECT pg_temp.expect_error(format('SELECT app.finish_tenant_purge(%L, 1, NULL)', :'job'), '55000', 'Kafka-д хүрээгүй мэдэгдэлтэй бол дуусахгүй');
RESET ROLE;
UPDATE outbox SET published_at = now() WHERE tenant_id = :A;
SET LOCAL ROLE gps_purge;
SELECT pg_temp.expect_eq((SELECT pending::text FROM app.purge_outbox(:'job', 1, 1000)), '0', 'хүргэсэн мэдэгдэл арилна');
SELECT app.tenant_purge_count(:'job', 1, 'files', 4), app.tenant_purge_count(:'job', 1, 'files', 3);
SELECT app.finish_tenant_purge(:'job', 1, 'storage');
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM app.claim_tenant_purge()), '0', 'алдааны дараа завсарлана');
RESET ROLE;
UPDATE platform.tenant_closings SET leased_until = now() WHERE id = :'job';
SET LOCAL ROLE gps_purge;
SELECT pg_temp.expect_eq((SELECT attempt::text FROM app.claim_tenant_purge() WHERE id = :'job'), '2', 'дахин оролдоно');
SELECT app.finish_tenant_purge(:'job', 2, NULL);
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM app.resurrected_tenants(ARRAY[:A, :B]::uuid[])), '1', 'устгаагүй байгууллагыг ялгана');
RESET ROLE;
SELECT pg_temp.expect_eq((SELECT state || ' ' || (counts ->> 'files') || ' ' || (counts #>> '{rows,units}') || ' ' || (counts #>> '{rows,users}')
  FROM platform.tenant_closings WHERE id = :'job'), 'done 7 3 1', 'актын тоо');
SELECT pg_temp.expect_eq((SELECT name FROM tenants WHERE id = :A), 'Хаагдах ХХК', 'байгууллагын нэр үлдэнэ');
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM invoices WHERE tenant_id = :A), '1', 'нэхэмжлэл үлдэнэ');
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM billing_unit_months WHERE tenant_id = :A), '3', 'төлбөрт тоологдсон сар үлдэнэ');
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM units WHERE tenant_id = :B) || (SELECT count(*)::text FROM users WHERE tenant_id = :B)
  || (SELECT count(*)::text FROM devices WHERE tenant_id = :B), '311', 'өөр байгууллага хөндөгдөөгүй');
SELECT pg_temp.expect_eq((SELECT string_agg(action, ',' ORDER BY id) FROM platform.audit_log WHERE tenant_id = :A AND action ~ 'purge'), 'tenant.purge,tenant.purged', 'манай түүхэнд үлдэнэ');
SET LOCAL ROLE gps_notify;
SELECT pg_temp.expect_eq((SELECT string_agg(kind || ' ' || email || ' ' || app.closing_mail_language(id), ',') FROM app.claim_closing_mails(10) WHERE organization = 'Хаагдах ХХК'), 'deleted boss0@closing.test en', 'устгасны дараа эзэнд акт, түүний хэлээр');
RESET ROLE;

-- ---------- Эрх ----------
SET LOCAL ROLE gps_purge_writer;
DELETE FROM units WHERE tenant_id = :B;
RESET ROLE;
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM units WHERE tenant_id = :B), '3', 'батлаагүй байгууллагын мөрийг эзэмшигч role ч устгахгүй');
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_error('SELECT * FROM platform.tenant_closings', '42501', 'харилцагч хаалтын хүснэгтийг уншихгүй');
SELECT pg_temp.expect_error('SELECT app.claim_tenant_purge()', '42501', 'харилцагч устгагчийн функц дуудахгүй');
RESET ROLE;
DELETE FROM units WHERE id = 'dd000000-0000-7000-8000-000000010102';
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM billing_unit_months WHERE tenant_id = :B), '2', 'хэвийн үед устгасан машины сар дагаж арилна');
ROLLBACK;
\echo Хаалт, устгалын тест давлаа
