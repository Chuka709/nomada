-- Анхны эзэн урих (20270118000100): эрх, шалтгаан, анхны үүрэг, аудит, эзэнтэй байгууллагад хаалттай.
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
  ('ca000000-0000-7000-8000-000000000001', 'ua-super', 'super@ua.test', 'Супер', 'super_admin', 'active'),
  ('ca000000-0000-7000-8000-000000000002', 'ua-support', 'sup@ua.test', 'Дэмжлэг', 'support', 'active');
INSERT INTO tenants (id, name, unit_limit) VALUES
  ('ca000000-0000-7000-8000-0000000000a1', 'UA шинэ', 10),
  ('ca000000-0000-7000-8000-0000000000b1', 'UA өөр', 10);

CREATE FUNCTION pg_temp.inv(p_staff text DEFAULT '1', p_tenant text DEFAULT 'a1', p_email text DEFAULT 'a@ua.test',
                            p_reason text DEFAULT 'шинэ гэрээ')
  RETURNS TABLE (user_id uuid, organization text, stale text[]) LANGUAGE sql AS $$
  SELECT * FROM platform.invite_owner(('ca000000-0000-7000-8000-00000000000' || p_staff)::uuid,
    ('ca000000-0000-7000-8000-0000000000' || p_tenant)::uuid, p_email, ' Бат ',
    '[{"key":"owner","name":"Эзэн","permissions":["users.manage","positions.view"]},{"key":"viewer","name":"Харагч","permissions":["positions.view"]}]',
    p_reason) $$;
CREATE FUNCTION pg_temp.link(p_user uuid, p_subject text, p_staff text DEFAULT '1', p_tenant text DEFAULT 'a1') RETURNS boolean
  LANGUAGE sql AS $$
  SELECT platform.link_owner(('ca000000-0000-7000-8000-00000000000' || p_staff)::uuid,
    ('ca000000-0000-7000-8000-0000000000' || p_tenant)::uuid, p_user, p_subject) $$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO gps_platform;

SET LOCAL ROLE gps_platform;
SELECT pg_temp.expect_error($$SELECT * FROM pg_temp.inv('2')$$, '42501', 'дэмжлэг эзэн урихгүй');
SELECT pg_temp.expect_error($$SELECT * FROM pg_temp.inv(p_reason => ' ')$$, '22023', 'шалтгаангүй');
SELECT pg_temp.expect_error($$SELECT * FROM pg_temp.inv(p_tenant => 'ff')$$, 'P0002', 'байхгүй харилцагч');
SELECT pg_temp.expect_error($$SELECT * FROM pg_temp.inv(p_email => 'BAD')$$, '23514', 'буруу и-мэйл');
SELECT pg_temp.expect_error($$SELECT 1 FROM users$$, '42501', 'gps_platform users-ийг шууд уншихгүй');

SELECT organization || ' ' || cardinality(stale)::text AS first, user_id AS u1 FROM pg_temp.inv() \gset
SELECT pg_temp.expect_eq(:'first', 'UA шинэ 0', 'анхны урилга');
SELECT pg_temp.expect_error(format($$SELECT pg_temp.link(%L, 's1', '2')$$, :'u1'), '42501', 'дэмжлэг холбохгүй');
SELECT pg_temp.expect_eq(pg_temp.link(:'u1', 's1', p_tenant => 'b1')::text, 'false', 'өөр байгууллагаар холбохгүй');
SELECT pg_temp.expect_eq(pg_temp.link(:'u1', 's1')::text, 'true', 'холбосон');
SELECT pg_temp.expect_eq(pg_temp.link(:'u1', 's2')::text, 'false', 'холбосныг дарж бичихгүй');
-- Буруу хаяг байсан: дахин урихад өмнөх нь арилна, үүрэг давхардахгүй.
SELECT array_to_string(stale, ',') AS stale, user_id AS u2 FROM pg_temp.inv(p_email => 'b@ua.test') \gset
SELECT pg_temp.expect_eq(:'stale', 's1', 'өмнөх урилгын Keycloak id буцна');
SELECT pg_temp.expect_eq(pg_temp.link(:'u1', 's3')::text, 'false', 'солигдсон урилгыг холбохгүй');
RESET ROLE;

SELECT pg_temp.expect_eq((SELECT string_agg(email || ':' || display_name || ':' || unit_access, ',') FROM users
  WHERE tenant_id = 'ca000000-0000-7000-8000-0000000000a1'), 'b@ua.test:Бат:all', 'нэг эзэн');
SELECT pg_temp.expect_eq((SELECT string_agg(r.builtin || '=' || (SELECT count(*) FROM role_permissions p WHERE p.role_id = r.id), ',' ORDER BY r.builtin)
  FROM roles r WHERE tenant_id = 'ca000000-0000-7000-8000-0000000000a1'), 'owner=2,viewer=1', 'анхны үүргүүд');
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM users WHERE tenant_id = 'ca000000-0000-7000-8000-0000000000b1'), '0', 'өөр байгууллага хөндөгдөөгүй');
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM platform.audit_log WHERE action = 'tenant.invite_owner'
  AND tenant_id = 'ca000000-0000-7000-8000-0000000000a1' AND reason = 'шинэ гэрээ'), '2', 'аудит');

UPDATE users SET last_seen_at = now() WHERE email = 'b@ua.test';
SET LOCAL ROLE gps_platform;
SELECT pg_temp.expect_error($$SELECT * FROM pg_temp.inv(p_email => 'c@ua.test')$$, '55000', 'эзэнтэй байгууллагад ажиллахгүй');
RESET ROLE;
UPDATE users SET status = 'disabled' WHERE email = 'b@ua.test';
SET LOCAL ROLE gps_platform;
SELECT pg_temp.expect_eq((SELECT cardinality(stale)::text FROM pg_temp.inv(p_email => 'c@ua.test')), '0', 'эзэн нь идэвхгүй бол шинийг урина');
RESET ROLE;
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM users WHERE tenant_id = 'ca000000-0000-7000-8000-0000000000a1'), '2', 'нэвтэрч байсан мөр үлдэнэ');
ROLLBACK;
